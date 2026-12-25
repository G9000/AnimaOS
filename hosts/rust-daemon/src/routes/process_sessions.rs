use axum::extract::{Path, Request, State};
use axum::http::StatusCode;
use axum::response::Response;
use serde::Serialize;

use super::contracts::ErrorBody;
use super::http::json_response;
use super::jobs::{authorize, no_store};
use super::sessions::rejected;
use super::{ApiError, AppState};
use crate::tools::process::live::live_sessions;

#[derive(Serialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct StopOutcome {
    stopped: bool,
    /// Every process the session started is proven gone.
    tree_gone: bool,
}

#[derive(Serialize, utoipa::ToSchema)]
pub(super) struct CancelOutcome {
    cancelled: bool,
}

#[utoipa::path(post, path = "/api/agents/{agent_id}/app-sessions/{session_id}/stop", tag = "sessions",
    params(("agent_id" = String, Path), ("session_id" = String, Path)),
    responses(
        (status = 200, description = "Stopped", body = StopOutcome),
        (status = 403, description = "Local owner required", body = ErrorBody),
        (status = 404, description = "No such session for this agent", body = ErrorBody)
    ))]
pub(super) async fn stop_app_session(
    State(state): State<AppState>,
    Path((agent_id, session_id)): Path<(String, String)>,
    request: Request,
) -> Response {
    stop_session(state, agent_id, session_id, "app-", request).await
}

#[utoipa::path(post, path = "/api/agents/{agent_id}/acp-sessions/{session_id}/stop", tag = "sessions",
    params(("agent_id" = String, Path), ("session_id" = String, Path)),
    responses(
        (status = 200, description = "Stopped", body = StopOutcome),
        (status = 403, description = "Local owner required", body = ErrorBody),
        (status = 404, description = "No such session for this agent", body = ErrorBody)
    ))]
pub(super) async fn stop_acp_session(
    State(state): State<AppState>,
    Path((agent_id, session_id)): Path<(String, String)>,
    request: Request,
) -> Response {
    stop_session(state, agent_id, session_id, "acp-", request).await
}

async fn stop_session(
    state: AppState,
    agent_id: String,
    session_id: String,
    prefix: &str,
    request: Request,
) -> Response {
    if let Err(response) = authorize(&state, &request, false) {
        return response;
    }
    if !session_id.starts_with(prefix) {
        return rejected(ApiError::not_found());
    }
    match live_sessions().stop(&agent_id, &session_id).await {
        Ok(tree_gone) => no_store(json_response(
            StatusCode::OK,
            &StopOutcome {
                stopped: true,
                tree_gone,
            },
        )),
        Err(_) => rejected(ApiError::not_found()),
    }
}

#[utoipa::path(post, path = "/api/agents/{agent_id}/acp-sessions/{session_id}/cancel", tag = "sessions",
    params(("agent_id" = String, Path), ("session_id" = String, Path)),
    responses(
        (status = 200, description = "The ACP session's turn was cancelled", body = CancelOutcome),
        (status = 403, description = "Local owner required", body = ErrorBody),
        (status = 404, description = "No such ACP session for this agent", body = ErrorBody)
    ))]
pub(super) async fn cancel_acp_session(
    State(state): State<AppState>,
    Path((agent_id, session_id)): Path<(String, String)>,
    request: Request,
) -> Response {
    if let Err(response) = authorize(&state, &request, false) {
        return response;
    }
    if !session_id.starts_with("acp-") {
        return rejected(ApiError::not_found());
    }
    match live_sessions().cancel_acp(&agent_id, &session_id).await {
        Ok(()) => no_store(json_response(
            StatusCode::OK,
            &CancelOutcome { cancelled: true },
        )),
        Err(_) => rejected(ApiError::not_found()),
    }
}
