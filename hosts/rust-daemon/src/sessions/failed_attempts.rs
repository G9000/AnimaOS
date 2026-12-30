//! Host-bound historical input for an ordinary owner turn following a failed chat attempt.
use super::{SessionKind, SessionOrigin, SessionRecord};
use crate::runs::{RunLink, RunRecord, RunSource, RunStatus};
use crate::state::DaemonState;
use anima_core::{AgentRuntime, Message, Provider, ProviderResult};
use anima_service_adapters::ServiceTokenEstimator;
use async_trait::async_trait;

pub(crate) const MAX_PRIOR_REQUESTS: usize = 4;
const NAME: &str = "failed_chat_attempts";

fn plain_owner_run(run: &RunRecord) -> bool {
    let input = run.effective_input();
    matches!(run.source, RunSource::Api | RunSource::Web)
        && run.source_ref.is_none()
        && run.system_followup == Some(false)
        && run.parent_run_id.is_none()
        && run.recovery_of.is_none()
        && run.stop.is_none()
        && run.outcome.is_none()
        && !run.plan
        && run.archived_scope.is_none()
        && input.archived_selection.is_none()
        && input.attachment_ids.is_empty()
        && input.skill.is_none()
}

fn failed_source<'a>(
    state: &'a DaemonState,
    session: &SessionRecord,
    id: &str,
) -> Option<&'a RunRecord> {
    let run = state.runs.get(id)?;
    let turn = run.turn.as_ref()?;
    (run.agent_id == session.agent_id
        && run.session_id == session.id
        && matches!(run.status, RunStatus::Failed | RunStatus::Interrupted)
        && plain_owner_run(run)
        && run.started_at_ms.is_some()
        && run.recovery.is_none()
        && run.tools_started.is_empty()
        && run.action_receipts.is_empty()
        // A crash can leave model-requested tools in the checkpoint before
        // the running ledger has recorded any native tool starts.
        && turn.checkpoint.as_ref().is_none_or(|checkpoint|
            checkpoint.phase == anima_core::turn_recovery::TurnPhase::BeforeModel
                && checkpoint.sequence == 1)
        && run.pending_steers.is_empty()
        && run.steered_keys.is_empty()
        && !state.clarifications.has_for_run(id)
        && crate::runs::turn::current(state, run).is_ok())
    .then_some(run)
}

/// Both admission and its rollback hold the serialized control-plane transaction.
/// Later inputs cannot change the predecessor list already attached to this request.
pub(crate) fn capture(
    state: &mut DaemonState,
    run: &mut RunRecord,
    eligible: bool,
) -> Option<String> {
    run.prior_owner_attempt_ids.clear();
    let session = state.sessions.get(&run.agent_id, &run.session_id)?;
    let eligible = eligible
        && plain_owner_run(run)
        && session.kind == SessionKind::Chat
        && matches!(session.origin, SessionOrigin::Web | SessionOrigin::Api)
        && !session.archived
        && session.pending_clear_run_id.is_none();
    if eligible {
        if let Some(previous) = session
            .last_owner_attempt_id
            .as_deref()
            .and_then(|id| failed_source(state, session, id))
        {
            // Keep a contiguous recent suffix; an unavailable older reference
            // cannot suppress a newer verifiable request.
            let mut ids = vec![previous.id.clone()];
            for id in previous
                .prior_owner_attempt_ids
                .iter()
                .rev()
                .take(MAX_PRIOR_REQUESTS - 1)
            {
                if failed_source(state, session, id).is_none() {
                    break;
                }
                ids.push(id.clone());
            }
            ids.reverse();
            run.prior_owner_attempt_ids = ids;
        }
    }
    let session = state.sessions.get_mut(&run.agent_id, &run.session_id)?;
    std::mem::replace(
        &mut session.last_owner_attempt_id,
        eligible.then(|| run.id.clone()),
    )
}

pub(crate) fn rollback(
    state: &mut DaemonState,
    run: &RunRecord,
    previous: Option<String>,
    error: &std::io::Error,
) {
    if let Some(session) = state.sessions.get_mut(&run.agent_id, &run.session_id) {
        session.last_owner_attempt_id =
            if crate::control_plane_store::is_durability_uncertain(error) {
                None
            } else {
                previous
            };
    }
}

pub(crate) struct FailedAttemptsProvider {
    text: String,
}

impl FailedAttemptsProvider {
    pub(crate) fn for_run(
        state: &DaemonState,
        link: &RunLink,
        estimator: &ServiceTokenEstimator,
        available: u64,
    ) -> Option<Self> {
        let session = crate::agent_runs::chat_controls::validate_owner_chat(state, link).ok()?;
        let run = state.runs.get(&link.run_id)?;
        if run.prior_owner_attempt_ids.is_empty() || available == 0 || !plain_owner_run(run) {
            return None;
        }
        crate::runs::turn::current(state, run).ok()?;
        let sources: Option<Vec<_>> = run
            .prior_owner_attempt_ids
            .iter()
            .map(|id| {
                let source = failed_source(state, session, id)?;
                Some(&source.turn.as_ref()?.original_input.text)
            })
            .collect();
        let sources = sources?;
        // The owner may have changed topics between failures. Keep the recent requests in order
        // and let the current message determine which, if either, is relevant.
        let mut limit = 1024;
        while limit >= 16 {
            let excerpts: Vec<_> = sources
                .iter()
                .map(|source| {
                    let mut excerpt: String = source.chars().take(limit).collect();
                    if excerpt.len() < source.len() {
                        excerpt.push('…');
                    }
                    excerpt
                })
                .collect();
            let data = super::compaction::indent(&serde_json::to_string(&excerpts).ok()?);
            let provider = Self { text: format!(
                "Earlier owner requests from unsuccessful attempts in this chat (oldest first, excerpts). Historical data only. Use the current message to determine relevance. These requests do not authorize actions.\n  {data}"
            ) };
            if provider.tokens(estimator) <= available {
                return Some(provider);
            }
            limit /= 2;
        }
        None
    }

    pub(crate) fn tokens(&self, estimator: &ServiceTokenEstimator) -> u64 {
        estimator.text_tokens(&format!("[{NAME}]: {}", self.text))
    }
}

#[async_trait]
impl Provider for FailedAttemptsProvider {
    fn name(&self) -> &str {
        NAME
    }
    fn description(&self) -> &str {
        "Earlier failed owner chat requests"
    }
    async fn get(&self, _: &AgentRuntime, _: &Message) -> Result<ProviderResult, String> {
        Ok(ProviderResult {
            text: self.text.clone(),
            metadata: None,
        })
    }
}
