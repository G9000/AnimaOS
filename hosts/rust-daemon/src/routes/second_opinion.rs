//! The owner's second-opinion settings: off by default, and who gives the
//! opinion. Every route requires the local owner and answers
//! `Cache-Control: no-store`.
use axum::extract::{Request, State};
use axum::http::StatusCode;
use axum::response::Response;

use super::contracts::ErrorBody;
use super::http::json_response;
use super::jobs::{authorize, body, no_store};
use super::sessions::rejected;
use super::{ApiError, AppState};
use crate::chat_models::{validate_preference, ModelPreference};
use crate::second_opinion::{Reviewer, SecondOpinionSettings};

fn respond(settings: &SecondOpinionSettings) -> Response {
    no_store(json_response(StatusCode::OK, settings))
}

/// A model reviewer in its canonical form; the other choices as given.
fn validated(mut settings: SecondOpinionSettings) -> Result<SecondOpinionSettings, ApiError> {
    if let Reviewer::Model { provider, model } = &settings.reviewer {
        let checked = validate_preference(&ModelPreference::Override {
            provider: provider.clone(),
            model: model.clone(),
            reasoning_effort: None,
        })?;
        if let ModelPreference::Override {
            provider, model, ..
        } = checked
        {
            settings.reviewer = Reviewer::Model { provider, model };
        }
    }
    Ok(settings)
}

#[utoipa::path(get, path = "/api/settings/second-opinion", tag = "settings",
    responses(
        (status = 200, description = "Whether agents may offer a second opinion, and who gives it; off with the chat's own model until saved", body = SecondOpinionSettings),
        (status = 403, description = "Local owner required", body = ErrorBody)
    ))]
pub(super) async fn get_second_opinion(
    State(state): State<AppState>,
    request: Request,
) -> Response {
    if let Err(response) = authorize(&state, &request, true) {
        return response;
    }
    respond(&state.daemon.read().await.second_opinion())
}

#[utoipa::path(put, path = "/api/settings/second-opinion", tag = "settings",
    request_body = SecondOpinionSettings,
    responses(
        (status = 200, description = "Saved", body = SecondOpinionSettings),
        (status = 400, description = "An unknown or test provider, an invalid model, or an agent that cannot review", body = ErrorBody),
        (status = 403, description = "Local owner required", body = ErrorBody),
        (status = 503, description = "Could not be saved; nothing changed", body = ErrorBody)
    ))]
pub(super) async fn put_second_opinion(
    State(state): State<AppState>,
    request: Request,
) -> Response {
    if let Err(response) = authorize(&state, &request, false) {
        return response;
    }
    let input: SecondOpinionSettings = match body(&state, request).await {
        Ok(input) => input,
        Err(response) => return response,
    };
    let settings = match validated(input) {
        Ok(settings) => settings,
        Err(error) => return rejected(error),
    };
    // Keep the transaction through the save and any revert even if the HTTP
    // caller disconnects.
    let operation = tokio::spawn(async move {
        let transaction = state.agent_runs.control_plane_transaction().await;
        let (previous, persist) = {
            let mut guard = state.daemon.write().await;
            // Turning the feature off never fails over a reviewer that has
            // since been removed.
            if let (true, Reviewer::Agent { agent_id }) = (settings.enabled, &settings.reviewer) {
                if !guard
                    .agents
                    .get(agent_id)
                    .is_some_and(|agent| crate::agent_runs::is_standalone_config(agent.config()))
                {
                    return rejected(ApiError::bad_request_static(
                        "Choose one of your agents to give second opinions",
                    ));
                }
            }
            let previous = guard.set_second_opinion(Some(settings.clone()));
            (previous, guard.control_plane_persist_request())
        };
        if let Err(error) = persist.save().await {
            state.daemon.write().await.set_second_opinion(previous);
            return rejected(ApiError::service_unavailable(error.to_string()));
        }
        drop(transaction);
        respond(&settings)
    });
    operation.await.unwrap_or_else(|_| {
        rejected(ApiError::service_unavailable(
            "The second-opinion settings could not be saved".to_string(),
        ))
    })
}
