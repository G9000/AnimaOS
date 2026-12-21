//! Owner-only view over the committed records. Never sent back as tool context.
mod runs;
mod work;

use super::tracking::WorkLink;
use super::{ChatGoal, GoalStatus};
use crate::runs::{RunRecord, RunSource};
use crate::sessions::SessionRecord;
use crate::state::DaemonState;
use serde::Serialize;
use serde_json::{json, Value};

const MAX_TIMELINE: usize = 128;

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
enum Actor {
    Agent,
    Owner,
    System,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Event {
    id: String,
    kind: &'static str,
    label: String,
    status: String,
    at_ms: u64,
    actor: Actor,
    checked: bool,
    needs_decision: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    run_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    job_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    workflow_id: Option<String>,
    #[serde(skip)]
    current: bool,
}

impl Event {
    fn new(
        id: impl Into<String>,
        kind: &'static str,
        label: impl Into<String>,
        status: impl Into<String>,
        at_ms: u64,
        actor: Actor,
    ) -> Self {
        Self {
            id: id.into(),
            kind,
            label: label.into(),
            status: status.into(),
            at_ms,
            actor,
            checked: false,
            needs_decision: false,
            result: None,
            run_id: None,
            job_id: None,
            workflow_id: None,
            current: false,
        }
    }

    fn priority(&self) -> (bool, bool, bool, bool, bool, u64, &str) {
        (
            self.needs_decision,
            self.current,
            matches!(self.kind, "question" | "approval"),
            self.kind == "step",
            self.checked,
            self.at_ms,
            self.id.as_str(),
        )
    }
}

#[derive(Default)]
struct Activity {
    timeline: Vec<Event>,
    remaining: Vec<String>,
}

fn excerpt(text: &str) -> String {
    let mut chars = text.chars();
    let mut excerpt: String = chars.by_ref().take(240).collect();
    if chars.next().is_some() {
        excerpt.push('…');
    }
    excerpt
}

/// Build one attempt index for this owner's read, even when showing many goals.
pub(crate) struct History<'a> {
    state: &'a DaemonState,
    agent: &'a str,
    runs: Vec<&'a RunRecord>,
    attempts: std::collections::HashMap<&'a str, Option<&'a RunRecord>>,
}

impl<'a> History<'a> {
    pub(crate) fn new(state: &'a DaemonState, agent: &'a str) -> Self {
        let runs = state.runs.for_agent(agent);
        let mut attempts = std::collections::HashMap::new();
        for run in runs.iter().copied().filter(|r| r.source == RunSource::Job) {
            if let Some(key) = run.source_ref.as_deref() {
                attempts
                    .entry(key)
                    .and_modify(|r| *r = None)
                    .or_insert(Some(run));
            }
        }
        Self {
            state,
            agent,
            runs,
            attempts,
        }
    }

    // Absence is possible after history retention. Conflicting evidence is different.
    fn attempt(&self, job_id: &str, attempt: u32) -> Result<Option<&'a RunRecord>, ()> {
        let key = format!("{job_id}:{attempt}");
        match self.attempts.get(key.as_str()) {
            None => Ok(None),
            Some(Some(run))
                if run.session_id.strip_prefix("job:") == Some(job_id)
                    && run.parent_run_id.is_none() =>
            {
                Ok(Some(*run))
            }
            _ => Err(()),
        }
    }

    pub(crate) fn view(&self, session: &SessionRecord, goal: &ChatGoal) -> Value {
        let state = self.state;
        debug_assert_eq!(session.agent_id, self.agent);
        let mut activity = Activity::default();
        for link in &goal.tracking.links {
            work::project(self, link, &mut activity);
        }
        runs::project(self, session, goal, &mut activity);
        let Activity {
            mut timeline,
            mut remaining,
        } = activity;
        let total = timeline.len();
        if total > MAX_TIMELINE {
            timeline.sort_by(|a, b| b.priority().cmp(&a.priority()));
            timeline.truncate(MAX_TIMELINE);
        }
        timeline.sort_by(|a, b| a.at_ms.cmp(&b.at_ms).then_with(|| a.id.cmp(&b.id)));
        let current = timeline
            .iter()
            .filter(|e| e.current || e.needs_decision)
            .max_by(|a, b| a.priority().cmp(&b.priority()));
        let planned = (!goal.status.closed() && !goal.next_step.is_empty())
            .then_some(goal.next_step.as_str());
        let current_step = current.map(|e| e.label.as_str()).or(planned);
        let actor = current
            .map(|e| {
                if e.needs_decision {
                    Actor::Owner
                } else {
                    e.actor
                }
            })
            .or(match goal.status {
                GoalStatus::Foreground => Some(Actor::Agent),
                GoalStatus::NeedsAttention => Some(Actor::Owner),
                _ => None,
            });
        for event in timeline.iter().filter(|e| e.current && !e.needs_decision) {
            if current_step != Some(event.label.as_str()) && !remaining.contains(&event.label) {
                remaining.push(event.label.clone());
            }
        }
        if let Some(plan) = planned.filter(|p| Some(*p) != current_step) {
            if !remaining.iter().any(|s| s == plan) {
                remaining.push(plan.to_owned());
            }
        }
        let mut owner = goal.view();
        owner["progress"] = json!({
            "originalRequest":goal.original(state, session),
            "currentStep":current_step,
            "actor":actor,
            "remaining":remaining,
            "links":goal.tracking.links,
            "omitted":total - timeline.len(),
            "timeline":timeline,
        });
        owner
    }
}
