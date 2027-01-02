use super::*;
use crate::agent_runs::AgentRunCoordinator;
use crate::memory_provider::binding::{self, PersonaSource};
use crate::state::{agent_lifecycle::PersonalityUndo, DaemonState};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Action {
    Read {},
    Change {
        revision: String,
        old_text: String,
        new_text: String,
    },
    Undo {},
}

pub(super) fn replace_undo(
    state: &mut DaemonState,
    id: &str,
    record: Option<PersonalityUndo>,
) -> Option<PersonalityUndo> {
    let records = &mut state.agent_lifecycle.personality_undo;
    match record {
        Some(record) => records.insert(id.to_owned(), record),
        None => records.remove(id),
    }
}

async fn apply(
    coordinator: AgentRunCoordinator,
    id: String,
    action: Action,
) -> Result<PersonalityView, ApiError> {
    let _transaction = coordinator.control_plane_transaction().await;
    let state = coordinator.personality_state();
    let current = snapshot(state, &id).await?;
    let config = &current.config;
    if crate::workspace_context::primary_memory(config)
        || binding::binding(config)
            .map_err(ApiError::conflict)?
            .is_some_and(|b| b.persona_source == PersonaSource::Workspace)
    {
        return Err(ApiError::conflict(
            "M.O.T.H.E.R supplies this companion's personality. Edit it there.",
        ));
    }
    if matches!(action, Action::Read {}) {
        return Ok(current.view);
    }
    if crate::agent_runs::is_helper_config(config) || state.read().await.is_agent_paused(&id) {
        return Err(ApiError::conflict(
            "Only an active standalone agent can change its personality",
        ));
    }
    if matches!(current.view.source, PersonalitySource::WorkspaceSoul) {
        return Err(ApiError::conflict(
            "Other agents share this workspace SOUL.md. Edit it in Settings.",
        ));
    }
    let (input, remember) = match action {
        Action::Change {
            revision,
            old_text,
            new_text,
        } => {
            if revision != current.view.revision {
                return Err(changed());
            }
            let text = &current.view.content;
            validate(text)?;
            let unique = !old_text.is_empty()
                && text
                    .find(&old_text)
                    .is_some_and(|i| Some(i) == text.rfind(&old_text));
            if !unique || old_text == new_text {
                return Err(ApiError::bad_request(
                    "Read again and replace one unique nonempty passage with different text",
                ));
            }
            (
                SavePersonality {
                    content: text.replacen(&old_text, &new_text, 1),
                    revision,
                },
                true,
            )
        }
        Action::Undo {} => {
            let record = state
                .read()
                .await
                .agent_lifecycle
                .personality_undo
                .get(&id)
                .cloned()
                .ok_or_else(|| {
                    ApiError::conflict("No unchanged chat personality edit remains to undo")
                })?;
            (
                SavePersonality {
                    content: record.content,
                    revision: record.revision,
                },
                false,
            )
        }
        Action::Read {} => unreachable!(),
    };
    validate(&input.content)?;
    drop(current);
    save_locked(state, id, input, remember).await
}

pub(crate) async fn execute(
    coordinator: AgentRunCoordinator,
    id: String,
    action: Action,
) -> Result<String, String> {
    let read = matches!(action, Action::Read {});
    let view = tokio::spawn(apply(coordinator, id, action))
        .await
        .map_err(|_| "Personality operation interrupted. Read again before retrying.")?
        .map_err(|error| error.message)?;
    if read {
        serde_json::to_string(&view).map_err(|error| error.to_string())
    } else {
        Ok(serde_json::json!({"message":"Personality saved. It takes effect on the next run.", "revision":view.revision}).to_string())
    }
}

#[utoipa::path(post, path = "/api/agents/{agent_id}/personality/undo", tag = "agents",
    params(("agent_id" = String, Path)),
    responses((status=200, description="Restored personality", body=PersonalityView), (status=403, description="Local owner required"), (status=409, description="No matching edit"), (status=503, description="Save unavailable")))]
pub(in crate::routes) async fn undo(
    State(state): State<AppState>,
    Path(id): Path<String>,
    request: Request,
) -> Response {
    if let Err(response) = authorize(&state, &request, false) {
        return response;
    }
    answer(
        tokio::spawn(apply(state.agent_runs, id, Action::Undo {}))
            .await
            .unwrap_or_else(|_| {
                Err(ApiError::service_unavailable(
                    "Personality undo task failed",
                ))
            }),
    )
}
