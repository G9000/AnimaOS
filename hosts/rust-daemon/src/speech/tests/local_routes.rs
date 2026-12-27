use super::*;
use axum::{body::to_bytes, http::StatusCode, response::Response, Router};
use serde_json::{json, Value};
use sha2::Digest;
use tower::ServiceExt;

const PACK: &str = "/api/voice/kokoro";
const PREVIEW: &str = "/api/voice/kokoro/preview";

async fn setup(root: PathBuf) -> (Router, String, Arc<FakePort>) {
    setup_models(root.clone(), root.join("ming")).await
}

async fn setup_models(kokoro: PathBuf, ming: PathBuf) -> (Router, String, Arc<FakePort>) {
    let (state, agent) = fixture().await;
    let cloud = FakePort::new(8);
    let service = service(cloud.clone()).with_local_models(kokoro, ming);
    let app =
        crate::app::app_with_state_and_speech(state, crate::app::DaemonConfig::default(), service);
    (
        app,
        format!("/api/agents/{agent}/sessions/chat%3Aspeech/voice/kokoro"),
        cloud,
    )
}

async fn send(app: &Router, method: &str, path: &str, body: Value) -> Response {
    let response = app
        .clone()
        .oneshot(request(method, path, body.to_string(), true))
        .await
        .unwrap();
    assert_eq!(response.headers()["cache-control"], "no-store");
    response
}

async fn status(app: &Router) -> Value {
    pack_status(app, PACK).await
}

async fn pack_status(app: &Router, path: &str) -> Value {
    let response = send(app, "GET", path, Value::Null).await;
    assert_eq!(response.status(), StatusCode::OK);
    serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap()
}

fn reply() -> Value {
    json!({"operationId":uuid::Uuid::new_v4(), "text":TEXT, "messageId":"reply-1", "consent":true, "voice":"am_michael"})
}

#[tokio::test]
async fn local_speech_is_owner_only_and_no_clip_or_reply_installs_a_model() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("pack");
    let (app, path, cloud) = setup(root.clone()).await;
    for (method, route) in [
        ("GET", PACK),
        ("POST", PACK),
        ("POST", PREVIEW),
        ("DELETE", "/api/voice/kokoro/preview/invalid"),
        ("POST", path.as_str()),
    ] {
        let response = app
            .clone()
            .oneshot(request(method, route, String::new(), false))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
    }
    assert_eq!(
        status(&app).await,
        json!({
            "model":"Kokoro-82M-v1.0", "status":"not_installed", "downloadBytes":94_453_573, "downloadedBytes":0
        })
    );
    for body in [
        json!({}),
        json!({"consent":false}),
        json!({"consent":true,"url":"https://other.test"}),
    ] {
        assert_eq!(
            send(&app, "POST", PACK, body).await.status(),
            StatusCode::BAD_REQUEST
        );
    }
    let op = uuid::Uuid::new_v4();
    for body in [
        json!({"operationId":op, "voice":"af_heart", "text":"untrusted"}),
        json!({"operationId":op, "voice":"../bad"}),
        json!({"operationId":"bad", "voice":"af_heart"}),
    ] {
        assert_eq!(
            send(&app, "POST", PREVIEW, body).await.status(),
            StatusCode::BAD_REQUEST
        );
    }
    let sample = json!({"operationId":op, "voice":"af_heart"});
    assert_eq!(
        send(&app, "POST", PREVIEW, sample).await.status(),
        StatusCode::SERVICE_UNAVAILABLE
    );
    assert_eq!(
        send(&app, "POST", &path, reply()).await.status(),
        StatusCode::SERVICE_UNAVAILABLE
    );
    assert_eq!(cloud.calls.load(Ordering::SeqCst), 0);
    assert!(!root.exists());
}

#[tokio::test]
async fn local_generation_reuses_saved_reply_authority_and_scoped_cancellation() {
    let directory = tempfile::tempdir().unwrap();
    let (app, path, cloud) = setup(directory.path().to_owned()).await;
    for (field, value, expected) in [
        ("voice", json!("alloy"), StatusCode::BAD_REQUEST),
        ("provider", json!("openai"), StatusCode::BAD_REQUEST),
        ("consent", json!(false), StatusCode::BAD_REQUEST),
        ("text", json!("changed"), StatusCode::NOT_FOUND),
        ("messageId", json!("wrong"), StatusCode::NOT_FOUND),
    ] {
        let mut body = reply();
        body[field] = value;
        assert_eq!(send(&app, "POST", &path, body).await.status(), expected);
    }
    let mut bare = reply();
    bare.as_object_mut().unwrap().remove("voice");
    assert_eq!(
        send(&app, "POST", &path, bare).await.status(),
        StatusCode::BAD_REQUEST
    );
    let op = uuid::Uuid::new_v4();
    let cancel = format!("{PREVIEW}/{op}");
    assert_eq!(
        send(&app, "DELETE", &cancel, Value::Null).await.status(),
        StatusCode::NO_CONTENT
    );
    let sample = json!({"operationId":op, "voice":"bf_emma"});
    assert_eq!(
        send(&app, "POST", PREVIEW, sample).await.status(),
        StatusCode::CONFLICT
    );
    let mut body = reply();
    body["operationId"] = json!(op);
    assert_eq!(
        send(&app, "POST", &path, body).await.status(),
        StatusCode::SERVICE_UNAVAILABLE
    );
    let body = reply();
    let cancel = format!(
        "{}/{}",
        path.replace("/voice/kokoro", "/voice/speech"),
        body["operationId"].as_str().unwrap()
    );
    assert_eq!(
        send(&app, "DELETE", &cancel, Value::Null).await.status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        send(&app, "POST", &path, body).await.status(),
        StatusCode::CONFLICT
    );
    assert_eq!(cloud.calls.load(Ordering::SeqCst), 0);
}

fn test_dir() -> PathBuf {
    PathBuf::from(std::env::var_os("ANIMAOS_KOKORO_TEST_DIR").expect("test voice cache"))
}

#[tokio::test]
#[ignore = "downloads the pinned Kokoro pack into ANIMAOS_KOKORO_TEST_DIR"]
async fn install_kokoro_from_hugging_face() {
    let (app, _, cloud) = setup(test_dir()).await;
    let response = send(&app, "POST", PACK, json!({"consent":true})).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(status(&app).await["status"], "ready");
    assert_eq!(cloud.calls.load(Ordering::SeqCst), 0);
}

#[tokio::test]
#[ignore = "uses installed Kokoro and multilingual E5 files, no downloads"]
async fn offline_kokoro_previews_and_saved_reply_share_onnx_with_embeddings() {
    let (app, path, cloud) = setup(test_dir()).await;
    let e5 = PathBuf::from(
        std::env::var_os("ANIMAOS_PROJECT_SEARCH_OFFLINE_MODEL_DIR")
            .expect("cached multilingual E5 snapshot"),
    );
    let embeddings = crate::memory_embeddings::offline_project_runtime(&e5).unwrap();
    let embedder = embeddings.local_project_embedder().unwrap();
    assert_eq!(status(&app).await["status"], "ready");
    let mut fingerprints = std::collections::HashSet::new();
    for voice in ["af_heart", "am_michael", "bf_emma", "bm_george"] {
        let now = Instant::now();
        let sample = json!({"operationId":uuid::Uuid::new_v4(), "voice":voice});
        let response = send(&app, "POST", PREVIEW, sample).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["content-type"], "audio/wav");
        let bytes = to_bytes(response.into_body(), 5_760_044).await.unwrap();
        assert!(bytes.len() > 48_044 && bytes[44..].iter().any(|b| *b != 0));
        if let Some(output) = std::env::var_os("ANIMAOS_KOKORO_SAMPLE_DIR") {
            use std::io::Write;
            let destination = PathBuf::from(output).join(format!("{voice}.wav"));
            std::fs::File::create_new(destination)
                .unwrap()
                .write_all(&bytes)
                .unwrap();
        }
        assert!(fingerprints.insert(sha2::Sha256::digest(&bytes)));
        println!(
            "{}: {} ms of audio in {:?}",
            voice,
            (bytes.len() - 44) / 48,
            now.elapsed()
        );
    }
    let response = send(&app, "POST", &path, reply()).await;
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = to_bytes(response.into_body(), 5_760_044).await.unwrap();
    assert!(bytes.len() > 24_044 && bytes[44..].iter().any(|b| *b != 0));
    assert_eq!(
        embedder.embed_passages(&["Voice test"]).unwrap()[0].len(),
        384
    );
    assert_eq!(cloud.calls.load(Ordering::SeqCst), 0);
}

const MING: &str = "/api/voice/ming";
const MING_SAMPLE: &str = "/api/voice/ming/preview";

fn ming_reply() -> Value {
    let mut input = reply();
    input["voice"] = json!("US_Emma");
    input
}

#[tokio::test]
async fn ming_enforces_separate_voices_consent_and_owner_scope() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("models");
    let (app, kokoro, cloud) = setup(root.clone()).await;
    let ming = kokoro.replace("/voice/kokoro", "/voice/ming");
    for (method, path) in [
        ("GET", MING),
        ("POST", MING),
        ("POST", MING_SAMPLE),
        ("DELETE", "/api/voice/ming/preview/invalid"),
        ("POST", ming.as_str()),
    ] {
        let response = app
            .clone()
            .oneshot(request(method, path, String::new(), false))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
    }
    let status = pack_status(&app, MING).await;
    assert_eq!(status["model"], "Ming-3.0-TTS-0.5B");
    assert_eq!(status["downloadedBytes"], 0);
    let files = crate::speech::ming::assets::pack();
    assert_eq!(
        status["downloadBytes"],
        files.iter().map(|asset| asset.size).sum::<usize>()
    );
    assert_eq!(
        status["status"],
        if files.is_empty() {
            "unavailable"
        } else {
            "not_installed"
        }
    );
    for body in [
        json!({}),
        json!({"consent":false}),
        json!({"consent":true, "path":"other"}),
    ] {
        assert_eq!(
            send(&app, "POST", MING, body).await.status(),
            StatusCode::BAD_REQUEST
        );
    }
    let op = uuid::Uuid::new_v4();
    for (path, body) in [
        (MING_SAMPLE, json!({"operationId":op, "voice":"af_heart"})),
        (MING_SAMPLE, json!({"operationId":op, "voice":"us_emma"})),
        (
            MING_SAMPLE,
            json!({"operationId":op, "voice":"UK_George", "text":"other"}),
        ),
        (
            MING_SAMPLE,
            json!({"operationId":"not-a-uuid", "voice":"US_Emma"}),
        ),
        (PREVIEW, json!({"operationId":op, "voice":"US_Emma"})),
        (ming.as_str(), reply()),
        (kokoro.as_str(), ming_reply()),
    ] {
        assert_eq!(
            send(&app, "POST", path, body).await.status(),
            StatusCode::BAD_REQUEST
        );
    }
    for (field, value, expected) in [
        ("consent", json!(false), StatusCode::BAD_REQUEST),
        ("template_name", json!("freeform"), StatusCode::BAD_REQUEST),
        ("messageId", json!("wrong"), StatusCode::NOT_FOUND),
        ("text", json!("changed"), StatusCode::NOT_FOUND),
    ] {
        let mut body = ming_reply();
        body[field] = value;
        assert_eq!(send(&app, "POST", &ming, body).await.status(), expected);
    }
    assert_eq!(
        send(&app, "POST", &ming, ming_reply()).await.status(),
        StatusCode::SERVICE_UNAVAILABLE
    );
    assert_eq!(cloud.calls.load(Ordering::SeqCst), 0);
    assert!(!root.exists());
}

#[tokio::test]
async fn ming_cancellation_is_scoped_to_the_requested_preview_or_saved_reply() {
    let dir = tempfile::tempdir().unwrap();
    let (app, path, cloud) = setup(dir.path().to_owned()).await;
    let op = uuid::Uuid::new_v4();
    assert_eq!(
        send(&app, "DELETE", &format!("{MING_SAMPLE}/{op}"), Value::Null)
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    for (path, voice, status) in [
        (MING_SAMPLE, "US_James", StatusCode::CONFLICT),
        (PREVIEW, "bf_emma", StatusCode::SERVICE_UNAVAILABLE),
    ] {
        let sample = json!({"operationId":op, "voice":voice});
        assert_eq!(send(&app, "POST", path, sample).await.status(), status);
    }
    let mut input = ming_reply();
    input["operationId"] = json!(op);
    let cancel = format!("{}/{op}", path.replace("/voice/kokoro", "/voice/speech"));
    assert_eq!(
        send(&app, "DELETE", &cancel, Value::Null).await.status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        send(
            &app,
            "POST",
            &path.replace("/voice/kokoro", "/voice/ming"),
            input
        )
        .await
        .status(),
        StatusCode::CONFLICT
    );
    assert_eq!(cloud.calls.load(Ordering::SeqCst), 0);
}

fn ming_dir() -> PathBuf {
    PathBuf::from(std::env::var_os("ANIMAOS_MING_TEST_DIR").expect("dedicated Ming cache"))
}

#[tokio::test]
#[ignore = "downloads the pinned Ming model and runtime into ANIMAOS_MING_TEST_DIR"]
async fn install_ming_from_pinned_sources() {
    let dir = tempfile::tempdir().unwrap();
    let (app, _, cloud) = setup_models(dir.path().to_owned(), ming_dir()).await;
    let response = send(&app, "POST", MING, json!({"consent":true})).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(pack_status(&app, MING).await["status"], "ready");
    assert_eq!(status(&app).await["status"], "not_installed");
    assert_eq!(cloud.calls.load(Ordering::SeqCst), 0);
}

#[tokio::test]
#[ignore = "uses local Ming and Kokoro test packs without any model downloads"]
async fn offline_ming_and_kokoro_switch_voices_and_speak_saved_replies() {
    let (app, kokoro, cloud) = setup_models(test_dir(), ming_dir()).await;
    let ming = kokoro.replace("/voice/kokoro", "/voice/ming");
    assert_eq!(pack_status(&app, MING).await["status"], "ready");
    assert_eq!(status(&app).await["status"], "ready");
    let mut fingerprints = std::collections::HashSet::new();
    for (route, voice, body, rate) in [
        (MING_SAMPLE, "US_Emma", None, 44_100_u32),
        (MING_SAMPLE, "US_James", None, 44_100),
        (kokoro.as_str(), "am_michael", Some(reply()), 24_000),
        (MING_SAMPLE, "UK_George", None, 44_100),
        (MING_SAMPLE, "UK_Charlotte", None, 44_100),
        (ming.as_str(), "saved-reply", Some(ming_reply()), 44_100),
    ] {
        let now = Instant::now();
        let body =
            body.unwrap_or_else(|| json!({"operationId":uuid::Uuid::new_v4(), "voice":voice}));
        let response = send(&app, "POST", route, body).await;
        assert_eq!(response.status(), StatusCode::OK, "{voice}");
        assert_eq!(response.headers()["content-type"], "audio/wav");
        let duration: usize = response.headers()["x-anima-speech-duration-ms"]
            .to_str()
            .unwrap()
            .parse()
            .unwrap();
        let bytes = to_bytes(response.into_body(), 10_584_044).await.unwrap();
        assert_eq!(&bytes[24..28], &rate.to_le_bytes());
        assert_eq!(
            duration,
            ((bytes.len() - 44) / 2 * 1000).div_ceil(rate as usize)
        );
        assert!(duration > 500 && bytes[44..].iter().any(|b| *b != 0));
        if route == MING_SAMPLE {
            assert!(duration > 3500);
        }
        assert!(fingerprints.insert(sha2::Sha256::digest(&bytes)));
        if let Some(output) = std::env::var_os("ANIMAOS_MING_SAMPLE_DIR") {
            use std::io::Write;
            let target = PathBuf::from(output).join(format!("{voice}.wav"));
            std::fs::File::create_new(target)
                .unwrap()
                .write_all(&bytes)
                .unwrap();
        }
        println!(
            "{voice} produced {duration} ms of speech in {:?}",
            now.elapsed()
        );
    }
    assert_eq!(cloud.calls.load(Ordering::SeqCst), 0);
}
