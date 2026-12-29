//! Per-run isolation and exact change-set commit/rollback (spec §4.4 items 1–5).

use std::collections::HashSet;
use std::sync::Arc;

#[path = "run_commit/pruning.rs"]
mod pruning;

use anima_core::primitives::now_millis;
use anima_core::{
    select_context, AgentConfig, AgentRuntime, AgentRuntimeSnapshot, AgentState, AgentStatus,
    Content, ContextSummary, Message, MessageRole, Provider, RenderedAgentFiles, RuntimeRunBase,
};
use anima_service_adapters::ServiceTokenEstimator as TokenEstimator;

use super::DaemonState;
use crate::runs::{RunChangeSet, RunError, RunOutcome, RunSource, RunStatus, AGENT_DELETED};
use crate::sessions::context::{
    model_visible, newest_left_out, uncovered_pruned_through, ContextBudget,
    SessionCheckpointProvider, SessionSummaryProvider,
};
use crate::tools::ToolExecutionContext;

/// What a run starts from (spec §4.4 item 1, §5).
pub(crate) struct RunBuild {
    pub(crate) runtime: AgentRuntime,
    pub(crate) tools: ToolExecutionContext,
    pub(crate) adapter: Arc<dyn anima_core::ModelAdapter>,
    pub(crate) base: RuntimeRunBase,
    pub(crate) context: RunContextReport,
    pub(crate) project_context: Option<Arc<crate::projects::AdmittedProjectContext>>,
}

/// How a run's history was selected (spec §5).
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct RunContextReport {
    pub(crate) budget_tokens: u64,
    /// Admission-time estimate before dynamic context and tool selection.
    /// The model-boundary estimate supersedes this at execution.
    pub(crate) raw_estimate_tokens: u64,
    /// The newest message left out that no summary covers (spec §5.3): the
    /// newest dropped turn's last message, or the newest pruned message when
    /// the summary does not reach it (audit I5) and it is newer.
    pub(crate) trimmed_through: Option<String>,
    /// Hot messages the ordinary selection left out, oldest first.
    /// Pruned messages are not in the control plane; compaction reads them
    /// back from the history store.
    pub(crate) dropped: Vec<Message>,
    /// Automatic summary candidates, including extra older selected exchanges
    /// for headroom. Neither this nor its boundary changes the fallback runtime.
    pub(crate) compaction_input: Vec<Message>,
}

impl DaemonState {
    pub(crate) fn profile_model_adapter(&self) -> Arc<dyn anima_core::ModelAdapter> {
        crate::owned_model::bind(self.model_adapter.clone(), self.profile_owner())
    }
    /// A tool context wired to this daemon's memory, workspace, and connectors.
    pub(crate) fn tool_execution_context(&self) -> ToolExecutionContext {
        ToolExecutionContext::new(
            Arc::clone(&self.memory),
            Arc::clone(&self.memory_embeddings),
            self.memory_store.clone(),
            self.tool_registry.clone(),
            Arc::clone(&self.process_manager),
            self.workspace
                .as_ref()
                .map(|workspace| workspace.root_path.clone()),
        )
        .with_profile_owner(self.profile_owner())
        .with_tool_results(self.tool_result_store())
        .with_tool_rpc_service(self.tool_rpc_service.clone())
        .with_execution_service(self.execution.clone())
        .with_checkpoint_root(self.checkpoint_root.clone())
        .with_owner_time_zone(self.owner_time_zone.clone())
        .with_calendar(
            self.calendar_manager
                .as_ref()
                .and_then(|manager| manager.upgrade()),
        )
        .with_mail(self.mail_manager.as_ref().and_then(|mail| mail.upgrade()))
        .with_connected_search(
            self.connected_search_service
                .as_ref()
                .and_then(|service| service.upgrade()),
        )
    }

    /// Which old tool outputs a request may omit (`pruning::policy`), admitted
    /// from `history`, the uncovered model-visible messages a selection uses.
    pub(crate) fn tool_output_pruning(
        &self,
        agent_id: &str,
        room_id: &str,
        config: &AgentConfig,
        history: &[Message],
    ) -> anima_core::tool_output_pruning::ToolOutputPruning {
        pruning::policy(self, agent_id, room_id, config, history)
    }

    /// The room's hot messages the model may see, oldest first
    /// (`sessions::context::model_visible`): no silent check-in pair, no
    /// revised draft, and no revision request after one.
    pub(crate) fn model_visible_history(&self, agent_id: &str, room_id: &str) -> Vec<Message> {
        let Some(canonical) = self.agents.get(agent_id) else {
            return Vec::new();
        };
        let room: Vec<&Message> = canonical
            .messages()
            .iter()
            .filter(|message| message.room_id == room_id)
            .collect();
        model_visible(room).into_iter().cloned().collect()
    }

    /// An isolated runtime for one run of `agent_id` in `room_id` (spec §4.4
    /// item 1) whose history is the room's model-visible messages selected
    /// as whole turns within the agent's budget (spec §5.2): silent check-in
    /// pairs and revised drafts are hidden, the session summary covers what
    /// it summarizes and joins the context as data, and the current `input`
    /// and the reply are reserved first. Every room's copy starts at a user
    /// message, so it never opens mid-turn (final fix wave A2): providers
    /// reject a tool result whose call is missing. The report names what was
    /// left out, including pruned turns no summary covers (audit I5). The
    /// canonical transcript is only read, never written; the run base counts
    /// the selected copy, so run deltas and commits see exactly what the run
    /// appends.
    #[cfg(test)]
    pub(crate) fn build_run_runtime(
        &self,
        agent_id: &str,
        room_id: &str,
        input: &Content,
    ) -> Option<RunBuild> {
        self.build_run_runtime_with_files(
            agent_id,
            room_id,
            input,
            None,
            &RenderedAgentFiles::default(),
        )
    }

    /// Final selection reserves accepted file text before selecting whole turns.
    /// The isolated configuration was frozen at durable run start.
    #[cfg(test)]
    pub(crate) fn build_run_runtime_with_files(
        &self,
        agent_id: &str,
        room_id: &str,
        input: &Content,
        config: Option<&AgentConfig>,
        files: &RenderedAgentFiles,
    ) -> Option<RunBuild> {
        self.build_run_runtime_with_files_and_project(
            agent_id, room_id, input, config, files, None, None,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn build_run_runtime_with_files_and_project(
        &self,
        agent_id: &str,
        room_id: &str,
        input: &Content,
        config: Option<&AgentConfig>,
        files: &RenderedAgentFiles,
        project: Option<Arc<crate::projects::AdmittedProjectContext>>,
        run_id: Option<&str>,
    ) -> Option<RunBuild> {
        let lease = project.as_ref().map(|context| context.lease().clone());
        let mut tools = self.tool_execution_context();
        let adapter = self.session_model_adapter(agent_id, room_id, lease, &mut tools);
        self.build_run_runtime_with_project_bindings(
            agent_id, room_id, input, config, files, tools, adapter, project, true, run_id,
        )
    }

    /// Rebuild history while retaining the admitted tool and attachment scope.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn build_run_runtime_with_bindings(
        &self,
        agent_id: &str,
        room_id: &str,
        input: &Content,
        config: Option<&AgentConfig>,
        files: &RenderedAgentFiles,
        tools: ToolExecutionContext,
        adapter: Arc<dyn anima_core::ModelAdapter>,
    ) -> Option<RunBuild> {
        self.build_run_runtime_with_bindings_and_project(
            agent_id, room_id, input, config, files, tools, adapter, None,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn build_run_runtime_with_bindings_and_project(
        &self,
        agent_id: &str,
        room_id: &str,
        input: &Content,
        config: Option<&AgentConfig>,
        files: &RenderedAgentFiles,
        tools: ToolExecutionContext,
        adapter: Arc<dyn anima_core::ModelAdapter>,
        project: Option<Arc<crate::projects::AdmittedProjectContext>>,
    ) -> Option<RunBuild> {
        let run_id = tools
            .execution_budget()
            .map(|context| context.run_id.clone());
        self.build_run_runtime_with_project_bindings(
            agent_id,
            room_id,
            input,
            config,
            files,
            tools,
            adapter,
            project,
            false,
            run_id.as_deref(),
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn build_run_runtime_with_project_bindings(
        &self,
        agent_id: &str,
        room_id: &str,
        input: &Content,
        config: Option<&AgentConfig>,
        files: &RenderedAgentFiles,
        tools: ToolExecutionContext,
        adapter: Arc<dyn anima_core::ModelAdapter>,
        project: Option<Arc<crate::projects::AdmittedProjectContext>>,
        select_project_history: bool,
        run_id: Option<&str>,
    ) -> Option<RunBuild> {
        let canonical = self.agents.get(agent_id)?;
        let resolved_config;
        let config = match config {
            Some(config) => config,
            None => {
                resolved_config = crate::chat_models::primary_config(
                    self,
                    agent_id,
                    &crate::sessions::session_id_for_room(room_id),
                    canonical.config(),
                );
                &resolved_config
            }
        };
        let history = self.model_visible_history(agent_id, room_id);
        let session = self
            .sessions
            .get(agent_id, &crate::sessions::session_id_for_room(room_id));
        let summary = session
            .and_then(|session| session.summary.as_ref())
            .map(|summary| ContextSummary {
                text: summary.text.clone(),
                through_message_id: summary.through_message_id.clone(),
            });
        let checkpoint = session.and_then(|session| session.checkpoint.clone());
        let checkpoint_text = checkpoint
            .as_ref()
            .map(|checkpoint| checkpoint.prompt_text());
        let agent_conversations = if project.is_some() {
            None
        } else {
            crate::sessions::interactions::recent_context(self, agent_id, room_id)
        };
        let estimator = TokenEstimator::new(
            session
                .and_then(|session| session.context_calibration_permille)
                .map_or(1.0, |permille| f64::from(permille) / 1000.0),
        );
        let budget = ContextBudget::for_config(config);
        let history_budget_tokens = budget
            .history_tokens(estimator.content_tokens(input))
            .saturating_sub(
                checkpoint_text
                    .as_ref()
                    .map_or(0, |text| estimator.text_tokens(text)),
            )
            .saturating_sub(
                agent_conversations
                    .as_ref()
                    .map_or(0, |text| estimator.text_tokens(text)),
            )
            .saturating_sub(
                (files.estimated_tokens as f64 * estimator.calibration().max(1.0)).ceil() as u64,
            )
            .saturating_sub(
                project
                    .as_ref()
                    .map_or(0, |context| context.estimated_tokens()),
            );
        let failed_attempts = run_id.and_then(|id| {
            let link = crate::runs::RunLink {
                agent_id: agent_id.into(),
                session_id: session?.id.clone(),
                run_id: id.into(),
            };
            let remaining = history_budget_tokens.saturating_sub(
                summary
                    .as_ref()
                    .map_or(0, |summary| estimator.text_tokens(&summary.text)),
            );
            crate::sessions::failed_attempts::FailedAttemptsProvider::for_run(
                self, &link, &estimator, remaining,
            )
        });
        let history_budget_tokens = history_budget_tokens.saturating_sub(
            failed_attempts
                .as_ref()
                .map_or(0, |context| context.tokens(&estimator)),
        );
        // Admitted before selection, so omitted old output frees budget
        // instead of only shrinking requests after the window was chosen.
        let uncovered = crate::sessions::context::uncovered_history(
            &history,
            session.and_then(|session| session.summary.as_ref()),
        );
        let pruning = pruning::policy(self, agent_id, room_id, config, uncovered);
        let costs = crate::sessions::context::ProjectedCosts::new(&estimator, &pruning, uncovered);
        let selection = select_context(&history, summary.as_ref(), history_budget_tokens, &costs);
        let project = project.map(|context| {
            if select_project_history {
                context.for_selected_history(&selection.messages)
            } else {
                context
            }
        });
        let tools =
            tools.with_project_lease(project.as_ref().map(|context| context.lease().clone()));
        let raw = TokenEstimator::default();
        // Meter only borrowed rows or markers, never a second owned history.
        let history_tokens = if pruning.eligible.is_empty() {
            selection
                .messages
                .iter()
                .map(TokenEstimator::raw_message_tokens)
                .sum::<u64>()
        } else {
            pruning
                .project_borrowed(&selection.messages)
                .iter()
                .map(|message| TokenEstimator::raw_message_tokens(message))
                .sum()
        };
        let raw_estimate_tokens = history_tokens
            + raw.content_tokens(input)
            + failed_attempts
                .as_ref()
                .map_or(0, |context| context.tokens(&raw))
            + summary
                .as_ref()
                .map_or(0, |summary| raw.text_tokens(&summary.text))
            + checkpoint_text
                .as_ref()
                .map_or(0, |text| raw.text_tokens(text))
            + files.estimated_tokens
            + project
                .as_ref()
                .map_or(0, |context| raw.text_tokens(context.text()))
            + agent_conversations
                .as_ref()
                .map_or(0, |text| raw.text_tokens(text));
        let pruned = session.and_then(|session| uncovered_pruned_through(session, &history));
        let trimmed_through = newest_left_out(selection.dropped.last(), pruned);
        let compaction_input = if trimmed_through.is_some()
            && crate::sessions::compaction::auto_compact_enabled(config)
        {
            // select_context transforms older image attachments for the prompt.
            // Compaction/checkpoint provenance must use canonical messages.
            let canonical_selected = selection
                .messages
                .first()
                .and_then(|first| history.iter().position(|message| message.id == first.id))
                .map_or(&[][..], |start| &history[start..]);
            crate::sessions::compaction::compaction_input_with_headroom(
                selection.dropped.clone(),
                canonical_selected,
                history_budget_tokens,
                &costs,
            )
        } else {
            Vec::new()
        };
        let context = RunContextReport {
            budget_tokens: budget.budget_tokens,
            raw_estimate_tokens,
            trimmed_through,
            dropped: selection.dropped,
            compaction_input,
        };
        let mut runtime = AgentRuntime::from_snapshot(
            canonical.run_snapshot(selection.messages),
            Arc::clone(&adapter),
        );
        runtime.replace_config(config.clone());
        runtime.set_request_budget(budget.request_budget(config, estimator.calibration()));
        runtime.set_tool_output_pruning(pruning);
        runtime.set_agent_files(files.clone());
        self.wire_runtime(&mut runtime);
        if summary.is_some()
            || failed_attempts.is_some()
            || checkpoint.is_some()
            || agent_conversations.is_some()
            || project.is_some()
        {
            let mut providers = crate::components::default_providers_in_zone(
                Arc::clone(&self.memory),
                Arc::clone(&self.memory_embeddings),
                self.owner_time_zone.clone(),
            );
            if let Some(summary) = summary {
                providers
                    .push(Arc::new(SessionSummaryProvider { text: summary.text })
                        as Arc<dyn Provider>);
            }
            if let Some(checkpoint) = checkpoint {
                providers
                    .push(Arc::new(SessionCheckpointProvider { checkpoint }) as Arc<dyn Provider>);
            }
            if let Some(context) = failed_attempts {
                providers.push(Arc::new(context) as Arc<dyn Provider>);
            }
            if let Some(text) = agent_conversations {
                providers.push(
                    Arc::new(crate::sessions::interactions::AgentConversationsProvider { text })
                        as Arc<dyn Provider>,
                );
            }
            if let Some(project) = &project {
                providers.push(project.clone() as Arc<dyn Provider>);
            }
            runtime.set_providers(providers);
        }
        let base = runtime.run_base();
        Some(RunBuild {
            runtime,
            tools,
            adapter,
            base,
            context,
            project_context: project,
        })
    }

    fn retention_runs(&self) -> impl Iterator<Item = &crate::runs::RunRecord> {
        self.runs
            .records()
            .filter(|run| self.agents.contains_key(&run.agent_id))
    }

    fn retention_sessions(&self) -> Vec<&crate::sessions::SessionRecord> {
        let mut sessions: Vec<_> = self
            .sessions
            .records()
            .filter(|s| !s.chat_goals.is_empty() && self.agents.contains_key(&s.agent_id))
            .collect();
        // Match snapshot order when multiple goals link to the same job.
        sessions.sort_unstable_by_key(|s| (&s.agent_id, &s.id));
        sessions
    }

    pub(crate) fn origin_pins(&self) -> HashSet<String> {
        crate::runs::origin_pins_for(
            self.jobs.values(),
            self.retention_runs(),
            self.clarifications.records(),
            &self.published_files,
        )
    }

    fn retention_pins(&self) -> HashSet<String> {
        crate::sessions::goals::tracking::retention_pins_for(
            self.origin_pins(),
            self.retention_sessions(),
            self.jobs.values(),
            self.retention_runs(),
        )
    }

    /// Merges a finished run into its agent's canonical record and finalizes
    /// its ledger record. Returns `false`, merging nothing, when the agent was
    /// deleted while the run executed: that commit is discarded.
    pub(crate) fn commit_run(
        &mut self,
        change_set: &mut RunChangeSet,
        outcome: &RunOutcome,
    ) -> bool {
        let now_ms = now_millis();
        change_set.usage_coverage = self.live.runs().usage_coverage(&change_set.run_id);
        if !self.agents.contains_key(&change_set.agent_id) {
            if let Some(record) = self.runs.get_mut(&change_set.run_id) {
                // What the run spent stays on its record (spec §11).
                record.usage = change_set.token_delta.clone();
                record.usage_coverage = change_set.usage_coverage;
                self.live.runs().copy_usage_to(record);
                record.finish(
                    RunStatus::Failed,
                    Some(RunError::new(
                        AGENT_DELETED,
                        "The agent was deleted before this run could be saved",
                    )),
                    now_ms,
                );
            }
            return false;
        }
        let runtime = self
            .agents
            .get_mut(&change_set.agent_id)
            .expect("agent existence was checked above");
        // An empty entry distinguishes a tracked run without a model receipt
        // from legacy messages whose usage coverage was never persisted.
        let coverage = self
            .agent_usage
            .entry(change_set.agent_id.clone())
            .or_insert_with(|| {
                let mut prior = crate::usage::UsageCoverage::default();
                if runtime.state_ref().token_usage.total_tokens > 0 {
                    prior.record(anima_core::TokenUsageStatus::Known);
                } else if !runtime.messages().is_empty() {
                    prior.record(anima_core::TokenUsageStatus::Unknown);
                }
                prior
            });
        coverage.add(change_set.usage_coverage);
        change_set.undo = Some(runtime.apply_run_delta(&change_set.delta));
        // Spec §3.2: activity follows the commit, and the owner's own turn is read.
        // Host-originated follow-ups can use API transport without becoming
        // the owner's own turn. The ledger origin is host-controlled.
        let owner_authored = self.runs.get(&change_set.run_id).is_some_and(|record| {
            matches!(record.source, RunSource::Api | RunSource::Web)
                && !record.system_followup.unwrap_or(false)
        }) || change_set
            .delta
            .messages
            .iter()
            .find(|message| message.role == MessageRole::User)
            .is_some_and(crate::sessions::is_owner_web_turn);
        change_set.session_undo = self.sessions.record_commit(
            &change_set.agent_id,
            &crate::sessions::session_id_for_room(&change_set.session_id),
            &change_set.delta.messages,
            owner_authored,
        );
        if let Some(record) = self.runs.get_mut(&change_set.run_id) {
            record.usage = change_set.token_delta.clone();
            record.usage_coverage = change_set.usage_coverage;
            record.tools_started = change_set.tools_started();
            // Per-model-call usage the observer kept (spec §4.1 `steps`).
            self.live.runs().copy_usage_to(record);
            record.reply_message_id = outcome.reply_message_id.clone();
            // The steers the run took in are in its transcript now (spec §4.7).
            record.commit_steers(&crate::agent_runs::steers_taken_in(
                &change_set.delta.messages,
            ));
            record.finish(outcome.status, outcome.error(), now_ms);
            if outcome.status == crate::runs::RunStatus::Completed || record.outcome.is_some() {
                record.reply_sha256 = outcome.reply_message_id.as_ref().and_then(|reply| {
                    change_set
                        .delta
                        .messages
                        .iter()
                        .find(|message| &message.id == reply)
                        .map(|message| crate::runs::committed_output_sha256(&message.content.text))
                });
            }
            record.seal_turn_terminal();
        }
        self.runs.settle_helper_origin(&change_set.run_id);
        let pins = self.retention_pins();
        self.runs.prune_with_pins(now_ms, &pins);
        true
    }

    /// Removes exactly one committed run's messages, events, and token usage
    /// from its agent and records why its commit did not stand. The run's
    /// ledger record keeps its usage and steps: those model calls happened,
    /// and the usage report counts them (spec §11, M8 Task 4).
    ///
    /// This is the one exception to "nothing streamed is retracted" (spec
    /// §4.5): a rejected or undurable commit removes the messages that hold
    /// the text its run streamed, and so does an agent deleted mid-run, whose
    /// commit `commit_run` discards. Clients saw that text only as
    /// `step.delta` events, never as `message.created`, and the run's
    /// `run.failed` event (`commit_rejected`, `commit_failed`, or
    /// `agent_deleted`) tells them to drop it.
    ///
    /// Returns the `interrupted` runs the failed run's steers became in this
    /// same change (Task 9 fix round 1): the caller saves them with it and
    /// announces them once saved.
    pub(crate) fn rollback_run(
        &mut self,
        change_set: &RunChangeSet,
        error: RunError,
    ) -> Vec<crate::runs::RunRecord> {
        if let (Some(runtime), Some(undo)) = (
            self.agents.get_mut(&change_set.agent_id),
            change_set.undo.clone(),
        ) {
            runtime.revert_run_delta(&change_set.delta, undo);
            if let Some(coverage) = self.agent_usage.get_mut(&change_set.agent_id) {
                coverage.subtract(change_set.usage_coverage);
                if coverage.is_empty() && runtime.messages().is_empty() {
                    self.agent_usage.remove(&change_set.agent_id);
                }
            }
        }
        if let Some(record) = self.runs.get_mut(&change_set.run_id) {
            record.reply_message_id = None;
            record.usage = change_set.token_delta.clone();
            record.usage_coverage = change_set.usage_coverage;
            // `commit_run` copied them already; a live entry gone since
            // leaves that copy.
            self.live.runs().copy_usage_to(record);
            // The steers its transcript took in did not stand with it.
            record.revert_steers(&crate::agent_runs::steers_taken_in(
                &change_set.delta.messages,
            ));
            record.finish(RunStatus::Failed, Some(error), now_millis());
        }
        if let Some(undo) = change_set.session_undo.clone() {
            self.sessions.revert_commit(undo);
        }
        self.runs.settle_helper_origin(&change_set.run_id);
        self.runs
            .offer_steers_of_failed_run(&change_set.run_id, now_millis())
    }

    /// Reports `Running` while any run of the agent is in flight (spec §4.4 item 5).
    pub(super) fn with_derived_status(
        &self,
        mut snapshot: AgentRuntimeSnapshot,
    ) -> AgentRuntimeSnapshot {
        snapshot.state = self.with_derived_state(snapshot.state);
        snapshot
    }

    pub(crate) fn current_status(&self, state: &AgentState) -> AgentStatus {
        if self.in_flight_runs(&state.id) > 0 {
            AgentStatus::Running
        } else {
            state.status
        }
    }

    /// `with_derived_status` for an agent's state alone.
    pub(crate) fn with_derived_state(&self, mut state: AgentState) -> AgentState {
        state.status = self.current_status(&state);
        state
    }
}

#[cfg(test)]
mod tests {
    use std::collections::{BTreeMap, HashSet};
    use std::sync::Arc;

    use anima_core::{
        AgentConfig, AgentSettings, AgentStatus, Content, DataValue, Message, MessageRole,
        ModelAdapter, ModelGenerateRequest, ModelGenerateResponse, ModelStopReason,
        RuntimeRunDelta, TokenUsage,
    };
    use async_trait::async_trait;

    use crate::runs::{
        RunChangeSet, RunError, RunOutcome, RunRecord, RunSource, RunStart, RunStatus,
    };
    use crate::state::DaemonState;

    struct FixedUsageModel;

    #[async_trait]
    impl ModelAdapter for FixedUsageModel {
        fn single_attempt_contract(&self) -> bool {
            true
        }
        fn generated_usage_is_complete(&self, _: &anima_core::ModelGenerateResponse) -> bool {
            true
        }
        fn provider(&self) -> &str {
            "fixed-usage"
        }

        async fn generate(
            &self,
            _config: &AgentConfig,
            request: &ModelGenerateRequest,
        ) -> Result<ModelGenerateResponse, String> {
            let input = request
                .messages
                .last()
                .map(|message| message.content.text.clone())
                .unwrap_or_default();
            Ok(ModelGenerateResponse {
                content: Content {
                    text: format!("reply to {input}"),
                    ..Content::default()
                },
                tool_calls: None,
                usage: TokenUsage {
                    prompt_tokens: 3,
                    completion_tokens: 4,
                    total_tokens: 7,
                    ..TokenUsage::default()
                },
                stop_reason: ModelStopReason::End,
            })
        }
    }

    /// Keeps the messages of every request, then answers like `FixedUsageModel`.
    #[derive(Default)]
    struct RecordingModel {
        requests: std::sync::Mutex<Vec<Vec<Message>>>,
    }

    #[async_trait]
    impl ModelAdapter for RecordingModel {
        fn single_attempt_contract(&self) -> bool {
            true
        }
        fn generated_usage_is_complete(&self, _: &anima_core::ModelGenerateResponse) -> bool {
            true
        }
        fn provider(&self) -> &str {
            "recording"
        }

        async fn generate(
            &self,
            config: &AgentConfig,
            request: &ModelGenerateRequest,
        ) -> Result<ModelGenerateResponse, String> {
            self.requests.lock().unwrap().push(request.messages.clone());
            FixedUsageModel.generate(config, request).await
        }
    }

    fn state_with_agent() -> (DaemonState, String) {
        state_with_model(Arc::new(FixedUsageModel))
    }

    fn state_with_model(model: Arc<dyn ModelAdapter>) -> (DaemonState, String) {
        let mut state = DaemonState::with_model_adapter(model);
        let agent_id = state
            .create_agent(AgentConfig {
                name: "committer".into(),
                model: "fixed".into(),
                bio: None,
                lore: None,
                knowledge: None,
                topics: None,
                adjectives: None,
                style: None,
                provider: None,
                system: None,
                tools: None,
                plugins: None,
                settings: Some(AgentSettings::default()),
                fallbacks: Vec::new(),
            })
            .expect("agent should be created")
            .state
            .id;
        (state, agent_id)
    }

    fn start_run(state: &mut DaemonState, agent_id: &str, room_id: &str) -> String {
        let record = RunRecord::running(
            RunStart {
                agent_id: agent_id.into(),
                session_id: room_id.into(),
                source: RunSource::Api,
                source_ref: None,
                idempotency_key: None,
                text: "hello".into(),
                model: "fixed".into(),
                provider: None,
                parent_run_id: None,
            },
            anima_core::primitives::now_millis(),
        );
        let run_id = record.id.clone();
        state.runs.insert(record);
        run_id
    }

    fn ask(state: &mut DaemonState, agent: &str, room: &str, run: &str) {
        use anima_core::interaction::{normalize_questions, ClarificationQuestionInput};

        let questions = normalize_questions(vec![ClarificationQuestionInput {
            question: "Which day?".into(),
            choices: vec!["Monday".into(), "Tuesday".into()],
            multi_select: false,
        }])
        .unwrap();
        state
            .clarifications
            .open(agent, room, run, "ask", questions, 1)
            .unwrap();
    }

    #[test]
    fn live_retention_matches_snapshot_for_goals_questions_and_removed_agents() {
        use crate::sessions::{goals, SessionKind, SessionOrigin, SessionRecord, TitleSource};

        let (mut state, agent) = state_with_agent();
        let mut expected = HashSet::new();
        for (owner, room) in [
            (agent.as_str(), "chat:z"),
            ("removed", "chat:missing"),
            (agent.as_str(), "chat:a"),
        ] {
            let mut session = SessionRecord::new(
                owner,
                room,
                SessionKind::Chat,
                SessionOrigin::Web,
                "Current work".into(),
                TitleSource::System,
                1,
            );
            let goal_run = start_run(&mut state, owner, &session.id);
            let record = state.runs.get_mut(&goal_run).unwrap();
            record.finish(RunStatus::Completed, None, record.created_at_ms);
            record.mirrored = true;
            session.chat_goals.push(
                serde_json::from_value(serde_json::json!({
                    "id": uuid::Uuid::new_v4().to_string(), "revision": 1,
                    "status": "waiting", "objective": "Check the delivery", "nextStep": "",
                    "updatedByRunId": goal_run, "updatedAtMs": 1, "binding": "a".repeat(64)
                }))
                .unwrap(),
            );
            let question_run = start_run(&mut state, owner, &session.id);
            ask(&mut state, owner, &session.id, &question_run);
            state.sessions.insert(session);
            if owner == agent {
                expected.extend([goal_run, question_run]);
            }
        }
        let snapshot = state.control_plane_snapshot();
        let ordered = state.retention_sessions();
        assert_eq!(
            ordered,
            snapshot
                .sessions
                .iter()
                .filter(|s| !s.chat_goals.is_empty())
                .collect::<Vec<_>>()
        );
        assert_eq!(goals::tracking::retention_pins(&snapshot), expected);
        assert_eq!(state.retention_pins(), expected);
    }

    #[test]
    fn live_origin_pins_preserve_only_unresolved_evidence_in_the_exact_scope() {
        let (mut state, agent) = state_with_agent();
        let room = "chat:delivery";
        let run = start_run(&mut state, &agent, room);
        ask(&mut state, &agent, room, &run);
        let record = state.runs.get_mut(&run).unwrap();
        record.finish(RunStatus::Completed, None, record.created_at_ms);
        assert!(state.origin_pins().is_empty());
        for (status, owner, session, pinned) in [
            ("applying", agent.as_str(), room, true),
            ("recovery_required", agent.as_str(), room, true),
            ("prepared", agent.as_str(), room, false),
            ("applying", "another", room, false),
            ("applying", agent.as_str(), "chat:another", false),
        ] {
            state.published_files = serde_json::from_value(serde_json::json!({
                "drafts": {"proposal": {
                    "status": {"state": status},
                    "draft": {"scope": {"run_id": run, "agent_id": owner, "session_id": session}}
                }},
                "publications": {}, "reservations": {}
            }))
            .unwrap();
            assert_eq!(
                state.origin_pins().contains(&run),
                pinned,
                "{status} {owner} {session}"
            );
        }
    }

    async fn execute(
        state: &DaemonState,
        agent_id: &str,
        room_id: &str,
        run_id: &str,
        text: &str,
    ) -> (RunChangeSet, RunOutcome) {
        let input = Content {
            text: text.into(),
            ..Content::default()
        };
        let build = state
            .build_run_runtime(agent_id, room_id, &input)
            .expect("agent exists");
        let (mut runtime, base) = (build.runtime, build.base);
        let history = runtime.messages().to_vec();
        let result = runtime
            .run_in_room_with_context(room_id.into(), history, input)
            .await;
        let change_set = RunChangeSet::new(
            run_id.into(),
            agent_id.into(),
            room_id.into(),
            runtime.run_delta_since(&base),
        );
        let outcome = RunOutcome::new(&change_set, result);
        (change_set, outcome)
    }

    #[tokio::test]
    async fn an_isolated_run_sees_only_its_room_and_commits_exactly_its_turn() {
        let (mut state, agent_id) = state_with_agent();
        let run_id = start_run(&mut state, &agent_id, "room-a");
        let (mut change_set, outcome) =
            execute(&state, &agent_id, "room-a", &run_id, "first").await;

        assert!(state.commit_run(&mut change_set, &outcome));

        let other_room = state
            .build_run_runtime(&agent_id, "room-b", &Content::default())
            .unwrap()
            .runtime;
        assert!(
            other_room.messages().is_empty(),
            "a room starts without other rooms' history"
        );
        let same_room = state
            .build_run_runtime(&agent_id, "room-a", &Content::default())
            .unwrap()
            .runtime;
        assert_eq!(same_room.messages().len(), 2);
        assert!(
            same_room.events().is_empty(),
            "run copies never carry the event log"
        );
        let agent = state.get_agent(&agent_id).unwrap();
        assert_eq!(agent.messages.len(), 2);
        assert_eq!(agent.state.token_usage.total_tokens, 7);
        assert_eq!(agent.state.status, AgentStatus::Completed);
        let reply = outcome
            .reply_message_id
            .as_deref()
            .expect("a successful run has a reply");
        assert!(agent.messages.iter().any(|message| {
            message.id == reply
                && message.role == MessageRole::Assistant
                && message.room_id == "room-a"
        }));
        let record = state.runs.get(&run_id).unwrap();
        assert_eq!(record.status, RunStatus::Completed);
        assert_eq!(record.usage.total_tokens, 7);
        assert!(record.finished_at_ms.is_some());
    }

    #[tokio::test]
    async fn two_rooms_commit_from_one_base_and_rolling_back_one_keeps_the_other() {
        let (mut state, agent_id) = state_with_agent();
        let run_a = start_run(&mut state, &agent_id, "room-a");
        let run_b = start_run(&mut state, &agent_id, "room-b");
        let (mut change_a, outcome_a) =
            execute(&state, &agent_id, "room-a", &run_a, "from a").await;
        let (mut change_b, outcome_b) =
            execute(&state, &agent_id, "room-b", &run_b, "from b").await;

        assert_eq!(
            state.get_agent(&agent_id).unwrap().state.status,
            AgentStatus::Running
        );
        assert!(state.commit_run(&mut change_a, &outcome_a));
        assert_eq!(
            state.get_agent(&agent_id).unwrap().state.status,
            AgentStatus::Running,
            "room b is still in flight"
        );
        assert!(state.commit_run(&mut change_b, &outcome_b));
        assert_eq!(state.get_agent(&agent_id).unwrap().messages.len(), 4);

        state.rollback_run(&change_a, RunError::new("commit_failed", "disk full"));

        let agent = state.get_agent(&agent_id).unwrap();
        assert_eq!(agent.messages.len(), 2);
        assert!(agent
            .messages
            .iter()
            .all(|message| message.room_id == "room-b"));
        assert_eq!(agent.state.token_usage.total_tokens, 7);
        assert_eq!(
            agent
                .last_task
                .as_ref()
                .and_then(|task| task.data.as_ref())
                .map(|content| content.text.as_str()),
            Some("reply to from b")
        );
        let rolled_back = state.runs.get(&run_a).unwrap();
        assert_eq!(rolled_back.status, RunStatus::Failed);
        assert_eq!(rolled_back.error.as_ref().unwrap().code, "commit_failed");
        assert_eq!(state.runs.get(&run_b).unwrap().status, RunStatus::Completed);
    }

    /// M8 Task 4: the model calls of a run whose commit did not stand still
    /// happened, so its record keeps their usage and steps for the usage
    /// report, as does a run whose agent was deleted meanwhile.
    #[tokio::test]
    async fn a_rolled_back_run_keeps_its_steps_and_usage() {
        let (mut state, agent_id) = state_with_agent();
        let run_id = start_run(&mut state, &agent_id, "room-a");
        state.live.runs().register(&run_id);
        let step_usage = TokenUsage {
            prompt_tokens: 3,
            completion_tokens: 4,
            total_tokens: 7,
            ..TokenUsage::default()
        };
        state
            .live
            .runs()
            .record_step_usage_at(&run_id, "step-1", step_usage.clone(), 5);
        let (mut change_set, outcome) =
            execute(&state, &agent_id, "room-a", &run_id, "first").await;
        assert!(state.commit_run(&mut change_set, &outcome));

        state.rollback_run(&change_set, RunError::new("commit_failed", "disk full"));

        let record = state.runs.get(&run_id).unwrap();
        assert_eq!(record.status, RunStatus::Failed);
        assert_eq!(record.usage.total_tokens, 7);
        assert_eq!(record.steps.len(), 1);
        assert_eq!(record.steps[0].step_id, "step-1");
        assert_eq!(record.steps[0].usage, step_usage);
        assert_eq!(
            state
                .get_agent(&agent_id)
                .unwrap()
                .state
                .token_usage
                .total_tokens,
            0,
            "the agent's own total drops the rolled-back run"
        );

        let deleted_run = start_run(&mut state, &agent_id, "room-b");
        state.live.runs().register(&deleted_run);
        state
            .live
            .runs()
            .record_step_usage_at(&deleted_run, "step-2", step_usage, 6);
        let (mut change_set, outcome) =
            execute(&state, &agent_id, "room-b", &deleted_run, "late").await;
        state.remove_agent(&agent_id);
        assert!(!state.commit_run(&mut change_set, &outcome));
        let record = state.runs.get(&deleted_run).unwrap();
        assert_eq!(record.usage.total_tokens, 7);
        assert_eq!(record.steps.len(), 1);
    }

    #[tokio::test]
    async fn a_commit_for_an_agent_removed_during_the_run_is_discarded() {
        let (mut state, agent_id) = state_with_agent();
        let run_id = start_run(&mut state, &agent_id, "room-a");
        let (mut change_set, outcome) = execute(&state, &agent_id, "room-a", &run_id, "late").await;

        state.remove_agent(&agent_id);

        assert!(!state.commit_run(&mut change_set, &outcome));
        assert!(state.get_agent(&agent_id).is_none());
        let record = state.runs.get(&run_id).unwrap();
        assert_eq!(record.status, RunStatus::Failed);
        assert_eq!(record.error.as_ref().unwrap().code, "agent_deleted");
    }

    #[test]
    fn agent_status_is_running_while_a_run_is_in_flight_and_otherwise_its_last_result() {
        let (mut state, agent_id) = state_with_agent();
        assert_eq!(
            state.get_agent(&agent_id).unwrap().state.status,
            AgentStatus::Idle
        );

        let run_id = start_run(&mut state, &agent_id, "room-a");
        assert_eq!(state.in_flight_runs(&agent_id), 1);
        assert_eq!(
            state.get_agent(&agent_id).unwrap().state.status,
            AgentStatus::Running
        );
        assert_eq!(state.list_agents()[0].state.status, AgentStatus::Running);

        state.runs.get_mut(&run_id).unwrap().finish(
            RunStatus::Completed,
            None,
            anima_core::primitives::now_millis(),
        );
        assert_eq!(state.in_flight_runs(&agent_id), 0);
        assert_eq!(
            state.get_agent(&agent_id).unwrap().state.status,
            AgentStatus::Idle
        );
    }

    #[test]
    fn agent_states_match_the_listed_agents_without_cloning_transcripts() {
        let (mut state, busy) = state_with_agent();
        let mut config = state.get_agent(&busy).unwrap().state.config;
        config.name = "second".into();
        let idle = state.create_agent(config).unwrap().state.id;
        start_run(&mut state, &busy, "room-a");

        let states = state.agent_states();

        assert_eq!(
            states,
            state
                .list_agents()
                .into_iter()
                .map(|snapshot| snapshot.state)
                .collect::<Vec<_>>(),
            "the same agents, order, and derived status as list_agents"
        );
        let status = |id: &str| {
            states
                .iter()
                .find(|agent| agent.id == id)
                .map(|agent| agent.status)
        };
        assert_eq!(status(&busy), Some(AgentStatus::Running));
        assert_eq!(status(&idle), Some(AgentStatus::Idle));
    }

    #[test]
    fn borrowed_run_reply_matches_the_snapshot_while_another_room_is_active() {
        use crate::routes::AgentRuntimeSnapshotResponse;
        let (mut state, agent) = state_with_agent();
        let message = history_message(&agent, "room-a", "user", MessageRole::User, "hello", false);
        seed_history(&mut state, &agent, vec![message]);
        start_run(&mut state, &agent, "room-b");
        let snapshot = state.get_agent(&agent).unwrap();
        let expected = AgentRuntimeSnapshotResponse::new(&snapshot, &state);
        let actual = AgentRuntimeSnapshotResponse::from_runtime(&state.agents[&agent], &state);
        assert_eq!(actual.state.status, AgentStatus::Running.as_str());
        assert_eq!(
            serde_json::to_value(actual).unwrap(),
            serde_json::to_value(expected).unwrap()
        );
    }

    #[test]
    fn a_saved_snapshot_marks_agents_with_in_flight_runs_as_running() {
        let (mut state, agent_id) = state_with_agent();
        start_run(&mut state, &agent_id, "room-a");

        let snapshot = state.control_plane_snapshot();
        assert_eq!(snapshot.agents[0].state.status, AgentStatus::Running);

        let mut restored = DaemonState::new();
        restored.restore_control_plane_snapshot(snapshot).unwrap();
        assert_eq!(
            restored.get_agent(&agent_id).unwrap().state.status,
            AgentStatus::Failed,
            "restart handling of an interrupted agent is unchanged"
        );
        assert_eq!(restored.in_flight_runs(&agent_id), 0);
    }

    fn history_message(
        agent_id: &str,
        room_id: &str,
        id: &str,
        role: MessageRole,
        text: &str,
        checkin: bool,
    ) -> Message {
        Message {
            id: id.to_string(),
            agent_id: agent_id.to_string(),
            room_id: room_id.to_string(),
            content: Content {
                text: text.to_string(),
                attachments: None,
                metadata: checkin.then(|| {
                    BTreeMap::from([("kind".to_string(), DataValue::String("checkin".into()))])
                }),
            },
            role,
            created_at_ms: 1,
        }
    }

    /// Appends messages straight to the agent's canonical transcript, bypassing
    /// the run machinery: `build_run_runtime` only reads `self.agents`.
    fn seed_history(state: &mut DaemonState, agent_id: &str, messages: Vec<Message>) {
        state
            .agents
            .get_mut(agent_id)
            .expect("agent exists")
            .apply_run_delta(&RuntimeRunDelta {
                messages,
                events: Vec::new(),
                event_total: 0,
                token_usage: TokenUsage::default(),
                step_count: 0,
                last_task: None,
                status: AgentStatus::Idle,
            });
    }

    #[test]
    #[ignore = "manual offline retention cost comparison"]
    fn measure_retention_with_history() {
        use std::time::Instant;
        let (mut state, agent) = state_with_agent();
        let room = "chat:history";
        for _ in 0..50 {
            let id = start_run(&mut state, &agent, room);
            let run = state.runs.get_mut(&id).unwrap();
            run.finish(RunStatus::Completed, None, run.created_at_ms);
            run.mirrored = true;
        }
        let pending = start_run(&mut state, &agent, room);
        ask(&mut state, &agent, room, &pending);
        let text = "x".repeat(1024);
        let history = (0..1024)
            .map(|index| {
                let role = if index % 2 == 0 {
                    MessageRole::User
                } else {
                    MessageRole::Assistant
                };
                history_message(&agent, room, &index.to_string(), role, &text, false)
            })
            .collect();
        seed_history(&mut state, &agent, history);
        for snapshot in [true, false] {
            let mut samples = Vec::new();
            for i in 0..24 {
                let start = Instant::now();
                let pins = if snapshot {
                    crate::sessions::goals::tracking::retention_pins(
                        &state.control_plane_snapshot(),
                    )
                } else {
                    state.retention_pins()
                };
                let elapsed = start.elapsed().as_nanos();
                assert_eq!(pins.len(), 1);
                assert!(pins.contains(&pending));
                if i >= 3 {
                    samples.push(elapsed);
                }
            }
            samples.sort_unstable();
            eprintln!(
                "retention snapshot={snapshot} ns p50={} p95={} samples={samples:?}",
                samples[10], samples[19]
            );
        }
    }

    /// The agent's budget with a 10-token reply reserve.
    fn set_budget(state: &mut DaemonState, agent_id: &str, budget: f64) {
        let mut config = state.agents[agent_id].config().clone();
        let settings = config.settings.get_or_insert_with(AgentSettings::default);
        settings.max_tokens = Some(10);
        settings
            .additional
            .insert("contextBudgetTokens".into(), DataValue::Number(budget));
        state.restore_agent_config(agent_id, config);
    }

    /// Replaces the M2 interim schedule-room guard (ruling test 1/2): silent
    /// check-in pairs never reach the model, and the newest spoken turns that
    /// fit the budget do. Each spoken turn is 21 tokens ("Check status" 11 +
    /// "Reply NN" 10); "next" is 9 and the reserve 10, so 124 leaves 105: five
    /// turns.
    #[test]
    fn a_run_context_hides_silent_checkins_and_keeps_the_newest_turns_that_fit() {
        let (mut state, agent_id) = state_with_agent();
        set_budget(&mut state, &agent_id, 124.0);
        let room = crate::sessions::schedule_room_id("schedule-1");
        let mut messages = Vec::new();
        for tick in 0..30u32 {
            let silent = tick % 2 == 0;
            let reply_text = if silent {
                "CHECKIN_OK".to_string()
            } else {
                format!("Reply {tick}")
            };
            messages.push(history_message(
                &agent_id,
                &room,
                &format!("user-{tick}"),
                MessageRole::User,
                "Check status",
                true,
            ));
            messages.push(history_message(
                &agent_id,
                &room,
                &format!("assistant-{tick}"),
                MessageRole::Assistant,
                &reply_text,
                false,
            ));
        }
        seed_history(&mut state, &agent_id, messages);

        let build = state
            .build_run_runtime(
                &agent_id,
                &room,
                &Content {
                    text: "next".into(),
                    ..Content::default()
                },
            )
            .unwrap();

        let expected: HashSet<String> = (21..30)
            .step_by(2)
            .flat_map(|tick| [format!("user-{tick}"), format!("assistant-{tick}")])
            .collect();
        let actual: HashSet<String> = build
            .runtime
            .messages()
            .iter()
            .map(|message| message.id.clone())
            .collect();
        assert_eq!(actual, expected, "the newest five spoken turns fit");
        assert!(build
            .runtime
            .messages()
            .iter()
            .all(|message| message.content.text.trim() != "CHECKIN_OK"));
        assert_eq!(
            build.context.trimmed_through.as_deref(),
            Some("assistant-19")
        );
        assert_eq!(build.context.dropped.len(), 20, "ten spoken turns left out");
        assert_eq!(build.context.budget_tokens, 124);
        assert_eq!(
            build.context.raw_estimate_tokens,
            5 * 21 + 9,
            "the kept turns and the current message, without calibration"
        );
    }

    /// Ruling test 2/2: a tool-call turn is kept or dropped whole. The
    /// newest turn is 19 tokens, the tool turn 42, the oldest 20.
    #[test]
    fn a_tool_call_turn_is_kept_or_dropped_whole() {
        let (mut state, agent_id) = state_with_agent();
        let room = crate::sessions::schedule_room_id("schedule-2");
        seed_history(
            &mut state,
            &agent_id,
            vec![
                history_message(&agent_id, &room, "user-0", MessageRole::User, "old", false),
                history_message(
                    &agent_id,
                    &room,
                    "assistant-0",
                    MessageRole::Assistant,
                    "old reply",
                    false,
                ),
                history_message(
                    &agent_id,
                    &room,
                    "user-1",
                    MessageRole::User,
                    "run the tool",
                    false,
                ),
                history_message(
                    &agent_id,
                    &room,
                    "assistant-1-call",
                    MessageRole::Assistant,
                    "using a tool",
                    false,
                ),
                history_message(
                    &agent_id,
                    &room,
                    "tool-1-result",
                    MessageRole::Tool,
                    "tool output",
                    false,
                ),
                history_message(
                    &agent_id,
                    &room,
                    "assistant-1-final",
                    MessageRole::Assistant,
                    "done",
                    false,
                ),
                history_message(&agent_id, &room, "user-2", MessageRole::User, "tick", false),
                history_message(
                    &agent_id,
                    &room,
                    "assistant-2",
                    MessageRole::Assistant,
                    "reply",
                    false,
                ),
            ],
        );
        let input = Content {
            text: "next".into(),
            ..Content::default()
        };
        let ids = |state: &DaemonState| -> Vec<String> {
            state
                .build_run_runtime(&agent_id, &room, &input)
                .unwrap()
                .runtime
                .messages()
                .iter()
                .map(|message| message.id.clone())
                .collect()
        };

        // 49 for history: the newest turn fits, the tool turn does not.
        set_budget(&mut state, &agent_id, 68.0);
        assert_eq!(ids(&state), ["user-2", "assistant-2"]);

        // 75 for history: the tool turn fits whole, the oldest turn does not.
        set_budget(&mut state, &agent_id, 94.0);
        assert_eq!(
            ids(&state),
            [
                "user-1",
                "assistant-1-call",
                "tool-1-result",
                "assistant-1-final",
                "user-2",
                "assistant-2"
            ]
        );
    }

    /// Task 11 fix round 1: a `maxTokens` at or above the budget no longer
    /// leaves the run without history. Without a provider the budget is the
    /// 32,000-token fallback, so the reserve is half of it and the history
    /// keeps the other 16,000 tokens.
    #[test]
    fn a_max_tokens_above_the_budget_still_leaves_room_for_history() {
        let (mut state, agent_id) = state_with_agent();
        let mut config = state.agents[&agent_id].config().clone();
        config
            .settings
            .get_or_insert_with(AgentSettings::default)
            .max_tokens = Some(64_000);
        state.restore_agent_config(&agent_id, config);
        seed_history(
            &mut state,
            &agent_id,
            vec![
                history_message(
                    &agent_id,
                    "chat:a",
                    "user-1",
                    MessageRole::User,
                    "hi",
                    false,
                ),
                history_message(
                    &agent_id,
                    "chat:a",
                    "assistant-1",
                    MessageRole::Assistant,
                    "hello",
                    false,
                ),
            ],
        );

        let build = state
            .build_run_runtime(&agent_id, "chat:a", &Content::default())
            .unwrap();

        assert_eq!(build.context.budget_tokens, 32_000);
        assert_eq!(build.runtime.messages().len(), 2, "the history is sent");
        assert_eq!(build.context.trimmed_through, None);
    }

    /// Controller ruling (M3 pre-flight audit M17): a draft an evaluator
    /// sent back (`revised: true`) stays in the transcript, since nothing
    /// streamed is retracted, but never reaches a later run's model; nor
    /// does the evaluator's request right after it (fix round 1), which
    /// points at an answer the model can no longer see.
    #[test]
    fn a_run_context_leaves_out_revised_drafts_and_their_revision_requests() {
        let (mut state, agent_id) = state_with_agent();
        let mut draft = history_message(
            &agent_id,
            "chat:a",
            "draft",
            MessageRole::Assistant,
            "first try",
            false,
        );
        draft.content.metadata = Some(BTreeMap::from([(
            anima_core::REVISED_METADATA_KEY.to_string(),
            DataValue::Bool(true),
        )]));
        seed_history(
            &mut state,
            &agent_id,
            vec![
                history_message(&agent_id, "chat:a", "user-1", MessageRole::User, "hi", false),
                draft,
                history_message(
                    &agent_id,
                    "chat:a",
                    "feedback",
                    MessageRole::System,
                    "Evaluator requested a revision: be brief\nRevise your previous answer and try again.",
                    false,
                ),
                history_message(
                    &agent_id,
                    "chat:a",
                    "final",
                    MessageRole::Assistant,
                    "hello",
                    false,
                ),
                history_message(
                    &agent_id,
                    "chat:a",
                    "note",
                    MessageRole::System,
                    "an ordinary system note",
                    false,
                ),
            ],
        );
        let ids = |messages: &[Message]| -> Vec<String> {
            messages.iter().map(|message| message.id.clone()).collect()
        };

        assert_eq!(
            ids(&state.model_visible_history(&agent_id, "chat:a")),
            ["user-1", "final", "note"],
            "a system message after a kept answer stays"
        );
        let build = state
            .build_run_runtime(&agent_id, "chat:a", &Content::default())
            .unwrap();
        assert_eq!(ids(build.runtime.messages()), ["user-1", "final", "note"]);
        assert_eq!(
            state.get_agent(&agent_id).unwrap().messages.len(),
            5,
            "the canonical transcript keeps the draft and the request"
        );
    }

    /// Final fix wave A2: a room's history that starts mid-turn (a tool
    /// result whose call is gone, or an old assistant message kept alone)
    /// reaches the model from its first user message in every room, while the
    /// canonical transcript keeps every message and gains exactly the run.
    #[tokio::test]
    async fn a_run_history_that_starts_mid_turn_reaches_the_model_from_its_first_user_message() {
        let schedule_room = crate::sessions::schedule_room_id("schedule-3");
        for (room, leading_role) in [
            ("chat:a", MessageRole::Tool),
            ("chat:a", MessageRole::Assistant),
            (schedule_room.as_str(), MessageRole::Tool),
        ] {
            let context = format!("{room} starting with a {leading_role:?} message");
            let model = Arc::new(RecordingModel::default());
            let (mut state, agent_id) = state_with_model(model.clone());
            seed_history(
                &mut state,
                &agent_id,
                vec![
                    history_message(&agent_id, room, "leading", leading_role, "old", false),
                    history_message(
                        &agent_id,
                        room,
                        "leading-reply",
                        MessageRole::Assistant,
                        "old reply",
                        false,
                    ),
                    history_message(&agent_id, room, "user-1", MessageRole::User, "hi", false),
                    history_message(
                        &agent_id,
                        room,
                        "assistant-1",
                        MessageRole::Assistant,
                        "hello",
                        false,
                    ),
                ],
            );
            let run_id = start_run(&mut state, &agent_id, room);

            let (mut change_set, outcome) = execute(&state, &agent_id, room, &run_id, "next").await;

            let requests = model.requests.lock().unwrap().clone();
            let sent: Vec<(&str, MessageRole)> = requests[0]
                .iter()
                .map(|message| (message.content.text.as_str(), message.role))
                .collect();
            assert_eq!(
                sent,
                [
                    ("hi", MessageRole::User),
                    ("hello", MessageRole::Assistant),
                    ("next", MessageRole::User),
                ],
                "{context}: the model sees whole turns only"
            );
            assert!(state.commit_run(&mut change_set, &outcome));
            let transcript: Vec<String> = state
                .get_agent(&agent_id)
                .unwrap()
                .messages
                .into_iter()
                .map(|message| message.id)
                .collect();
            assert_eq!(
                transcript[..4],
                ["leading", "leading-reply", "user-1", "assistant-1"],
                "{context}: the canonical transcript is never trimmed"
            );
            assert_eq!(
                transcript.len(),
                6,
                "{context}: the commit adds exactly the run's turn"
            );
        }
    }
}
