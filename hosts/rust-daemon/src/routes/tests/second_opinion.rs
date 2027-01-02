//! The owner's second-opinion settings over HTTP: owner-only, off until
//! turned on, and only reviewers that can answer.
use super::*;

use serde_json::{json, Value};

const PATH: &str = "/api/settings/second-opinion";

async fn send(app: &axum::Router, method: &str, body: Option<Value>) -> (StatusCode, Value) {
    let builder = crate::routes::owner_test_support::authenticate(
        Request::builder()
            .method(method)
            .uri(PATH)
            .header("host", "127.0.0.1:8080")
            .header("origin", "http://localhost:4200"),
    );
    let request = match body {
        Some(body) => builder
            .header("content-type", "application/json")
            .body(Body::from(body.to_string()))
            .unwrap(),
        None => builder.body(Body::empty()).unwrap(),
    };
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    assert_eq!(response.headers()["cache-control"], "no-store");
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

#[tokio::test]
async fn second_opinion_starts_off_with_the_same_model_and_saves_each_reviewer() {
    let state = Arc::new(RwLock::new(DaemonState::new()));
    let critic = state
        .write()
        .await
        .create_agent(crate::agent_runs::test_support::companion_config("Critic"))
        .unwrap()
        .state
        .id;
    let app = router(state.clone(), DaemonConfig::default());

    let (status, value) = send(&app, "GET", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        value,
        json!({"enabled": false, "reviewer": {"kind": "same_model"}})
    );

    for (given, saved) in [
        (
            json!({"enabled": true}),
            json!({"enabled": true, "reviewer": {"kind": "same_model"}}),
        ),
        (
            json!({"enabled": true, "reviewer": {"kind": "model", "provider": "Anthropic", "model": " claude-x "}}),
            json!({"enabled": true, "reviewer": {"kind": "model", "provider": "anthropic", "model": "claude-x"}}),
        ),
        (
            json!({"enabled": true, "reviewer": {"kind": "agent", "agentId": critic}}),
            json!({"enabled": true, "reviewer": {"kind": "agent", "agentId": critic}}),
        ),
    ] {
        let (status, value) = send(&app, "PUT", Some(given)).await;
        assert_eq!(status, StatusCode::OK, "{value}");
        assert_eq!(value, saved);
        assert_eq!(send(&app, "GET", None).await.1, saved);
    }

    let kept = send(&app, "GET", None).await.1;
    for body in [
        json!({"enabled": true, "reviewer": {"kind": "agent", "agentId": "nobody"}}),
        json!({"enabled": true, "reviewer": {"kind": "model", "provider": "nope", "model": "m"}}),
        json!({"enabled": true, "reviewer": {"kind": "model", "provider": "openai", "model": " "}}),
        json!({"enabled": true, "extra": 1}),
    ] {
        let (status, value) = send(&app, "PUT", Some(body.clone())).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{body}: {value}");
    }
    assert_eq!(send(&app, "GET", None).await.1, kept);

    // It can always be turned off, even once the chosen agent is gone.
    let off = json!({"enabled": false, "reviewer": {"kind": "agent", "agentId": "nobody"}});
    assert_eq!(send(&app, "PUT", Some(off)).await.0, StatusCode::OK);
}
