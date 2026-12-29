use super::*;
use axum::{body::to_bytes, http::StatusCode, response::Response, Router};
use base64::{engine::general_purpose::STANDARD, Engine};
use futures::StreamExt;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tower::ServiceExt;

const SESSION: &str = "chat:speech";
const REPLY: &str = "reply-1";

fn body(text: &str, voice: &str) -> Value {
    json!({
        "operationId": uuid::Uuid::new_v4(),
        "messageId": REPLY,
        "textSha256": hex::encode(Sha256::digest(text)),
        "consent": true,
        "voice": voice,
    })
}

fn url(agent: &str) -> String {
    format!("/api/agents/{agent}/sessions/chat%3Aspeech/voice/talk")
}

async fn post(app: &Router, path: &str, body: &Value) -> Response {
    let result = app
        .clone()
        .oneshot(request("POST", path, body.to_string(), true))
        .await
        .unwrap();
    assert_eq!(result.headers()["cache-control"], "no-store");
    result
}

async fn frames(response: Response) -> Vec<Value> {
    assert_eq!(response.status(), StatusCode::OK);
    assert!(response.headers()["content-type"]
        .to_str()
        .unwrap()
        .starts_with("text/event-stream"));
    let bytes = to_bytes(response.into_body(), 16 * 1024 * 1024)
        .await
        .unwrap();
    std::str::from_utf8(&bytes)
        .unwrap()
        .lines()
        .filter_map(|line| line.strip_prefix("data:"))
        .map(|line| serde_json::from_str(line.trim()).unwrap())
        .collect()
}

#[tokio::test]
async fn talk_only_reads_the_exact_visible_reply_in_the_owner_chat() {
    let (state, agent) = fixture().await;
    let store = state.read().await.history.store();
    let cloud = FakePort::new(0);
    let app = crate::app::app_with_state_and_speech(
        state,
        crate::app::DaemonConfig::default(),
        service(cloud.clone()),
    );
    let path = url(&agent);
    for endpoint in [&path, &format!("{path}/warm")] {
        let denied = app
            .clone()
            .oneshot(request("POST", endpoint, "{}".into(), false))
            .await
            .unwrap();
        assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    }
    for (field, value, expected) in [
        ("voice", json!("alloy"), StatusCode::BAD_REQUEST),
        ("voice", json!(null), StatusCode::BAD_REQUEST),
        ("provider", json!("openai"), StatusCode::BAD_REQUEST),
        ("consent", json!(false), StatusCode::BAD_REQUEST),
        ("text", json!("Injected audio"), StatusCode::BAD_REQUEST),
        ("textSha256", json!("invalid"), StatusCode::BAD_REQUEST),
        ("textSha256", json!("0".repeat(64)), StatusCode::NOT_FOUND),
        ("messageId", json!("other"), StatusCode::NOT_FOUND),
        ("operationId", json!("bad"), StatusCode::BAD_REQUEST),
    ] {
        let mut input = body(TEXT, "browser");
        input[field] = value;
        assert_eq!(
            post(&app, &path, &input).await.status(),
            expected,
            "{field}"
        );
    }
    assert_eq!(
        post(&app, &url("other"), &body(TEXT, "browser"))
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    let original = format!(
        "It works. Review the changes in chat.\n\n{}",
        "private details ".repeat(2400)
    );
    let mut row = store
        .get_message(&agent, SESSION, REPLY)
        .await
        .unwrap()
        .unwrap();
    row.message.content.text = original.clone();
    store.upsert_messages(&[row.clone()]).await.unwrap();
    let input = body(&original, "browser");
    let output = frames(post(&app, &path, &input).await).await;
    assert_eq!(
        output,
        vec![
            json!({"type":"start", "sampleRate":null,"text":"It works. Review the changes in chat."}),
            json!({"type":"done","bytes":0}),
        ]
    );
    assert_eq!(
        post(&app, &path, &input).await.status(),
        StatusCode::CONFLICT
    );
    row.hidden = true;
    store.upsert_messages(&[row]).await.unwrap();
    assert_eq!(
        post(&app, &path, &body(&original, "browser"))
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(cloud.calls.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn withdrawn_reply_cancelled_stream_and_dropped_reader_release_the_lease() {
    use crate::speech::talk::{BrowserVoice, TalkFrame, TalkVoice};
    for change in ["mutation", "cancel", "drop"] {
        let (state, agent) = fixture().await;
        let service = service(FakePort::new(0));
        let operation = uuid::Uuid::new_v4();
        let mut stream = Box::pin(
            service
                .talk(
                    state.clone(),
                    agent.clone(),
                    SESSION.into(),
                    operation,
                    REPLY.into(),
                    Sha256::digest(TEXT).into(),
                    TalkVoice::Browser(BrowserVoice::Browser),
                )
                .await
                .unwrap(),
        );
        assert!(matches!(stream.next().await, Some(TalkFrame::Start { .. })));
        assert_eq!(service.outputs.available_permits(), MAX_ACTIVE - 1);
        match change {
            "mutation" => state
                .read()
                .await
                .history
                .store()
                .delete_session(&agent, SESSION)
                .await
                .unwrap(),
            "cancel" => service.cancel(&agent, SESSION, operation).unwrap(),
            _ => (),
        }
        if change != "drop" {
            assert!(matches!(stream.next().await, Some(TalkFrame::Error)));
            assert!(stream.next().await.is_none());
        }
        drop(stream);
        assert_eq!(service.outputs.available_permits(), MAX_ACTIVE);
        terminal(&service).await;
    }
}

#[tokio::test]
async fn cancel_before_talk_rejects_warm_and_reply_and_never_uses_cloud() {
    let (state, agent) = fixture().await;
    let cloud = FakePort::new(0);
    let cache = tempfile::tempdir().unwrap();
    let service =
        service(cloud.clone()).with_local_models(cache.path().join("k"), cache.path().join("m"));
    let app = crate::app::app_with_state_and_speech(
        state,
        crate::app::DaemonConfig::default(),
        service.clone(),
    );
    let path = url(&agent);
    let op = uuid::Uuid::new_v4();
    service.cancel(&agent, SESSION, op).unwrap();
    let mut input = body(TEXT, "US_Emma");
    input["operationId"] = json!(op);
    assert_eq!(
        post(&app, &path, &input).await.status(),
        StatusCode::CONFLICT
    );
    assert_eq!(
        post(&app, &format!("{path}/warm"), &json!({"operationId":op}))
            .await
            .status(),
        StatusCode::CONFLICT
    );
    assert_eq!(
        post(&app, &format!("{path}/warm"), &input).await.status(),
        StatusCode::BAD_REQUEST
    );
    let output = frames(post(&app, &path, &body(TEXT, "US_Emma")).await).await;
    assert_eq!(output.last(), Some(&json!({"type":"error"})));
    assert_eq!(cloud.calls.load(Ordering::SeqCst), 0);
    assert_eq!(std::fs::read_dir(cache.path()).unwrap().count(), 0);
}

#[tokio::test]
#[ignore = "uses already installed Ming and Kokoro packs with no downloads"]
async fn offline_talk_streams_real_ming_and_kokoro_from_a_saved_reply() {
    let (state, agent) = fixture().await;
    let cloud = FakePort::new(0);
    let service = service(cloud.clone()).with_local_models(
        std::env::var_os("ANIMAOS_KOKORO_TEST_DIR").unwrap().into(),
        std::env::var_os("ANIMAOS_MING_TEST_DIR").unwrap().into(),
    );
    let ming = service.models.as_ref().unwrap().ming.clone();
    let app =
        crate::app::app_with_state_and_speech(state, crate::app::DaemonConfig::default(), service);
    let path = url(&agent);
    let warm = post(
        &app,
        &format!("{path}/warm"),
        &json!({"operationId":uuid::Uuid::new_v4()}),
    )
    .await;
    assert_eq!(warm.status(), StatusCode::NO_CONTENT);
    for (voice, rate) in [("US_Emma", 44100), ("bf_emma", 24000)] {
        let start = Instant::now();
        let response = post(&app, &path, &body(TEXT, voice)).await;
        assert_eq!(response.status(), StatusCode::OK);
        let mut chunks = response.into_body().into_data_stream();
        let mut total = 0;
        let mut count = 0;
        let mut complete = false;
        while let Some(item) = chunks.next().await {
            let bytes = item.unwrap();
            let frame: Value = serde_json::from_str(
                std::str::from_utf8(&bytes)
                    .unwrap()
                    .trim()
                    .strip_prefix("data:")
                    .unwrap(),
            )
            .unwrap();
            assert!(!complete);
            match frame["type"].as_str().unwrap() {
                "start" => {
                    assert_eq!(frame["sampleRate"], rate);
                    assert_eq!(frame["text"], TEXT.trim());
                }
                "audio" => {
                    if total == 0 {
                        eprintln!("{voice} first PCM via owner route {:?}", start.elapsed());
                    }
                    let pcm = STANDARD.decode(frame["pcm"].as_str().unwrap()).unwrap();
                    assert!(!pcm.is_empty() && pcm.len() <= 65536 && pcm.len().is_multiple_of(2));
                    total += pcm.len();
                    count += 1;
                }
                "done" => {
                    assert_eq!(frame["bytes"], total);
                    complete = true;
                }
                _ => panic!("unexpected speech response"),
            }
        }
        assert!(complete && count > 0 && total > 1000);
        eprintln!(
            "{voice} {count} packets {total} bytes in {:?}",
            start.elapsed()
        );
    }
    ming.stop_test_worker().await;
    assert_eq!(cloud.calls.load(Ordering::SeqCst), 0);
}
