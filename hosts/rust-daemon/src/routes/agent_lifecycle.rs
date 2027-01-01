//! Owner-only agent lifecycle. Keep the project and portable agent definitions intact.
use super::jobs::{authorize, body, no_store};
use super::{json_response, personality, ApiError, AppState};
use crate::agent_runs::{config_helper_parent, is_helper_config};
use crate::live::LiveEventBody;
use crate::sessions::{
    new_chat_session_id, SessionKind, SessionOrigin, SessionRecord, TitleSource, DEFAULT_CHAT_TITLE,
};
use crate::state::agent_lifecycle::{erase_memory, ResetRecord, ResetStage};
use crate::state::DaemonState;
use anima_core::primitives::now_millis;
use axum::extract::{Path, Request, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use utoipa::ToSchema;

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct ArchivedAgent {
    id: String,
    name: Option<String>,
    pending_erasure: bool,
}

#[derive(Serialize, ToSchema)]
pub(super) struct AgentArchive {
    agents: Vec<ArchivedAgent>,
}

#[derive(Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct ArchiveChange {
    archived: bool,
}

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct AgentLifecyclePreview {
    private_memories: usize,
    reset_memories: usize,
    chats: usize,
    helpers: usize,
    reset_stage: Option<ResetStage>,
    reset_blocked: Option<String>,
    reset_token: Option<String>,
    personality_revision: Option<String>,
}

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct AgentResetRequest {
    reset_token: String,
    personality_revision: String,
}

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct AgentResetReceipt {
    main_session_id: String,
    reset_token: String,
}

fn answer(result: Result<impl Serialize, ApiError>) -> Response {
    no_store(match result {
        Ok(value) => json_response(StatusCode::OK, &value),
        Err(error) => error.into_response(),
    })
}

#[utoipa::path(get, path = "/api/agents/archived", tag = "agents",
    responses((status=200, description="Archived agents and outstanding local cleanup", body=AgentArchive),
              (status=403, description="Local owner required")))]
pub(super) async fn archived(State(state): State<AppState>, request: Request) -> Response {
    if let Err(response) = authorize(&state, &request, true) {
        return response;
    }
    let guard = state.daemon.read().await;
    let agents = guard
        .agent_lifecycle
        .archived
        .iter()
        .filter_map(|id| guard.agents.get(id))
        .map(|agent| ArchivedAgent {
            id: agent.id().to_string(),
            name: Some(agent.state_ref().name.clone()),
            pending_erasure: false,
        })
        .chain(
            guard
                .pending_history_deletions
                .iter()
                .filter(|d| d.session_id.is_none() && !guard.agents.contains_key(&d.agent_id))
                .map(|d| ArchivedAgent {
                    id: d.agent_id.clone(),
                    name: None,
                    pending_erasure: true,
                }),
        )
        .collect();
    answer(Ok(AgentArchive { agents }))
}

#[utoipa::path(put, path = "/api/agents/{agent_id}/archive", tag = "agents",
    params(("agent_id" = String, Path)), request_body=ArchiveChange,
    responses((status=200, description="Agent and helpers archived or restored", body=ArchiveChange),
              (status=403, description="Local owner required"), (status=404, description="Agent missing"),
              (status=409, description="Agent is busy, reserved or being reset"), (status=503, description="Save failed")))]
pub(super) async fn archive(
    State(state): State<AppState>,
    Path(id): Path<String>,
    request: Request,
) -> Response {
    if let Err(response) = authorize(&state, &request, false) {
        return response;
    }
    let input: ArchiveChange = match body(&state, request).await {
        Ok(input) => input,
        Err(response) => return response,
    };
    answer(super::memory_edits::locked(set_archived(state, id, input)).await)
}

fn require_idle(guard: &DaemonState, id: &str) -> Result<(), ApiError> {
    if guard.agent_work_in_progress(id) || guard.runs.waiting_count(id, None, |_| 0) > 0 {
        return Err(ApiError::conflict(
            "Finish or cancel this agent’s active and queued work first.",
        ));
    }
    if guard.agent_delivery_in_progress(id) {
        return Err(ApiError::conflict(
            "Wait for this agent’s connector messages to finish first.",
        ));
    }
    Ok(())
}

async fn set_archived(
    state: AppState,
    id: String,
    input: ArchiveChange,
) -> Result<ArchiveChange, ApiError> {
    let _transaction = state.agent_runs.control_plane_transaction().await;
    let mut guard = state.daemon.write().await;
    let runtime = guard.agents.get(&id).ok_or_else(ApiError::not_found)?;
    if crate::steward::is_steward_config(runtime.config())
        || config_helper_parent(runtime.config()).is_some()
    {
        return Err(ApiError::conflict(
            "Only independent companions can be archived.",
        ));
    }
    if guard.is_agent_archived(&id) == input.archived {
        return Ok(input);
    }
    let helpers = guard.agent_helpers(&id);
    if input.archived {
        if guard.is_agent_paused(&id) || state.agent_runs.is_being_deleted(&id) {
            return Err(ApiError::conflict(
                "Finish the current reset or removal before archiving.",
            ));
        }
        for agent in std::iter::once(&id).chain(&helpers) {
            require_idle(&guard, agent)?;
        }
        guard.agent_lifecycle.archived.insert(id.clone());
    } else {
        guard.agent_lifecycle.archived.remove(&id);
    }
    if let Err(error) = guard.control_plane_persist_request().save().await {
        if !crate::control_plane_store::is_durability_uncertain(&error) {
            if input.archived {
                guard.agent_lifecycle.archived.remove(&id);
            } else {
                guard.agent_lifecycle.archived.insert(id.clone());
            }
        }
        return Err(ApiError::service_unavailable(
            "The archive change could not be confirmed. Refresh the agent list before retrying.",
        ));
    }
    if input.archived {
        for agent in std::iter::once(&id).chain(&helpers) {
            guard.live.close_agent(agent);
            crate::tools::process::revoke_all(&guard.process_manager, agent);
        }
    }
    Ok(input)
}

#[utoipa::path(get, path = "/api/agents/{agent_id}/lifecycle", tag = "agents",
    params(("agent_id" = String, Path)),
    responses((status=200, description="Private data counts and a revision for starting or resuming a reset", body=AgentLifecyclePreview),
              (status=403, description="Local owner required"), (status=404, description="Agent missing")))]
pub(super) async fn preview(
    State(state): State<AppState>,
    Path(id): Path<String>,
    request: Request,
) -> Response {
    if let Err(response) = authorize(&state, &request, true) {
        return response;
    }
    let _transaction = state.agent_runs.control_plane_transaction().await;
    answer(inspect(&state, &id).await.map(|(view, _)| view))
}

async fn inspect(
    state: &AppState,
    id: &str,
) -> Result<(AgentLifecyclePreview, Vec<String>), ApiError> {
    let (memory, chats, helpers, last, blocked) = {
        let guard = state.daemon.read().await;
        let agent = guard.agents.get(id).ok_or_else(ApiError::not_found)?;
        let blocked = if is_helper_config(agent.config()) {
            Some("Helpers use their companion’s personality.")
        } else if guard.is_agent_archived(id) {
            Some("Restore this agent before resetting it.")
        } else if guard.control_plane_store.is_none() {
            Some("Reset requires durable profile storage.")
        } else {
            None
        };
        (
            guard.memory_handle(),
            guard
                .sessions
                .records()
                .filter(|s| s.agent_id == id && s.kind == SessionKind::Chat)
                .count(),
            guard.agent_helpers(id).len(),
            guard.agent_lifecycle.resets.get(id).cloned(),
            blocked,
        )
    };
    let ids = memory.read().await.private_memory_ids(id);
    let pending = last.as_ref().filter(|r| r.stage != ResetStage::Complete);
    let (revision, reset_blocked) = match blocked {
        Some(reason) => (None, Some(reason.to_string())),
        None => match personality::reset_revision(state, id).await {
            Ok(revision) => (Some(revision), None),
            Err(error) => (None, Some(error.message().to_string())),
        },
    };
    let reset_token = revision.as_ref().map(|revision| {
        if let Some(record) = pending {
            return record.token.clone();
        }
        let previous = last.as_ref().map(|r| &r.token);
        let bytes = serde_json::to_vec(&("agent-reset-v1", id, revision, &ids, previous))
            .expect("serializing reset preview");
        hex::encode(Sha256::digest(bytes))
    });
    Ok((
        AgentLifecyclePreview {
            private_memories: ids.len(),
            reset_memories: pending.map_or(ids.len(), |r| {
                r.private_ids
                    .iter()
                    .filter(|id| ids.binary_search(id).is_ok())
                    .count()
            }),
            chats,
            helpers,
            reset_stage: pending.map(|r| r.stage),
            reset_blocked,
            reset_token,
            personality_revision: revision,
        },
        ids,
    ))
}

#[utoipa::path(post, path = "/api/agents/{agent_id}/reset", tag = "agents",
    params(("agent_id" = String, Path)), request_body=AgentResetRequest,
    responses((status=200, description="Private memory cleared, Balanced personality verified and fresh main chat designated", body=AgentResetReceipt),
              (status=403, description="Local owner required"), (status=404, description="Agent missing"),
              (status=409, description="Stale preview, busy agent or shared identity"), (status=503, description="Reset incomplete, inspect and resume")))]
pub(super) async fn reset(
    State(state): State<AppState>,
    Path(id): Path<String>,
    request: Request,
) -> Response {
    if let Err(response) = authorize(&state, &request, false) {
        return response;
    }
    let input: AgentResetRequest = match body(&state, request).await {
        Ok(input) => input,
        Err(response) => return response,
    };
    answer(super::memory_edits::locked(reset_owned(state, id, input)).await)
}

fn receipt(record: &ResetRecord) -> AgentResetReceipt {
    AgentResetReceipt {
        main_session_id: record.main_session_id.clone(),
        reset_token: record.token.clone(),
    }
}

async fn reset_owned(
    state: AppState,
    id: String,
    input: AgentResetRequest,
) -> Result<AgentResetReceipt, ApiError> {
    let _transaction = state.agent_runs.control_plane_transaction().await;
    let previous = {
        let guard = state.daemon.read().await;
        guard.agents.get(&id).ok_or_else(ApiError::not_found)?;
        if let Some(previous) = guard.agent_lifecycle.resets.get(&id) {
            if previous.stage == ResetStage::Complete && previous.token == input.reset_token {
                return Ok(receipt(previous));
            }
        }
        if state.agent_runs.is_being_deleted(&id) {
            return Err(ApiError::conflict("Agent removal is in progress."));
        }
        require_idle(&guard, &id)?;
        for helper in guard.agent_helpers(&id) {
            require_idle(&guard, &helper)?;
        }
        guard.agent_lifecycle.resets.get(&id).cloned()
    };
    let (review, private_ids) = inspect(&state, &id).await?;
    if let Some(reason) = review.reset_blocked {
        return Err(ApiError::conflict(reason));
    }
    if review.reset_token.as_ref() != Some(&input.reset_token)
        || review.personality_revision.as_ref() != Some(&input.personality_revision)
    {
        return Err(ApiError::conflict(
            "This agent changed. Review its current memory and personality before resetting.",
        ));
    }
    let mut record = match previous.filter(|previous| previous.stage != ResetStage::Complete) {
        Some(record) => record,
        None => {
            let record = ResetRecord {
                token: input.reset_token,
                stage: ResetStage::Memory,
                private_ids,
                main_session_id: new_chat_session_id(),
            };
            save_stage(&state, &id, &record).await?;
            record
        }
    };
    if record.stage == ResetStage::Memory {
        erase_memory(&state.daemon, &id, Some(&record.private_ids))
            .await
            .map_err(|reason| {
                ApiError::service_unavailable(format!(
                    "Reset incomplete. {reason} Resume reset to continue."
                ))
            })?;
        record.stage = ResetStage::Personality;
        record.private_ids.clear();
        save_stage(&state, &id, &record).await?;
    }
    personality::reset_locked(&state, &id, &input.personality_revision).await
        .map_err(|error| ApiError::service_unavailable(format!(
            "Memory cleanup finished. Personality still needs verification. {} Resume reset to continue.", error.message()
        )))?;
    finish_reset(&state, &id, record).await
}

async fn save_stage(state: &AppState, id: &str, record: &ResetRecord) -> Result<(), ApiError> {
    let mut guard = state.daemon.write().await;
    if record.stage == ResetStage::Personality {
        guard.clear_memory_history(id, false);
    }
    let previous = guard
        .agent_lifecycle
        .resets
        .insert(id.into(), record.clone());
    if let Err(error) = guard.control_plane_persist_request().save().await {
        if !crate::control_plane_store::is_durability_uncertain(&error) {
            if let Some(previous) = previous {
                guard.agent_lifecycle.resets.insert(id.into(), previous);
            } else {
                guard.agent_lifecycle.resets.remove(id);
            }
        }
        return Err(ApiError::service_unavailable(match record.stage {
            ResetStage::Memory => "Reset could not start. Refresh before trying again.",
            _ => "Memory cleanup finished. Resume reset to verify its status and restore the personality.",
        }));
    }
    Ok(())
}

async fn finish_reset(
    state: &AppState,
    id: &str,
    mut record: ResetRecord,
) -> Result<AgentResetReceipt, ApiError> {
    let mut guard = state.daemon.write().await;
    // Keep the fallback in sync if the agent's personal SOUL.md disappears.
    let original = guard
        .agents
        .get(id)
        .ok_or_else(ApiError::not_found)?
        .config()
        .clone();
    let balanced = personality::balanced(&original.name);
    guard.restore_agent_config(
        id,
        personality::with_personality(original.clone(), balanced),
    );
    let prior: Vec<_> = guard
        .sessions
        .records()
        .filter(|s| s.agent_id == id && s.main_chat)
        .cloned()
        .collect();
    for mut chat in prior.iter().cloned() {
        chat.main_chat = false;
        guard.sessions.insert(chat);
    }
    let mut fresh = SessionRecord::new(
        id,
        &record.main_session_id,
        SessionKind::Chat,
        SessionOrigin::Web,
        DEFAULT_CHAT_TITLE.to_string(),
        TitleSource::FirstMessage,
        now_millis(),
    );
    fresh.main_chat = true;
    guard.sessions.insert(fresh);
    let undo = guard.agent_lifecycle.personality_undo.remove(id);
    let traits = guard
        .personality_growth
        .get_mut(id)
        .map(|growth| std::mem::take(&mut growth.traits));
    record.stage = ResetStage::Complete;
    guard
        .agent_lifecycle
        .resets
        .insert(id.into(), record.clone());
    if let Err(error) = guard.control_plane_persist_request().save().await {
        if !crate::control_plane_store::is_durability_uncertain(&error) {
            if let (Some(growth), Some(traits)) = (guard.personality_growth.get_mut(id), traits) {
                growth.traits = traits;
            }
            if let Some(undo) = undo {
                guard
                    .agent_lifecycle
                    .personality_undo
                    .insert(id.into(), undo);
            }
            guard.restore_agent_config(id, original);
            guard.sessions.remove(id, &record.main_session_id);
            for chat in prior {
                guard.sessions.insert(chat);
            }
            record.stage = ResetStage::Personality;
            guard.agent_lifecycle.resets.insert(id.into(), record);
        }
        return Err(ApiError::service_unavailable("Memory and personality were reset. Refresh to verify the new chat, then resume if needed."));
    }
    for chat in &prior {
        guard.publish_session_event(id, &chat.id, LiveEventBody::SessionUpdated);
    }
    guard.publish_session_event(id, &record.main_session_id, LiveEventBody::SessionCreated);
    Ok(receipt(&record))
}

async fn disconnect_accounts(state: &AppState, id: &str) -> Result<(), ApiError> {
    let calendars: Vec<_> = state
        .daemon
        .read()
        .await
        .calendar_connectors
        .values()
        .filter(|record| record.agent_id == id && record.deleted_at_ms.is_none())
        .map(|record| record.id.clone())
        .collect();
    for connector in calendars {
        state
            .calendar
            .disconnect(id, &connector)
            .await
            .map_err(|_| {
                ApiError::service_unavailable(
                    "Calendar cleanup is incomplete. The agent is still available. Retry deletion.",
                )
            })?;
    }
    state.mail.disconnect_for_removal(id).await.map_err(|_| {
        ApiError::service_unavailable(
            "Mailbox cleanup is incomplete. The agent is still available. Retry deletion.",
        )
    })
}

pub(super) async fn erase(state: AppState, id: String) -> Response {
    let _deleting = state.agent_runs.begin_agent_deletion(&id);
    let (targets, resume) = {
        let _transaction = state.agent_runs.control_plane_transaction().await;
        let guard = state.daemon.read().await;
        let mut targets = guard.agent_helpers(&id);
        targets.push(id.clone());
        let resume = !guard.agents.contains_key(&id)
            && guard
                .pending_history_deletions
                .iter()
                .any(|d| d.agent_id == id && d.session_id.is_none());
        if !resume {
            for target in &targets {
                let Some(runtime) = guard.agents.get(target) else {
                    return ApiError::not_found().into_response();
                };
                if crate::steward::is_steward_config(runtime.config()) {
                    return ApiError::conflict("The workspace steward cannot be deleted")
                        .into_response();
                }
                if guard
                    .community_bundles
                    .iter()
                    .any(|bundle| bundle.agent_id == *target)
                {
                    return ApiError::conflict(
                        "Remove owned community bundles before deleting this agent",
                    )
                    .into_response();
                }
                if guard.agent_work_in_progress(target) {
                    return super::delete_agent_error(super::ConnectorManagerError::AgentBusy);
                }
            }
        }
        (targets, resume)
    };
    if !resume {
        let _helper_guards: Vec<_> = targets
            .iter()
            .filter(|target| **target != id)
            .map(|target| state.agent_runs.begin_agent_deletion(target))
            .collect();
        for target in &targets {
            if let Err(error) = disconnect_accounts(&state, target).await {
                return error.into_response();
            }
            let native = state
                .daemon
                .read()
                .await
                .discord_connectors
                .values()
                .filter(|c| c.agent_id == *target && c.deleted_at_ms.is_none())
                .map(|c| c.id.clone())
                .collect::<Vec<_>>();
            for connector in native {
                if let Err(error) = state.discord.delete(target.clone(), connector).await {
                    return super::discord::manager_error(error);
                }
            }
            if let Err(error) = state.connector_manager.delete_agent(target.clone()).await {
                return super::delete_agent_error(error);
            }
        }
    }

    let history = state.daemon.read().await.history.clone();
    if resume {
        history.retry_agent_deletion(&id);
    }
    let transactions = state.agent_runs.control_plane_transactions();
    let _flush = history
        .flush_once(&state.daemon, &transactions, now_millis())
        .await;
    let guard = state.daemon.read().await;
    if targets.iter().any(|target| {
        guard.agents.contains_key(target)
            || guard
                .pending_history_deletions
                .iter()
                .any(|d| d.agent_id == *target && d.session_id.is_none())
    }) {
        return ApiError::service_unavailable(
            "The agent left the roster. Local history or private memory cleanup is still pending. Resume cleanup under Archived agents."
        ).into_response();
    }
    json_response(StatusCode::OK, &super::DeleteResponse { deleted: true })
}
