use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use anima_core::{
    AgentConfig, Content, Message, MessageRole, ModelAdapter, ModelGenerateRequest, ModelStopReason,
};
use anima_core::{ModelStreamFrame, ModelStreamSink};
use anima_model_adapters::{provider_definitions, ProviderAdapterConfig, ProviderCredential};
use axum::{http::HeaderMap, routing::post, Json, Router};
use serde_json::{json, Value};
use tokio::net::TcpListener;

use super::{provider_summaries_for_config, RuntimeModelAdapter};

#[tokio::test]
async fn runtime_adapter_delegates_deterministic_requests_to_daemon_adapter() {
    let adapter = RuntimeModelAdapter::with_config(ProviderAdapterConfig::default());

    let response = adapter
        .generate(&agent_config("deterministic"), &request())
        .await
        .expect("deterministic adapter should generate");

    assert_eq!(response.stop_reason, ModelStopReason::End);
    assert_eq!(
        response.content.text,
        "operator handled task: prepare a campaign"
    );
}

#[tokio::test]
async fn runtime_adapter_routes_openai_requests_through_provider_adapter() {
    let seen_auth = Arc::new(Mutex::new(Vec::new()));
    let app = Router::new().route(
        "/v1/chat/completions",
        post({
            let seen_auth = Arc::clone(&seen_auth);
            move |headers: HeaderMap, Json(body): Json<Value>| {
                let seen_auth = Arc::clone(&seen_auth);
                async move {
                    seen_auth
                        .lock()
                        .expect("auth mutex should not be poisoned")
                        .push(
                            headers
                                .get("authorization")
                                .and_then(|value| value.to_str().ok())
                                .unwrap_or_default()
                                .to_string(),
                        );
                    assert!(body.get("messages").is_some());

                    Json(json!({
                        "choices": [{
                            "message": { "content": "provider response" },
                            "finish_reason": "stop"
                        }],
                        "usage": {
                            "prompt_tokens": 8,
                            "completion_tokens": 4,
                            "total_tokens": 12
                        }
                    }))
                }
            }
        }),
    );

    let base_url = spawn_server(app).await;
    let adapter = RuntimeModelAdapter::with_config(ProviderAdapterConfig {
        providers: BTreeMap::from([(
            "openai".into(),
            ProviderCredential {
                api_key: Some("test-key".into()),
                base_url: format!("{base_url}/v1"),
            },
        )]),
        ..ProviderAdapterConfig::default()
    });

    let response = adapter
        .generate(&agent_config("openai"), &request())
        .await
        .expect("openai provider should generate");

    assert_eq!(response.content.text, "provider response");
    assert_eq!(response.usage.total_tokens, 12);
    assert_eq!(
        seen_auth
            .lock()
            .expect("auth mutex should not be poisoned")
            .as_slice(),
        ["Bearer test-key"]
    );
}

#[tokio::test]
async fn profile_owned_generation_prices_only_attested_provider_counts() {
    use crate::usage::metered::{record_secondary, Metered, SecondaryCall};
    use crate::usage::UsageSource;
    use anima_core::TokenUsageStatus;

    let temp = tempfile::tempdir().unwrap();
    let owner =
        crate::profile_owner::ProfileOwner::acquire([temp.path().join("profile.json")]).unwrap();
    let mut config = agent_config("openai");
    config.model = "gpt-5.4".into();
    for (usage, status, total) in [
        (
            json!({"prompt_tokens": 8, "completion_tokens": 4, "total_tokens": 12}),
            TokenUsageStatus::Known,
            12,
        ),
        (
            json!({"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}),
            TokenUsageStatus::Known,
            0,
        ),
        (
            json!({"prompt_tokens": 8, "completion_tokens": 4}),
            TokenUsageStatus::Partial,
            12,
        ),
        (Value::Null, TokenUsageStatus::Unknown, 0),
    ] {
        let mut reply =
            json!({"choices": [{"message": {"content": "ok"}, "finish_reason": "stop"}]});
        if !usage.is_null() {
            reply["usage"] = usage;
        }
        let app = Router::new().route(
            "/v1/chat/completions",
            post(move |Json(body): Json<Value>| {
                let reply = reply.clone();
                async move {
                    assert_ne!(body["stream"], true);
                    Json(reply)
                }
            }),
        );
        let base_url = spawn_server(app).await;
        let adapter = RuntimeModelAdapter::with_config(ProviderAdapterConfig {
            providers: BTreeMap::from([(
                "openai".into(),
                ProviderCredential {
                    api_key: Some("test-key".into()),
                    base_url: format!("{base_url}/v1"),
                },
            )]),
            ..ProviderAdapterConfig::default()
        });
        let meter = Metered::new(crate::owned_model::bind(
            Arc::new(adapter),
            Some(owner.clone()),
        ));
        let state = Arc::new(tokio::sync::RwLock::new(crate::state::DaemonState::new()));
        state.write().await.monthly_spend_limit_micros = Some(1_000_000);
        let coordinator = crate::agent_runs::AgentRunCoordinator::new(
            state.clone(),
            Arc::new(tokio::sync::Semaphore::new(1)),
        );
        let response = meter.generate(&config, &request()).await.unwrap();
        assert_eq!(response.content.text, "ok");
        record_secondary(
            &state,
            coordinator.control_plane_transactions(),
            &meter,
            SecondaryCall::for_config("agent-1", None, UsageSource::Profile, &config),
        )
        .await
        .unwrap();
        let history = state.read().await.history.clone();
        let rows = history.pending_usage();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].usage_status, Some(status));
        assert_eq!(rows[0].total_tokens, total);
        assert_eq!(
            rows[0].cost_micros.is_some(),
            status == TokenUsageStatus::Known
        );
        history
            .flush_once(
                &state,
                &coordinator.control_plane_transactions(),
                anima_core::primitives::now_millis(),
            )
            .await
            .unwrap();
        assert_eq!(
            coordinator.enforce_monthly_spend_limit().await.is_ok(),
            status == TokenUsageStatus::Known
        );
    }
}

#[test]
fn provider_summaries_are_canonical_and_never_include_credentials() {
    let secret = "not-for-provider-output";
    let config = ProviderAdapterConfig {
        providers: BTreeMap::from([(
            "openai".into(),
            ProviderCredential {
                api_key: Some(secret.into()),
                base_url: "https://private.example/v1".into(),
            },
        )]),
        ..ProviderAdapterConfig::default()
    };

    let summaries = provider_summaries_for_config(&config);
    assert_eq!(summaries[0].id, "deterministic");
    assert_eq!(summaries[0].label, "Deterministic (mock)");
    assert!(!summaries[0].requires_key);
    assert!(summaries[0].configured);

    assert_eq!(summaries.len(), provider_definitions().len() + 1);
    for (summary, definition) in summaries.iter().skip(1).zip(provider_definitions()) {
        assert_eq!(summary.id, definition.id);
        assert_eq!(summary.label, definition.label);
        assert_eq!(summary.requires_key, definition.requires_key);
        assert_eq!(summary.api_key_envs, definition.api_key_envs);
        assert_eq!(
            summary.configured,
            !definition.requires_key || definition.id == "openai"
        );
    }

    let rendered = format!("{summaries:#?}");
    assert!(!rendered.contains(secret));
    assert!(!rendered.contains("private.example"));
}

fn agent_config(provider: &str) -> AgentConfig {
    AgentConfig {
        name: "operator".into(),
        model: "gpt-4o-mini".into(),
        bio: None,
        lore: None,
        knowledge: None,
        topics: None,
        adjectives: None,
        style: None,
        provider: Some(provider.into()),
        system: None,
        tools: None,
        plugins: None,
        settings: None,
        fallbacks: Vec::new(),
    }
}

fn request() -> ModelGenerateRequest {
    ModelGenerateRequest {
        stable_system_len: None,
        system: "You are a helpful assistant".into(),
        messages: vec![Message {
            id: "msg-1".into(),
            agent_id: "agent-1".into(),
            room_id: "room-1".into(),
            content: Content {
                text: "prepare a campaign".into(),
                attachments: None,
                metadata: None,
            },
            role: MessageRole::User,
            created_at_ms: 1,
        }],
        temperature: Some(0.2),
        max_tokens: Some(512),
    }
}

async fn spawn_server(app: Router) -> String {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("test listener should bind");
    let addr = listener
        .local_addr()
        .expect("test listener should have an address");
    tokio::spawn(async move {
        axum::serve(listener, app)
            .await
            .expect("test server should serve successfully");
    });
    format!("http://{addr}")
}

struct Frames(Mutex<Vec<ModelStreamFrame>>);

#[async_trait::async_trait]
impl ModelStreamSink for Frames {
    async fn emit(&self, frame: ModelStreamFrame) -> Result<(), String> {
        self.0.lock().unwrap().push(frame);
        Ok(())
    }
}

#[tokio::test]
async fn runtime_adapter_streams_provider_deltas_and_deterministic_words() {
    let app = Router::new().route(
        "/v1/chat/completions",
        post(|Json(body): Json<Value>| async move {
            assert_eq!(body["stream"], true);
            (
                [("content-type", "text/event-stream")],
                concat!(
                    "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"stre\"}}]}\n\n",
                    "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"amed\"},\"finish_reason\":\"stop\"}]}\n\n",
                    "data: [DONE]\n\n"
                ),
            )
        }),
    );
    let base_url = spawn_server(app).await;
    let adapter = RuntimeModelAdapter::with_config(ProviderAdapterConfig {
        providers: BTreeMap::from([(
            "openai".into(),
            ProviderCredential {
                api_key: Some("test-key".into()),
                base_url: format!("{base_url}/v1"),
            },
        )]),
        ..ProviderAdapterConfig::default()
    });

    let frames = Frames(Mutex::new(Vec::new()));
    adapter
        .stream(&agent_config("openai"), &request(), &frames)
        .await
        .expect("openai streams through the provider adapter");
    let provider = frames.0.lock().unwrap().clone();
    assert_eq!(provider[0], ModelStreamFrame::TextDelta("stre".into()));
    assert_eq!(provider[1], ModelStreamFrame::TextDelta("amed".into()));
    assert!(
        matches!(&provider[2], ModelStreamFrame::Final(response) if response.content.text == "streamed")
    );

    let frames = Frames(Mutex::new(Vec::new()));
    adapter
        .stream(&agent_config("deterministic"), &request(), &frames)
        .await
        .unwrap();
    let words = frames.0.lock().unwrap().clone();
    assert_eq!(words[0], ModelStreamFrame::TextDelta("operator ".into()));
    assert!(matches!(
        words.last(),
        Some(ModelStreamFrame::Final(response))
            if response.content.text == "operator handled task: prepare a campaign"
    ));
}
