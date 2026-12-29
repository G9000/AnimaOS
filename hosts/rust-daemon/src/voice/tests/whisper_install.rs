use super::*;
use axum::{
    body::{to_bytes, Body},
    http::{Request, StatusCode},
    response::Response,
    Router,
};
use serde_json::{json, Value};
use tower::ServiceExt;

const PACK: &str = "/api/voice/whisper";
const CAPABILITIES: &str = "/api/voice/local/capabilities";
const BYTES: usize = 82_653_683;

fn router(state: &SharedDaemonState, service: VoiceService) -> Router {
    crate::app::app_with_state_and_voice(state.clone(), Default::default(), service)
}

async fn call(
    app: &Router,
    method: &str,
    path: &str,
    body: impl Into<Body>,
    owner: bool,
) -> Response {
    let mime = if path.contains("/dictation/")
        || (path.contains("/preview/") && !path.ends_with("/check"))
    {
        "audio/wav"
    } else {
        "application/json"
    };
    let mut builder = Request::builder()
        .method(method)
        .uri(path)
        .header("host", "127.0.0.1:8080")
        .header("content-type", mime);
    if owner {
        builder = crate::routes::owner_test_support::authenticate(
            builder.header("origin", "http://localhost:4200"),
        );
    }
    let response = app
        .clone()
        .oneshot(builder.body(body.into()).unwrap())
        .await
        .unwrap();
    if owner {
        assert_eq!(response.headers()["cache-control"], "no-store");
    }
    response
}

async fn data(response: Response) -> Value {
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 32768).await.unwrap();
    assert_eq!(
        status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&bytes)
    );
    serde_json::from_slice(&bytes).unwrap()
}

async fn get(app: &Router, path: &str) -> Value {
    data(call(app, "GET", path, Body::empty(), true).await).await
}

#[tokio::test]
async fn only_owner_consent_can_install_and_checks_never_download() {
    let (temp, state, agent, _) = fixture().await;
    let cache = temp.0.join("models");
    let app = router(&state, VoiceService::with_whisper(Some(cache.clone())));
    for method in ["GET", "POST"] {
        assert_eq!(
            call(&app, method, PACK, r#"{"consent":true}"#, false)
                .await
                .status(),
            StatusCode::FORBIDDEN
        );
    }
    for body in [
        "{}",
        r#"{"consent":false}"#,
        r#"{"consent":true,"url":"invalid"}"#,
        r#"{"consent":true,"path":"other"}"#,
        r#"{"consent":true,"model":"other"}"#,
        r#"{"consent":true,"consent":true}"#,
    ] {
        assert_eq!(
            call(&app, "POST", PACK, body, true).await.status(),
            StatusCode::BAD_REQUEST
        );
    }
    assert_eq!(
        get(&app, PACK).await,
        json!({
            "model":"whisper-base","status":"not_installed","downloadBytes":BYTES,"downloadedBytes":0
        })
    );
    let expected = json!({"version":1, "provider":"local", "model":"whisper-base", "available":false, "reason":"disabled"});
    assert_eq!(get(&app, CAPABILITIES).await, expected);
    assert_eq!(
        get(
            &app,
            &format!("/api/agents/{agent}/sessions/chat%3Avoice/voice")
        )
        .await,
        expected
    );
    for suffix in ["", "/check"] {
        let path = format!("/api/voice/local/preview/{}{suffix}", uuid::Uuid::new_v4());
        assert_eq!(
            call(&app, "POST", &path, WAV, true).await.status(),
            StatusCode::SERVICE_UNAVAILABLE
        );
    }
    assert!(!cache.exists());
    let folder = cache.join("whisper-base-q8_0");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("ggml-base-q8_0.bin"), b"incomplete").unwrap();
    assert_eq!(get(&app, PACK).await["status"], "not_installed");
    assert_eq!(get(&app, CAPABILITIES).await["reason"], "unavailable");
    assert_eq!(std::fs::read_dir(folder).unwrap().count(), 1);
}

#[tokio::test]
async fn settings_respect_manual_providers_and_an_unavailable_cache() {
    let (_temp, state, _, _) = fixture().await;
    let api = FakePort::new(1);
    for (voice, expected) in [
        (VoiceService::disabled(), "managed"),
        (VoiceService::configured_local(None), "managed"),
        (service(api.clone()), "managed"),
        (VoiceService::with_whisper(None), "unavailable"),
    ] {
        let app = router(&state, voice);
        let before = get(&app, CAPABILITIES).await;
        assert_eq!(get(&app, PACK).await["status"], expected);
        assert_eq!(
            call(&app, "POST", PACK, r#"{"consent":true}"#, true)
                .await
                .status(),
            StatusCode::SERVICE_UNAVAILABLE
        );
        assert_eq!(get(&app, CAPABILITIES).await, before);
    }
    assert_eq!(api.calls.load(Ordering::SeqCst), 0);
}

fn model_root() -> PathBuf {
    PathBuf::from(
        std::env::var_os("ANIMAOS_WHISPER_TEST_DIR").expect("dedicated Whisper test cache"),
    )
}

#[tokio::test]
#[ignore = "downloads the pinned models into ANIMAOS_WHISPER_TEST_DIR"]
async fn install_whisper_from_pinned_sources_and_activate_immediately() {
    let (_temp, state, _, _) = fixture().await;
    let app = router(&state, VoiceService::with_whisper(Some(model_root())));
    let installed = data(call(&app, "POST", PACK, r#"{"consent":true}"#, true).await).await;
    assert_eq!(
        installed,
        json!({
            "model":"whisper-base","status":"ready","downloadBytes":BYTES,"downloadedBytes":BYTES
        })
    );
    assert_eq!(get(&app, PACK).await, installed);
    assert_eq!(get(&app, CAPABILITIES).await["available"], true);
    let check = format!("/api/voice/local/preview/{}/check", uuid::Uuid::new_v4());
    assert_eq!(
        call(&app, "POST", &check, Body::empty(), true)
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
}

#[tokio::test]
#[ignore = "uses the offline ANIMAOS_WHISPER_TEST_DIR and a synthetic ANIMAOS_STT_TEST_WAV"]
async fn offline_whisper_survives_restart_and_transcribes_without_sending() {
    let speech = std::fs::read(std::env::var_os("ANIMAOS_STT_TEST_WAV").unwrap()).unwrap();
    let (_temp, state, agent, attachment) = fixture_with_audio(&speech).await;
    let app = router(&state, VoiceService::with_whisper(Some(model_root())));
    assert_eq!(get(&app, PACK).await["status"], "ready");
    assert_eq!(
        get(&app, CAPABILITIES).await,
        json!({
            "version":1,"provider":"local","model":"whisper-base","available":true,"reason":"available"
        })
    );
    let preview = || format!("/api/voice/local/preview/{}", uuid::Uuid::new_v4());
    let silent = call(&app, "POST", &preview(), WAV, true).await;
    assert_eq!(silent.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let silent: Value =
        serde_json::from_slice(&to_bytes(silent.into_body(), 4096).await.unwrap()).unwrap();
    assert_eq!(silent["code"], "no_speech");
    let check_transcript = |text: &str| {
        assert!(!text.is_empty());
        if let Ok(expected) = std::env::var("ANIMAOS_STT_TEST_PHRASE") {
            assert!(text.to_lowercase().contains(&expected.to_lowercase()));
        }
    };
    for path in [
        preview(),
        format!(
            "/api/agents/{agent}/sessions/chat%3Avoice/voice/dictation/{}?language=en",
            uuid::Uuid::new_v4()
        ),
    ] {
        let draft = data(call(&app, "POST", &path, speech.clone(), true).await).await;
        check_transcript(draft.as_str().unwrap());
    }
    let path = format!("/api/agents/{agent}/sessions/chat%3Avoice/voice/transcriptions");
    let body = json!({
        "operationId": uuid::Uuid::new_v4().to_string(), "attachmentId": attachment.id,
        "provider": "local", "consent": true
    });
    let response = data(call(&app, "POST", &path, body.to_string(), true).await).await;
    assert_eq!(response["model"], "whisper-base");
    assert_eq!(response["provider"], "local");
    assert_eq!(response["attachmentId"], attachment.id);
    check_transcript(response["text"].as_str().unwrap());
    assert!(state
        .read()
        .await
        .get_agent(&agent)
        .unwrap()
        .messages
        .is_empty());
}
