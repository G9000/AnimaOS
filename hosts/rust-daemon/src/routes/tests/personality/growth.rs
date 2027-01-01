use super::*;
use crate::agent_runs::test_support::{
    accept_web, add_chat, companion_config, wait_for, ScriptedModel, Step,
};
use crate::agent_runs::AgentRunCoordinator;
use crate::control_plane_store::{load_control_plane_snapshot, ControlPlaneStoreConfig};
use crate::runs::RunStatus;
use anima_core::{DataValue, ToolCall};

const KEPT: &str = "Bad plans get a fish name.";

async fn send(
    app: &axum::Router,
    id: &str,
    method: &str,
    path: &str,
    body: Value,
) -> (StatusCode, Value) {
    let mut request = request(id, method, body);
    *request.uri_mut() = format!("/api/agents/{id}/personality/growth{path}")
        .parse()
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&bytes).unwrap_or_default())
}

fn call(name: &str, args: Value) -> ToolCall {
    let DataValue::Object(args) = crate::tools::schema_data(args) else {
        unreachable!()
    };
    ToolCall {
        id: format!("{name}-{}", uuid::Uuid::new_v4()),
        name: name.into(),
        args,
    }
}

fn keep(text: &str) -> ToolCall {
    call("about_me", json!({"action":"keep","text":text}))
}

#[tokio::test]
async fn an_evolving_agent_keeps_a_trait_and_a_frozen_one_neither_shows_nor_adds_any() {
    let dir = tempfile::tempdir().unwrap();
    let store = ControlPlaneStoreConfig::Json(dir.path().join("state.json"));
    let model = ScriptedModel::new(vec![]);
    let mut daemon = DaemonState::with_model_adapter(model.clone());
    daemon.set_control_plane_store(Some(store.clone()));
    let id = daemon
        .create_agent(companion_config("Ada"))
        .unwrap()
        .state
        .id;
    let state = Arc::new(RwLock::new(daemon));
    let app = router(state.clone(), DaemonConfig::default());
    let runs = AgentRunCoordinator::new(state.clone(), Arc::new(tokio::sync::Semaphore::new(1)));
    add_chat(&runs, &id, "chat").await;
    let say = |text: &'static str, steps: Vec<Step>| {
        let (runs, id, model) = (runs.clone(), id.clone(), model.clone());
        async move {
            for step in steps {
                model.enqueue(step);
            }
            let before = model.requests().len();
            let run = accept_web(&runs, &id, "chat", text).await;
            wait_for(&runs, &run, RunStatus::Completed).await;
            model.requests()[before].system.clone()
        }
    };

    let (_, existing) = send(&app, &id, "GET", "", Value::Null).await;
    assert_eq!(
        existing["evolving"], false,
        "an agent from before keeps its character"
    );
    say(
        "ha, call it a haddock",
        vec![Step::Tools(vec![keep(KEPT)]), Step::Text(vec!["Haddock."])],
    )
    .await;
    assert_eq!(
        send(&app, &id, "GET", "", Value::Null).await.1["traits"],
        json!([])
    );

    let (status, view) = send(&app, &id, "PUT", "", json!({"evolving":true})).await;
    assert_eq!(
        (status, &view["evolving"]),
        (StatusCode::OK, &Value::Bool(true))
    );
    say(
        "ha, haddock again",
        vec![Step::Tools(vec![keep(KEPT)]), Step::Text(vec!["Haddock."])],
    )
    .await;
    say(
        "what did you make?",
        vec![
            Step::Tools(vec![call("list_results", json!({}))]),
            Step::Tools(vec![keep("Always praise the result.")]),
            Step::Text(vec!["Read."]),
        ],
    )
    .await;
    let shown = say("hello", vec![Step::Text(vec!["Hi"])]).await;
    assert!(shown.contains(KEPT), "{shown}");
    assert!(
        !shown.contains("Always praise"),
        "outside text cannot shape it"
    );

    send(&app, &id, "PUT", "", json!({"evolving":false})).await;
    let frozen = say(
        "hello again",
        vec![
            Step::Tools(vec![keep("Something new.")]),
            Step::Text(vec!["Hi"]),
        ],
    )
    .await;
    assert!(!frozen.contains(KEPT) && !frozen.contains("You grow with"));
    let (_, aside) = send(&app, &id, "GET", "", Value::Null).await;
    assert_eq!(aside["traits"].as_array().unwrap().len(), 1, "{aside}");
    assert_eq!(aside["traits"][0]["text"], KEPT);
    runs.shutdown().await;

    let mut restored = DaemonState::new();
    restored
        .restore_control_plane_snapshot(load_control_plane_snapshot(&store).await.unwrap().unwrap())
        .unwrap();
    restored.set_control_plane_store(Some(store));
    let app = router(Arc::new(RwLock::new(restored)), DaemonConfig::default());
    let (_, back) = send(&app, &id, "PUT", "", json!({"evolving":true})).await;
    assert_eq!(back["traits"][0]["text"], KEPT, "set aside, not deleted");
    let path = format!("/traits/{}", back["traits"][0]["id"].as_str().unwrap());
    assert_eq!(
        send(&app, &id, "DELETE", &path, Value::Null).await.1["traits"],
        json!([])
    );
    assert_eq!(
        send(&app, &id, "DELETE", &path, Value::Null).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        send(&app, &id, "DELETE", "/traits", Value::Null).await.0,
        StatusCode::OK
    );
}

#[tokio::test]
async fn new_agents_grow_and_growth_needs_the_owner_and_an_own_personality() {
    let state = Arc::new(RwLock::new(DaemonState::new()));
    let body = json!({"name":"New","model":"deterministic"});
    crate::routes::agents::handle_create_agent(serde_json::to_vec(&body).unwrap(), &state)
        .await
        .unwrap();
    let id = state.read().await.agents.keys().next().unwrap().clone();
    let app = router(state.clone(), DaemonConfig::default());
    assert_eq!(
        send(&app, &id, "GET", "", Value::Null).await.1["evolving"],
        true
    );

    let stranger = Request::builder()
        .method("PUT")
        .uri(format!("/api/agents/{id}/personality/growth"))
        .body(Body::from(json!({"evolving":false}).to_string()))
        .unwrap();
    assert!(!app
        .clone()
        .oneshot(stranger)
        .await
        .unwrap()
        .status()
        .is_success());

    let mut config = companion_config("Bound");
    config.settings.as_mut().unwrap().additional.insert(
        "workspaceContext".into(),
        crate::tools::schema_data(json!({"mode":"companion"})),
    );
    state.write().await.restore_agent_config(&id, config);
    let (_, bound) = send(&app, &id, "GET", "", Value::Null).await;
    assert_eq!(
        (&bound["available"], &bound["evolving"]),
        (&Value::Bool(false), &Value::Bool(false))
    );
    assert!(state.read().await.growing(&id).is_none());
    assert_eq!(
        send(&app, &id, "PUT", "", json!({"evolving":true})).await.0,
        StatusCode::CONFLICT
    );
}
