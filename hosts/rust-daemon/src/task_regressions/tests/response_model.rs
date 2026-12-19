use super::*;
use anima_model_adapters::{ProviderAdapterConfig, ProviderCredential, ProviderModelAdapter};
use axum::{routing::post, Router};

#[tokio::test]
async fn response_model_reporting_requires_the_provider_to_confirm_the_pin() {
    for (reported, expected) in [
        (Some("pinned"), RunStatus::Completed),
        (Some("other"), RunStatus::Inconclusive),
        (None, RunStatus::Inconclusive),
    ] {
        let mut message = serde_json::json!({"usage": {"input_tokens": 9}});
        if let Some(model) = reported {
            message["model"] = model.into();
        }
        let start = serde_json::json!({"type": "message_start", "message": message});
        let app = Router::new().route(
            "/v1/messages",
            post(move || {
                let body = format!("data: {start}\n\n") + concat!(
                    "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"unanswered\"}}\n\n",
                    "data: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":3}}\n\n",
                    "data: {\"type\":\"message_stop\"}\n\n"
                );
                async move { ([("content-type", "text/event-stream")], body) }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base_url = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let adapter = ProviderModelAdapter::new(ProviderAdapterConfig {
            providers: BTreeMap::from([(
                "anthropic".into(),
                ProviderCredential {
                    api_key: Some("test-key".into()),
                    base_url,
                },
            )]),
            ..Default::default()
        });
        let harness =
            Harness::with_adapter(Arc::new(NumericModel::default()), Arc::new(adapter)).await;
        let mut suite = numeric_suite();
        suite.fixtures.truncate(1);
        let mut request = harness.request(suite, "response-model").await;
        request.repetitions = 1;
        request.baseline.provider = Some("anthropic".into());
        request.baseline.model = Some("pinned".into());
        request.candidate = request.baseline.clone();
        let started = harness.service.start(request).await.unwrap();
        let report = harness.retired(&started.id).await;
        server.abort();
        assert_eq!(report.status, expected);
        assert_eq!(
            report.comparison.is_some(),
            expected == RunStatus::Completed
        );
        if expected == RunStatus::Completed {
            assert!(report.usage_complete);
            assert_eq!(report.completed_trials, 2);
            assert_eq!(report.comparison.unwrap().baseline.correct, 0);
        }
    }
}
