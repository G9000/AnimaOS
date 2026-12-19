//! A bounded read-only occurrence attached to one revision of an owner chat goal.
use super::{
    AutomationCreator, ScheduleError, ScheduleTarget, ScheduleTrigger, ScheduledPromptRecord,
};
use crate::{routes::ApiError, runs::RunLink, state::DaemonState};
use anima_core::{DataValue, ToolCall};
use serde::{Deserialize, Serialize};

pub(crate) const MAX_CHECKS: u32 = 12;
pub(crate) const STALE: &str =
    "This goal check was cancelled, exhausted, or its original chat goal changed";

/// A single, explicit future instant in the current owner request. Ambiguous
/// dates and earlier turns are never used to infer a scheduling constraint.
pub(crate) fn owner_instant(
    run: &crate::runs::RunRecord,
) -> Option<chrono::DateTime<chrono::FixedOffset>> {
    if !run.pending_steers.is_empty() || !run.steered_keys.is_empty() {
        return None;
    }
    static INSTANT: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"(?i)\b[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?(?:Z|[+-][0-9]{2}:[0-9]{2})\b").expect("RFC3339 instant pattern")
    });
    let mut candidates = INSTANT
        .find_iter(&run.effective_input().text)
        .filter_map(|value| chrono::DateTime::parse_from_rfc3339(value.as_str()).ok())
        .filter(|instant| {
            u64::try_from(instant.timestamp_millis()).is_ok_and(|ms| ms > run.created_at_ms)
        });
    let first = candidates.next()?;
    candidates.all(|value| value == first).then_some(first)
}
const LOOKUPS: &[&str] = &["web_search", "web_fetch"];

const BLOCKED: &str = "I couldn't verify the condition from a fresh source in this check. This follow-up has stopped.";

/// Select a source from this occurrence's successful native tool receipts.
/// A single source is unambiguous even if the model omitted a citation.
fn fresh_source(
    messages: &[anima_core::Message],
    run: &crate::runs::RunRecord,
    report: &str,
) -> Option<(String, String)> {
    let mut sources = std::collections::BTreeMap::new();
    for message in messages
        .iter()
        .filter(|m| m.role == anima_core::MessageRole::Tool)
    {
        let Some(meta) = &message.content.metadata else {
            continue;
        };
        let Some(DataValue::String(id)) = meta.get("toolCallId") else {
            continue;
        };
        let receipt = run.action_receipts.iter().find(|receipt| {
            receipt.tool_call_id == *id && receipt.status == crate::runs::ActionStatus::Succeeded
        });
        match receipt.map(|r| r.name.as_str()) {
            Some("web_search") if crate::tools::web_search::history_sources(message).is_some() => {
                let envelope: serde_json::Value =
                    serde_json::from_str(&message.content.text).ok()?;
                for row in envelope["results"].as_array()? {
                    if let (Some(url), Some(excerpt)) =
                        (row["url"].as_str(), row["excerpt"].as_str())
                    {
                        if !excerpt.trim().is_empty() {
                            sources.insert(url.to_owned(), excerpt.to_owned());
                        }
                    }
                }
            }
            Some("web_fetch") if !message.content.text.trim().is_empty() => {
                if let Some(DataValue::String(url)) = meta.get("url") {
                    sources.insert(url.clone(), message.content.text.clone());
                }
            }
            _ => {}
        }
    }
    if sources.len() == 1 || super::is_silent_checkin_reply(report) {
        return sources.pop_first();
    }
    sources.into_iter().find(|(url, _)| report.contains(url))
}

pub(crate) fn verify_reply(
    state: &DaemonState,
    change: &mut crate::runs::RunChangeSet,
    result: &mut anima_core::TaskResult<anima_core::Content>,
) {
    if result.status != anima_core::TaskStatus::Success {
        return;
    }
    let Some(content) = &mut result.data else {
        return;
    };
    let Some(run) = state.runs.get(&change.run_id) else {
        return;
    };
    let schedule = run
        .source_ref
        .as_deref()
        .and_then(|s| state.schedules.get(s));
    let is_event = schedule.is_some_and(|s| matches!(s.trigger, ScheduleTrigger::Event { .. }));
    let trimmed = content.text.trim();
    let marked = trimmed
        .strip_prefix("GOAL_MET\n")
        .or_else(|| trimmed.strip_prefix("GOAL_MET\r\n"))
        .map(str::trim);
    let silent = super::is_silent_checkin_reply(trimmed);
    let report = marked.unwrap_or(trimmed);
    let source = fresh_source(&change.delta.messages, run, report);
    let finding = (is_event || source.is_some()) && marked.is_some() && !report.is_empty();
    content.text = match source {
        _ if is_event => report.to_owned(),
        Some(_) if silent => report.to_owned(),
        Some((url, excerpt)) => {
            // A model may abbreviate or translate evidence. Give the owner
            // the observed source directly even if its prose lost the link.
            let observed: String = excerpt.chars().take(500).collect();
            if report.contains(&url) && report.contains(&observed) {
                report.to_owned()
            } else {
                format!(
                    "{report}\n\nSource: {url}\n{}",
                    observed
                        .lines()
                        .map(|line| format!("> {line}"))
                        .collect::<Vec<_>>()
                        .join("\n")
                )
            }
        }
        None => BLOCKED.to_owned(),
    };
    content
        .metadata
        .get_or_insert_with(Default::default)
        .insert("goalFinding".into(), DataValue::Bool(finding));
    if let Some(m) = change
        .delta
        .messages
        .last_mut()
        .filter(|m| m.role == anima_core::MessageRole::Assistant)
    {
        m.content.text.clone_from(&content.text);
        m.content
            .metadata
            .get_or_insert_with(Default::default)
            .insert("goalFinding".into(), DataValue::Bool(finding));
    }
    change.delta.last_task = Some(result.clone());
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct GoalCheck {
    pub(crate) goal_id: String,
    pub(crate) goal_revision: u64,
    pub(crate) session_id: String,
    pub(crate) clear_generation: u64,
    pub(crate) project_id: Option<String>,
    pub(crate) project_binding_revision: u64,
    workspace_digest: String,
    pub(crate) reason: String,
    pub(crate) max_checks: u32,
    #[serde(default)]
    pub(crate) completes_goal: bool,
    pub(crate) claimed_checks: u32,
    pub(crate) cancelled: bool,
    pub(crate) lookup_tools: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) watch: Option<super::numeric_watch::NumericWatch>,
}

pub(super) fn number(value: Option<&DataValue>, max: u64) -> Option<u64> {
    let DataValue::Number(n) = value? else {
        return None;
    };
    (n.is_finite() && n.fract() == 0.0 && *n >= 1.0 && *n <= max as f64).then_some(*n as u64)
}

fn valid_reason(reason: &str) -> bool {
    !reason.trim().is_empty()
        && reason.chars().count() <= 320
        && !reason
            .chars()
            .any(|c| c.is_control() || crate::skills::is_hidden_in_one_line(c))
}

impl GoalCheck {
    pub(super) fn capture(
        state: &DaemonState,
        link: &RunLink,
        call: &ToolCall,
        record: &ScheduledPromptRecord,
    ) -> Result<Option<Self>, ScheduleError> {
        let Some(value) = call.args.get("goalCheck") else {
            return Ok(None);
        };
        if state.control_plane_store.is_none() {
            return Err(ScheduleError::Invalid(
                "A durable control-plane store is required for goal checks",
            ));
        }
        let DataValue::Object(args) = value else {
            return Err(ScheduleError::Invalid("goalCheck must be an object"));
        };
        if args.keys().any(|k| {
            !matches!(
                k.as_str(),
                "goalId"
                    | "goalRevision"
                    | "reason"
                    | "maxChecks"
                    | "completesGoal"
                    | "timeBasis"
                    | "watch"
            )
        }) {
            return Err(ScheduleError::Invalid("Unknown goalCheck field"));
        }
        let (Some(DataValue::String(id)), Some(revision), Some(DataValue::String(reason))) = (
            args.get("goalId"),
            number(args.get("goalRevision"), (1 << 53) - 1),
            args.get("reason"),
        ) else {
            return Err(ScheduleError::Invalid(
                "goalCheck needs goalId, goalRevision, and reason",
            ));
        };
        let once = matches!(record.trigger, ScheduleTrigger::Once { .. });
        let completes_goal = match args.get("completesGoal") {
            Some(DataValue::Bool(value)) => *value,
            None => false,
            _ => return Err(ScheduleError::Invalid("completesGoal must be a boolean")),
        };
        let max_checks = match args.get("maxChecks") {
            None if once => 1,
            value => number(value, u64::from(MAX_CHECKS)).ok_or(ScheduleError::Invalid(
                "A goal check needs maxChecks between 1 and 12",
            ))? as u32,
        };
        if !valid_reason(reason) || (once && max_checks != 1) {
            return Err(ScheduleError::Invalid("A goal check needs a reason of up to 320 characters and a one-time check has maxChecks=1"));
        }
        if record.target != ScheduleTarget::Workspace
            || record.delivery_hours.is_some()
            || matches!(call.args.get("verifyOnce"), Some(DataValue::Bool(true)))
        {
            return Err(ScheduleError::Invalid("Goal checks return only to their originating chat and do not support deliveryHours or verifyOnce"));
        }
        let session = crate::agent_runs::chat_controls::validate_owner_chat(state, link)
            .map_err(ScheduleError::Rejected)?;
        if !crate::sessions::goals::current_for_session(
            state,
            &link.agent_id,
            &session.id,
            id,
            revision,
        ) {
            return Err(ScheduleError::Conflict(STALE));
        }
        let run = state
            .runs
            .get(&link.run_id)
            .ok_or(ScheduleError::Conflict(STALE))?;
        crate::runs::turn::current(state, run).map_err(ScheduleError::Rejected)?;
        match args.get("timeBasis") {
            None => {
                if let ScheduleTrigger::Once { at_ms } = record.trigger {
                    if let Some(instant) = owner_instant(run) {
                        if instant.timestamp_millis() as u64 != at_ms {
                            return Err(ScheduleError::Rejected(format!(
                                "The proposed check differs from the owner's supplied instant. To check then, retry with schedule \"at {}\" verbatim. If a different time is intentional, explain why in reason and set goalCheck.timeBasis to independent.",
                                instant.to_rfc3339())));
                        }
                    }
                }
            }
            Some(DataValue::String(basis)) if once && basis == "independent" => {}
            _ => {
                return Err(ScheduleError::Invalid(
                    "timeBasis must be independent and applies only to one-time goal checks",
                ))
            }
        }
        let tools = state
            .live
            .runs()
            .tool_scope(&link.run_id)
            .unwrap_or_default()
            .tools;
        let lookup_tools: Vec<_> = LOOKUPS
            .iter()
            .filter(|name| tools.iter().any(|tool| tool.name == **name))
            .map(|name| (*name).to_string())
            .collect();
        if lookup_tools.is_empty() && !matches!(record.trigger, ScheduleTrigger::Event { .. }) {
            return Err(ScheduleError::Invalid(
                "This goal check has no granted public lookup tool; tell the owner what is missing",
            ));
        }
        let watch = args
            .get("watch")
            .map(|value| super::numeric_watch::NumericWatch::capture(value, record))
            .transpose()?;
        if watch.as_ref().is_some_and(|watch| {
            !lookup_tools.iter().any(|name| name == "web_fetch") || !watch.permitted(state, record)
        }) {
            return Err(ScheduleError::Rejected("A background watch requires web_fetch and a durable Allow policy for the public source".into()));
        }
        Ok(Some(Self {
            goal_id: id.clone(),
            goal_revision: revision,
            session_id: session.id.clone(),
            clear_generation: session.clear_generation,
            project_id: session.project_id.clone(),
            project_binding_revision: session.project_binding_revision,
            workspace_digest: crate::runs::turn::workspace_digest(state),
            reason: reason.trim().into(),
            max_checks,
            completes_goal,
            claimed_checks: 0,
            cancelled: false,
            lookup_tools,
            watch,
        }))
    }

    pub(crate) fn current(&self, state: &DaemonState, agent: &str) -> bool {
        !self.cancelled
            && self.workspace_digest == crate::runs::turn::workspace_digest(state)
            && state.agents.get(agent).is_some_and(|runtime| {
                runtime.config().allows_tool("create_automation")
                    && !crate::agent_runs::is_helper_config(runtime.config())
            })
            && state
                .sessions
                .get(agent, &self.session_id)
                .is_some_and(|s| {
                    s.clear_generation == self.clear_generation
                        && s.project_id == self.project_id
                        && s.project_binding_revision == self.project_binding_revision
                })
            && crate::sessions::goals::current_for_session(
                state,
                agent,
                &self.session_id,
                &self.goal_id,
                self.goal_revision,
            )
    }

    pub(super) fn valid_stored(&self, record: &ScheduledPromptRecord) -> bool {
        !self.goal_id.trim().is_empty()
            && self.goal_revision > 0
            && valid_reason(&self.reason)
            && self.watch.as_ref().is_none_or(|watch| {
                watch.valid_for(record) && self.lookup_tools.iter().any(|name| name == "web_fetch")
            })
            && (1..=MAX_CHECKS).contains(&self.max_checks)
            && self.claimed_checks <= self.max_checks
            && !(record.enabled && (self.cancelled || self.claimed_checks >= self.max_checks))
            && (!matches!(record.trigger, ScheduleTrigger::Once { .. }) || self.max_checks == 1)
            && self.lookup_tools.len() <= LOOKUPS.len()
            && self
                .lookup_tools
                .iter()
                .all(|n| LOOKUPS.contains(&n.as_str()))
            && matches!(&record.created_by, AutomationCreator::Agent { agent_id, session_id, .. } if agent_id == &record.agent_id && session_id == &self.session_id)
            && record.target == ScheduleTarget::Workspace
            && record.delivery_hours.is_none()
            && record.verification.is_none()
            && record.verification_for.is_none()
    }
}

pub(super) fn stop_claimed(state: &DaemonState, record: &ScheduledPromptRecord) {
    if record.goal_check.is_none() || !super::unresolved_occurrence(record) {
        return;
    }
    if let Some(control) = record
        .last_fired
        .as_ref()
        .and_then(|f| {
            state
                .runs
                .find_by_idempotency_key(&record.agent_id, &f.run_idempotency_key, 0)
        })
        .filter(|r| {
            r.source == crate::runs::RunSource::Schedule
                && r.source_ref.as_deref() == Some(record.id.as_str())
        })
        .and_then(|r| state.live.runs().control(&r.id))
    {
        control.cancel.cancel();
    }
}

/// A failed wake may have no assistant reply. Stage a local notice while the
/// original claim and chat binding are still current, in the outcome transaction.
pub(crate) fn stage_failure_notice(
    state: &mut DaemonState,
    previous: &ScheduledPromptRecord,
    run_id: Option<&str>,
    error_code: Option<&str>,
    now: u64,
) {
    let Some(check) = &previous.goal_check else {
        return;
    };
    let Some(fire) = &previous.last_fired else {
        return;
    };
    if !super::unresolved_occurrence(previous) || !check.current(state, &previous.agent_id) {
        return;
    }
    if let Some(id) = run_id {
        let matches_claim = state.runs.get(id).is_some_and(|run| {
            run.stop.is_none()
                && run.agent_id == previous.agent_id
                && run.source == crate::runs::RunSource::Schedule
                && run.source_ref.as_deref() == Some(previous.id.as_str())
                && run.idempotency_key.as_deref() == Some(fire.run_idempotency_key.as_str())
        });
        if !matches_claim {
            return;
        }
    }
    let Some(session) = state.sessions.get(&previous.agent_id, &check.session_id) else {
        return;
    };
    let reason = match error_code {
        Some("schedule_run_interrupted") => "was interrupted",
        Some(super::numeric_watch::UNREADABLE) => {
            "could not read a number at the saved public JSON field"
        }
        Some(super::numeric_watch::ACCESS) => "lost permission to read its source",
        _ => "failed",
    };
    let text = format!(
        "The scheduled check “{}” {reason}. This check has stopped.",
        super::display_name(previous)
    );
    let mut metadata = std::collections::BTreeMap::from([
        ("goalId".into(), DataValue::String(check.goal_id.clone())),
        (
            "automationId".into(),
            DataValue::String(previous.id.clone()),
        ),
        ("body".into(), DataValue::String(text.clone())),
    ]);
    if let Some(id) = run_id {
        metadata.insert("runId".into(), DataValue::String(id.into()));
    }
    let message = anima_core::Message {
        id: format!("goal-failure:{}", fire.run_idempotency_key),
        room_id: session.room_id().into(),
        agent_id: previous.agent_id.clone(),
        role: anima_core::MessageRole::Assistant,
        created_at_ms: now,
        content: anima_core::Content {
            text,
            metadata: Some(metadata),
            ..Default::default()
        },
    };
    state.stage_side_post(&previous.agent_id, &check.session_id, message);
}

#[derive(Clone, Debug)]
pub(crate) struct GoalSettlement {
    agent: String,
    session: String,
    previous: crate::sessions::goals::ChatGoal,
}

impl GoalSettlement {
    pub(super) fn park(
        state: &mut DaemonState,
        agent: &str,
        check: &mut GoalCheck,
        actor: &str,
    ) -> Result<Option<Self>, ScheduleError> {
        use crate::sessions::goals::{self, GoalStatus};
        // capture already checked identity, revision and scope under this write lock.
        let goal = state
            .sessions
            .get(agent, &check.session_id)
            .and_then(|session| session.chat_goals.iter().find(|g| g.id == check.goal_id))
            .ok_or(ScheduleError::Conflict(STALE))?;
        if goal.status == GoalStatus::Waiting {
            return Ok(None);
        }
        let previous = goals::settle_check(
            state,
            agent,
            &check.session_id,
            &check.goal_id,
            check.goal_revision,
            GoalStatus::Waiting,
            &check.reason,
            actor,
        )
        .ok_or(ScheduleError::Conflict(STALE))?;
        check.goal_revision = previous.revision + 1;
        Ok(Some(Self {
            agent: agent.into(),
            session: check.session_id.clone(),
            previous,
        }))
    }

    pub(super) fn cancelled(
        state: &mut DaemonState,
        previous: &ScheduledPromptRecord,
        actor: &str,
    ) -> Option<Self> {
        if !(previous.enabled || super::unresolved_occurrence(previous))
            || previous.goal_check.as_ref().is_none_or(|c| c.cancelled)
        {
            return None;
        }
        Self::last_check(
            state,
            previous,
            crate::sessions::goals::GoalStatus::NeedsAttention,
            "The last scheduled check was cancelled. Review the goal before scheduling more work.",
            actor,
        )
    }
    /// Leave the goal actionable when its last independent check retires.
    pub(crate) fn last_check(
        state: &mut DaemonState,
        record: &ScheduledPromptRecord,
        status: crate::sessions::goals::GoalStatus,
        note: &str,
        actor: &str,
    ) -> Option<Self> {
        let check = record.goal_check.as_ref()?;
        if state.schedules.values().any(|s| {
            s.id != record.id
                && s.agent_id == record.agent_id
                && (s.enabled || super::unresolved_occurrence(s))
                && s.goal_check.as_ref().is_some_and(|c| {
                    !c.cancelled
                        && c.session_id == check.session_id
                        && c.goal_id == check.goal_id
                        && c.goal_revision == check.goal_revision
                })
        }) {
            return None;
        }
        let previous = crate::sessions::goals::settle_check(
            state,
            &record.agent_id,
            &check.session_id,
            &check.goal_id,
            check.goal_revision,
            status,
            note,
            actor,
        )?;
        Some(Self {
            agent: record.agent_id.clone(),
            session: check.session_id.clone(),
            previous,
        })
    }

    pub(crate) fn rollback(self, state: &mut DaemonState) {
        if let Some(goal) = state
            .sessions
            .get_mut(&self.agent, &self.session)
            .and_then(|s| s.chat_goals.iter_mut().find(|g| g.id == self.previous.id))
        {
            *goal = self.previous;
        }
    }
}

/// The scheduler is the sole producer of a goal occurrence. Recheck its exact
/// durable claim after any wait and before publishing an answer.
pub(crate) fn claimed<'a>(
    state: &'a DaemonState,
    agent: &str,
    schedule: Option<&str>,
    key: Option<&str>,
) -> Result<&'a GoalCheck, ApiError> {
    let record = schedule
        .and_then(|id| state.schedules.get(id))
        .filter(|s| s.agent_id == agent)
        .ok_or_else(|| ApiError::conflict(STALE))?;
    record
        .goal_check
        .as_ref()
        .filter(|check| {
            check.current(state, agent)
                && record
                    .last_fired
                    .as_ref()
                    .is_some_and(|f| Some(f.run_idempotency_key.as_str()) == key)
                && super::unresolved_occurrence(record)
        })
        .ok_or_else(|| ApiError::conflict(STALE))
}
