use super::{
    http::json_response,
    jobs::{authorize, no_store},
    AppState,
};
use crate::tools::quotes::first_task::{run, FirstTaskInput, FirstTaskResult};
use axum::{
    body::to_bytes,
    extract::{Request, State},
    http::StatusCode,
    response::Response,
};
use serde_json::json;

// Three 2 MiB documents encoded as base64, plus the request and filenames.
const MAX_BODY: usize = 8 * 1024 * 1024 + 16 * 1024;

fn error(status: StatusCode, message: &'static str) -> Response {
    no_store(json_response(status, &json!({ "error": message })))
}

#[utoipa::path(
    post, path = "/api/first-task", tag = "workspace",
    request_body = FirstTaskInput,
    responses(
        (status = 200, description = "Ephemeral local result and source evidence", body = FirstTaskResult),
        (status = 400, description = "Invalid task or unreadable files"),
        (status = 403, description = "Local owner required"),
        (status = 413, description = "Selected files exceed the request limit"),
        (status = 503, description = "Local runtime is busy or stopping")
    )
)]
pub(super) async fn start(State(state): State<AppState>, request: Request) -> Response {
    if let Err(response) = authorize(&state, &request, false) {
        return response;
    }
    let Ok(_permit) = state.run_limiter.try_acquire() else {
        return error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Anima is busy. Try again shortly.",
        );
    };
    if state.agent_runs.is_draining() {
        return error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Anima is restarting. Please reconnect.",
        );
    }
    let input = {
        let Ok(bytes) = to_bytes(request.into_body(), MAX_BODY).await else {
            return error(
                StatusCode::PAYLOAD_TOO_LARGE,
                "Choose smaller files and try again.",
            );
        };
        let Ok(input) = serde_json::from_slice::<FirstTaskInput>(&bytes) else {
            return error(
                StatusCode::BAD_REQUEST,
                "Choose a first task and its inputs.",
            );
        };
        input
    };
    let zone = state.daemon.read().await.owner_time_zone.effective();
    let today = chrono::Utc::now().with_timezone(&zone).date_naive();
    match Box::pin(run(input, today)).await {
        Ok(result) => no_store(json_response(StatusCode::OK, &result)),
        Err(message) => error(StatusCode::BAD_REQUEST, message),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        agent_runs::test_support::ScriptedModel,
        app::DaemonConfig,
        routes::{owner_test_support::authenticate, router},
        state::DaemonState,
    };
    use axum::body::Body;
    use std::sync::Arc;
    use tokio::sync::RwLock;
    use tower::ServiceExt;

    fn request(owner: bool, body: impl Into<Body>) -> Request {
        let builder = axum::http::Request::builder()
            .method("POST")
            .uri("/api/first-task")
            .header("host", "127.0.0.1:8080")
            .header("content-type", "application/json");
        let builder = if owner {
            authenticate(builder)
        } else {
            builder
        };
        builder.body(body.into()).unwrap()
    }

    #[tokio::test]
    async fn first_tasks_need_only_an_owner_and_leave_the_profile_unchanged() {
        let model = ScriptedModel::new(vec![]);
        let state = Arc::new(RwLock::new(DaemonState::with_model_adapter(model.clone())));
        let app = router(state.clone(), DaemonConfig::default());
        let before = serde_json::to_value(state.read().await.control_plane_snapshot()).unwrap();
        for (task, prompt) in [
            ("quotes", "Compare supplier quotes"),
            ("meeting", "Prepare a meeting brief"),
        ] {
            let body = json!({"task":task,"example":true,"prompt":prompt,"files":[]}).to_string();
            let response = app.clone().oneshot(request(true, body)).await.unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            assert_eq!(response.headers()["cache-control"], "no-store");
            let bytes = to_bytes(response.into_body(), 128 * 1024).await.unwrap();
            let result: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(result["task"], task);
            assert_eq!(result["example"], true);
            assert_eq!(result["checked"], true, "{result}");
            assert!(!result["sources"].as_array().unwrap().is_empty());
            assert!(!result["questions"].as_array().unwrap().is_empty());
            assert!(result.get("runId").is_none());
        }
        assert!(model.requests().is_empty() && model.secondary_requests().is_empty());
        let after = serde_json::to_value(state.read().await.control_plane_snapshot()).unwrap();
        assert_eq!(before, after);
    }

    #[tokio::test]
    async fn first_task_rejects_nonowners_and_bad_payloads_without_echoing_file_data() {
        let state = Arc::new(RwLock::new(DaemonState::new()));
        let app = router(state, DaemonConfig::default());
        for (owner, body, expected) in [
            (false, "sensitive-input".to_string(), StatusCode::FORBIDDEN),
            (true, json!({"task":"meeting","prompt":"Prepare a meeting brief","example":true,"files":[],"send":"sensitive-input"}).to_string(), StatusCode::BAD_REQUEST),
            (true, "x".repeat(MAX_BODY + 1), StatusCode::PAYLOAD_TOO_LARGE),
        ] {
            let response = app.clone().oneshot(request(owner, body)).await.unwrap();
            assert_eq!(response.status(), expected);
            let bytes = to_bytes(response.into_body(), 4096).await.unwrap();
            assert!(!String::from_utf8_lossy(&bytes).contains("sensitive-input"));
        }
    }
}
