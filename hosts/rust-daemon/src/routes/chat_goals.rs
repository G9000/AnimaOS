//! Owner controls for goals recorded by the current conversation.
use super::{
    jobs::{authorize, body, no_store},
    json_response, ApiError, AppState,
};
use crate::sessions::goals::{self, GoalRequest, GoalStatus};
use axum::{
    extract::{Path, Request, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ChatGoalPatch {
    clear_generation: u64,
    expected_revision: u64,
    status: Option<GoalStatus>,
    objective: Option<String>,
    next_step: Option<String>,
}

#[utoipa::path(get, path="/api/agents/{agent_id}/sessions/{session_id}/goals", tag="sessions",
    params(("agent_id"=String,Path),("session_id"=String,Path)),
    responses((status=200,description="Goals in the current chat generation and project grant",body=serde_json::Value),
        (status=403,description="Local owner required"),(status=404,description="Conversation unavailable")))]
pub(super) async fn list(
    State(state): State<AppState>,
    Path((agent, session_id)): Path<(String, String)>,
    request: Request,
) -> Response {
    if let Err(error) = authorize(&state, &request, true) {
        return error;
    }
    let _transaction = state.agent_runs.control_plane_transaction().await;
    let state = state.daemon.read().await;
    if let Err(error) = state.ensure_profile_owned() {
        return no_store(ApiError::service_unavailable(error.to_string()).into_response());
    }
    let Some(session) = state.sessions.get(&agent, &session_id) else {
        return no_store(ApiError::not_found().into_response());
    };
    if let Err(error) = goals::binding(&state, session) {
        return no_store(ApiError::conflict(error).into_response());
    }
    let visible: Vec<_> = goals::visible(&state, session)
        .into_iter()
        .map(|goal| goal.view())
        .collect();
    no_store(json_response(
        StatusCode::OK,
        &json!({"clearGeneration":session.clear_generation,"goals":visible}),
    ))
}

#[utoipa::path(patch, path="/api/agents/{agent_id}/sessions/{session_id}/goals/{goal_id}", tag="sessions",
    params(("agent_id"=String,Path),("session_id"=String,Path),("goal_id"=String,Path)),request_body=ChatGoalPatch,
    responses((status=200,description="Saved goal revision",body=serde_json::Value),(status=400,description="Invalid patch"),
        (status=403,description="Local owner required"),(status=404,description="Conversation unavailable"),(status=409,description="Goal or chat changed"),(status=503,description="Save unavailable")))]
pub(super) async fn update(
    State(state): State<AppState>,
    Path((agent, session, id)): Path<(String, String, String)>,
    request: Request,
) -> Response {
    if let Err(error) = authorize(&state, &request, false) {
        return error;
    }
    let input: ChatGoalPatch = match body(&state, request).await {
        Ok(input) => input,
        Err(error) => return error,
    };
    let ChatGoalPatch {
        clear_generation,
        expected_revision,
        status,
        objective,
        next_step,
    } = input;
    if (status.is_none() && objective.is_none() && next_step.is_none())
        || (status.is_some_and(|value| !value.active())
            && (objective.is_some() || next_step.is_some()))
    {
        return no_store(ApiError::bad_request("Supply a goal change. Closing a goal takes only its status, revision and chat generation").into_response());
    }
    let change = match status {
        Some(GoalStatus::Completed) => GoalRequest::Complete {
            id,
            expected_revision,
        },
        Some(GoalStatus::Cancelled) => GoalRequest::Cancel {
            id,
            expected_revision,
        },
        _ => GoalRequest::Update {
            id,
            expected_revision,
            status,
            objective,
            next_step,
        },
    };
    match state
        .agent_runs
        .change_owner_goal(&agent, &session, clear_generation, change)
        .await
    {
        Ok(goal) => no_store(json_response(StatusCode::OK, &json!({"goal":goal}))),
        Err(error) => no_store(error.into_response()),
    }
}
