//! A chat goal owns the association. Jobs retain their own attempt budgets.
//! Recording a link never advances work or invalidates a scheduled check.
use super::{binding, ChatGoal};
use crate::runs::{RunLink, RunRecord, RunSource};
use crate::sessions::SessionRecord;
use crate::state::DaemonState;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

const MAX_LINKS: usize = 50;
const MAX_TURNS: usize = 64;

#[derive(Clone, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum WorkLink {
    Job { id: String },
    Workflow { id: String },
}

impl WorkLink {
    fn id(&self) -> &str {
        match self {
            Self::Job { id } | Self::Workflow { id } => id,
        }
    }

    pub(super) fn revision(&self, state: &DaemonState, agent: &str) -> Option<u64> {
        match self {
            Self::Job { id } => state
                .jobs
                .get(id)
                .filter(|job| job.agent_id == agent && job.id == *id && job.workflow.is_none())
                .map(|job| job.revision),
            Self::Workflow { id } => state
                .workflows
                .get(id)
                .filter(|flow| flow.agent_id == agent && flow.id == *id)
                .map(|flow| flow.revision),
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Tracking {
    original_request: Option<String>,
    turns: Vec<String>,
    pub(super) links: Vec<WorkLink>,
}

impl Tracking {
    pub(super) fn valid(&self) -> bool {
        self.original_request
            .as_ref()
            .is_none_or(|s| s.len() <= crate::runs::MAX_RUN_INPUT_TEXT_BYTES)
            && self.turns.len() <= MAX_TURNS
            && self.links.len() <= MAX_LINKS
            && self
                .turns
                .iter()
                .all(|id| !id.is_empty() && id.len() <= 128)
            && self.turns.iter().collect::<HashSet<_>>().len() == self.turns.len()
            && self
                .links
                .iter()
                .all(|link| !link.id().is_empty() && link.id().len() <= 128)
            && self.links.iter().collect::<HashSet<_>>().len() == self.links.len()
    }

    pub(super) fn start(actor: &str, objective: &str) -> Self {
        Self {
            original_request: (actor == "owner").then(|| objective.to_owned()),
            turns: Vec::new(),
            links: Vec::new(),
        }
    }

    fn add_turn(&mut self, id: &str) {
        if !self.turns.iter().any(|run| run == id) {
            if self.turns.len() == MAX_TURNS {
                // Preserve the original turn and the latest continuations.
                self.turns.remove(1);
            }
            self.turns.push(id.into());
        }
    }
}

fn owner_turn(run: &RunRecord, session: &SessionRecord) -> bool {
    run.agent_id == session.agent_id
        && run.session_id == session.id
        && matches!(run.source, RunSource::Web | RunSource::Api)
        && run.source_ref.is_none()
        && run.parent_run_id.is_none()
        && run.recovery_of.is_none()
        && run.system_followup != Some(true)
}

impl ChatGoal {
    pub(crate) fn matches_binding(&self, binding: &str) -> bool {
        self.binding == binding
    }

    // Old snapshots recorded only the last writer. Never treat a later correction
    // as the original request or guess which other messages led to it.
    pub(super) fn original<'a>(
        &'a self,
        state: &'a DaemonState,
        session: &SessionRecord,
    ) -> Option<&'a str> {
        self.tracking.original_request.as_deref().or_else(|| {
            if self.revision != 1 {
                return None;
            }
            if self.updated_by_run_id == "owner" {
                return Some(self.objective.as_str());
            }
            let run = state.runs.get(&self.updated_by_run_id)?;
            owner_turn(run, session).then(|| run.effective_input().text.as_str())
        })
    }

    pub(super) fn roots(&self) -> impl Iterator<Item = &str> {
        self.tracking
            .turns
            .iter()
            .map(String::as_str)
            .chain((self.updated_by_run_id != "owner").then_some(self.updated_by_run_id.as_str()))
    }

    pub(crate) fn record_origin(&mut self, state: &DaemonState, session: &SessionRecord) {
        if self.tracking.original_request.is_none() {
            self.tracking.original_request = self.original(state, session).map(str::to_owned);
        }
        if let Some(run) = state
            .runs
            .get(&self.updated_by_run_id)
            .filter(|run| owner_turn(run, session))
        {
            self.tracking.add_turn(&run.id);
        }
    }

    pub(super) fn includes(&self, run: &RunRecord, session: &SessionRecord) -> bool {
        if run.agent_id != session.agent_id || run.session_id != session.id {
            return false;
        }
        if owner_turn(run, session) {
            return self.roots().any(|root| root == run.id);
        }
        run.recovery_of.is_some()
            && run.turn.as_ref().is_some_and(|turn| {
                turn.binding.agent_id == session.agent_id
                    && turn.binding.session_id == session.id
                    && turn.binding.attempt_run_id == run.id
                    && self.roots().any(|id| id == turn.binding.root_run_id)
            })
    }

    pub(crate) fn has_work(&self) -> bool {
        !self.tracking.links.is_empty()
    }

    fn attach(&mut self, link: WorkLink) -> Result<(), &'static str> {
        if self.tracking.links.contains(&link) {
            return Ok(());
        }
        if self.tracking.links.len() >= MAX_LINKS {
            return Err("This goal has reached its linked work limit");
        }
        self.tracking.links.push(link);
        Ok(())
    }
}

pub(crate) struct LinkRequest {
    pub(crate) goal_id: String,
    pub(crate) goal_revision: u64,
    pub(crate) work: WorkLink,
    pub(crate) work_revision: u64,
}

pub(crate) fn link_existing(
    state: &DaemonState,
    session: &SessionRecord,
    goals: &mut [ChatGoal],
    request: LinkRequest,
) -> Result<serde_json::Value, String> {
    let current = binding(state, session)?;
    let goal = goals
        .iter_mut()
        .find(|goal| goal.id == request.goal_id && goal.binding == current)
        .ok_or("Goal unavailable in this conversation")?;
    if goal.status.closed() || goal.revision != request.goal_revision {
        return Err("Goal changed or closed. Refresh before linking work".into());
    }
    if request.work.revision(state, &session.agent_id) != Some(request.work_revision) {
        return Err("Work changed or is unavailable for this companion".into());
    }
    if !goal.tracking.links.contains(&request.work) {
        if state
            .sessions
            .records()
            .filter(|s| s.agent_id == session.agent_id)
            .flat_map(|s| &s.chat_goals)
            .any(|other| other.tracking.links.contains(&request.work))
        {
            return Err("This work is already linked to another goal".into());
        }
        goal.attach(request.work)?;
    }
    Ok(goal.view())
}

pub(crate) fn link_new_workflow(
    state: &mut DaemonState,
    caller: &RunLink,
    workflow_id: &str,
) -> Result<(), String> {
    let Some(session) = state.sessions.get(&caller.agent_id, &caller.session_id) else {
        return Ok(());
    };
    if !state.runs.get(&caller.run_id).is_some_and(|run| {
        owner_turn(run, session)
            && run.stop.is_none()
            && run.status == crate::runs::RunStatus::Running
    }) {
        return Ok(());
    }
    let Ok(current) = binding(state, session) else {
        return Ok(());
    };
    let mut matches = session
        .chat_goals
        .iter()
        .enumerate()
        .filter(|(_, goal)| goal.binding == current && goal.updated_by_run_id == caller.run_id);
    let Some((index, goal)) = matches.next() else {
        return Ok(());
    };
    if matches.next().is_some() || goal.status.closed() {
        return Ok(());
    }
    let session = state
        .sessions
        .get_mut(&caller.agent_id, &caller.session_id)
        .ok_or("Goal conversation changed")?;
    session.chat_goals[index].attach(WorkLink::Workflow {
        id: workflow_id.into(),
    })?;
    Ok(())
}

/// Goal context uses a bounded working set separate from the delegation
/// evidence budget. Older mirrored runs still follow normal history retention.
pub(crate) fn retention_pins(
    snapshot: &crate::control_plane_store::ControlPlaneSnapshot,
) -> HashSet<String> {
    retention_pins_for(
        crate::runs::origin_pins(snapshot),
        &snapshot.sessions,
        &snapshot.jobs,
        &snapshot.runs,
    )
}

pub(crate) fn retention_pins_for<'a>(
    mut pins: HashSet<String>,
    sessions: impl IntoIterator<Item = &'a SessionRecord>,
    jobs: impl IntoIterator<Item = &'a crate::jobs::AgentJobRecord>,
    runs: impl IntoIterator<Item = &'a RunRecord>,
) -> HashSet<String> {
    let mut goals = std::collections::HashMap::new();
    let mut linked_jobs = std::collections::HashMap::new();
    let mut linked_workflows = std::collections::HashMap::new();
    for session in sessions {
        if session.archived || session.pending_clear_run_id.is_some() {
            continue;
        }
        for goal in &session.chat_goals {
            for id in goal.roots() {
                goals.insert(
                    (session.agent_id.as_str(), session.id.as_str(), id),
                    !goal.status.closed(),
                );
            }
            for link in &goal.tracking.links {
                let key = (session.agent_id.as_str(), link.id());
                match link {
                    WorkLink::Job { .. } => linked_jobs.insert(key, !goal.status.closed()),
                    WorkLink::Workflow { .. } => {
                        linked_workflows.insert(key, !goal.status.closed())
                    }
                };
            }
        }
    }
    if goals.is_empty() && linked_jobs.is_empty() && linked_workflows.is_empty() {
        return pins;
    }
    for job in jobs {
        if let Some(open) = job.workflow.as_ref().and_then(|binding| {
            linked_workflows.get(&(job.agent_id.as_str(), binding.workflow_id.as_str()))
        }) {
            linked_jobs.insert((&job.agent_id, &job.id), *open);
        }
    }
    let mut retained = std::collections::HashMap::<_, Vec<_>>::new();
    for run in runs {
        if !run.mirrored || !run.status.is_terminal() || pins.contains(&run.id) {
            continue;
        }
        let agent = run.agent_id.as_str();
        let open = match run.source {
            RunSource::Web | RunSource::Api => {
                let root = run
                    .turn
                    .as_ref()
                    .map_or(run.id.as_str(), |t| &t.binding.root_run_id);
                goals.get(&(agent, run.session_id.as_str(), root)).copied()
            }
            RunSource::Job => run
                .session_id
                .strip_prefix("job:")
                .and_then(|id| linked_jobs.get(&(agent, id)))
                .copied(),
            _ => None,
        };
        if let Some(open) = open {
            retained
                .entry(agent)
                .or_default()
                .push((open, run.created_at_ms, &run.id));
        }
    }
    for records in retained.values_mut() {
        records.sort_unstable();
        pins.extend(
            records
                .iter()
                .rev()
                .take(128)
                .map(|(_, _, id)| (*id).clone()),
        );
    }
    pins
}
