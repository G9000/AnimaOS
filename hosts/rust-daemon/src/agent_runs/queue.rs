//! Accepted runs (spec §4.2–§4.3): acceptance under the control-plane
//! transaction with one save, then per-session execution in acceptance
//! order. The order is fixed where the run is accepted, not where a task
//! happens to be scheduled (M1 F15). Steers (spec §4.7) join the session's
//! running run instead, saved with it, and whatever it leaves behind is
//! handed on when its execution ends.

use std::collections::hash_map::Entry;
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};

use anima_core::primitives::now_millis;
use anima_core::{
    Content, DataValue, Message, MessageRole, RUN_ID_METADATA_KEY, STEER_METADATA_KEY,
};
use futures::future::{select, BoxFuture, Either};
use tokio::sync::OwnedMutexGuard;
use tracing::{error, warn};

use super::{
    is_helper_config, AgentRunCoordinator, AgentRunRequest, RunRoom, SessionLease,
    HELPER_MUST_RUN_THROUGH_COMPANION, MAX_QUEUED_RUNS_PER_AGENT,
};
use crate::live::{run_status_event, LiveEventBody};
use crate::routes::ApiError;
use crate::runs::{
    RunError, RunRecord, RunSource, RunStart, RunStatus, RunSteer, COMMIT_FAILED,
    IDEMPOTENCY_WINDOW_MS, QUEUE_FULL_BEFORE_START, QUEUE_FULL_BEFORE_START_MESSAGE, RUN_FAILED,
    RUN_STOPPED, STOPPED_BEFORE_START, STOPPED_BEFORE_START_MESSAGE, STOPPED_BY_OWNER,
};
use crate::sessions::{derived_title, SessionKind, TitleSource, DEFAULT_CHAT_TITLE};
use crate::state::{ControlPlanePersistRequest, DaemonState};

pub(crate) const SESSION_CANNOT_SEND: &str = "This session cannot receive messages";
pub(crate) const SESSION_CANNOT_STEER: &str = "This session cannot be steered";
pub(crate) const IDEMPOTENCY_KEY_REUSED: &str =
    "Idempotency-Key was already used for a different message";
pub(crate) const QUEUE_FULL: &str =
    "This companion already has 8 queued messages; wait for one to start";
pub(crate) const RUN_NOT_QUEUED: &str = "This run is no longer waiting to start";
pub(crate) const RUN_STOPPED_BEFORE_START: &str = "This run was stopped before it started";
const RUN_ENDED_BEFORE_START: &str = "The run stopped unexpectedly before it started";

/// Metadata an owner message's content carries: its idempotency key, and
/// for a steer when it was accepted.
pub(crate) const CLIENT_REQUEST_ID_METADATA_KEY: &str = "clientRequestId";
pub(crate) const ACCEPTED_AT_METADATA_KEY: &str = "acceptedAtMs";

fn metadata_text<'a>(content: &'a Content, key: &str) -> Option<&'a str> {
    match content.metadata.as_ref()?.get(key)? {
        DataValue::String(value) => Some(value),
        _ => None,
    }
}

/// When a steer was accepted, from its metadata.
fn accepted_at_ms(content: &Content) -> Option<u64> {
    match content.metadata.as_ref()?.get(ACCEPTED_AT_METADATA_KEY)? {
        DataValue::Number(at) if at.is_finite() && *at >= 0.0 => Some(*at as u64),
        _ => None,
    }
}

/// A steer as its run's inbox carries it: the text with its key and when it
/// was accepted, which the runtime keeps on the message it records.
pub(super) fn steer_content(
    steer: &RunSteer,
    records: &[crate::attachments::AttachmentRecord],
) -> Content {
    let mut metadata = BTreeMap::from([
        (
            CLIENT_REQUEST_ID_METADATA_KEY.into(),
            DataValue::String(steer.idempotency_key.clone()),
        ),
        (
            ACCEPTED_AT_METADATA_KEY.into(),
            DataValue::Number(steer.accepted_at_ms as f64),
        ),
    ]);
    if let Some(skill) = &steer.skill {
        metadata.insert(
            crate::skills::SKILL_METADATA_KEY.into(),
            DataValue::String(skill.clone()),
        );
    }
    if let Some(context) = &steer.document_edit_context {
        if let Ok(text) = serde_json::to_string(context) {
            metadata.insert("documentEditContext".into(), DataValue::String(text));
        }
    }
    super::attachments::attachment_content(&steer.text, records, Some(metadata))
}

fn is_steer_message(message: &Message) -> bool {
    message.role == MessageRole::User
        && message
            .content
            .metadata
            .as_ref()
            .and_then(|metadata| metadata.get(STEER_METADATA_KEY))
            == Some(&DataValue::Bool(true))
}

/// The steers a run took into `messages`, its new transcript (spec §4.7).
pub(crate) fn steers_taken_in(messages: &[Message]) -> Vec<RunSteer> {
    messages
        .iter()
        .filter(|message| is_steer_message(message))
        .filter_map(|message| {
            let input = super::attachments::input_from_content(&message.content);
            Some(RunSteer {
                idempotency_key: metadata_text(&message.content, CLIENT_REQUEST_ID_METADATA_KEY)?
                    .to_string(),
                text: input.text,
                attachment_ids: input.attachment_ids,
                skill: input.skill,
                document_edit_context: input.document_edit_context,
                accepted_at_ms: accepted_at_ms(&message.content).unwrap_or(message.created_at_ms),
            })
        })
        .collect()
}

/// When messages and steers are accepted (spec §4.2, §4.7): the wall clock,
/// but always after the previous acceptance, so a clock stepping backwards
/// cannot reorder a session's messages (Task 7 review Minor 2). One per
/// coordinator, shared by its clones, and read under the control-plane
/// transaction.
#[derive(Clone, Default)]
pub(super) struct AcceptanceClock {
    last_ms: Arc<AtomicU64>,
    #[cfg(test)]
    wall: Arc<StdMutex<Option<TestWallClock>>>,
}

/// A test's stand-in for the wall clock.
#[cfg(test)]
type TestWallClock = Box<dyn FnMut() -> u64 + Send>;

impl AcceptanceClock {
    fn wall_ms(&self) -> u64 {
        #[cfg(test)]
        {
            let mut wall = self
                .wall
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(wall) = wall.as_mut() {
                return wall();
            }
        }
        now_millis()
    }

    /// The next acceptance time: later than every earlier one.
    pub(super) fn next(&self) -> u64 {
        let wall_ms = self.wall_ms();
        let mut next = wall_ms;
        let _ = self
            .last_ms
            .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |last_ms| {
                next = wall_ms.max(last_ms.saturating_add(1));
                Some(next)
            });
        next
    }
}

/// How a message joins its session (spec §4.2, §4.7).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SessionRunMode {
    Queue,
    Steer,
}

/// A message to accept into a session.
#[derive(Clone, Debug)]
pub(crate) struct AcceptRun {
    pub(crate) outcome: Option<anima_core::outcomes::OutcomeDefinition>,
    pub(crate) document_edit_context:
        Option<crate::document_edits::preview_context::PreviewEditContext>,
    pub(crate) agent_id: String,
    pub(crate) session_id: String,
    pub(crate) text: String,
    pub(crate) attachment_ids: Vec<String>,
    pub(crate) idempotency_key: String,
    pub(crate) mode: SessionRunMode,
    /// `Web`, or `Telegram` for a Telegram session's owner turn.
    pub(crate) source: RunSource,
    pub(crate) source_ref: Option<String>,
    /// The skill the message was sent with (spec §4.2, §8.3); recorded as
    /// the run's `input.skill`.
    pub(crate) skill: Option<String>,
}

/// What accepting a message did.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum AcceptedRun {
    /// A new queued run (202).
    Created(RunRecord),
    /// The key was used within 24 hours for this message: its run (200).
    Replayed(RunRecord),
    /// Joined the session's active run as a steer (202, spec §4.7): that run.
    Steered(RunRecord),
    /// The key was used within 24 hours for a steer that still waits in the
    /// running run it joined: that run, answered as a steer (200, final fix
    /// wave S2-C).
    ReplayedSteer(RunRecord),
}

/// What a run's execution left in its steering (spec §4.7).
pub(super) struct SteerLeftovers {
    pub(super) run_id: String,
    pub(super) agent_id: String,
    pub(super) session_id: String,
    pub(super) room_id: String,
    /// What the run's closed inbox gave back.
    pub(super) unread: Vec<Content>,
    /// Keys of the steers its transcript took in: they stay on its record
    /// until its result is saved with them.
    pub(super) taken: HashSet<String>,
    /// Whether its control was cancelled (`cancel.is_cancelled()`), read as
    /// its execution ended. `hand_on_steers` also treats a stop saved on its
    /// record as one, read under the transaction.
    pub(super) stopped: bool,
}

type StartFn = Box<
    dyn FnOnce(String, Option<super::RunTicket>) -> BoxFuture<'static, Result<(), QueuedStartError>>
        + Send,
>;

/// Starts an accepted run given its id and resolves once the run is over;
/// `Err` says why it did not run.
pub(crate) struct QueuedRunStart {
    pub(super) reserved_ticket: Option<super::RunTicket>,
    /// The room of a start whose admission (`acquire_accepted_ticket`) can
    /// take the room from its session queue (final fix wave S2-B): the queue
    /// then takes the room's lease before it picks the run, and hands it on.
    /// `None` for a start that takes its room itself, after locks of its own
    /// (a Telegram owner turn).
    room_id: Option<String>,
    start: StartFn,
}

impl QueuedRunStart {
    /// A start that takes its room itself.
    pub(crate) fn new(
        start: impl FnOnce(String) -> BoxFuture<'static, Result<(), QueuedStartError>> + Send + 'static,
    ) -> Self {
        Self {
            reserved_ticket: None,
            room_id: None,
            start: Box::new(move |id, _| start(id)),
        }
    }
}

/// Why an accepted run's start did not run it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum QueuedStartError {
    /// It cannot run: its session queue settles it as `failed` with this
    /// message (or `cancelled` when it was stopped).
    Failed(String),
    /// What runs it is shutting down: it stays queued, unsaved, so the next
    /// start interrupts it as never started (spec §4.8).
    ShuttingDown,
}

pub(super) struct QueuedStart {
    pub(super) run_id: String,
    /// The run's `createdAtMs`: when its message was accepted.
    pub(super) accepted_at_ms: u64,
    pub(super) start: QueuedRunStart,
}

/// The answer to a message whose key this agent used within the window
/// (spec §4.2): its run for the same session and text, else 409. It comes
/// before the session's capability checks, so a retried key keeps getting its
/// run after the session stopped taking messages (review Minor 6).
fn replayed(
    state: &DaemonState,
    agent_id: &str,
    session_id: &str,
    text: &str,
    idempotency_key: &str,
    attachment_ids: &[String],
    skill: Option<&str>,
    document_edit_context: Option<&crate::document_edits::preview_context::PreviewEditContext>,
    now_ms: u64,
) -> Option<Result<AcceptedRun, ApiError>> {
    let original = state.runs.find_by_idempotency_key(
        agent_id,
        idempotency_key,
        now_ms.saturating_sub(IDEMPOTENCY_WINDOW_MS),
    )?;
    Some(
        if original.session_id == session_id
            && original.input.text == text
            && original.input.attachment_ids == attachment_ids
            && original.input.skill.as_deref() == skill
            && original.input.document_edit_context.as_ref() == document_edit_context
        {
            Ok(AcceptedRun::Replayed(
                state.with_live_tools(original.clone()),
            ))
        } else {
            Err(ApiError::conflict(IDEMPOTENCY_KEY_REUSED))
        },
    )
}

/// A reused key of a steer within the window (spec §4.2): the run it joined,
/// found in the ledger, as a steer while it still waits there; a different
/// session or text is a conflict. The run's transcript
/// is read only for a steer it already took in, and only its session's room
/// (audit M28).
fn steer_replay(
    state: &DaemonState,
    request: &AcceptRun,
    now_ms: u64,
) -> Result<Option<AcceptedRun>, ApiError> {
    let Some((run, pending)) = state.runs.find_steer(
        &request.agent_id,
        &request.idempotency_key,
        now_ms.saturating_sub(IDEMPOTENCY_WINDOW_MS),
    ) else {
        return Ok(None);
    };
    let original = pending
        .map(RunSteer::input)
        .or_else(|| {
            run.steered_keys
                .iter()
                .find(|key| key.idempotency_key == request.idempotency_key)
                .and_then(|key| key.input.clone())
        })
        .or_else(|| {
            recorded_steer_content(state, run, &request.idempotency_key)
                .map(super::attachments::input_from_content)
        });
    let same = run.session_id == request.session_id
        && original.is_some_and(|input| {
            input.text == request.text
                && input.attachment_ids == request.attachment_ids
                && input.skill == request.skill
                && input.document_edit_context == request.document_edit_context
        });
    if !same {
        return Err(ApiError::conflict(IDEMPOTENCY_KEY_REUSED));
    }
    // Still waiting in the run it joined: answered as the steer it is.
    let waiting = pending.is_some() && run.status.is_in_flight();
    let run = state.with_live_tools(run.clone());
    Ok(Some(if waiting {
        AcceptedRun::ReplayedSteer(run)
    } else {
        AcceptedRun::Replayed(run)
    }))
}

/// The text of the steer `run` took in with `key`, from its session's room.
fn recorded_steer_content<'a>(
    state: &'a DaemonState,
    run: &RunRecord,
    key: &str,
) -> Option<&'a Content> {
    let room_id = state
        .sessions
        .get(&run.agent_id, &run.session_id)?
        .room_id();
    state
        .agents
        .get(&run.agent_id)?
        .messages()
        .iter()
        .rev()
        .filter(|message| message.room_id == room_id)
        .find(|message| {
            is_steer_message(message)
                && metadata_text(&message.content, CLIENT_REQUEST_ID_METADATA_KEY) == Some(key)
                && metadata_text(&message.content, RUN_ID_METADATA_KEY) == Some(run.id.as_str())
        })
        .map(|message| &message.content)
}

/// The session's running run a steer can join (spec §4.7): one whose stop
/// is not saved and whose inbox is still open, so its end hands the steer on.
fn joinable_run(state: &DaemonState, agent_id: &str, session_id: &str) -> Option<String> {
    state
        .runs
        .active_records()
        .into_iter()
        .filter(|record| {
            record.agent_id == agent_id
                && record.session_id == session_id
                && record.status.is_in_flight()
                && record.stop.is_none()
        })
        .find(|record| {
            state
                .live
                .runs()
                .control(&record.id)
                .is_some_and(|control| {
                    !control.cancel.is_cancelled() && !control.steering.is_closed()
                })
        })
        .map(|record| record.id.clone())
}

/// Messages of `agent_id` waiting for their turn, for the queue cap (spec
/// §4.2): its queued runs plus the steers its runs hold that the model has
/// not read, skipping `except_run`'s record. A run whose inbox is open has
/// read every steer it no longer holds there; the inbox is read before it is
/// asked whether it closed, so a run closing meanwhile counts every steer its
/// transcript is not known to have taken (never too few). Called under the
/// control-plane transaction, which a joining steer holds from its save
/// until it is in the inbox.
pub(crate) fn waiting_count(
    state: &DaemonState,
    agent_id: &str,
    except_run: Option<&str>,
) -> usize {
    state.runs.waiting_count(agent_id, except_run, |record| {
        if record.pending_steers.is_empty() {
            return 0;
        }
        let held = state.live.runs().control(&record.id).and_then(|control| {
            let held = control.steering.pending();
            (!control.steering.is_closed()).then_some(held)
        });
        let keys = held.as_ref().map(|held| {
            held.iter()
                .filter_map(|content| metadata_text(content, CLIENT_REQUEST_ID_METADATA_KEY))
                .collect::<HashSet<_>>()
        });
        record.unread_steer_count(keys.as_ref())
    })
}

/// The steers `run_id` leaves behind, oldest first, taken off its record:
/// what its closed inbox gave back, and each saved steer its transcript did
/// not take in (one saved while the run was finishing found the inbox
/// closed, so only the record holds it).
fn take_leftover_steers(
    state: &mut DaemonState,
    run_id: &str,
    unread: Vec<Content>,
    taken: &HashSet<String>,
) -> Vec<Content> {
    let mut leftovers = unread;
    if let Some(record) = state.runs.get_mut(run_id) {
        let (kept, left): (Vec<_>, Vec<_>) = std::mem::take(&mut record.pending_steers)
            .into_iter()
            .partition(|steer| taken.contains(&steer.idempotency_key));
        record.pending_steers = kept;
        // The ones kept are in its transcript, which its commit settles.
        let read = record
            .pending_steers
            .iter()
            .map(|steer| steer.idempotency_key.clone())
            .collect::<Vec<_>>();
        record.note_steers_read(&read);
        for steer in left {
            let unread = leftovers.iter().any(|content| {
                metadata_text(content, CLIENT_REQUEST_ID_METADATA_KEY)
                    == Some(steer.idempotency_key.as_str())
            });
            if !unread {
                leftovers.push(steer_content(&steer, &[]));
            }
        }
    }
    leftovers.sort_by_key(|content| accepted_at_ms(content).unwrap_or(u64::MAX));
    leftovers
}

/// Accepted runs of each session waiting for their turn, in acceptance
/// order. A session has an entry exactly while a drainer task works
/// through it.
pub(super) type SessionQueueMap = Arc<StdMutex<HashMap<(String, String), VecDeque<QueuedStart>>>>;

impl AgentRunCoordinator {
    /// Accepts a message into its session (spec §4.2): validates it, answers
    /// a reused key with its original run, and otherwise saves a `queued` run
    /// and appends it to the session's queue, all under the control-plane
    /// transaction, so acceptance order is execution order.
    pub(crate) async fn accept_run(
        &self,
        request: AcceptRun,
        start: QueuedRunStart,
    ) -> Result<AcceptedRun, ApiError> {
        let coordinator = self.clone();
        tokio::spawn(async move {
            coordinator
                .accept_run_owned(request, start, None, None)
                .await
        })
        .await
        .map_err(|_| ApiError::service_unavailable("Run acceptance worker stopped"))?
    }

    pub(crate) async fn accept_browser_run(
        &self,
        request: AcceptRun,
        start: QueuedRunStart,
        prepared: crate::browser::PreparedBrowserSelection,
    ) -> Result<AcceptedRun, ApiError> {
        let coordinator = self.clone();
        tokio::spawn(async move {
            coordinator
                .accept_run_owned(request, start, Some(prepared), None)
                .await
        })
        .await
        .map_err(|_| ApiError::service_unavailable("Run acceptance worker stopped"))?
    }

    pub(super) async fn accept_run_owned(
        &self,
        request: AcceptRun,
        mut start: QueuedRunStart,
        browser: Option<crate::browser::PreparedBrowserSelection>,
        recovery: Option<super::recovery::RecoveryAdmission>,
    ) -> Result<AcceptedRun, ApiError> {
        let transaction = self.control_plane_transaction().await;
        let now_ms = now_millis();
        if let Some(definition) = &request.outcome {
            definition
                .validate()
                .map_err(|error| ApiError::bad_request(error.to_string()))?;
            if request.mode != SessionRunMode::Queue
                || !matches!(request.source, RunSource::Web | RunSource::Api)
                || request.document_edit_context.is_some()
                || browser.is_some()
            {
                return Err(ApiError::bad_request_static(
                    "Outcomes require a dedicated ordinary owner task",
                ));
            }
        }
        if let Some(admission) = &recovery {
            if let Some(answer) = admission.validate(&*self.state.read().await, &request)? {
                return Ok(answer);
            }
        }
        // Resolve exact retries first. No state/std guard crosses scoped history
        // or sequential bounded file validation; the owned transaction stays held.
        let (store, root) = {
            let guard = self.state.read().await;
            if !guard.agents.contains_key(&request.agent_id)
                || guard
                    .sessions
                    .get(&request.agent_id, &request.session_id)
                    .is_none()
            {
                return Err(ApiError::not_found());
            }
            if super::main_chat_clear::clear_pending(&guard, &request.agent_id, &request.session_id)
            {
                return Err(ApiError::conflict(super::main_chat_clear::CLEAR_PENDING));
            }
            if let Some(original) = guard.runs.find_by_idempotency_key(
                &request.agent_id,
                &request.idempotency_key,
                now_ms.saturating_sub(IDEMPOTENCY_WINDOW_MS),
            ) {
                if original.outcome.as_ref().map(|outcome| &outcome.definition)
                    != request.outcome.as_ref()
                {
                    return Err(ApiError::conflict(IDEMPOTENCY_KEY_REUSED));
                }
            }
            if let Some(answer) = replayed(
                &guard,
                &request.agent_id,
                &request.session_id,
                &request.text,
                &request.idempotency_key,
                &request.attachment_ids,
                request.skill.as_deref(),
                request.document_edit_context.as_ref(),
                now_ms,
            ) {
                return answer;
            }
            if request.outcome.is_some() {
                if guard.control_plane_store.is_none() {
                    return Err(ApiError::service_unavailable(
                        "Outcome tasks require durable storage",
                    ));
                }
                let active = guard
                    .runs
                    .snapshot_records(&guard.agents.keys().cloned().collect())
                    .iter()
                    .filter(|record| {
                        record.outcome.as_ref().is_some_and(|outcome| {
                            !matches!(
                                outcome.status,
                                anima_core::outcomes::OutcomeStatus::CriteriaMet
                                    | anima_core::outcomes::OutcomeStatus::Accepted
                                    | anima_core::outcomes::OutcomeStatus::Stopped
                            )
                        })
                    })
                    .count();
                if active >= 16 {
                    return Err(ApiError::conflict(
                        "Outcome review capacity reached; resolve retained tasks first",
                    ));
                }
            }
            if let Some(answer) = steer_replay(&guard, &request, now_ms)? {
                return Ok(answer);
            }
            (
                guard.history.store(),
                guard
                    .workspace
                    .as_ref()
                    .map(|workspace| workspace.root_path.clone()),
            )
        };
        if let Some(prepared) = &browser {
            let valid = {
                let guard = self.state.read().await;
                request.source == RunSource::Web
                    && request.source_ref.is_none()
                    && request.mode == SessionRunMode::Queue
                    && self.browser.as_ref().is_some_and(|service| {
                        service.prepared_current(
                            &guard,
                            &request.agent_id,
                            &request.session_id,
                            prepared,
                        )
                    })
                    && !guard
                        .runs
                        .snapshot_records(&guard.agents.keys().cloned().collect())
                        .iter()
                        .any(|r| {
                            r.agent_id == request.agent_id
                                && r.session_id == request.session_id
                                && !r.status.is_terminal()
                        })
            };
            let queued = self
                .session_queues
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .contains_key(&(request.agent_id.clone(), request.session_id.clone()));
            if !valid || queued {
                return Err(ApiError::conflict(
                    "Browser selection requires an immediately available ordinary chat run",
                ));
            }
            let room = start.room_id.as_deref().ok_or_else(|| {
                ApiError::conflict("Browser selection requires an ordinary chat start")
            })?;
            start.reserved_ticket = Some(self.try_ticket(&request.agent_id, room).await.map_err(
                |_| {
                    ApiError::conflict(
                        "Browser selection requires an immediately available ordinary chat run",
                    )
                },
            )?);
        }
        super::attachments::validate_attachment_ids(&request.attachment_ids)?;
        let document_edit_scope = if let Some(context) = &request.document_edit_context {
            if request.source != RunSource::Web
                || request.source_ref.is_some()
                || browser.is_some()
                || request.skill.is_some()
                || !request.attachment_ids.is_empty()
            {
                return Err(ApiError::bad_request_static(
                    "Selected document edits require a dedicated ordinary owner web run",
                ));
            }
            Some(
                crate::document_edits::DocumentEditService::new(
                    self.state.clone(),
                    self.control_plane_transactions(),
                )
                .validate_preview_context(&request.agent_id, &request.session_id, context)
                .await
                .map_err(ApiError::conflict)?,
            )
        } else {
            None
        };
        if request.text.trim().is_empty() && request.attachment_ids.is_empty() {
            return Err(ApiError::bad_request_static(
                "text or attachments are required",
            ));
        }
        if request.text.len() > crate::runs::MAX_RUN_INPUT_TEXT_BYTES {
            return Err(ApiError::bad_request_static("text must be at most 32 KiB"));
        }
        let attachments = super::attachments::resolve_run_attachments(
            store.as_ref(),
            &request.agent_id,
            &request.session_id,
            &request.attachment_ids,
        )
        .await?;
        if !attachments.is_empty() {
            let root = root.ok_or_else(|| {
                ApiError::conflict("Configure a workspace before using attachments")
            })?;
            super::attachments::validate_available(root, attachments.clone()).await?;
        }
        let (
            record,
            previous_title,
            previous_recovery_mirrored,
            previous_owner_attempt,
            execution_candidate,
            persist,
        ) = {
            let mut guard = self.state.write().await;
            crate::images::validate_generated_attachments(&guard, &attachments)
                .map_err(ApiError::conflict)?;
            // Attachment/history validation above may await I/O. Recovery data
            // is not authority; recheck the exact claim under admission's lock.
            if let Some(admission) = &recovery {
                if let Some(answer) = admission.validate(&guard, &request)? {
                    return Ok(answer);
                }
            }
            let Some(runtime) = guard.agents.get(&request.agent_id) else {
                return Err(ApiError::not_found());
            };
            if is_helper_config(runtime.config()) {
                return Err(ApiError::conflict(HELPER_MUST_RUN_THROUGH_COMPANION));
            }
            if self.is_being_deleted(&request.agent_id) {
                return Err(ApiError::conflict(super::AGENT_BEING_DELETED));
            }
            let model = runtime.config().model.clone();
            let provider = runtime.config().provider.clone();
            let Some(session) = guard.sessions.get(&request.agent_id, &request.session_id) else {
                return Err(ApiError::not_found());
            };
            if let Some(scope) = &document_edit_scope {
                if &crate::document_edits::readonly_scope_in(
                    &guard,
                    &request.agent_id,
                    &request.session_id,
                )
                .map_err(ApiError::conflict)?
                    != scope
                {
                    return Err(ApiError::conflict(
                        "Selected document owner scope changed before acceptance",
                    ));
                }
                if let Some(admission) = &recovery {
                    if guard
                        .runs
                        .get(&admission.source_run_id)
                        .and_then(|record| record.document_edit_scope.as_ref())
                        != Some(scope)
                    {
                        return Err(ApiError::conflict("Selected document workspace or owner scope changed before recovery; select the content again"));
                    }
                }
            }
            if let Some(answer) = replayed(
                &guard,
                &request.agent_id,
                &request.session_id,
                &request.text,
                &request.idempotency_key,
                &request.attachment_ids,
                request.skill.as_deref(),
                request.document_edit_context.as_ref(),
                now_ms,
            ) {
                return answer;
            }
            if let Some(answer) = steer_replay(&guard, &request, now_ms)? {
                return Ok(answer);
            }
            // Shutdown has begun (S2-A); a retried key above still got its run.
            if self.accepted_runs.is_closing() {
                return Err(super::shutdown::shutting_down());
            }
            // A drain before a restart refuses new messages; queued ones carry on.
            if self.accepted_runs.is_draining() {
                return Err(super::shutdown::draining());
            }
            let capabilities =
                session.capabilities(crate::sessions::views::automation_exists(&guard, session));
            let retitle = session.kind == SessionKind::Chat
                && session.title_source == TitleSource::FirstMessage
                && session.title == DEFAULT_CHAT_TITLE;
            if session.kind == SessionKind::Discord {
                let valid = request.source == RunSource::Discord
                    && request.source_ref.as_ref().is_some_and(|source_ref| {
                        guard.discord_connectors.values().any(|c| {
                            c.is_active()
                                && c.agent_id == request.agent_id
                                && c.destination_for_room(session.room_id()).is_some_and(
                                    |destination| c.can_send_to_channel(&destination.channel),
                                )
                                && (source_ref == &c.id
                                    || source_ref.starts_with(&format!("{}:", c.id)))
                        })
                    });
                if !valid {
                    return Err(ApiError::conflict(SESSION_CANNOT_SEND));
                }
                if request.skill.is_some() {
                    return Err(ApiError::bad_request_static(
                        "Discord sessions do not support skills",
                    ));
                }
            }
            if !capabilities.send {
                return Err(ApiError::conflict(SESSION_CANNOT_SEND));
            }
            let project_witness = crate::projects::capture_run_witness(
                &guard,
                &request.agent_id,
                &request.session_id,
            )
            .map_err(|error| ApiError::conflict(error.to_string()))?;
            if request.mode == SessionRunMode::Steer && !capabilities.steer {
                return Err(ApiError::bad_request_static(SESSION_CANNOT_STEER));
            }
            if request.mode == SessionRunMode::Steer {
                if let Some(run_id) = joinable_run(&guard, &request.agent_id, &request.session_id) {
                    let joining = guard.runs.get(&run_id).ok_or_else(ApiError::not_found)?;
                    if joining.effective_input().document_edit_context
                        != request.document_edit_context
                        || joining.document_edit_scope != document_edit_scope
                    {
                        return Err(ApiError::conflict("Selected document context cannot be introduced, removed or changed while steering; queue a new turn"));
                    }
                    crate::projects::validate_active_lease(&guard, joining)
                        .map_err(|error| ApiError::conflict(error.to_string()))?;
                    // A steer waits like a queued message, so it counts toward
                    // the same cap (M3 carry-over; controller ruling 5).
                    if waiting_count(&guard, &request.agent_id, None) >= MAX_QUEUED_RUNS_PER_AGENT {
                        return Err(ApiError::too_many_requests(QUEUE_FULL));
                    }
                    // Saved with the run it joins (audit I3); nothing else is.
                    let steer = RunSteer {
                        idempotency_key: request.idempotency_key.clone(),
                        text: request.text.clone(),
                        attachment_ids: request.attachment_ids.clone(),
                        skill: request.skill.clone(),
                        document_edit_context: request.document_edit_context.clone(),
                        accepted_at_ms: self.acceptance_clock.next(),
                    };
                    guard
                        .runs
                        .get_mut(&run_id)
                        .expect("the joinable run is in the ledger")
                        .pending_steers
                        .push(steer.clone());
                    let persist = guard.control_plane_persist_request();
                    drop(guard);
                    return self
                        .join_steer(transaction, &run_id, steer, attachments, persist)
                        .await;
                }
                // Nothing to join, or the run is ending: the steer waits its
                // turn as a message.
            }
            if waiting_count(&guard, &request.agent_id, None) >= MAX_QUEUED_RUNS_PER_AGENT {
                return Err(ApiError::too_many_requests(QUEUE_FULL));
            }
            let mut record = RunRecord::queued(
                RunStart {
                    agent_id: request.agent_id.clone(),
                    session_id: request.session_id.clone(),
                    source: request.source,
                    source_ref: request.source_ref.clone(),
                    idempotency_key: Some(request.idempotency_key.clone()),
                    text: request.text.clone(),
                    model,
                    provider,
                    parent_run_id: None,
                },
                self.acceptance_clock.next(),
            );
            record.input.skill = request.skill.clone();
            record.input.attachment_ids = request.attachment_ids.clone();
            record.input.document_edit_context = request.document_edit_context.clone();
            record.document_edit_scope = document_edit_scope.clone();
            // This is the exact current scope reviewed at acceptance, including
            // recovery children. It is persisted before the run can be dispatched.
            record.project_witness = Some(project_witness);
            if let Some(definition) = request.outcome.clone() {
                crate::outcomes::attach(
                    &mut record,
                    definition,
                    guard
                        .workspace
                        .as_ref()
                        .map(|workspace| std::path::Path::new(&workspace.root_path)),
                )
                .map_err(ApiError::bad_request)?;
            }
            let previous_recovery_mirrored = recovery.as_ref().and_then(|admission| {
                guard
                    .runs
                    .get(&admission.source_run_id)
                    .map(|source| source.mirrored)
            });
            if let Some(admission) = &recovery {
                let source = guard
                    .runs
                    .get(&admission.source_run_id)
                    .ok_or_else(ApiError::not_found)?;
                record.recovery_of = Some(source.id.clone());
                record.recovery_attempt = source.recovery_attempt.saturating_add(1);
                // This input is a host-authored quotation of prior evidence,
                // not a new owner statement for memory or resend purposes.
                // Automatic adoption preserves exactly the original owner input.
                record.system_followup = Some(!admission.automatic);
            }
            // Admission captures browser provenance and current owner binding
            // before the accepted-input save, including a recovery child.
            record.turn = Some(
                crate::runs::turn::bind(&guard, &record, browser.is_some()).map_err(|_| {
                    ApiError::conflict("Could not bind accepted turn to its current owner")
                })?,
            );
            let execution_candidate =
                crate::execution_budgets::prepare_run_binding(&guard, &record, now_ms)
                    .map_err(ApiError::conflict)?;
            if let Some(admission) = &recovery {
                let source = guard
                    .runs
                    .get_mut(&admission.source_run_id)
                    .ok_or_else(ApiError::not_found)?;
                source.recovery = Some(crate::runs::recovery::RecoveryRecord {
                    fingerprint: admission.fingerprint.clone(),
                    continuation_run_id: record.id.clone(),
                    reviewed_at_ms: now_ms,
                });
                source.mirrored = false;
            }
            // A new chat shows its first message's title from the moment it is
            // accepted, and keeps it if the run fails (M2 T17 Minor 14).
            let previous_title = retitle
                .then(|| derived_title(&request.text))
                .flatten()
                .and_then(|title| {
                    guard
                        .sessions
                        .get_mut(&request.agent_id, &request.session_id)
                        .map(|session| std::mem::replace(&mut session.title, title))
                });
            guard.execution_budget_candidate_snapshot = Some(execution_candidate.registry.clone());
            let previous_owner_attempt = crate::sessions::failed_attempts::capture(
                &mut guard,
                &mut record,
                browser.is_none(),
            );
            guard.runs.insert(record.clone());
            (
                record,
                previous_title,
                previous_recovery_mirrored,
                previous_owner_attempt,
                execution_candidate,
                guard.control_plane_persist_request(),
            )
        };
        if let Err(error) =
            crate::execution_budgets::save_admission(&self.state, execution_candidate, persist)
                .await
        {
            let mut guard = self.state.write().await;
            guard.runs.remove(&record.id);
            crate::sessions::failed_attempts::rollback(
                &mut guard,
                &record,
                previous_owner_attempt,
                &error,
            );
            if let Some(admission) = &recovery {
                if let Some(source) = guard.runs.get_mut(&admission.source_run_id) {
                    if source
                        .recovery
                        .as_ref()
                        .is_some_and(|r| r.continuation_run_id == record.id)
                    {
                        source.recovery = None;
                        if let Some(mirrored) = previous_recovery_mirrored {
                            source.mirrored = mirrored;
                        }
                    }
                }
            }
            let mut title_reverted = false;
            if let Some(title) = previous_title {
                if let Some(session) = guard.sessions.get_mut(&record.agent_id, &record.session_id)
                {
                    session.title = title;
                    title_reverted = true;
                }
            }
            // A stream opened during the save listed this queued run in its
            // snapshot; this ends it there. Published under the state lock,
            // after the removal, so every stream whose snapshot held the run
            // hears it (as for a failed start save).
            let mut failed = record;
            failed.finish(
                RunStatus::Failed,
                Some(RunError::new(COMMIT_FAILED, error.to_string())),
                now_millis(),
            );
            let parent = guard.live_parent_agent(&failed.agent_id, &failed.session_id);
            guard
                .live
                .publish(run_status_event(&failed), parent.as_deref());
            if title_reverted {
                guard.publish_session_event(
                    &failed.agent_id,
                    &failed.session_id,
                    LiveEventBody::SessionUpdated,
                );
            }
            return Err(ApiError::service_unavailable(error.to_string()));
        }
        {
            let guard = self.state.read().await;
            // Registered now, so a stop can reach the run while it waits. A
            // new run id gets a new control: no two runs share one (M3 Task 2).
            guard.live.runs().register(&record.id);
            let parent = guard.live_parent_agent(&record.agent_id, &record.session_id);
            guard
                .live
                .publish(run_status_event(&record), parent.as_deref());
            if previous_title.is_some() {
                guard.publish_session_event(
                    &record.agent_id,
                    &record.session_id,
                    LiveEventBody::SessionUpdated,
                );
            }
        }
        self.enqueue(&record, start);
        drop(transaction);
        Ok(AcceptedRun::Created(record))
    }

    /// Saves a steer with the run it joined, then hands it to that run's
    /// inbox (spec §4.7): durable before the run can read it. An inbox that
    /// closed meanwhile refuses it; the run's end, which waits for this
    /// transaction, then finds it on the record and hands it on.
    async fn join_steer(
        &self,
        transaction: OwnedMutexGuard<()>,
        run_id: &str,
        steer: RunSteer,
        attachments: Vec<crate::attachments::AttachmentRecord>,
        persist: ControlPlanePersistRequest,
    ) -> Result<AcceptedRun, ApiError> {
        if let Err(error) = persist.save().await {
            let mut guard = self.state.write().await;
            if let Some(record) = guard.runs.get_mut(run_id) {
                record
                    .pending_steers
                    .retain(|pending| pending.idempotency_key != steer.idempotency_key);
            }
            return Err(ApiError::service_unavailable(error.to_string()));
        }
        let joined = {
            let guard = self.state.read().await;
            if let Some(control) = guard.live.runs().control(run_id) {
                let _ = control.steering.push(steer_content(&steer, &attachments));
            }
            guard
                .runs
                .get(run_id)
                .map(|record| guard.with_live_tools(record.clone()))
        };
        drop(transaction);
        // Its record goes only under the transaction, held until here.
        joined
            .map(AcceptedRun::Steered)
            .ok_or_else(ApiError::not_found)
    }

    /// Hands on the steers a run's execution left behind (spec §4.7) with one
    /// save, in which each leaves the run's record and becomes a run of its
    /// own: after a stop, an `interrupted` run to send again (audit M8, a
    /// deliberate deviation from §4.7, which requeues them); otherwise a
    /// queued web run at its acceptance time, within the agent's cap of
    /// queued messages, and past the cap an `interrupted` run to send again
    /// (audit M9). Nothing unsaved is announced (spec §6).
    pub(super) async fn hand_on_steers(&self, left: SteerLeftovers) {
        let transaction = self.control_plane_transaction().await;
        {
            let mut guard = self.state.write().await;
            if let Some(record) = guard
                .runs
                .get_mut(&left.run_id)
                .filter(|record| record.async_helper.is_some())
            {
                record.note_steers_read(left.taken.iter());
                record.archive_helper_steers_except(&left.taken);
                let persist = guard.control_plane_persist_request();
                drop(guard);
                if let Err(error) = persist.save().await {
                    warn!(run_id = %left.run_id, %error, "could not save helper steer archival; terminal commit retains it");
                }
                return;
            }
        }
        let (records, parent, hub, persist) = {
            let mut guard = self.state.write().await;
            // Read under the transaction: a stop whose save was still in
            // progress when the run's execution ended counts as a stop.
            let stopped = left.stopped
                || guard
                    .runs
                    .get(&left.run_id)
                    .is_some_and(|record| record.stop.is_some());
            let bindings = guard
                .runs
                .get(&left.run_id)
                .map(|record| {
                    record
                        .pending_steers
                        .iter()
                        .map(|steer| (steer.idempotency_key.clone(), steer.input()))
                        .collect::<HashMap<_, _>>()
                })
                .unwrap_or_default();
            let steers = take_leftover_steers(&mut guard, &left.run_id, left.unread, &left.taken);
            if steers.is_empty() {
                return;
            }
            let Some(runtime) = guard.agents.get(&left.agent_id) else {
                return;
            };
            let model = runtime.config().model.clone();
            let provider = runtime.config().provider.clone();
            let project_witness = guard
                .runs
                .get(&left.run_id)
                .and_then(|record| record.project_witness.clone());
            let document_edit_scope = guard
                .runs
                .get(&left.run_id)
                .and_then(|record| record.document_edit_scope.clone());
            let now_ms = now_millis();
            // The run's own record holds only steers its transcript took in.
            let mut open_slots = MAX_QUEUED_RUNS_PER_AGENT.saturating_sub(waiting_count(
                &guard,
                &left.agent_id,
                Some(&left.run_id),
            ));
            let records = steers
                .into_iter()
                .map(|content| {
                    let accepted_at_ms = accepted_at_ms(&content).unwrap_or(now_ms);
                    let idempotency_key =
                        metadata_text(&content, CLIENT_REQUEST_ID_METADATA_KEY).map(str::to_string);
                    let input = idempotency_key
                        .as_ref()
                        .and_then(|key| bindings.get(key))
                        .cloned()
                        .unwrap_or_else(|| super::attachments::input_from_content(&content));
                    let mut record = RunRecord::queued(
                        RunStart {
                            agent_id: left.agent_id.clone(),
                            session_id: left.session_id.clone(),
                            source: RunSource::Web,
                            source_ref: None,
                            idempotency_key,
                            text: input.text.clone(),
                            model: model.clone(),
                            provider: provider.clone(),
                            parent_run_id: None,
                        },
                        accepted_at_ms,
                    );
                    record.input = input;
                    record.document_edit_scope = document_edit_scope.clone();
                    // A leftover was accepted into its parent's frozen context.
                    // Never silently adopt a newer grant after that context ended.
                    record.project_witness = project_witness.clone();
                    let refused = if stopped {
                        Some((STOPPED_BEFORE_START, STOPPED_BEFORE_START_MESSAGE))
                    } else if crate::projects::validate_queued_witness(&guard, &record).is_err() {
                        Some((RUN_FAILED, "Project sharing changed before this queued message could start. Review the project before sending again."))
                    } else if open_slots == 0 {
                        Some((QUEUE_FULL_BEFORE_START, QUEUE_FULL_BEFORE_START_MESSAGE))
                    } else {
                        open_slots -= 1;
                        None
                    };
                    if let Some((code, message)) = refused {
                        record.finish(
                            RunStatus::Interrupted,
                            Some(RunError::new(code, message)),
                            now_ms,
                        );
                    }
                    record
                })
                .collect::<Vec<_>>();
            for record in &records {
                guard.runs.insert(record.clone());
                if record.status == RunStatus::Queued {
                    // Registered now, so a stop reaches it while it waits.
                    guard.live.runs().register(&record.id);
                }
            }
            let parent = guard.live_parent_agent(&left.agent_id, &left.session_id);
            (
                records,
                parent,
                guard.live.clone(),
                guard.control_plane_persist_request(),
            )
        };
        let saved = match persist.save().await {
            Ok(()) => true,
            Err(error) => {
                // Kept for the next save (the run's own result save, right
                // after this); clients read them from the ledger once the
                // run's end refreshes it. The queued ones still run, and
                // their start save persists them. A restart first offers the
                // steers again from the run's saved record.
                error!(agent_id = %left.agent_id, session_id = %left.session_id, error = %error, "could not save the steers a run left behind");
                false
            }
        };
        for record in &records {
            if saved {
                hub.publish(run_status_event(record), parent.as_deref());
            }
            if record.status == RunStatus::Queued {
                let key = record
                    .idempotency_key
                    .clone()
                    .unwrap_or_else(|| record.id.clone());
                let start = self.web_start_with_attachments(
                    left.agent_id.clone(),
                    left.room_id.clone(),
                    record.input.text.clone(),
                    key,
                    record.input.skill.clone(),
                    record.input.attachment_ids.clone(),
                );
                self.enqueue(record, start);
            }
        }
        drop(transaction);
    }

    /// Makes the wall clock behind acceptance times read from `wall`.
    #[cfg(test)]
    pub(crate) fn set_wall_clock_for_test(&self, wall: impl FnMut() -> u64 + Send + 'static) {
        *self
            .acceptance_clock
            .wall
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(Box::new(wall));
    }

    /// `accept_run`'s answer for a key already used, accepting nothing: for a
    /// caller that refuses a new message before it reaches `accept_run` (the
    /// route's Telegram session without its active connector).
    pub(crate) async fn replayed_run(
        &self,
        agent_id: &str,
        session_id: &str,
        text: &str,
        idempotency_key: &str,
    ) -> Option<Result<AcceptedRun, ApiError>> {
        self.replayed_run_with_attachments(agent_id, session_id, text, idempotency_key, &[], None)
            .await
    }
    pub(crate) async fn replayed_run_with_attachments(
        &self,
        agent_id: &str,
        session_id: &str,
        text: &str,
        idempotency_key: &str,
        attachment_ids: &[String],
        skill: Option<&str>,
    ) -> Option<Result<AcceptedRun, ApiError>> {
        self.replayed_run_with_document_context(
            agent_id,
            session_id,
            text,
            idempotency_key,
            attachment_ids,
            skill,
            None,
        )
        .await
    }
    pub(crate) async fn replayed_run_with_document_context(
        &self,
        agent_id: &str,
        session_id: &str,
        text: &str,
        idempotency_key: &str,
        attachment_ids: &[String],
        skill: Option<&str>,
        document_edit_context: Option<&crate::document_edits::preview_context::PreviewEditContext>,
    ) -> Option<Result<AcceptedRun, ApiError>> {
        // A replay observes only committed acceptance, including when its save is in flight.
        let _transaction = self.control_plane_transaction().await;
        let guard = self.state.read().await;
        if let Some(answer) = replayed(
            &guard,
            agent_id,
            session_id,
            text,
            idempotency_key,
            attachment_ids,
            skill,
            document_edit_context,
            now_millis(),
        ) {
            return Some(answer);
        }
        let request = AcceptRun {
            outcome: None,
            agent_id: agent_id.into(),
            session_id: session_id.into(),
            text: text.into(),
            attachment_ids: attachment_ids.to_vec(),
            idempotency_key: idempotency_key.into(),
            mode: SessionRunMode::Queue,
            source: RunSource::Web,
            source_ref: None,
            skill: skill.map(str::to_string),
            document_edit_context: document_edit_context.cloned(),
        };
        match steer_replay(&guard, &request, now_millis()) {
            Ok(Some(answer)) => Some(Ok(answer)),
            Ok(None) => None,
            Err(error) => Some(Err(error)),
        }
    }

    /// The start of an accepted web message: the owner's turn in the
    /// session's room, run by this coordinator.
    pub(crate) fn web_start(
        &self,
        agent_id: String,
        room_id: String,
        text: String,
        idempotency_key: String,
    ) -> QueuedRunStart {
        self.web_start_with_skill(agent_id, room_id, text, idempotency_key, None)
    }

    /// `web_start` for a message sent with a skill (spec §8.3): its user
    /// message carries `metadata.skill`, which the run turns into the
    /// skill's instructions.
    pub(crate) fn web_start_with_skill(
        &self,
        agent_id: String,
        room_id: String,
        text: String,
        idempotency_key: String,
        skill: Option<String>,
    ) -> QueuedRunStart {
        self.web_start_with_attachments(agent_id, room_id, text, idempotency_key, skill, Vec::new())
    }
    pub(crate) fn web_start_with_attachments(
        &self,
        agent_id: String,
        room_id: String,
        _text: String,
        idempotency_key: String,
        _skill: Option<String>,
        _attachment_ids: Vec<String>,
    ) -> QueuedRunStart {
        self.web_start_internal(agent_id, room_id, idempotency_key, None)
    }
    pub(crate) fn web_start_with_browser(
        &self,
        agent_id: String,
        room_id: String,
        idempotency_key: String,
        prepared: crate::browser::PreparedBrowserSelection,
    ) -> QueuedRunStart {
        self.web_start_internal(agent_id, room_id, idempotency_key, Some(prepared))
    }
    fn web_start_internal(
        &self,
        agent_id: String,
        room_id: String,
        idempotency_key: String,
        browser: Option<crate::browser::PreparedBrowserSelection>,
    ) -> QueuedRunStart {
        let coordinator = self.clone();
        let room = room_id.clone();
        let start: StartFn = Box::new(
            move |run_id: String,
                  ticket: Option<super::RunTicket>|
                  -> BoxFuture<'static, Result<(), QueuedStartError>> {
                Box::pin(async move {
                    let metadata = BTreeMap::from([(
                        CLIENT_REQUEST_ID_METADATA_KEY.to_string(),
                        DataValue::String(idempotency_key.clone()),
                    )]);
                    let content = super::attachments::accepted_content(
                        &coordinator.state,
                        &agent_id,
                        &room_id,
                        &run_id,
                        metadata,
                    )
                    .await
                    .map_err(|error| QueuedStartError::Failed(error.message().to_string()))?;
                    let request = AgentRunRequest {
                        agent_id,
                        content,
                        room: RunRoom::Stable(room_id),
                        idempotency_key: Some(idempotency_key),
                        source: RunSource::Web,
                        source_ref: None,
                        parent: None,
                    };
                    let result = match browser {
                        Some(prepared) => {
                            coordinator
                                .run_accepted_browser(
                                    request,
                                    run_id,
                                    ticket.ok_or_else(|| {
                                        QueuedStartError::Failed(
                                            "Browser admission ticket unavailable".into(),
                                        )
                                    })?,
                                    prepared,
                                )
                                .await
                        }
                        None => coordinator.run_accepted(request, run_id).await,
                    };
                    result.map(|_| ()).map_err(|error| {
                        if super::shutdown::is_shutting_down(&error) {
                            QueuedStartError::ShuttingDown
                        } else {
                            QueuedStartError::Failed(error.message().to_string())
                        }
                    })
                })
            },
        );
        // `run_accepted` reaches `acquire_accepted_ticket` with no lock of its
        // own, so it can take the room its session queue holds for it.
        QueuedRunStart {
            reserved_ticket: None,
            room_id: Some(room),
            start,
        }
    }

    /// Adds an accepted run to its session's queue by acceptance time, so a
    /// steer that becomes a queued message later keeps its place.
    pub(super) fn enqueue_internal(&self, record: &RunRecord, start: QueuedRunStart) {
        self.enqueue(record, start);
    }

    /// An internal typed helper start preserves its accepted identity and
    /// private room while sharing ordinary room/slot/global admission.
    pub(super) fn helper_start(&self, request: AgentRunRequest) -> QueuedRunStart {
        let coordinator = self.clone();
        let room_id = request.room.resolve(&request.agent_id);
        QueuedRunStart {
            reserved_ticket: None,
            room_id: Some(room_id),
            start: Box::new(move |run_id, _| {
                Box::pin(async move {
                    coordinator
                        .run_accepted(request, run_id)
                        .await
                        .map(|_| ())
                        .map_err(|error| {
                            if super::shutdown::is_shutting_down(&error) {
                                QueuedStartError::ShuttingDown
                            } else {
                                QueuedStartError::Failed(error.message().to_string())
                            }
                        })
                })
            }),
        }
    }

    fn enqueue(&self, record: &RunRecord, start: QueuedRunStart) {
        let key = (record.agent_id.clone(), record.session_id.clone());
        let next = QueuedStart {
            run_id: record.id.clone(),
            accepted_at_ms: record.queue_order(),
            start,
        };
        let spawn_drainer = {
            let mut queues = self
                .session_queues
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            match queues.entry(key.clone()) {
                Entry::Occupied(mut queue) => {
                    let queue = queue.get_mut();
                    let position = queue
                        .iter()
                        .position(|item| item.accepted_at_ms > next.accepted_at_ms)
                        .unwrap_or(queue.len());
                    queue.insert(position, next);
                    false
                }
                Entry::Vacant(slot) => {
                    slot.insert(VecDeque::from([next]));
                    true
                }
            }
        };
        if spawn_drainer {
            let coordinator = self.clone();
            tokio::spawn(async move { coordinator.drain_session(key).await });
        }
    }

    /// Whether a drainer is still working through this session's queue.
    #[cfg(test)]
    pub(crate) fn has_session_queue(&self, agent_id: &str, session_id: &str) -> bool {
        self.session_queues
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .contains_key(&(agent_id.to_string(), session_id.to_string()))
    }

    /// Starts a session's accepted runs one after another, in acceptance
    /// order, until shutdown begins (S2-A).
    async fn drain_session(&self, key: (String, String)) {
        loop {
            let room_id = {
                let mut queues = self
                    .session_queues
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                let Some(queue) = queues.get_mut(&key) else {
                    return;
                };
                match queue.front() {
                    Some(front) => {
                        if front.start.reserved_ticket.is_some() {
                            None
                        } else {
                            front.start.room_id.clone()
                        }
                    }
                    None => {
                        queues.remove(&key);
                        return;
                    }
                }
            };
            // The room first, then the run (final fix wave S2-B): while
            // another run holds the room, a steer it hands on is placed by its
            // acceptance time, so it is picked before a message accepted
            // after it. The lease is handed to the run it picks.
            let room = match room_id {
                Some(room_id) => {
                    let lease = Box::pin(self.wait_session_lease(&key.0, &room_id));
                    match select(lease, Box::pin(self.accepted_runs.closed())).await {
                        Either::Left((lease, _)) => Some(lease),
                        Either::Right(_) => {
                            self.end_drain(&key);
                            return;
                        }
                    }
                }
                None => None,
            };
            let mut next = {
                // Claim under the same boundary as owner edit/reorder. Once
                // removed here, even a run still waiting for a slot is frozen.
                let _transaction = self.control_plane_transaction().await;
                let mut queues = self
                    .session_queues
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                let Some(queue) = queues.get_mut(&key) else {
                    return;
                };
                match queue.pop_front() {
                    Some(next) => next,
                    None => {
                        queues.remove(&key);
                        return;
                    }
                }
            };
            // Once shutdown has begun this run and the rest of the queue stay
            // queued, saved as nothing else, so the next start interrupts
            // them as never started (spec §4.8). Otherwise shutdown waits for
            // it: going from here until its start ends.
            let Some(_going) = self.accepted_runs.begin(&next.run_id) else {
                self.end_drain(&key);
                return;
            };
            // Looked at under the control-plane transaction, so a stop or an
            // agent deletion whose save is still in flight is never acted on:
            // were that save to fail and be put back, a run dropped here
            // would stay queued with nothing left to start it.
            let still_queued = {
                let _transaction = self.control_plane_transaction().await;
                let guard = self.state.read().await;
                let queued = guard
                    .runs
                    .get(&next.run_id)
                    .is_some_and(|record| record.status == RunStatus::Queued);
                if !queued {
                    // Stopped, or settled some other way, while it waited.
                    guard.live.runs().remove(&next.run_id);
                }
                queued
            };
            if !still_queued {
                continue;
            }
            if let Some(room) = room {
                // Same session, same room; any other lease goes back first.
                if next.start.room_id.as_deref() == Some(room.room_id()) {
                    self.hand_room(&next.run_id, room);
                }
            }
            // Its own task, so a panic cannot take the session's queue with it.
            let failure = match tokio::spawn((next.start.start)(
                next.run_id.clone(),
                next.start.reserved_ticket.take(),
            ))
            .await
            {
                Ok(Ok(())) => None,
                // Left as it is: settling or saving it now would turn a run
                // that never started into a failure (review Minor 4).
                Ok(Err(QueuedStartError::ShuttingDown)) => None,
                Ok(Err(QueuedStartError::Failed(message))) => Some(message),
                Err(_) => Some(RUN_ENDED_BEFORE_START.to_string()),
            };
            // A start that ended before its admission took the room gives it
            // back here.
            drop(self.take_handed_room(&next.run_id));
            if let Some(message) = failure {
                let stopped = self
                    .state
                    .read()
                    .await
                    .live
                    .runs()
                    .control(&next.run_id)
                    .is_some_and(|control| control.cancel.is_cancelled());
                let (status, error) = if stopped {
                    (
                        RunStatus::Cancelled,
                        RunError::new(RUN_STOPPED, STOPPED_BY_OWNER),
                    )
                } else {
                    (RunStatus::Failed, RunError::failed(message))
                };
                self.settle_unstarted(&next.run_id, status, error).await;
            }
        }
    }

    /// Hands `run_id` the room lease its session queue took for it (S2-B).
    fn hand_room(&self, run_id: &str, room: SessionLease) {
        self.handed_rooms
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(run_id.to_string(), room);
    }

    /// The room lease `run_id`'s session queue handed it, if it has one.
    pub(super) fn take_handed_room(&self, run_id: &str) -> Option<SessionLease> {
        self.handed_rooms
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(run_id)
    }

    /// Ends a session's drain at shutdown, leaving the runs it held queued.
    fn end_drain(&self, key: &(String, String)) {
        self.session_queues
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(key);
    }

    /// Finishes an accepted run that never started (stopped while it waited,
    /// or refused when its turn came), saves that, and announces it. A run
    /// that already left `queued` keeps its state; a settled one only loses
    /// its registered control.
    pub(crate) async fn settle_unstarted(&self, run_id: &str, status: RunStatus, error: RunError) {
        let transaction = self.control_plane_transaction().await;
        let (record, parent, hub, persist) = {
            let mut guard = self.state.write().await;
            match guard.runs.get(run_id).map(|record| record.status) {
                Some(RunStatus::Queued) => {}
                // It started after all; its run owns its control.
                Some(current) if !current.is_terminal() => return,
                _ => {
                    // Already settled (a stop marks a queued run cancelled
                    // itself) or gone: only its control is left to forget.
                    guard.live.runs().remove(run_id);
                    return;
                }
            }
            let record = guard
                .runs
                .get_mut(run_id)
                .expect("the run is queued, checked above");
            record.finish(status, Some(error), now_millis());
            let record = record.clone();
            guard.runs.settle_helper_origin(run_id);
            // It will never run: its control goes with the queued state.
            guard.live.runs().remove(&record.id);
            let parent = guard.live_parent_agent(&record.agent_id, &record.session_id);
            (
                record,
                parent,
                guard.live.clone(),
                guard.control_plane_persist_request(),
            )
        };
        if let Err(error) = persist.save().await {
            // Settled in memory; the next save persists it, and a restart
            // before that interrupts it as never started.
            warn!(run_id = %record.id, error = %error, "could not save an unstarted run's outcome");
        }
        drop(transaction);
        hub.publish(run_status_event(&record), parent.as_deref());
        self.pump_helper_completions(run_id).await;
    }
}
