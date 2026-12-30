//! Provider tests and local servers over HTTP, against fake model servers.
use super::*;

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex as StdMutex;

use anima_core::{ModelFailure, ModelFailureKind};
use anima_model_adapters::{ProviderAdapterConfig, ProviderCredential};
use axum::response::IntoResponse;
use serde_json::{json, Value};

use crate::provider_check::ProviderChecks;
use crate::provider_keys::{KeyOutcome, KeyPool};

const OWNER_ORIGIN: &str = "http://localhost:4200";
const KEY: &str = "sk-test-abcdefghijklmnop1234";

async fn send_from(
    app: &axum::Router,
    origin: &str,
    method: &str,
    uri: &str,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let request = crate::routes::owner_test_support::authenticate(
        Request::builder()
            .method(method)
            .uri(uri)
            .header("host", "127.0.0.1:8080")
            .header("origin", origin)
            .header("content-type", "application/json"),
    )
    .body(body.map_or_else(Body::empty, |body| Body::from(body.to_string())))
    .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    assert_eq!(
        response.headers().get("cache-control").unwrap(),
        "no-store",
        "{method} {uri}"
    );
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let text = String::from_utf8(bytes.to_vec()).unwrap();
    assert!(!text.contains(KEY), "{uri} echoed the key: {text}");
    assert!(!text.contains("UPSTREAM"), "{uri} echoed the body: {text}");
    (status, serde_json::from_str(&text).unwrap_or(Value::Null))
}

async fn test_model(app: &axum::Router, provider: &str, model: &str) -> Value {
    let (status, value) = send_from(
        app,
        OWNER_ORIGIN,
        "POST",
        &format!("/api/providers/{provider}/test"),
        Some(json!({ "model": model })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{value}");
    assert!(value["latencyMs"].is_u64(), "{value}");
    value
}

fn failed(value: &Value, reason: &str, message: &str) {
    assert_eq!(value["ok"], false, "{value}");
    assert_eq!(value["reason"], reason, "{value}");
    assert_eq!(value["message"], message, "{value}");
}

/// One fake model server: every chat call gets `status` and `body` after `delay`.
#[derive(Clone, Default)]
struct Upstream {
    seen: Arc<StdMutex<Vec<(String, Value)>>>,
    active: Arc<AtomicUsize>,
    most_active: Arc<AtomicUsize>,
}

impl Upstream {
    async fn serve(&self, status: u16, body: Value, delay: Duration) -> String {
        let upstream = self.clone();
        let app = axum::Router::new().fallback(move |request: Request<Body>| {
            let (upstream, body) = (upstream.clone(), body.clone());
            async move {
                let key = request
                    .headers()
                    .get("authorization")
                    .map(|value| value.to_str().unwrap().to_owned())
                    .unwrap_or_default();
                let sent = to_bytes(request.into_body(), usize::MAX).await.unwrap();
                let sent = serde_json::from_slice(&sent).unwrap_or(Value::Null);
                upstream.seen.lock().unwrap().push((key, sent));
                let active = upstream.active.fetch_add(1, Ordering::SeqCst) + 1;
                upstream.most_active.fetch_max(active, Ordering::SeqCst);
                tokio::time::sleep(delay).await;
                upstream.active.fetch_sub(1, Ordering::SeqCst);
                (StatusCode::from_u16(status).unwrap(), axum::Json(body)).into_response()
            }
        });
        serve(app).await
    }

    fn calls(&self) -> usize {
        self.seen.lock().unwrap().len()
    }
}

async fn serve(app: axum::Router) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("http://{address}/v1")
}

/// An address nothing listens on.
async fn closed() -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    format!("http://{}/v1", listener.local_addr().unwrap())
}

fn reply(text: &str, finish: &str) -> Value {
    json!({
        "choices": [{ "message": { "content": text }, "finish_reason": finish }],
        "usage": { "prompt_tokens": 8, "completion_tokens": 4, "total_tokens": 12 }
    })
}

/// A daemon whose `providers` live at the given addresses, with `keys`.
fn daemon(
    providers: &[(&str, String)],
    keys: KeyPool,
    timeout: Duration,
) -> (axum::Router, Arc<RwLock<DaemonState>>) {
    daemon_with_budget(
        providers,
        keys,
        timeout,
        DaemonConfig::default().request_timeout,
    )
}

fn daemon_with_budget(
    providers: &[(&str, String)],
    keys: KeyPool,
    timeout: Duration,
    request_timeout: Duration,
) -> (axum::Router, Arc<RwLock<DaemonState>>) {
    let mut state = DaemonState::new();
    state.provider_keys = keys;
    state.provider_checks = ProviderChecks::for_test(
        ProviderAdapterConfig {
            providers: providers
                .iter()
                .map(|(id, base_url)| {
                    (
                        (*id).to_owned(),
                        ProviderCredential {
                            api_key: None,
                            base_url: base_url.clone(),
                        },
                    )
                })
                .collect::<BTreeMap<_, _>>(),
            key_source: None,
        },
        timeout,
    );
    let state = Arc::new(RwLock::new(state));
    let config = DaemonConfig {
        request_timeout,
        ..DaemonConfig::default()
    };
    (router(state.clone(), config), state)
}

fn no_keys() -> KeyPool {
    KeyPool::open(None, &BTreeMap::new()).unwrap()
}

fn openai_key() -> KeyPool {
    let keys = no_keys();
    keys.add("openai", None, KEY.into(), 1).unwrap();
    keys
}

const PATIENT: Duration = Duration::from_secs(20);

#[tokio::test]
async fn a_replying_model_passes_with_one_small_request_and_no_tools() {
    let upstream = Upstream::default();
    let url = upstream
        .serve(200, reply("OK", "stop"), Duration::from_millis(300))
        .await;
    // An ordinary request is cut off long before a slow model answers.
    let (app, _) = daemon_with_budget(
        &[("openai", url)],
        openai_key(),
        PATIENT,
        Duration::from_millis(100),
    );

    let value = test_model(&app, "OpenAI", " gpt-test ").await;
    assert_eq!(value["ok"], true, "{value}");
    assert!(value.get("reason").is_none() && value.get("message").is_none());
    assert!(value["latencyMs"].as_u64().unwrap() >= 250, "{value}");
    let seen = upstream.seen.lock().unwrap();
    assert_eq!(seen.len(), 1);
    let (key, body) = &seen[0];
    assert_eq!(key, &format!("Bearer {KEY}"));
    assert_eq!(body["model"], "gpt-test");
    assert!(body.get("tools").is_none(), "{body}");
    assert_eq!(body["max_tokens"], 1_024);
}

#[tokio::test]
async fn a_rejected_key_fails_and_changes_nothing_saved() {
    let upstream = Upstream::default();
    let body = json!({ "error": { "message": format!("UPSTREAM bad key {KEY}") } });
    let url = upstream.serve(401, body, Duration::ZERO).await;
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("provider-keys.json");
    let keys = KeyPool::open(Some(file.clone()), &BTreeMap::new()).unwrap();
    keys.add("openai", None, KEY.into(), 1).unwrap();
    let (saved, listed) = (std::fs::read(&file).unwrap(), keys.list(2));
    let (app, _) = daemon(&[("openai", url)], keys.clone(), PATIENT);
    let (_, usage) = send_from(&app, OWNER_ORIGIN, "GET", "/api/usage/records", None).await;

    let value = test_model(&app, "openai", "gpt-test").await;
    failed(&value, "auth", "OpenAI did not accept this key.");
    assert_eq!(upstream.calls(), 1);
    assert_eq!(std::fs::read(&file).unwrap(), saved);
    assert_eq!(keys.list(2), listed, "no rest, no use counted");
    let (_, after) = send_from(&app, OWNER_ORIGIN, "GET", "/api/usage/records", None).await;
    assert_eq!(after, usage);
}

#[tokio::test]
async fn no_agent_or_session_is_created() {
    let upstream = Upstream::default();
    let url = upstream
        .serve(200, reply("OK", "stop"), Duration::ZERO)
        .await;
    let (app, state) = daemon(&[("openai", url)], openai_key(), PATIENT);
    assert_eq!(test_model(&app, "openai", "gpt-test").await["ok"], true);
    assert_eq!(state.read().await.list_agents().len(), 0);
}

#[tokio::test]
async fn a_missing_key_says_to_add_one() {
    let (app, _) = daemon(&[("openai", closed().await)], no_keys(), PATIENT);
    let value = test_model(&app, "openai", "gpt-test").await;
    failed(&value, "auth", "Add an API key for OpenAI first.");
}

#[tokio::test]
async fn a_signed_out_chatgpt_subscription_says_to_sign_in() {
    let (app, _) = daemon(&[], no_keys(), PATIENT);
    let value = test_model(&app, "chatgpt", "gpt-test").await;
    failed(
        &value,
        "auth",
        "Sign in to ChatGPT again, then try once more.",
    );
}

#[tokio::test]
async fn a_local_server_that_is_not_running_is_unreachable() {
    let (app, _) = daemon(&[("ollama", closed().await)], no_keys(), PATIENT);
    let value = test_model(&app, "ollama", "llama").await;
    failed(
        &value,
        "unreachable",
        "Ollama isn't running on this computer.",
    );
}

#[tokio::test]
async fn an_unknown_model_is_a_model_problem() {
    let upstream = Upstream::default();
    let body = json!({ "error": "UPSTREAM model 'nope' not found" });
    let url = upstream.serve(404, body, Duration::ZERO).await;
    let (app, _) = daemon(&[("ollama", url)], no_keys(), PATIENT);
    let value = test_model(&app, "ollama", "nope").await;
    failed(
        &value,
        "model",
        "Ollama can't chat with this model. Download it in Ollama first, or choose another.",
    );
}

#[tokio::test]
async fn a_silent_server_times_out() {
    let upstream = Upstream::default();
    let url = upstream
        .serve(200, reply("OK", "stop"), Duration::from_secs(60))
        .await;
    let (app, _) = daemon(&[("vllm", url)], no_keys(), Duration::from_millis(300));
    let value = test_model(&app, "vllm", "llama").await;
    assert_eq!(value["ok"], false);
    assert_eq!(value["reason"], "timeout", "{value}");
}

#[tokio::test]
async fn an_empty_reply_fails_but_a_model_still_thinking_at_the_cap_passes() {
    let empty = Upstream::default()
        .serve(200, reply(" ", "stop"), Duration::ZERO)
        .await;
    let (app, _) = daemon(&[("vllm", empty)], no_keys(), PATIENT);
    failed(
        &test_model(&app, "vllm", "llama").await,
        "other",
        "vLLM sent back an empty reply. Try again, or choose another model.",
    );

    let thinking = Upstream::default()
        .serve(200, reply("", "length"), Duration::ZERO)
        .await;
    let (app, _) = daemon(&[("vllm", thinking)], no_keys(), PATIENT);
    assert_eq!(test_model(&app, "vllm", "thinker").await["ok"], true);
}

#[tokio::test]
async fn the_first_word_ends_the_check() {
    let app = axum::Router::new().fallback(|| async {
        let first = "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"OK\"}}]}\n\n";
        let stream = futures::StreamExt::chain(
            futures::stream::iter([Ok::<_, std::io::Error>(first)]),
            futures::stream::pending(),
        );
        (
            [("content-type", "text/event-stream")],
            Body::from_stream(stream),
        )
    });
    let (app, _) = daemon(&[("vllm", serve(app).await)], no_keys(), PATIENT);
    assert_eq!(test_model(&app, "vllm", "chatty").await["ok"], true);
}

/// A resting key is asked again. Only an answer wakes it for real runs.
#[tokio::test]
async fn a_resting_key_wakes_only_when_it_answers() {
    for (status, ok) in [(402, false), (200, true)] {
        let upstream = Upstream::default();
        let url = upstream
            .serve(status, reply("OK", "stop"), Duration::ZERO)
            .await;
        let keys = openai_key();
        let now = anima_core::primitives::now_millis();
        let key_id = keys.pick("openai", now).unwrap().id;
        keys.report(
            "openai",
            &key_id,
            KeyOutcome::Failed(ModelFailure {
                kind: ModelFailureKind::Billing,
                status: Some(402),
                retry_after_s: None,
            }),
            now,
        );
        let before = keys.resting_state("openai", now);
        assert!(before.is_some());
        let (app, _) = daemon(&[("openai", url)], keys.clone(), PATIENT);

        let (_, listing) = send_from(
            &app,
            OWNER_ORIGIN,
            "POST",
            "/api/providers/openai/catalog/refresh",
            Some(json!({})),
        )
        .await;
        assert_eq!(listing["state"], "resting");
        assert_eq!(listing["expiresAtMs"], before.unwrap().1);
        assert_eq!(upstream.calls(), 0);
        let value = test_model(&app, "openai", "gpt-test").await;
        assert_eq!(value["ok"], ok, "{value}");
        assert_eq!(upstream.calls(), 1, "the provider was really asked");
        let after = keys.resting_state("openai", now);
        assert_eq!(after, if ok { None } else { before });
    }
}

#[tokio::test]
async fn one_provider_is_tested_one_at_a_time() {
    let upstream = Upstream::default();
    let url = upstream
        .serve(200, reply("OK", "stop"), Duration::from_millis(150))
        .await;
    let (app, _) = daemon(&[("vllm", url)], no_keys(), PATIENT);
    let (first, second) = tokio::join!(
        test_model(&app, "vllm", "one"),
        test_model(&app, "vllm", "two")
    );
    assert_eq!((&first["ok"], &second["ok"]), (&json!(true), &json!(true)));
    assert_eq!(upstream.calls(), 2);
    assert_eq!(upstream.most_active.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn bad_requests_and_other_callers_reach_no_provider() {
    let upstream = Upstream::default();
    let url = upstream
        .serve(200, reply("OK", "stop"), Duration::ZERO)
        .await;
    let (app, _) = daemon(
        &[("ollama", url.clone()), ("vllm", url)],
        no_keys(),
        PATIENT,
    );
    for (provider, body) in [
        ("nope", json!({ "model": "llama" })),
        (
            crate::steward::STEWARD_PROVIDER,
            json!({ "model": "llama" }),
        ),
        ("vllm", json!({ "model": "  " })),
        ("vllm", json!({ "model": "m".repeat(201) })),
        ("vllm", json!({})),
    ] {
        let uri = format!("/api/providers/{provider}/test");
        let (status, value) = send_from(&app, OWNER_ORIGIN, "POST", &uri, Some(body)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{provider}: {value}");
    }
    for (method, uri, body) in [
        (
            "POST",
            "/api/providers/vllm/test",
            Some(json!({ "model": "llama" })),
        ),
        ("GET", "/api/providers/local", None),
        ("GET", "/api/providers/catalog", None),
        (
            "POST",
            "/api/providers/vllm/catalog/refresh",
            Some(json!({})),
        ),
    ] {
        let (status, _) = send_from(&app, "https://evil.example", method, uri, body).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{method} {uri}");
    }
    assert_eq!(upstream.calls(), 0);
}

fn entry<'a>(catalog: &'a Value, provider: &str) -> &'a Value {
    catalog["providers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == provider)
        .unwrap()
}

#[tokio::test]
async fn catalog_discovers_local_models_without_contacting_hosted_providers_or_spending_keys() {
    let hosted = Upstream::default();
    let openai = hosted
        .serve(
            200,
            json!({"data":[
                {"id":"custom/chat-1","context_length":65536},
                {"id":"custom/chat-1"},{"id":"text-embedding-3-small"},{"id":"whisper-1"},
                {"id":"bad\nname"},{"id":KEY},{"id":" "},{"id":"__custom__"}
            ]}),
            Duration::ZERO,
        )
        .await;
    let vllm = serve(axum::Router::new().route(
        "/v1/models",
        axum::routing::get(|| async {
            axum::Json(json!({"data":[{"id":"Qwen/served","max_model_len":8192}]}))
        }),
    ))
    .await;
    let keys = openai_key();
    let before = keys.list(1);
    let (app, _) = daemon(
        &[
            ("ollama", closed().await),
            ("vllm", vllm),
            ("openai", openai),
        ],
        keys.clone(),
        PATIENT,
    );
    let (status, catalog) =
        send_from(&app, OWNER_ORIGIN, "GET", "/api/providers/catalog", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(entry(&catalog, "openai")["state"], "configured");
    assert_eq!(entry(&catalog, "vllm")["state"], "ready");
    assert_eq!(entry(&catalog, "vllm")["models"][0]["id"], "Qwen/served");
    assert_eq!(
        entry(&catalog, "vllm")["models"][0]["contextWindowTokens"],
        8192
    );
    assert!(matches!(
        entry(&catalog, "ollama")["state"].as_str(),
        Some("unreachable" | "timeout")
    ));
    assert_eq!(entry(&catalog, "chatgpt")["state"], "not_configured");
    assert_eq!(hosted.calls(), 0);
    let refresh = "/api/providers/openai/catalog/refresh";
    let (status, _) = send_from(
        &app,
        OWNER_ORIGIN,
        "POST",
        refresh,
        Some(json!({"baseUrl":"http://localhost"})),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(hosted.calls(), 0);
    let (status, row) = send_from(&app, OWNER_ORIGIN, "POST", refresh, Some(json!({}))).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(row["state"], "ready");
    assert_eq!(row["models"].as_array().unwrap().len(), 1);
    assert_eq!(row["models"][0]["id"], "custom/chat-1");
    assert_eq!(row["models"][0]["contextWindowTokens"], 65536);
    assert_eq!(
        hosted.seen.lock().unwrap()[0],
        (format!("Bearer {KEY}"), Value::Null)
    );
    let (_, catalog) = send_from(&app, OWNER_ORIGIN, "GET", "/api/providers/catalog", None).await;
    assert_eq!(entry(&catalog, "openai")["models"], row["models"]);
    assert_eq!(hosted.calls(), 1);
    assert_eq!(keys.list(1), before);
    keys.remove(
        "openai",
        &before.iter().find(|p| p.id == "openai").unwrap().keys[0].id,
    )
    .unwrap();
    let (_, catalog) = send_from(&app, OWNER_ORIGIN, "GET", "/api/providers/catalog", None).await;
    assert_eq!(entry(&catalog, "openai")["state"], "not_configured");
    assert_eq!(entry(&catalog, "openai")["models"], json!([]));
}

#[tokio::test]
async fn catalog_distinguishes_rejected_keys_empty_lists_and_malformed_servers() {
    let upstream = Upstream::default();
    let auth = upstream
        .serve(
            401,
            json!({"error":format!("UPSTREAM {KEY}")}),
            Duration::ZERO,
        )
        .await;
    let empty = upstream
        .serve(200, json!({"data":[]}), Duration::ZERO)
        .await;
    let bad = upstream
        .serve(
            200,
            json!({"data":[{"unexpected":"UPSTREAM"}]}),
            Duration::ZERO,
        )
        .await;
    let (app, _) = daemon(
        &[("openai", auth), ("vllm", empty), ("ollama", bad)],
        openai_key(),
        PATIENT,
    );
    let (_, catalog) = send_from(&app, OWNER_ORIGIN, "GET", "/api/providers/catalog", None).await;
    assert_eq!(entry(&catalog, "vllm")["state"], "empty");
    assert_eq!(entry(&catalog, "ollama")["state"], "unavailable");
    let (_, row) = send_from(
        &app,
        OWNER_ORIGIN,
        "POST",
        "/api/providers/openai/catalog/refresh",
        Some(json!({})),
    )
    .await;
    assert_eq!(row["state"], "auth");
    assert_eq!(row["models"], json!([]));
}

#[tokio::test]
async fn catalog_reports_protected_local_servers_during_setup() {
    let upstream = Upstream::default();
    let (app, _) = daemon(
        &[
            (
                "vllm",
                upstream
                    .serve(401, json!({"error":"UPSTREAM"}), Duration::ZERO)
                    .await,
            ),
            (
                "ollama",
                upstream
                    .serve(200, json!({"models":[]}), Duration::ZERO)
                    .await,
            ),
        ],
        no_keys(),
        PATIENT,
    );
    let (_, listing) = send_from(&app, OWNER_ORIGIN, "GET", "/api/providers/local", None).await;
    let protected = listing["servers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == "vllm")
        .unwrap();
    assert_eq!(protected["running"], false);
    assert_eq!(protected["needsKey"], true);
}

#[tokio::test]
async fn catalog_checks_native_credentials_and_paths_without_query_secrets() {
    let server = axum::Router::new()
        .route("/v1/models", axum::routing::get(|headers: axum::http::HeaderMap, uri: axum::http::Uri| async move {
            assert_eq!(headers["x-api-key"], KEY);
            assert_eq!(headers["anthropic-version"], "2023-06-01");
            assert!(!headers.contains_key("authorization"));
            assert_eq!(uri.query(), Some("limit=1000"));
            axum::Json(json!({"data":[{"id":"claude-owner","max_input_tokens":120000}]}))
        }))
        .route("/v1beta/models", axum::routing::get(|headers: axum::http::HeaderMap, uri: axum::http::Uri| async move {
            assert_eq!(headers["x-goog-api-key"], KEY);
            assert!(!headers.contains_key("authorization"));
            assert_eq!(uri.query(), Some("pageSize=1000"));
            axum::Json(json!({"models":[
                {"name":"models/gemini-owner","inputTokenLimit":32768,"supportedGenerationMethods":["generateContent"]},
                {"name":"models/embed","supportedGenerationMethods":["embedContent"]}
            ]}))
        }));
    let base = serve(server).await.trim_end_matches("/v1").to_string();
    let keys = no_keys();
    for provider in ["google", "anthropic"] {
        keys.add(provider, None, KEY.into(), 1).unwrap();
    }
    let (app, _) = daemon(
        &[("google", base.clone()), ("anthropic", base)],
        keys,
        PATIENT,
    );
    for (id, model, window) in [
        ("google", "gemini-owner", 32768),
        ("anthropic", "claude-owner", 120000),
    ] {
        let path = format!("/api/providers/{id}/catalog/refresh");
        let (status, row) = send_from(&app, OWNER_ORIGIN, "POST", &path, Some(json!({}))).await;
        assert_eq!(status, StatusCode::OK, "{row}");
        assert_eq!(row["state"], "ready", "{row}");
        assert_eq!(row["models"].as_array().unwrap().len(), 1);
        assert_eq!(row["models"][0]["id"], model);
        assert_eq!(row["models"][0]["contextWindowTokens"], window);
    }
}

#[tokio::test]
async fn catalog_forgets_a_hosted_account_removed_during_local_discovery() {
    let keys = no_keys();
    let key = keys.add("openai", None, KEY.into(), 1).unwrap();
    let upstream = Upstream::default();
    let openai = upstream
        .serve(
            200,
            json!({"data":[{"id":"old-account-model"}]}),
            Duration::ZERO,
        )
        .await;
    let server = axum::Router::new().fallback({
        let keys = keys.clone();
        move || async move {
            keys.remove("openai", &key.id).unwrap();
            axum::Json(json!({"data":[{"id":"local"}]}))
        }
    });
    let (app, _) = daemon(
        &[
            ("ollama", closed().await),
            ("vllm", serve(server).await),
            ("openai", openai),
        ],
        keys,
        PATIENT,
    );
    let (_, row) = send_from(
        &app,
        OWNER_ORIGIN,
        "POST",
        "/api/providers/openai/catalog/refresh",
        Some(json!({})),
    )
    .await;
    assert_eq!(row["state"], "ready");
    let (status, catalog) =
        send_from(&app, OWNER_ORIGIN, "GET", "/api/providers/catalog", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(entry(&catalog, "vllm")["state"], "ready");
    assert_eq!(entry(&catalog, "openai")["state"], "not_configured");
    assert!(!catalog.to_string().contains("old-account-model"));
    assert_eq!(upstream.calls(), 1);
}

#[tokio::test]
async fn catalog_drops_a_late_response_from_a_removed_key() {
    let received = Arc::new(tokio::sync::Notify::new());
    let resume = Arc::new(tokio::sync::Notify::new());
    let upstream = axum::Router::new().fallback({
        let received = received.clone();
        let resume = resume.clone();
        move || async move {
            received.notify_one();
            resume.notified().await;
            axum::Json(json!({"data":[{"id":"old-account-model"}]}))
        }
    });
    let keys = no_keys();
    let first = keys.add("openai", None, KEY.into(), 1).unwrap();
    let (app, _) = daemon(&[("openai", serve(upstream).await)], keys.clone(), PATIENT);
    let changing = async {
        tokio::time::timeout(Duration::from_secs(3), received.notified())
            .await
            .unwrap();
        keys.remove("openai", &first.id).unwrap();
        keys.add("openai", None, "different".into(), 2).unwrap();
        resume.notify_one();
    };
    let ((), (status, row)) = tokio::join!(
        changing,
        send_from(
            &app,
            OWNER_ORIGIN,
            "POST",
            "/api/providers/openai/catalog/refresh",
            Some(json!({}))
        ),
    );
    assert_eq!(status, StatusCode::OK);
    assert_eq!(row["state"], "unavailable");
    assert_eq!(row["models"], json!([]));
}

#[tokio::test]
async fn catalog_protected_vllm_is_selectable_for_one_chat_and_can_be_cleared() {
    use crate::sessions::{SessionKind, SessionOrigin, SessionRecord, TitleSource};

    let upstream = Upstream::default();
    let server = upstream
        .serve(
            200,
            json!({"data":[{"id":"owner/alias","max_model_len":8192}]}),
            Duration::ZERO,
        )
        .await;
    let empty =
        serve(axum::Router::new().fallback(|| async { axum::Json(json!({"models":[]})) })).await;
    let keys = no_keys();
    keys.add("vllm", None, KEY.into(), 1).unwrap();
    let before = keys.list(1);
    let (app, state) = daemon(
        &[("vllm", server), ("ollama", empty)],
        keys.clone(),
        PATIENT,
    );
    let agent = {
        let mut daemon = state.write().await;
        let id = daemon
            .create_agent(test_config("companion"))
            .unwrap()
            .state
            .id;
        daemon.sessions.insert(SessionRecord::new(
            &id,
            "chat:pick",
            SessionKind::Chat,
            SessionOrigin::Web,
            "Pick".into(),
            TitleSource::FirstMessage,
            1,
        ));
        id
    };
    let path = format!("/api/agents/{agent}/sessions/chat:pick/model-preferences");
    let (status, view) = send_from(&app, OWNER_ORIGIN, "GET", &path, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(view["primaryConnection"], "not_configured");
    assert!(
        view["availableModels"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["provider"] == "vllm"
                && row["model"] == "owner/alias"
                && row["source"] == "discovered"
                && row["contextWindowTokens"] == 8192),
        "{view}"
    );
    let pick = json!({"primary":{"mode":"override","provider":"vllm","model":"owner/alias"},"clearGeneration":0});
    let (status, changed) = send_from(&app, OWNER_ORIGIN, "PATCH", &path, Some(pick)).await;
    assert_eq!(status, StatusCode::OK, "{changed}");
    assert_eq!(changed["primary"]["provider"], "vllm");
    assert_eq!(changed["primaryConnection"], "ready");
    assert!(changed["primaryConnectionExpiresAtMs"].is_u64());
    assert_eq!(changed["primaryLimits"], json!([]));
    {
        let guard = state.read().await;
        let source = guard.agents[&agent].config();
        let actual = crate::chat_models::primary_config(&guard, &agent, "chat:pick", source);
        assert_eq!(
            anima_model_adapters::context_window_tokens(&actual),
            Some(8192)
        );
        let mut tighter = source.clone();
        tighter
            .settings
            .get_or_insert_with(Default::default)
            .additional
            .insert(
                anima_model_adapters::CONTEXT_WINDOW_SETTING.into(),
                anima_core::DataValue::Number(4096.0),
            );
        let capped = crate::chat_models::primary_config(&guard, &agent, "chat:pick", &tighter);
        assert_eq!(
            anima_model_adapters::context_window_tokens(&capped),
            Some(4096)
        );
        assert_eq!(source.provider.as_deref(), Some("openai"));
    }
    let (status, body) = send_from(
        &app,
        OWNER_ORIGIN,
        "GET",
        &format!("/api/agents/{agent}/sessions/chat%3Apick"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    // 60% of 8,192 is 4,915. The reply reserve is capped at half of that.
    assert_eq!(
        body["session"]["contextUsage"]["budgetTokens"], 2458,
        "{body}"
    );
    let inherit = json!({"primary":{"mode":"inherit"},"clearGeneration":0});
    let (status, restored) = send_from(&app, OWNER_ORIGIN, "PATCH", &path, Some(inherit)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(restored["primary"], view["primary"]);
    assert_eq!(keys.list(1), before);
    assert_eq!(upstream.calls(), 1, "chat reads reuse fresh local metadata");
    assert_eq!(upstream.seen.lock().unwrap()[0].0, format!("Bearer {KEY}"));
}

#[tokio::test]
async fn local_servers_list_their_chat_models_only_when_a_model_server_answers() {
    let models = json!({ "models": [
        { "name": "llama3.2:3b", "details": { "family": "llama" } },
        { "name": "nomic-embed-text:latest", "details": { "family": "nomic-bert" } },
        { "name": "all-minilm:latest", "details": { "family": "bert" } }
    ] });
    let ollama = serve(axum::Router::new().route(
        "/api/tags",
        axum::routing::get(move || async move { axum::Json(models) }),
    ))
    .await;
    // Another program that happens to use the port.
    let other = serve(axum::Router::new().fallback(|| async { "hello" })).await;
    let (app, _) = daemon(&[("ollama", ollama), ("vllm", other)], no_keys(), PATIENT);
    let (status, value) = send_from(&app, OWNER_ORIGIN, "GET", "/api/providers/local", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        value,
        json!({ "servers": [
            { "id": "ollama", "label": "Ollama (local)", "running": true, "models": ["llama3.2:3b"] },
            { "id": "vllm", "label": "vLLM (local)", "running": false, "models": [] }
        ] })
    );
}
