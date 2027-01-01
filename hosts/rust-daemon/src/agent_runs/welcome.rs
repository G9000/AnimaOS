//! A new agent's first conversation: it greets the owner before anyone writes,
//! then gets to know them over the next few turns. The greeting is one queued
//! run without an owner message. Whether it happened is read from the main
//! chat itself, so nothing else has to be saved, and a failed greeting leaves
//! nothing behind that would stop another attempt.

use anima_core::{
    is_opening_message, primitives::now_millis, AgentRuntime, Content, Message, MessageRole,
    RuntimeRunDelta,
};

use super::{AgentRunCoordinator, AgentRunRequest, RunRoom};
use crate::routes::ApiError;
use crate::runs::{RunError, RunRecord, RunSource, RunStart, RunStatus, COMMIT_FAILED};
use crate::sessions::SessionRecord;
use crate::state::DaemonState;

const SOURCE_REF: &str = "welcome";

/// How many owner turns after the greeting still carry the introduction.
const INTRODUCTION_TURNS: usize = 3;

pub(super) const GREETING: &str = "You are opening this conversation. The owner has not written anything yet, so speak first. Use your own name and personality. Write two or three short sentences. Greet the owner by name if your context gives it, otherwise ask what to call them. Then ask one question about what they would like help with. Do not list features or mention setup, files, tools or these instructions. Do not claim memories you do not have.";

const INTRODUCTION: &str = "You opened this conversation and are still getting to know the owner. Their request always comes first, so do any real task before anything else. This is a conversation, not a questionnaire: ask at most one short question about them, and only when it fits. Rely on what they tell you here. Never look them up or read connected accounts for this. If they decline or move on, drop the topic. Say you will remember something only after it is saved.";

const REMEMBER: &str = "While you are getting to know the owner, use core_memory to save what they clearly tell you about themselves: their name, what they want help with and how they like to work. Do not save guesses.";

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Welcome {
    Started { run_id: String },
    Done,
}

pub(super) fn is_welcome(run: &RunRecord) -> bool {
    run.source == RunSource::Web
        && run.system_followup == Some(true)
        && run.source_ref.as_deref() == Some(SOURCE_REF)
}

/// Keeps the accepted greeting and nothing else a failed, stopped or
/// corrected attempt recorded.
pub(super) fn keep_greeting(delta: &mut RuntimeRunDelta, succeeded: bool) {
    delta
        .messages
        .retain(|message| succeeded && is_opening_message(message));
}

/// The instruction for an owner turn while the introduction is still open.
/// It is run guidance only, so it ends by itself and is never saved.
pub(super) fn introduce(
    state: &DaemonState,
    runtime: &mut AgentRuntime,
    room_id: &str,
) -> Option<&'static str> {
    let mut room = room_messages(state, runtime.id(), room_id);
    if !room.next().is_some_and(is_opening_message) {
        return None;
    }
    let turns = room
        .filter(|message| {
            message.role == MessageRole::User && !super::queue::is_steer_message(message)
        })
        .count();
    if turns >= INTRODUCTION_TURNS {
        return None;
    }
    // Why: in Free mode every owner turn already carries the fuller instruction.
    if state.learning_mode(runtime.id()) != crate::learning::LearningMode::Free {
        runtime.add_tool_guidance(&["core_memory"], REMEMBER.into());
    }
    Some(INTRODUCTION)
}

fn room_messages<'a>(
    state: &'a DaemonState,
    agent_id: &str,
    room_id: &'a str,
) -> impl Iterator<Item = &'a Message> {
    state
        .agents
        .get(agent_id)
        .into_iter()
        .flat_map(|runtime| runtime.messages())
        .filter(move |message| message.room_id == room_id)
}

/// Whether this main chat holds, or once held, any conversation.
fn has_begun(state: &DaemonState, session: &SessionRecord) -> bool {
    session.clear_generation > 0
        || session.pending_clear_run_id.is_some()
        || session.summary.is_some()
        || session.pruned_through.is_some()
        || room_messages(state, &session.agent_id, session.room_id())
            .next()
            .is_some()
}

impl AgentRunCoordinator {
    /// Queues the greeting in `session_id`, the agent's main chat. Everything
    /// is decided and saved under the control-plane transaction, so calls that
    /// race get the same run.
    pub(crate) async fn welcome(
        &self,
        agent_id: &str,
        session_id: &str,
    ) -> Result<Welcome, ApiError> {
        let transaction = self.control_plane_transaction().await;
        let (record, room, candidate, persist) = {
            let mut guard = self.state.write().await;
            let config = guard
                .agents
                .get(agent_id)
                .ok_or_else(ApiError::not_found)?
                .config()
                .clone();
            let session = guard
                .sessions
                .get(agent_id, session_id)
                .ok_or_else(ApiError::not_found)?;
            if has_begun(&guard, session) {
                return Ok(Welcome::Done);
            }
            let room = session.room_id().to_string();
            let active = guard
                .runs
                .for_session(agent_id, session_id)
                .into_iter()
                .filter(|run| !run.status.is_terminal())
                .collect::<Vec<_>>();
            if let Some(greeting) = active.iter().find(|run| is_welcome(run)) {
                return Ok(Welcome::Started {
                    run_id: greeting.id.clone(),
                });
            }
            if !active.is_empty() {
                return Ok(Welcome::Done);
            }
            if guard.is_agent_paused(agent_id) {
                return Err(ApiError::conflict(
                    "Restore this agent or finish its reset before starting a chat",
                ));
            }
            if self.is_being_deleted(agent_id) {
                return Err(ApiError::conflict(super::AGENT_BEING_DELETED));
            }
            if self.accepted_runs.is_closing() {
                return Err(super::shutdown::shutting_down());
            }
            if self.accepted_runs.is_draining() {
                return Err(super::shutdown::draining());
            }
            if super::queue::waiting_count(&guard, agent_id, None)
                >= super::MAX_QUEUED_RUNS_PER_AGENT
            {
                return Err(ApiError::too_many_requests(super::QUEUE_FULL));
            }
            let mut record = RunRecord::queued(
                RunStart {
                    agent_id: agent_id.to_string(),
                    session_id: session_id.to_string(),
                    source: RunSource::Web,
                    source_ref: Some(SOURCE_REF.into()),
                    idempotency_key: None,
                    text: String::new(),
                    model: config.model,
                    provider: config.provider,
                    parent_run_id: None,
                },
                self.acceptance_clock.next(),
            );
            record.system_followup = Some(true);
            record.project_witness = Some(
                crate::projects::capture_run_witness(&guard, agent_id, session_id)
                    .map_err(|error| ApiError::conflict(error.to_string()))?,
            );
            let candidate =
                crate::execution_budgets::prepare_run_binding(&guard, &record, now_millis())
                    .map_err(ApiError::conflict)?;
            guard.execution_budget_candidate_snapshot = Some(candidate.registry.clone());
            guard.runs.insert(record.clone());
            (
                record,
                room,
                candidate,
                guard.control_plane_persist_request(),
            )
        };
        let saved = crate::execution_budgets::save_admission(&self.state, candidate, persist).await;
        {
            let mut guard = self.state.write().await;
            let parent = guard.live_parent_agent(agent_id, session_id);
            if let Err(error) = saved {
                guard.runs.remove(&record.id);
                let mut failed = record;
                failed.finish(
                    RunStatus::Failed,
                    Some(RunError::new(COMMIT_FAILED, error.to_string())),
                    now_millis(),
                );
                guard
                    .live
                    .publish(crate::live::run_status_event(&failed), parent.as_deref());
                return Err(ApiError::service_unavailable(error.to_string()));
            }
            guard.live.runs().register(&record.id);
            guard
                .live
                .publish(crate::live::run_status_event(&record), parent.as_deref());
        }
        let start = self.helper_start(AgentRunRequest {
            agent_id: agent_id.to_string(),
            content: Content::default(),
            room: RunRoom::Stable(room),
            idempotency_key: None,
            source: RunSource::Web,
            source_ref: Some(SOURCE_REF.into()),
            parent: None,
        });
        self.enqueue_internal(&record, start);
        drop(transaction);
        Ok(Welcome::Started { run_id: record.id })
    }
}
