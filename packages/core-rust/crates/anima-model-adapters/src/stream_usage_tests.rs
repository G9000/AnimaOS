//! Token counts from self-hosted OpenAI-compatible servers (llama.cpp, LM
//! Studio, a proxy): asked for, optional, and never worth a reply.
use super::execution::controlled;
use super::*;
use anima_core::TokenUsage;
use async_trait::async_trait;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};

const TEXT: &str = "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}]}\n\n";
const COUNTS: &str = "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":21,\"completion_tokens\":4,\"total_tokens\":25}}\n\n";

/// Whether each request the server received asked for token counts.
type Asked = Arc<Mutex<Vec<bool>>>;

/// A server whose answer depends on whether token counts were asked for.
async fn server(answer: fn(bool) -> Response) -> (String, Asked) {
    let asked = Asked::default();
    let seen = asked.clone();
    let app = Router::new().route(
        "/v1/chat/completions",
        post(move |Json(mut body): Json<Value>| {
            let options = body.as_object_mut().unwrap().remove("stream_options");
            let ask = options == Some(json!({"include_usage": true}));
            assert!(ask || options.is_none(), "{options:?}");
            assert_eq!(body["stream"], true);
            assert_eq!(body["messages"][1]["content"], "Hello");
            seen.lock().unwrap().push(ask);
            async move { answer(ask) }
        }),
    );
    (format!("{}/v1", spawn_server(app).await), asked)
}

fn sse(chunks: &[&str]) -> Response {
    (
        [("content-type", "text/event-stream")],
        format!("{}data: [DONE]\n\n", chunks.concat()),
    )
        .into_response()
}

fn refusal(status: StatusCode) -> Response {
    (status, "unknown field: stream_options").into_response()
}

/// Streams once. Returns the reply and the counts the provider vouched for,
/// `None` when it reported none.
async fn observed_reply(
    adapter: &ProviderModelAdapter,
    provider: &str,
) -> Result<(String, TokenUsage, Option<TokenUsage>), String> {
    #[derive(Default)]
    struct Sink {
        text: Mutex<Option<String>>,
        usage: Mutex<TokenUsage>,
        counts: Mutex<Option<TokenUsage>>,
    }
    #[async_trait]
    impl ModelStreamSink for Sink {
        async fn emit(&self, frame: ModelStreamFrame) -> Result<(), String> {
            match frame {
                ModelStreamFrame::Final(response) => {
                    *self.text.lock().unwrap() = Some(response.content.text);
                    *self.usage.lock().unwrap() = response.usage;
                }
                ModelStreamFrame::Usage(usage) => assert!(usage.total_tokens > 0),
                _ => {}
            }
            Ok(())
        }
        async fn complete_usage(&self, usage: TokenUsage) -> Result<(), String> {
            *self.counts.lock().unwrap() = Some(usage);
            Ok(())
        }
    }
    let sink = Sink::default();
    adapter
        .stream(&agent_config(provider, false), &request(), &sink)
        .await?;
    let text = sink.text.into_inner().unwrap().expect("a final frame");
    Ok((
        text,
        sink.usage.into_inner().unwrap(),
        sink.counts.into_inner().unwrap(),
    ))
}

async fn reply(
    adapter: &ProviderModelAdapter,
    provider: &str,
) -> Result<(String, Option<TokenUsage>), String> {
    let (text, _, attested) = observed_reply(adapter, provider).await?;
    Ok((text, attested))
}

#[tokio::test]
async fn usage_reporting_distinguishes_omitted_zero_and_incomplete_stream_counts() {
    use anima_core::TokenUsageStatus;

    const ZERO: &str = "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":0,\"completion_tokens\":0,\"total_tokens\":0}}\n\n";
    const PART: &str = "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":7}}\n\n";
    const TOTAL: &str = "data: {\"choices\":[],\"usage\":{\"total_tokens\":29}}\n\n";
    for (answer, status, total) in [
        (
            (|_| sse(&[TEXT])) as fn(bool) -> Response,
            TokenUsageStatus::Unknown,
            0,
        ),
        (|_| sse(&[TEXT, ZERO]), TokenUsageStatus::Known, 0),
        (|_| sse(&[TEXT, PART]), TokenUsageStatus::Partial, 7),
        (|_| sse(&[TEXT, TOTAL]), TokenUsageStatus::Partial, 29),
    ] {
        let (base, asked) = server(answer).await;
        let adapter = adapter_with(&[("openai", Some("key"), &base)]);
        let (text, usage, attested) = observed_reply(&adapter, "openai").await.unwrap();
        assert_eq!(text, "ok");
        assert_eq!(usage.total_tokens, total);
        assert_eq!(usage.reporting_status(attested.as_ref()), status);
        assert_eq!(*asked.lock().unwrap(), [true]);
    }
}

#[tokio::test]
async fn a_custom_endpoint_that_accepts_the_field_reports_its_counts() {
    // llama.cpp and LM Studio send the usage chunk only when asked.
    let (base, asked) = server(|ask| sse(if ask { &[TEXT, COUNTS] } else { &[TEXT] })).await;
    for provider in ["openai", "deepseek", "mistral", "vllm"] {
        let adapter = adapter_with(&[(provider, Some("key"), &base)]);
        let (text, counts) = reply(&adapter, provider).await.unwrap();
        assert_eq!(text, "ok", "{provider}");
        let counts = counts.expect(provider);
        assert_eq!(
            (
                counts.prompt_tokens,
                counts.completion_tokens,
                counts.total_tokens
            ),
            (21, 4, 25)
        );
    }
    assert_eq!(*asked.lock().unwrap(), [true; 4], "one request per reply");
}

#[tokio::test]
async fn a_custom_endpoint_that_ignores_the_field_leaves_usage_unknown() {
    let (base, asked) = server(|_| sse(&[TEXT])).await;
    let adapter = adapter_with(&[("openai", Some("key"), &base)]);
    assert_eq!(
        reply(&adapter, "openai").await.unwrap(),
        ("ok".into(), None)
    );
    assert_eq!(*asked.lock().unwrap(), [true]);
}

#[tokio::test]
async fn a_custom_endpoint_that_refuses_the_field_still_replies() {
    for answer in [
        (|ask| {
            if ask {
                refusal(StatusCode::BAD_REQUEST)
            } else {
                sse(&[TEXT])
            }
        }) as fn(bool) -> Response,
        |ask| {
            if ask {
                refusal(StatusCode::UNPROCESSABLE_ENTITY)
            } else {
                sse(&[TEXT])
            }
        },
    ] {
        let (base, asked) = server(answer).await;
        let adapter = adapter_with(&[("openai", Some("key"), &base)]);
        for _ in 0..2 {
            assert_eq!(
                reply(&adapter, "openai").await.unwrap(),
                ("ok".into(), None)
            );
        }
        // The refusal is remembered, so later calls are not sent twice.
        assert_eq!(*asked.lock().unwrap(), [true, false, false]);
    }
}

#[tokio::test]
async fn a_refusal_costs_no_extra_model_attempt() {
    // Side questions and chat review allow exactly one attempt and no retry.
    let (base, asked) = server(|ask| {
        if ask {
            refusal(StatusCode::BAD_REQUEST)
        } else {
            sse(&[TEXT])
        }
    })
    .await;
    let adapter = adapter_with(&[("openai", Some("key"), &base)]);
    let (context, port) = controlled(1, 0);
    let response = adapter
        .generate_controlled(&agent_config("openai", false), &request(), &context)
        .await
        .unwrap();
    assert_eq!(response.content.text, "ok");
    assert_eq!(*asked.lock().unwrap(), [true, false]);
    let scope = port.snapshot("native-scope").unwrap();
    assert_eq!(scope.consumption().unwrap().model_attempts, 1);
    assert!(
        scope.reservations.values().all(|reservation| !matches!(
            reservation.settlement.as_ref().unwrap().outcome,
            anima_core::execution_limits::SettlementOutcome::Known(_)
        )),
        "unreported usage must not settle as a known zero"
    );
}

#[tokio::test]
async fn a_request_that_is_invalid_either_way_reports_the_real_error() {
    let (base, asked) = server(|ask| {
        if ask {
            refusal(StatusCode::BAD_REQUEST)
        } else {
            (StatusCode::BAD_REQUEST, "context length exceeded").into_response()
        }
    })
    .await;
    let adapter = adapter_with(&[("openai", Some("key"), &base)]);
    for _ in 0..2 {
        assert_eq!(
            reply(&adapter, "openai").await.unwrap_err(),
            "OpenAI API error (400): context length exceeded"
        );
    }
    // Nothing succeeded without the field, so it is not blamed for good.
    assert_eq!(*asked.lock().unwrap(), [true, false, true, false]);
}

#[tokio::test]
async fn other_failures_are_not_taken_for_a_refusal() {
    let (base, asked) = server(|_| refusal(StatusCode::UNAUTHORIZED)).await;
    let adapter = adapter_with(&[("openai", Some("key"), &base)]);
    assert!(reply(&adapter, "openai").await.is_err());
    assert_eq!(*asked.lock().unwrap(), [true]);
}
