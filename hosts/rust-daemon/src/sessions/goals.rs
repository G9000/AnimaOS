//! Conversation-scoped working goals, independent of transcript retention.
pub(crate) mod activity;
pub(crate) mod tracking;

use super::{SessionKind, SessionOrigin, SessionRecord};
use crate::state::DaemonState;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const MAX_ACTIVE: usize = 12;
const MAX_RECORDS: usize = 48;
const MAX_TEXT: usize = 800;
const MAX_REVISION: u64 = 9_007_199_254_740_991;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Default, utoipa::ToSchema)]
#[serde(rename_all = "lowercase")]
#[schema(as = ChatGoalStatus)]
pub(crate) enum GoalStatus {
    #[default]
    Foreground,
    Waiting,
    #[serde(rename = "needs_attention")]
    NeedsAttention,
    Completed,
    Cancelled,
}

impl GoalStatus {
    pub(crate) fn active(self) -> bool {
        matches!(self, Self::Foreground | Self::Waiting)
    }

    fn closed(self) -> bool {
        matches!(self, Self::Completed | Self::Cancelled)
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChatGoal {
    pub(crate) id: String,
    pub(crate) revision: u64,
    pub(crate) status: GoalStatus,
    pub(crate) objective: String,
    pub(crate) next_step: String,
    pub(crate) updated_by_run_id: String,
    pub(crate) updated_at_ms: u64,
    binding: String,
    #[serde(default)]
    tracking: tracking::Tracking,
}

impl ChatGoal {
    pub(crate) fn view(&self) -> Value {
        json!({"id":self.id,"revision":self.revision,"status":self.status,
            "objective":self.objective,"nextStep":self.next_step,
            "updatedByRunId":self.updated_by_run_id,"updatedAtMs":self.updated_at_ms})
    }
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "action",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum GoalRequest {
    List {},
    Start {
        objective: String,
        #[serde(default)]
        next_step: String,
        #[serde(default)]
        status: GoalStatus,
    },
    Update {
        id: String,
        expected_revision: u64,
        objective: Option<String>,
        next_step: Option<String>,
        status: Option<GoalStatus>,
    },
    Complete {
        id: String,
        expected_revision: u64,
    },
    Cancel {
        id: String,
        expected_revision: u64,
    },
}

/// Bind quoted goal text to the originating chat generation, workspace and
/// membership. Ordinary project edits preserve the grant and its goals.
pub(crate) fn binding(state: &DaemonState, session: &SessionRecord) -> Result<String, String> {
    if session.archived
        || session.pending_clear_run_id.is_some()
        || session.kind != SessionKind::Chat
        || !matches!(session.origin, SessionOrigin::Web | SessionOrigin::Api)
        || session.parent_agent_id.is_some()
        || session.parent_run_id.is_some()
        || !state
            .agents
            .get(&session.agent_id)
            .is_some_and(|runtime| !crate::agent_runs::is_helper_config(runtime.config()))
        || state.pending_history_deletions.iter().any(|deletion| {
            deletion.agent_id == session.agent_id
                && deletion
                    .session_id
                    .as_deref()
                    .is_none_or(|id| id == session.id)
        })
    {
        return Err("This conversation cannot manage goals".into());
    }
    Ok(crate::runs::turn::digest(&(
        &session.agent_id,
        &session.id,
        session.created_at_ms,
        session.clear_generation,
        state
            .workspace
            .as_ref()
            .map(|workspace| &workspace.root_path),
        session.saved_binding_revision,
        None::<()>,
    )))
}

pub(crate) fn visible<'a>(state: &DaemonState, session: &'a SessionRecord) -> Vec<&'a ChatGoal> {
    if session.chat_goals.is_empty() {
        return Vec::new();
    }
    let Ok(current) = binding(state, session) else {
        return Vec::new();
    };
    session
        .chat_goals
        .iter()
        .filter(|goal| goal.binding == current)
        .collect()
}

pub(crate) fn current_for_session(
    state: &DaemonState,
    agent_id: &str,
    session_id: &str,
    goal_id: &str,
    revision: u64,
) -> bool {
    state
        .sessions
        .get(agent_id, session_id)
        .is_some_and(|session| {
            visible(state, session)
                .into_iter()
                .any(|goal| goal.id == goal_id && goal.revision == revision && goal.status.active())
        })
}

fn clean(text: &str, allow_empty: bool) -> Result<String, String> {
    let text = text.trim();
    if (!allow_empty && text.is_empty())
        || text.chars().count() > MAX_TEXT
        || text
            .chars()
            .any(|c| c.is_control() && c != '\n' && c != '\t')
    {
        return Err("Goal text must be plain text of at most 800 characters and the objective must be nonempty".into());
    }
    Ok(text.to_owned())
}

/// The scheduler saves this transition and its check in the same transaction.
pub(crate) fn settle_check(
    state: &mut DaemonState,
    agent_id: &str,
    session_id: &str,
    goal_id: &str,
    revision: u64,
    status: GoalStatus,
    next_step: &str,
    run_id: &str,
) -> Option<ChatGoal> {
    if !matches!(
        status,
        GoalStatus::Waiting | GoalStatus::Completed | GoalStatus::NeedsAttention
    ) || revision >= MAX_REVISION
        || !current_for_session(state, agent_id, session_id, goal_id, revision)
    {
        return None;
    }
    let next_step = clean(next_step, false).ok()?;
    let session = state.sessions.get(agent_id, session_id)?;
    let index = session
        .chat_goals
        .iter()
        .position(|goal| goal.id == goal_id)?;
    let previous = session.chat_goals[index].clone();
    let mut goal = previous.clone();
    goal.record_origin(state, session);
    goal.revision += 1;
    goal.status = status;
    goal.next_step = next_step;
    goal.updated_by_run_id = run_id.into();
    goal.updated_at_ms = anima_core::primitives::now_millis();
    state.sessions.get_mut(agent_id, session_id)?.chat_goals[index] = goal;
    Some(previous)
}

pub(crate) fn validate(session: &SessionRecord) -> Result<(), String> {
    let mut ids = std::collections::HashSet::new();
    let mut foregrounds = std::collections::HashSet::new();
    if session.chat_goals.len() > MAX_RECORDS
        || session.chat_goals.iter().any(|goal| {
            uuid::Uuid::parse_str(&goal.id).is_err()
                || !ids.insert(&goal.id)
                || !goal.tracking.valid()
                || goal.revision == 0
                || goal.revision > MAX_REVISION
                || goal.binding.len() != 64
                || !goal.binding.bytes().all(|b| b.is_ascii_hexdigit())
                || goal.updated_by_run_id.is_empty()
                || goal.updated_by_run_id.len() > 128
                || clean(&goal.objective, false).as_deref() != Ok(goal.objective.as_str())
                || clean(&goal.next_step, true).as_deref() != Ok(goal.next_step.as_str())
                || (goal.status == GoalStatus::Foreground && !foregrounds.insert(&goal.binding))
        })
    {
        return Err("Invalid chat goals in session".into());
    }
    Ok(())
}

/// Apply to a private candidate. The caller publishes the new records only on
/// successful validation and persists under the control-plane transaction.
pub(crate) fn apply(
    goals: &mut Vec<ChatGoal>,
    binding: &str,
    request: GoalRequest,
    actor: &str,
    start_id: &str,
    now: u64,
) -> Result<Value, String> {
    let has_foreground = |skip: &str| {
        goals.iter().any(|goal| {
            goal.binding == binding && goal.id != skip && goal.status == GoalStatus::Foreground
        })
    };
    let (id, expected_revision, objective, next_step, status) = match request {
        GoalRequest::List {} => {
            return Ok(
                json!({"goals":goals.iter().filter(|g| g.binding == binding).map(ChatGoal::view).collect::<Vec<_>>()}),
            )
        }
        GoalRequest::Start {
            objective,
            next_step,
            status,
        } => {
            if !status.active() {
                return Err("Start a goal as foreground or waiting".into());
            }
            let objective = clean(&objective, false)?;
            let next_step = clean(&next_step, true)?;
            if let Some(existing) = goals.iter().find(|goal| goal.id == start_id) {
                if existing.binding == binding
                    && existing.revision == 1
                    && existing.status == status
                    && existing.objective == objective
                    && existing.next_step == next_step
                {
                    return Ok(existing.view());
                }
                return Err(
                    "Goal start already recorded. List current goals before changing it".into(),
                );
            }
            if status == GoalStatus::Foreground && has_foreground("") {
                return Err(
                    "The chat already has a foreground goal. Update it or move it to waiting first"
                        .into(),
                );
            }
            goals.retain(|goal| goal.binding == binding);
            if goals.iter().filter(|goal| goal.status.active()).count() >= MAX_ACTIVE {
                return Err(
                    "The chat has 12 open goals. Complete or cancel one before starting another"
                        .into(),
                );
            }
            if goals.len() == MAX_RECORDS {
                let (oldest, _) = goals
                    .iter()
                    .enumerate()
                    .filter(|(_, goal)| goal.status.closed())
                    .min_by_key(|(_, goal)| goal.updated_at_ms)
                    .ok_or(
                        "Review and close a goal that needs attention to free space in this chat",
                    )?;
                goals.remove(oldest);
            }
            let goal = ChatGoal {
                tracking: tracking::Tracking::start(actor, &objective),
                id: start_id.into(),
                revision: 1,
                status,
                objective,
                next_step,
                updated_by_run_id: actor.into(),
                updated_at_ms: now,
                binding: binding.into(),
            };
            let result = goal.view();
            goals.push(goal);
            return Ok(result);
        }
        GoalRequest::Update {
            id,
            expected_revision,
            objective,
            next_step,
            status,
        } => {
            if status.is_some_and(|s| !s.active()) {
                return Err("Use complete or cancel to close a goal".into());
            }
            (id, expected_revision, objective, next_step, status)
        }
        GoalRequest::Complete {
            id,
            expected_revision,
        } => (
            id,
            expected_revision,
            None,
            None,
            Some(GoalStatus::Completed),
        ),
        GoalRequest::Cancel {
            id,
            expected_revision,
        } => (
            id,
            expected_revision,
            None,
            None,
            Some(GoalStatus::Cancelled),
        ),
    };
    if status == Some(GoalStatus::Foreground) && has_foreground(&id) {
        return Err("Move the current foreground goal to waiting first".into());
    }
    if status.is_some_and(GoalStatus::active)
        && goals
            .iter()
            .filter(|g| g.binding == binding && g.id != id && g.status.active())
            .count()
            >= MAX_ACTIVE
    {
        return Err(
            "The chat has 12 open goals. Complete or cancel one before resuming another".into(),
        );
    }
    let goal = goals
        .iter_mut()
        .find(|g| g.id == id && g.binding == binding)
        .ok_or("Goal not found in this conversation")?;
    if goal.revision != expected_revision || goal.status.closed() || goal.revision >= MAX_REVISION {
        return Err("Goal changed or closed. List current goals before updating".into());
    }
    let objective = objective.map(|value| clean(&value, false)).transpose()?;
    let next_step = next_step.map(|value| clean(&value, true)).transpose()?;
    if goal.updated_by_run_id == actor
        && objective
            .as_ref()
            .is_none_or(|value| value == &goal.objective)
        && next_step
            .as_ref()
            .is_none_or(|value| value == &goal.next_step)
        && status.is_none_or(|value| value == goal.status)
    {
        return Ok(goal.view());
    }
    if let Some(value) = objective {
        goal.objective = value;
    }
    if let Some(value) = next_step {
        goal.next_step = value;
    }
    if let Some(value) = status {
        goal.status = value;
    }
    goal.revision += 1;
    goal.updated_by_run_id = actor.to_owned();
    goal.updated_at_ms = now;
    Ok(goal.view())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn goals_saved_in_a_chat_that_left_a_project_stay_visible() {
        let mut state = DaemonState::new();
        let agent = state
            .create_agent(crate::agent_runs::test_support::companion_config("Owner"))
            .unwrap()
            .state
            .id;
        let mut session: SessionRecord = serde_json::from_value(json!({
            "id": "chat:old", "agentId": agent, "kind": "chat", "origin": "web",
            "title": "Old chat", "titleSource": "owner", "createdAtMs": 1,
            "lastActivityAtMs": 1, "projectBindingRevision": 4,
        }))
        .unwrap();
        let saved = crate::runs::turn::digest(&(
            &agent, "chat:old", 1u64, 0u64, None::<()>, 4u64, None::<()>,
        ));
        apply(
            &mut session.chat_goals,
            &saved,
            GoalRequest::Start {
                objective: "Watch the quote".into(),
                next_step: String::new(),
                status: GoalStatus::Waiting,
            },
            "owner",
            "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            1,
        )
        .unwrap();
        assert_eq!(visible(&state, &session).len(), 1);
    }
}
