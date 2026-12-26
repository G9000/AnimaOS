//! A new agent opens its own conversation, once, and then gets to know the owner.
use super::*;
use anima_core::{DataValue, MessageRole, ModelGenerateRequest};
use serde_json::{json, Value};

use crate::agent_runs::test_support::{Gate, ScriptedModel, Step};
use crate::control_plane_store::{load_control_plane_snapshot, ControlPlaneStoreConfig};
use crate::history::conformance::FlakyHistoryStore;
use crate::history::HistoryService;
use crate::runs::{RunRecord, RunStatus};

const OWNER_ORIGIN: &str = "http://localhost:4200";
const HELLO: &str = "Hello, I am Companion. What would you like help with?";
const GREETING_RULE: &str = "You are opening this conversation.";
const INTRODUCTION_RULE: &str = "still getting to know the owner. Their request always comes first";
const REMEMBER_RULE: &str = "use core_memory to save what they clearly tell you";

type Shared = Arc<RwLock<DaemonState>>;

fn app(model: Arc<ScriptedModel>, tools: &[&str]) -> (axum::Router, Shared, String) {
    let mut daemon = DaemonState::with_model_adapter(model);
    let mut config = test_config("companion");
    config.tools = Some(
        crate::tools::ToolRegistry::new()
            .resolve_descriptors(tools.iter().copied())
            .unwrap(),
    );
    let agent = daemon.create_agent(config).unwrap().state.id;
    let state = Arc::new(RwLock::new(daemon));
    (router(state.clone(), DaemonConfig::default()), state, agent)
}

fn request(method: &str, uri: &str, origin: &str, body: Option<Value>) -> Request<Body> {
    let builder = crate::routes::owner_test_support::authenticate(
        Request::builder()
            .method(method)
            .uri(uri)
            .header("host", "127.0.0.1:8080")
            .header("idempotency-key", uuid::Uuid::new_v4().to_string())
            .header("origin", origin),
    );
    match body {
        Some(body) => builder
            .header("content-type", "application/json")
            .body(Body::from(body.to_string())),
        None => builder.body(Body::empty()),
    }
    .unwrap()
}

async fn send(app: &axum::Router, method: &str, uri: &str, body: Option<Value>) -> (u16, Value) {
    let response = app
        .clone()
        .oneshot(request(method, uri, OWNER_ORIGIN, body))
        .await
        .unwrap();
    let status = response.status().as_u16();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let body = serde_json::from_slice(&bytes)
        .unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&bytes).into_owned()));
    (status, body)
}

async fn welcome(app: &axum::Router, agent: &str) -> (u16, Value) {
    send(app, "POST", &format!("/api/agents/{agent}/welcome"), None).await
}

async fn ended(state: &Shared, run_id: &str) -> RunRecord {
    for _ in 0..500 {
        if let Some(run) = state.read().await.runs.get(run_id) {
            if run.status.is_terminal() && (run.terminal_published || run.error.is_some()) {
                return run.clone();
            }
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("run {run_id} never ended");
}

/// Welcomes the agent and waits for the greeting; returns the main chat's id.
async fn greeted(app: &axum::Router, state: &Shared, agent: &str) -> String {
    let (status, body) = welcome(app, agent).await;
    assert_eq!(status, 202, "{body}");
    assert_eq!(body["status"], "started");
    let run = ended(state, body["runId"].as_str().unwrap()).await;
    assert_eq!(run.status, RunStatus::Completed, "{:?}", run.error);
    body["sessionId"].as_str().unwrap().to_string()
}

async fn say(app: &axum::Router, state: &Shared, agent: &str, session: &str, text: &str) {
    let uri = format!("/api/agents/{agent}/sessions/{session}/runs");
    let (status, body) = send(app, "POST", &uri, Some(json!({ "text": text }))).await;
    assert_eq!(status, 202, "{body}");
    let run = ended(state, body["run"]["id"].as_str().unwrap()).await;
    assert_eq!(run.status, RunStatus::Completed, "{:?}", run.error);
}

async fn transcript(app: &axum::Router, agent: &str, session: &str) -> Vec<(String, String)> {
    let uri = format!("/api/agents/{agent}/sessions/{session}/messages?includeHidden=true");
    let (status, body) = send(app, "GET", &uri, None).await;
    assert_eq!(status, 200, "{body}");
    body["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|message| {
            (
                message["role"].as_str().unwrap().to_string(),
                message["text"].as_str().unwrap_or_default().to_string(),
            )
        })
        .collect()
}

fn roles(request: &ModelGenerateRequest) -> Vec<MessageRole> {
    request
        .messages
        .iter()
        .map(|message| message.role)
        .collect()
}

#[tokio::test]
async fn the_greeting_comes_first_and_shows_no_owner_message_anywhere() {
    let model = ScriptedModel::new(vec![Step::Text(vec![
        "Hello, I am Companion. ",
        "What would you like help with?",
    ])]);
    let (app, state, agent) = app(model.clone(), &["calculate", "memory_add", "write_file"]);
    let store = Arc::new(FlakyHistoryStore::new());
    state
        .write()
        .await
        .set_history(HistoryService::new(store.clone()));
    let session = greeted(&app, &state, &agent).await;

    assert_eq!(
        transcript(&app, &agent, &session).await,
        [("assistant".to_string(), HELLO.to_string())]
    );
    let cue = model.requests()[0].messages[0].content.text.clone();
    let history = state.read().await.history.clone();
    history
        .flush_once(&state, &tokio::sync::Mutex::new(()), 1)
        .await
        .unwrap();
    let base = format!("/api/agents/{agent}/sessions/{session}");
    let mut public = Vec::new();
    for path in ["", "/messages?includeHidden=true", "/export", "/runs"] {
        let (status, body) = send(&app, "GET", &format!("{base}{path}"), None).await;
        assert_eq!(status, 200, "{path}: {body}");
        public.push(body.to_string());
    }
    assert!(public[2].contains(HELLO));
    let (_, runs) = send(&app, "GET", &format!("{base}/runs"), None).await;
    assert_eq!(runs["runs"].as_array().unwrap().len(), 1);
    assert_eq!(runs["runs"][0]["input"]["text"], "");
    let guard = state.read().await;
    let saved = guard.agents[&agent].snapshot();
    public.push(serde_json::to_string(&saved.messages).unwrap());
    public.push(serde_json::to_string(&saved.events).unwrap());
    for text in &public {
        assert!(!text.contains(&cue), "{text}");
        assert!(!text.contains(GREETING_RULE), "{text}");
    }
    assert_eq!(saved.messages.len(), 1);
}

#[tokio::test]
async fn the_greeting_is_offered_no_tools_and_gets_its_own_instruction() {
    let model = ScriptedModel::new(vec![Step::Text(vec![HELLO])]);
    let (app, state, agent) = app(model.clone(), &["calculate", "memory_add", "write_file"]);
    greeted(&app, &state, &agent).await;
    let requests = model.requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(roles(&requests[0]), [MessageRole::User]);
    assert!(requests[0].system.contains(GREETING_RULE));
    assert!(!requests[0].system.contains(INTRODUCTION_RULE));
    assert!(!requests[0].system.contains("core_memory"));
    assert!(model.configs()[0].tools.iter().flatten().next().is_none());
}

#[tokio::test]
async fn the_greeting_knows_what_the_owner_already_saved() {
    let model = ScriptedModel::new(vec![Step::Text(vec!["Hello Sam."])]);
    let (app, state, agent) = app(model.clone(), &["memory_add"]);
    let dir = tempfile::tempdir().unwrap();
    state
        .write()
        .await
        .set_memory_store(Some(crate::memory_store::MemoryStoreConfig::Json(
            dir.path().join("memory.json"),
        )));
    let uri = format!("/api/agents/{agent}/core-memory/user");
    let (status, saved) = send(&app, "POST", &uri, Some(json!({ "text": "Call me Sam" }))).await;
    assert!(status < 300, "{saved}");
    greeted(&app, &state, &agent).await;
    assert!(model.requests()[0].system.contains("Call me Sam"));
}

#[tokio::test]
async fn a_second_call_and_a_restart_find_it_done() {
    let model = ScriptedModel::new(vec![Step::Text(vec![HELLO])]);
    let (app, state, agent) = app(model.clone(), &[]);
    let dir = tempfile::tempdir().unwrap();
    let store = ControlPlaneStoreConfig::Json(dir.path().join("state.json"));
    state
        .write()
        .await
        .set_control_plane_store(Some(store.clone()));
    let session = greeted(&app, &state, &agent).await;
    let done = json!({ "status": "done", "sessionId": session });
    assert_eq!(welcome(&app, &agent).await, (200, done.clone()));

    let saved = load_control_plane_snapshot(&store).await.unwrap().unwrap();
    let mut restored = DaemonState::with_model_adapter(model.clone());
    restored.restore_control_plane_snapshot(saved).unwrap();
    let app = router(Arc::new(RwLock::new(restored)), DaemonConfig::default());
    assert_eq!(welcome(&app, &agent).await, (200, done));
    assert_eq!(
        transcript(&app, &agent, &session).await,
        [("assistant".to_string(), HELLO.to_string())]
    );
    assert_eq!(model.requests().len(), 1);
}

#[tokio::test]
async fn a_restart_in_the_middle_of_a_greeting_allows_another() {
    let gate = Gate::new();
    let model = ScriptedModel::gated(vec![Step::Text(vec![HELLO])], gate.clone());
    let (app, state, agent) = app(model.clone(), &[]);
    let dir = tempfile::tempdir().unwrap();
    let store = ControlPlaneStoreConfig::Json(dir.path().join("state.json"));
    state
        .write()
        .await
        .set_control_plane_store(Some(store.clone()));
    let (_, first) = welcome(&app, &agent).await;
    gate.entered().await;

    let saved = load_control_plane_snapshot(&store).await.unwrap().unwrap();
    let model = ScriptedModel::new(vec![Step::Text(vec![HELLO])]);
    let mut restored = DaemonState::with_model_adapter(model);
    restored.restore_control_plane_snapshot(saved).unwrap();
    let state = Arc::new(RwLock::new(restored));
    let app = router(state.clone(), DaemonConfig::default());
    let session = first["sessionId"].as_str().unwrap();
    assert!(transcript(&app, &agent, session).await.is_empty());
    assert_eq!(greeted(&app, &state, &agent).await, session);
    assert_eq!(transcript(&app, &agent, session).await.len(), 1);
}

#[tokio::test]
async fn simultaneous_calls_share_one_greeting() {
    let gate = Gate::new();
    let model = ScriptedModel::gated(vec![Step::Text(vec![HELLO])], gate.clone());
    let (app, state, agent) = app(model.clone(), &[]);
    let (first, second, third) = tokio::join!(
        welcome(&app, &agent),
        welcome(&app, &agent),
        welcome(&app, &agent)
    );
    assert_eq!(first.0, 202, "{first:?}");
    assert_eq!(first, second);
    assert_eq!(first, third);
    gate.entered().await;
    assert_eq!(welcome(&app, &agent).await, first);
    gate.release();
    ended(&state, first.1["runId"].as_str().unwrap()).await;
    assert_eq!(welcome(&app, &agent).await.0, 200);
    assert_eq!(model.requests().len(), 1);
}

#[tokio::test]
async fn a_failed_greeting_leaves_a_clean_chat_and_can_be_retried() {
    let model = ScriptedModel::new(vec![
        Step::Fail("provider unavailable"),
        Step::Text(vec!["   "]),
        Step::Text(vec![HELLO]),
    ]);
    let (app, state, agent) = app(model.clone(), &[]);
    let mut session = String::new();
    for _ in 0..2 {
        let (status, body) = welcome(&app, &agent).await;
        assert_eq!(status, 202, "{body}");
        let run = ended(&state, body["runId"].as_str().unwrap()).await;
        assert_eq!(run.status, RunStatus::Failed);
        assert_eq!(run.reply_message_id, None);
        session = body["sessionId"].as_str().unwrap().to_string();
        assert!(transcript(&app, &agent, &session).await.is_empty());
    }
    assert_eq!(greeted(&app, &state, &agent).await, session);
    assert_eq!(transcript(&app, &agent, &session).await.len(), 1);
}

#[tokio::test]
async fn a_stopped_greeting_keeps_no_partial_text() {
    let model = ScriptedModel::new(vec![Step::Hold(vec!["Hel"]), Step::Text(vec![HELLO])]);
    let (app, state, agent) = app(model.clone(), &[]);
    let (_, body) = welcome(&app, &agent).await;
    let run_id = body["runId"].as_str().unwrap();
    for _ in 0..500 {
        if !model.requests().is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let (status, stopped) = send(
        &app,
        "POST",
        &format!("/api/agents/{agent}/runs/{run_id}/stop"),
        None,
    )
    .await;
    assert!(status < 300, "{stopped}");
    assert_eq!(ended(&state, run_id).await.status, RunStatus::Cancelled);
    let session = body["sessionId"].as_str().unwrap();
    assert!(transcript(&app, &agent, session).await.is_empty());
    greeted(&app, &state, &agent).await;
}

#[tokio::test]
async fn a_message_sent_during_the_greeting_waits_its_turn() {
    let gate = Gate::new();
    let model = ScriptedModel::gated(
        vec![Step::Text(vec![HELLO]), Step::Text(vec!["Sure."])],
        gate.clone(),
    );
    let (app, state, agent) = app(model.clone(), &[]);
    let (_, body) = welcome(&app, &agent).await;
    gate.entered().await;
    let session = body["sessionId"].as_str().unwrap();
    let (status, sent) = send(
        &app,
        "POST",
        &format!("/api/agents/{agent}/sessions/{session}/runs"),
        Some(json!({ "text": "Help me plan", "mode": "steer" })),
    )
    .await;
    assert_eq!(status, 202, "{sent}");
    assert_ne!(sent["run"]["id"], body["runId"]);
    gate.release();
    gate.release();
    ended(&state, sent["run"]["id"].as_str().unwrap()).await;
    let expected = [
        ("assistant", HELLO),
        ("user", "Help me plan"),
        ("assistant", "Sure."),
    ]
    .map(|(role, text)| (role.to_string(), text.to_string()));
    assert_eq!(transcript(&app, &agent, session).await, expected);
}

#[tokio::test]
async fn an_existing_conversation_and_a_cleared_chat_are_done() {
    let model = ScriptedModel::new(vec![]);
    let (app, state, agent) = app(model.clone(), &[]);
    let (_, main) = send(
        &app,
        "POST",
        &format!("/api/agents/{agent}/main-chat"),
        None,
    )
    .await;
    let session = main["session"]["id"].as_str().unwrap().to_string();
    say(&app, &state, &agent, &session, "Hi").await;
    let done = json!({ "status": "done", "sessionId": session });
    assert_eq!(welcome(&app, &agent).await, (200, done.clone()));
    let uri = format!("/api/agents/{agent}/sessions/{session}/clear");
    let (status, cleared) = send(&app, "POST", &uri, Some(json!({}))).await;
    assert_eq!(status, 200, "{cleared}");
    assert!(transcript(&app, &agent, &session).await.is_empty());
    assert_eq!(welcome(&app, &agent).await, (200, done));
    assert_eq!(model.requests().len(), 1);
}

#[tokio::test]
async fn unknown_agents_helpers_the_steward_and_strangers_are_refused() {
    let model = ScriptedModel::new(vec![]);
    let (app, state, agent) = app(model.clone(), &[]);
    let (helper, steward) = {
        let mut guard = state.write().await;
        let mut helper = test_config("helper");
        let settings = helper.settings.as_mut().unwrap();
        settings
            .additional
            .insert("workspaceRole".into(), DataValue::String("helper".into()));
        settings
            .additional
            .insert("parentAgentId".into(), DataValue::String(agent.clone()));
        let mut steward = test_config("steward");
        steward.settings.as_mut().unwrap().additional.insert(
            crate::steward::AGENT_KIND.into(),
            DataValue::String(crate::steward::STEWARD_KIND.into()),
        );
        (
            guard.create_agent(helper).unwrap().state.id,
            guard.create_agent(steward).unwrap().state.id,
        )
    };
    assert_eq!(welcome(&app, "missing").await.0, 404);
    assert_eq!(welcome(&app, &helper).await.0, 409);
    assert_eq!(welcome(&app, &steward).await.0, 409);
    let uri = format!("/api/agents/{agent}/welcome");
    let response = app
        .clone()
        .oneshot(request("POST", &uri, "https://untrusted.example", None))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    let guard = state.read().await;
    assert_eq!(guard.sessions.records().count(), 0);
    drop(guard);
    let response = app
        .oneshot(request("POST", &uri, OWNER_ORIGIN, None))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::ACCEPTED);
    assert_eq!(response.headers()["cache-control"], "no-store");
}

#[tokio::test]
async fn the_introduction_lasts_three_owner_turns_and_requests_stay_valid() {
    let model = ScriptedModel::new(vec![Step::Text(vec![HELLO])]);
    let (app, state, agent) = app(model.clone(), &["memory_add"]);
    let session = greeted(&app, &state, &agent).await;
    for text in [
        "I am Sam",
        "I need help with travel",
        "Short answers",
        "Thanks",
    ] {
        say(&app, &state, &agent, &session, text).await;
    }
    let requests = model.requests();
    assert_eq!(requests.len(), 5);
    for (index, request) in requests.iter().enumerate().skip(1) {
        let open = index <= 3;
        assert_eq!(request.system.contains(INTRODUCTION_RULE), open, "{index}");
        assert_eq!(request.system.contains(REMEMBER_RULE), open, "{index}");
        assert!(!request.system.contains(GREETING_RULE), "{index}");
        let expected: Vec<_> = [MessageRole::User, MessageRole::Assistant]
            .into_iter()
            .cycle()
            .take(index * 2 + 1)
            .collect();
        assert_eq!(roles(request), expected, "{index}");
        assert_eq!(request.messages[1].content.text, HELLO);
        assert_eq!(request.messages[0], {
            let mut cue = requests[0].messages[0].clone();
            cue.room_id = request.messages[0].room_id.clone();
            cue
        });
    }
    let saved = serde_json::to_string(&state.read().await.agents[&agent].snapshot()).unwrap();
    assert!(!saved.contains(INTRODUCTION_RULE));
    assert!(!saved.contains(REMEMBER_RULE));
}

#[tokio::test]
async fn without_a_memory_tool_the_introduction_does_not_ask_to_save() {
    let model = ScriptedModel::new(vec![Step::Text(vec![HELLO])]);
    let (app, state, agent) = app(model.clone(), &["calculate"]);
    let session = greeted(&app, &state, &agent).await;
    say(&app, &state, &agent, &session, "I am Sam").await;
    let system = &model.requests()[1].system;
    assert!(system.contains(INTRODUCTION_RULE));
    assert!(system.contains("only after it is saved"));
    assert!(!system.contains(REMEMBER_RULE));
}

#[tokio::test]
async fn other_conversations_never_carry_the_introduction() {
    let model = ScriptedModel::new(vec![Step::Text(vec![HELLO])]);
    let (app, state, agent) = app(model.clone(), &["memory_add"]);
    greeted(&app, &state, &agent).await;
    let uri = format!("/api/agents/{agent}/sessions");
    let (_, other) = send(&app, "POST", &uri, Some(json!({}))).await;
    let other = other["session"]["id"].as_str().unwrap();
    say(&app, &state, &agent, other, "Hi").await;
    assert!(!model.requests()[1].system.contains(INTRODUCTION_RULE));
}

#[tokio::test]
async fn the_first_answer_still_names_the_chat() {
    let model = ScriptedModel::with_secondary(
        vec![Step::Text(vec![HELLO])],
        vec![Step::Text(vec!["Lisbon trip"])],
    );
    let (app, state, agent) = app(model.clone(), &[]);
    state.write().await.set_generated_titles(true);
    let session = greeted(&app, &state, &agent).await;
    assert!(model.secondary_requests().is_empty());
    say(&app, &state, &agent, &session, "Plan a week in Lisbon").await;
    for _ in 0..500 {
        if state
            .read()
            .await
            .sessions
            .get(&agent, &session)
            .unwrap()
            .title
            == "Lisbon trip"
        {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("the chat kept its first title");
}
