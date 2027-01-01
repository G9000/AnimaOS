//! When a refused request is sent again.
use std::time::{Duration, Instant};

use super::*;
use axum::http::StatusCode;

/// Refuses the first request with `retry-after`, then answers.
async fn limited_once(retry_after: &'static str) -> (String, Arc<AtomicUsize>) {
    let calls = Arc::new(AtomicUsize::new(0));
    let seen = calls.clone();
    let app = Router::new().route(
        "/v1/chat/completions",
        post(move || {
            let first = seen.fetch_add(1, Ordering::SeqCst) == 0;
            async move {
                if first {
                    (
                        StatusCode::TOO_MANY_REQUESTS,
                        [("retry-after", retry_after)],
                        "slow down",
                    )
                } else {
                    (
                        StatusCode::OK,
                        [("retry-after", "0")],
                        "data: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\ndata: [DONE]\n\n",
                    )
                }
            }
        }),
    );
    (format!("{}/v1", spawn_server(app).await), calls)
}

async fn stream(base_url: &str) -> Result<(), String> {
    adapter_with(&[("openai", Some("key"), base_url)])
        .stream(
            &agent_config("openai", false),
            &request(),
            &FrameSink(Mutex::new(Vec::new())),
        )
        .await
}

#[tokio::test]
async fn the_retry_waits_as_long_as_the_provider_asked() {
    let (base_url, calls) = limited_once("1").await;
    let start = Instant::now();
    stream(&base_url).await.unwrap();
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    assert!(start.elapsed() >= Duration::from_secs(1));
}

/// Sends `chunks` pieces of a body, `every` apart, then stays silent if `stall`.
async fn slow_body(chunks: usize, every: Duration, stall: bool) -> String {
    let app = Router::new().route(
        "/",
        axum::routing::get(move || async move {
            let body = futures::stream::unfold(0, move |sent| async move {
                if sent == chunks {
                    if stall {
                        std::future::pending::<()>().await;
                    }
                    return None;
                }
                tokio::time::sleep(every).await;
                Some((Ok::<_, std::io::Error>("piece"), sent + 1))
            });
            axum::body::Body::from_stream(body)
        }),
    );
    spawn_server(app).await
}

#[tokio::test]
async fn a_stream_ends_on_silence_and_not_on_length() {
    let idle = Duration::from_secs(1);
    let client = crate::transport::stream_client_builder(idle, Duration::from_secs(30))
        .build()
        .unwrap();
    let steady = slow_body(8, Duration::from_millis(200), false).await;
    let start = Instant::now();
    let text = client.get(steady).send().await.unwrap().text().await;
    assert_eq!(text.unwrap(), "piece".repeat(8));
    assert!(start.elapsed() > idle, "the reply outlasted the idle limit");

    let silent = slow_body(1, Duration::ZERO, true).await;
    let error = client.get(silent).send().await.unwrap().text().await;
    assert!(error.is_err());
}

/// A long wait belongs to key rotation and fallback models, which see the hint.
#[tokio::test]
async fn a_long_wait_is_reported_at_once_with_its_hint() {
    let (base_url, calls) = limited_once("60").await;
    let error = stream(&base_url).await.unwrap_err();
    assert_eq!(error, "OpenAI API error (429): slow down (retry after 60s)");
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}
