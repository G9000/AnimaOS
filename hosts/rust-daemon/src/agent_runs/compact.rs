//! Compacting a session's history into its summary (spec §5.4).

use std::borrow::Cow;
use std::collections::HashSet;
use std::sync::Arc;

use anima_core::primitives::now_millis;
use anima_core::{AgentConfig, CancelSignal, Content, Message};
use tokio::time::Instant;
use tracing::warn;

use super::AgentRunCoordinator;
use crate::live::{LiveEvent, LiveEventBody, LiveRun};
use crate::runs::RunRecord;
use crate::sessions::checkpoint::{CheckpointInputs, SessionCheckpoint};
use crate::sessions::compaction::{
    auto_compact_enabled, automatic_summary_is_effective, batches, compaction_input_chars,
    compaction_source_tokens, pruned_turns, summarize, transcript_budget, CompactionOptions,
    PrunedSpan, SummaryInput, AUTO_COMPACTION_RETRY_MS, COMPACTING_PHASE, COMPACTION_TIMED_OUT,
};
use crate::sessions::context::{mark_context_trimmed, newest_left_out, ContextBudget};
use crate::sessions::{SessionCompactionError, SessionRecord, SessionSummary};
use crate::side_model::side_call;
use crate::state::{RunBuild, RunContextReport};
use crate::usage::metered::{record_secondary, SecondaryCall};
use crate::usage::UsageSource;

/// A provider error is cut to this many characters on the session.
const MAX_COMPACTION_ERROR_CHARS: usize = 500;
const SESSION_GONE: &str = "The session no longer exists";
/// The pruned span to compact is missing from the history store.
const NO_EARLIER_TURNS: &str = "Earlier turns could not be read: none were found";

/// What a run brings to its automatic compaction.
pub(super) struct RunCompaction<'a> {
    pub(super) room_id: &'a str,
    pub(super) input: &'a Content,
    /// The run's own configuration: its provider and model write the
    /// summary, and the rebuilt runtime keeps it.
    pub(super) config: &'a AgentConfig,
    pub(super) files: &'a Arc<crate::agent_files::AcceptedAgentFiles>,
    pub(super) project_context: Option<&'a Arc<crate::projects::AdmittedProjectContext>>,
    pub(super) tools: &'a crate::tools::ToolExecutionContext,
    pub(super) adapter: &'a Arc<dyn anima_core::ModelAdapter>,
    /// A helper's execution deadline, which its compaction counts toward
    /// (fix round 1); the compaction ends by the earlier of it and its own.
    pub(super) deadline: Option<Instant>,
}

/// How a compaction ended.
enum Compacted {
    /// Every left-out turn is already covered.
    Nothing,
    /// The summary is saved, with the run's rebuilt runtime.
    Saved(Option<Box<RunBuild>>),
    /// The session records this error (unless it is gone).
    Failed(String),
    /// A stop ended the run first; nothing changed.
    Stopped,
}

fn compaction_error(message: &str, at_ms: u64) -> SessionCompactionError {
    SessionCompactionError {
        message: message.chars().take(MAX_COMPACTION_ERROR_CHARS).collect(),
        at_ms,
    }
}

/// Optimistic background work never holds the room across a provider call.
struct IdleSnapshot {
    session: SessionRecord,
    run_id: String,
    config: AgentConfig,
}

impl IdleSnapshot {
    fn current(&self, state: &crate::state::DaemonState) -> bool {
        let agent = &self.session.agent_id;
        let session = &self.session.id;
        state.sessions.get(agent, session) == Some(&self.session)
            && state.runs.active_count_for_session(agent, session) == 0
            && state
                .runs
                .for_session(agent, session)
                .first()
                .is_some_and(|r| r.id == self.run_id && r.terminal_published)
            && state.agents.get(agent).is_some_and(|runtime| {
                crate::chat_models::primary_config(state, agent, session, runtime.config())
                    == self.config
            })
    }
}

impl AgentRunCoordinator {
    pub(super) fn schedule_idle_compaction(&self, finished: &RunRecord) {
        use crate::runs::RunSource;
        if !matches!(
            finished.source,
            RunSource::Web
                | RunSource::Api
                | RunSource::Telegram
                | RunSource::Discord
                | RunSource::Email
        ) {
            return;
        }
        let coordinator = self.clone();
        let (agent, session, run) = (
            finished.agent_id.clone(),
            finished.session_id.clone(),
            finished.id.clone(),
        );
        tokio::spawn(async move {
            tokio::select! {
                _ = coordinator.accepted_runs.closed() => return,
                _ = tokio::time::sleep(std::time::Duration::from_millis(
                    crate::sessions::compaction::IDLE_COMPACTION_DELAY_MS,
                )) => {}
            }
            coordinator.compact_if_idle(&agent, &session, &run).await;
        });
    }

    pub(super) async fn compact_if_idle(&self, agent: &str, session: &str, run: &str) {
        use crate::sessions::{
            compaction::idle_compaction_input,
            context::{conversation_context_usage, uncovered_history, ProjectedCosts},
        };
        if self.is_draining() || self.is_shutting_down() {
            return;
        }
        let _slot = tokio::select! {
            _ = self.accepted_runs.closed() => return,
            permit = self.idle_compaction_slot.acquire() => match permit {
                Ok(permit) => permit,
                Err(_) => return,
            }
        };
        let (idle, input) = {
            let state = self.state.read().await;
            let Some(record) = state.sessions.get(agent, session) else {
                return;
            };
            let Some(runtime) = state.agents.get(agent) else {
                return;
            };
            let config =
                crate::chat_models::primary_config(&state, agent, session, runtime.config());
            if record.archived
                || record.pending_clear_run_id.is_some()
                || !auto_compact_enabled(&config)
                || record.compaction_error.as_ref().is_some_and(|e| {
                    now_millis().saturating_sub(e.at_ms) < AUTO_COMPACTION_RETRY_MS
                })
            {
                return;
            }
            let idle = IdleSnapshot {
                session: record.clone(),
                run_id: run.into(),
                config,
            };
            if !idle.current(&state) {
                return;
            }
            let Some(_room) = self.try_reserve_room(agent, record.room_id()) else {
                return;
            };
            let history = state.model_visible_history(agent, record.room_id());
            let uncovered = uncovered_history(&history, record.summary.as_ref());
            let pruning =
                state.tool_output_pruning(agent, record.room_id(), &idle.config, uncovered);
            let usage = conversation_context_usage(&idle.config, record, &history, &pruning);
            if !crate::sessions::compaction::wants_idle_compaction(
                usage.estimated_tokens,
                usage.budget_tokens,
            ) {
                return;
            }
            let estimator = anima_service_adapters::ServiceTokenEstimator::new(
                record
                    .context_calibration_permille
                    .map_or(1.0, |n| f64::from(n) / 1000.0),
            );
            let costs = ProjectedCosts::new(&estimator, &pruning, uncovered);
            let input = idle_compaction_input(uncovered, usage.budget_tokens, &costs);
            if input.is_empty() {
                return;
            }
            (idle, input)
        };
        self.compact(agent, session, &input, None, None, None, None, Some(&idle))
            .await;
    }

    /// Folds `dropped` and the session's pruned turns no summary covers into
    /// its summary, through the newest of them, and saves it with
    /// `contextTrimmed` and `compactionError` cleared; when the call or the
    /// save fails, or the call outlasts `COMPACTION_TIMEOUT_MS`, the session
    /// records the error instead. The caller holds the session's room, so no
    /// run starts meanwhile, and the deadline bounds how long it holds it.
    #[cfg(test)]
    pub(crate) async fn compact_session(
        &self,
        agent_id: &str,
        session_id: &str,
        dropped: &[Message],
    ) -> Result<(), String> {
        match self
            .compact(agent_id, session_id, dropped, None, None, None, None, None)
            .await
        {
            Compacted::Failed(error) => Err(error),
            Compacted::Nothing | Compacted::Saved(_) | Compacted::Stopped => Ok(()),
        }
    }

    /// Manual and direct owner-tool compaction share the same bounded compactor.
    /// The caller owns the room; owner tools must not reserve their own room again.
    pub(crate) async fn compact_session_with_options(
        &self,
        agent_id: &str,
        session_id: &str,
        dropped: &[Message],
        options: &CompactionOptions,
        owner: Option<&crate::runs::RunLink>,
        cancel: Option<CancelSignal>,
    ) -> Result<(), String> {
        match self
            .compact(
                agent_id,
                session_id,
                dropped,
                None,
                cancel,
                options.focus.as_deref(),
                owner,
                None,
            )
            .await
        {
            Compacted::Failed(error) => Err(error),
            Compacted::Nothing => Err("Nothing to compact yet".into()),
            Compacted::Stopped => Err("Compaction was stopped".into()),
            Compacted::Saved(_) => Ok(()),
        }
    }

    /// Spec §5.4, between a run's start save and its model work: when the
    /// run's selection leaves out turns no summary covers and `autoCompact`
    /// is not `false`, announces `run.progress { phase: "compacting" }` and
    /// compacts them. Returns the run rebuilt from the saved summary, whose
    /// selection's `contextTrimmed` was saved with it; `None` leaves the run
    /// as it was built, after a failure (recorded as `compactionError`) or a
    /// stop (the run then stops at its first checkpoint). `context.dropped`
    /// is released either way (Task 11 review carry).
    pub(super) async fn compact_before_run(
        &self,
        live_run: &LiveRun,
        started: &RunRecord,
        run: RunCompaction<'_>,
        context: &mut RunContextReport,
    ) -> Option<RunBuild> {
        let dropped = std::mem::take(&mut context.compaction_input);
        context.dropped.clear();
        let cancel = live_run.control().cancel;
        if context.trimmed_through.is_none()
            || !auto_compact_enabled(run.config)
            || cancel.is_cancelled()
        {
            return None;
        }
        let before = self
            .state
            .read()
            .await
            .sessions
            .get(&started.agent_id, &started.session_id)
            .cloned()?;
        if before.compaction_error.as_ref().is_some_and(|error| {
            now_millis().saturating_sub(error.at_ms) < AUTO_COMPACTION_RETRY_MS
        }) {
            return None;
        }
        live_run.publish(LiveEvent::for_run(
            started,
            LiveEventBody::RunProgress {
                phase: COMPACTING_PHASE,
            },
        ));
        let outcome = self
            .compact(
                &started.agent_id,
                &started.session_id,
                &dropped,
                Some(&run),
                Some(cancel.clone()),
                None,
                None,
                None,
            )
            .await;
        if !cancel.is_cancelled() {
            live_run.publish(LiveEvent::for_run(
                started,
                LiveEventBody::RunProgress {
                    phase: "responding",
                },
            ));
        }
        match outcome {
            Compacted::Saved(Some(mut rebuilt)) => {
                rebuilt.context.dropped = Vec::new();
                rebuilt.context.compaction_input.clear();
                Some(*rebuilt)
            }
            Compacted::Failed(error) => {
                self.record_automatic_compaction_failure(&before, &error)
                    .await;
                warn!(agent_id = %started.agent_id, session_id = %started.session_id, error = %error, "session compaction failed; the run goes on with its trimmed context");
                None
            }
            Compacted::Saved(None) | Compacted::Nothing | Compacted::Stopped => None,
        }
    }

    /// Cover early failures too (budget setup, usage custody), without stamping
    /// an error onto a replaced session or newer independently saved continuity.
    async fn record_automatic_compaction_failure(&self, before: &SessionRecord, error: &str) {
        let transaction = self.control_plane_transaction().await;
        let persist = {
            let mut state = self.state.write().await;
            let Some(session) = state.sessions.get_mut(&before.agent_id, &before.id) else {
                return;
            };
            let now = now_millis();
            if session.created_at_ms != before.created_at_ms
                || session.room_id() != before.room_id()
                || session.summary != before.summary
                || session.checkpoint != before.checkpoint
                || session
                    .compaction_error
                    .as_ref()
                    .is_some_and(|last| now.saturating_sub(last.at_ms) < AUTO_COMPACTION_RETRY_MS)
            {
                return;
            }
            session.compaction_error = Some(compaction_error(error, now));
            state.control_plane_persist_request()
        };
        if let Err(error) = persist.save().await {
            warn!(%error, "automatic compaction cooldown could not be saved");
        }
        drop(transaction);
        self.state.read().await.publish_session_event(
            &before.agent_id,
            &before.id,
            LiveEventBody::SessionUpdated,
        );
    }

    /// One compaction. The history-store read and the model call run with
    /// no lock held and end by the deadline (or at a stop); the save takes
    /// the control-plane transaction, then the state lock.
    async fn compact(
        &self,
        agent_id: &str,
        session_id: &str,
        dropped: &[Message],
        run: Option<&RunCompaction<'_>>,
        cancel: Option<CancelSignal>,
        focus: Option<&str>,
        owner: Option<&crate::runs::RunLink>,
        idle: Option<&IdleSnapshot>,
    ) -> Compacted {
        let (
            adapter,
            config,
            previous,
            previous_checkpoint,
            session_identity,
            pruned,
            store,
            through,
            documents,
            artifact_store,
            workspace,
        ) = {
            let guard = self.state.read().await;
            if idle.is_some_and(|snapshot| !snapshot.current(&guard)) {
                return Compacted::Stopped;
            }
            if let Some(owner) = owner {
                if let Err(error) = super::chat_controls::validate_owner_chat(&guard, owner) {
                    return Compacted::Failed(error);
                }
            }
            let Some(runtime) = guard.agents.get(agent_id) else {
                return Compacted::Failed("The companion no longer exists".into());
            };
            let Some(session) = guard.sessions.get(agent_id, session_id) else {
                return Compacted::Failed(SESSION_GONE.into());
            };
            // The hot history is copied only to place a pruned span.
            let pruned = match session.pruned_through {
                Some(_) => PrunedSpan::uncovered(
                    session,
                    &guard.model_visible_history(agent_id, session.room_id()),
                ),
                None => None,
            };
            let Some(through) = newest_left_out(
                dropped.last(),
                pruned.as_ref().map(|pruned| &pruned.through),
            ) else {
                return Compacted::Nothing;
            };
            (
                guard.profile_model_adapter(),
                idle.map(|snapshot| snapshot.config.clone())
                    .unwrap_or_else(|| {
                        run.map_or_else(|| runtime.config().clone(), |run| run.config.clone())
                    }),
                session.summary.clone(),
                session.checkpoint.clone(),
                (session.created_at_ms, session.room_id().to_string()),
                pruned,
                guard.history.store(),
                through,
                crate::attachments::model::AttachmentModelAdapter::new(
                    guard.profile_model_adapter(),
                    guard.history.store(),
                    guard.workspace.as_ref().map(|w| w.root_path.clone()),
                    agent_id.into(),
                    session_id.into(),
                ),
                guard.tool_result_store(),
                guard
                    .workspace
                    .as_ref()
                    .map(|workspace| workspace.root_path.clone()),
            )
        };
        let budget_tokens = ContextBudget::for_config(&config).budget_tokens;
        let execution = if let Some(run) = run {
            run.tools
                .execution_budget()
                .cloned()
                .ok_or_else(|| "The run's shared execution budget is unavailable".to_string())
        } else if let Some(owner) = owner {
            crate::execution_budgets::context_for_run(
                &self.state,
                self.control_plane_transactions(),
                &owner.run_id,
                cancel.clone().unwrap_or_default(),
            )
            .await
        } else {
            crate::execution_budgets::standalone_context_with_limits(
                &self.state,
                self.control_plane_transactions(),
                format!("compaction:{}", uuid::Uuid::new_v4()),
                cancel.clone().unwrap_or_default(),
                config
                    .settings
                    .as_ref()
                    .and_then(|settings| settings.execution_limits.clone()),
            )
            .await
        };
        let execution = match execution {
            Ok(execution) => execution,
            Err(error) => return Compacted::Failed(error),
        };
        let meter = Arc::new(crate::usage::metered::Metered::new(adapter));
        // Controller ruling 3 (audit M7): a stop ends the run at once. Fix
        // round 1: the read and the call end by the compaction's deadline,
        // or a helper's earlier one; the save below is never cut short.
        let own_deadline = Instant::now() + self.compaction_timeout;
        let deadline = run
            .and_then(|run| run.deadline)
            .map_or(own_deadline, |helper| helper.min(own_deadline));
        let work = async {
            let turns: Cow<'_, [Message]> = match &pruned {
                None => Cow::Borrowed(dropped),
                Some(span) => {
                    let mut turns = pruned_turns(store.as_ref(), agent_id, session_id, span)
                        .await
                        .map_err(|error| format!("Earlier turns could not be read: {error}"))?;
                    // A turn pruned after the caller read it is summarized once.
                    let hot: HashSet<&str> =
                        dropped.iter().map(|message| message.id.as_str()).collect();
                    turns.retain(|message| !hot.contains(message.id.as_str()));
                    turns.extend_from_slice(dropped);
                    Cow::Owned(turns)
                }
            };
            // Announced as compacting, so an empty span is an error, not
            // silence (fix round 1).
            if turns.is_empty() {
                return Err(NO_EARLIER_TURNS.to_string());
            }
            let source_tokens = compaction_source_tokens(
                previous.as_ref().map(|summary| summary.text.as_str()),
                &turns,
            );
            let input_chars = compaction_input_chars(budget_tokens);
            let budget = transcript_budget(input_chars);
            // Hydrate once across the entire span. Digests and artifact
            // validation below always use the original stored messages.
            let mut rendered = turns.to_vec();
            documents.prepare_compaction_documents(&mut rendered).await;
            let plan = batches(&rendered, budget)?;
            drop(rendered);

            let mut text = previous.as_ref().map(|summary| summary.text.clone());
            let mut checkpoint = previous_checkpoint.clone();
            for batch in plan {
                // A foreground reply can supersede idle work while a batch
                // is running. Avoid paying for another pass on stale data.
                if let Some(snapshot) = idle {
                    let state = self.state.read().await;
                    if !snapshot.current(&state) || self.is_draining() || self.is_shutting_down() {
                        return Err("Background compaction was superseded".to_string());
                    }
                }
                let originals = &turns[batch.range.clone()];
                let inputs = CheckpointInputs::capture(
                    agent_id,
                    session_id,
                    &session_identity.1,
                    checkpoint.as_ref(),
                    originals,
                );
                let store = artifact_store.clone();
                let workspace = workspace.clone();
                let inputs = tokio::task::spawn_blocking(move || {
                    inputs.verify_artifacts(store.as_ref(), workspace.as_deref())
                })
                .await
                .map_err(|_| "Historical artifact validation failed".to_string())?;
                let data = inputs.request_data(checkpoint.as_ref(), input_chars - budget);
                let input = SummaryInput {
                    previous: text.as_deref(),
                    dropped: originals,
                    transcript: &batch.transcript,
                    source_data: &data,
                    focus,
                };
                // Each batch has its own logical call, with the original
                // execution limits, deadline and meter shared by all attempts.
                let model = crate::controlled_model::bind(
                    meter.clone(),
                    execution.clone(),
                    format!("compaction:{}", uuid::Uuid::new_v4()),
                );
                let output = side_call(&self.state, &config, deadline, |config| {
                    let (model, input) = (&model, &input);
                    async move { summarize(model.as_ref(), &config, input).await }
                })
                .await?;
                let boundary = if batch.range.end == turns.len() {
                    &through
                } else {
                    &originals.last().expect("a nonempty batch").id
                };
                if let Some(accepted) = output
                    .checkpoint
                    .and_then(|draft| inputs.accept(draft, boundary, now_millis()))
                {
                    checkpoint = Some(accepted);
                }
                text = Some(output.text);
            }
            let text = text.ok_or_else(|| NO_EARLIER_TURNS.to_string())?;
            if (run.is_some() || idle.is_some())
                && !automatic_summary_is_effective(source_tokens, &text)
            {
                return Err(
                    "The summary did not free enough context; automatic retry is delayed"
                        .to_string(),
                );
            }
            Ok::<_, String>((text, turns.len(), checkpoint))
        };
        let acceptance_cancel = cancel.clone();
        let stopped = async move {
            match cancel {
                Some(cancel) => cancel.cancelled().await,
                None => std::future::pending().await,
            }
        };
        let summary: Option<Result<(String, usize, Option<SessionCheckpoint>), String>> = tokio::select! {
            outcome = work => Some(outcome),
            () = tokio::time::sleep_until(deadline) => Some(Err(COMPACTION_TIMED_OUT.to_string())),
            () = stopped => None,
            () = self.accepted_runs.closed(), if idle.is_some() => None,
        };
        // A call that completed before a stop or the deadline still counts
        // (spec §11); a dropped one records nothing.
        let call =
            SecondaryCall::for_config(agent_id, Some(session_id), UsageSource::Compaction, &config);
        if let Err(error) =
            record_secondary(&self.state, self.control_plane_transactions(), &meter, call).await
        {
            return Compacted::Failed(error.to_string());
        }
        let Some(summary) = summary else {
            return Compacted::Stopped;
        };

        let now_ms = now_millis();
        let transaction = self.control_plane_transaction().await;
        let _idle_room = if let Some(snapshot) = idle {
            if self.is_draining() || self.is_shutting_down() {
                return Compacted::Stopped;
            }
            let Some(room) = self.try_reserve_room(agent_id, snapshot.session.room_id()) else {
                return Compacted::Stopped;
            };
            Some(room)
        } else {
            None
        };
        let (before, rebuilt, persist) = {
            let mut guard = self.state.write().await;
            if idle.is_some_and(|snapshot| !snapshot.current(&guard)) {
                return Compacted::Stopped;
            }
            if let Some(owner) = owner {
                if let Err(error) = super::chat_controls::validate_owner_chat(&guard, owner) {
                    return Compacted::Failed(error);
                }
            }
            if acceptance_cancel
                .as_ref()
                .is_some_and(CancelSignal::is_cancelled)
            {
                return Compacted::Stopped;
            }
            let Some(session) = guard.sessions.get_mut(agent_id, session_id) else {
                return Compacted::Failed(SESSION_GONE.into());
            };
            if session.created_at_ms != session_identity.0
                || session.room_id() != session_identity.1
                || session.summary != previous
                || session.checkpoint != previous_checkpoint
            {
                return Compacted::Failed(
                    "The session changed while its history was being compacted".into(),
                );
            }
            let before = (
                session.summary.clone(),
                session.checkpoint.clone(),
                session.context_trimmed.clone(),
            );
            let mut rebuilt = None;
            match &summary {
                Ok((text, folded, checkpoint)) => {
                    if let Some(checkpoint) = checkpoint {
                        session.checkpoint = Some(checkpoint.clone());
                    }
                    session.summary = Some(SessionSummary {
                        text: text.clone(),
                        through_message_id: through,
                        created_at_ms: now_ms,
                        source_message_count: previous
                            .as_ref()
                            .map_or(0, |summary| summary.source_message_count)
                            + folded,
                    });
                    session.compaction_error = None;
                    // The run goes on from the new summary (controller
                    // ruling 3): what its selection still leaves out is the
                    // session's `contextTrimmed`, saved with the summary.
                    rebuilt = run.and_then(|run| {
                        let mut build = guard.build_run_runtime_with_bindings_and_project(
                            agent_id,
                            run.room_id,
                            run.input,
                            Some(run.config),
                            &run.files.rendered,
                            run.tools.clone(),
                            Arc::clone(run.adapter),
                            run.project_context.cloned(),
                        )?;
                        // A PATCH meanwhile applies to later runs (spec §4.4).
                        build.runtime.replace_config(run.config.clone());
                        Some(build)
                    });
                    if let Some(session) = guard.sessions.get_mut(agent_id, session_id) {
                        mark_context_trimmed(
                            session,
                            rebuilt.as_ref().and_then(|build: &RunBuild| {
                                build.context.trimmed_through.as_deref()
                            }),
                            now_ms,
                        );
                        if rebuilt
                            .as_ref()
                            .is_some_and(|build| build.context.trimmed_through.is_some())
                        {
                            session.compaction_error = Some(compaction_error(
                                "The summary left the context full; automatic retry is delayed",
                                now_ms,
                            ));
                        }
                    }
                }
                Err(error) => session.compaction_error = Some(compaction_error(error, now_ms)),
            }
            (before, rebuilt, guard.control_plane_persist_request())
        };
        if let Err(error) = persist.save().await {
            let message = match &summary {
                Ok(_) => format!("The summary could not be saved: {error}"),
                Err(error) => error.clone(),
            };
            let mut guard = self.state.write().await;
            if let Some(session) = guard.sessions.get_mut(agent_id, session_id) {
                (session.summary, session.checkpoint, session.context_trimmed) = before;
                // Kept unsaved: the next save persists it. Announced now, so
                // the page shows it before then (fix round 1).
                session.compaction_error = Some(compaction_error(&message, now_ms));
                guard.publish_session_event(agent_id, session_id, LiveEventBody::SessionUpdated);
            }
            return Compacted::Failed(message);
        }
        drop(transaction);
        self.state.read().await.publish_session_event(
            agent_id,
            session_id,
            LiveEventBody::SessionUpdated,
        );
        match summary {
            Ok(_) => Compacted::Saved(rebuilt.map(Box::new)),
            Err(error) => Compacted::Failed(error),
        }
    }
}
