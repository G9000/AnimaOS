use super::{FrameSink, ModelStreamFrame, Mutex};
use crate::stream::{consume_anthropic_sse, consume_ollama_ndjson, consume_openai_sse};
use futures::{stream, FutureExt, StreamExt};

#[test]
fn consumed_frames_still_count_toward_the_stream_limit() {
    use crate::stream::{event_boundary, BoundedFrameReader};
    let mut reader = BoundedFrameReader::with_limits(6, 1);
    for line in ["x", "y"] {
        reader.push(format!("{line}\n\n").as_bytes()).unwrap();
        assert_eq!(reader.next_frame(event_boundary).unwrap(), Some(line));
    }
    assert!(reader.push(b"z").is_err());
}

#[test]
fn fragmented_events_only_rescan_a_possible_split_delimiter() {
    use crate::stream::{event_boundary, BoundedFrameReader};
    let mut reader = BoundedFrameReader::new();
    let examined = std::cell::Cell::new(0);
    let data = format!("data: {}🍋", "x".repeat(4096));
    let input = format!("{data}\r\n\r\ndata: two\n\n");
    let mut events = Vec::new();
    for byte in input.as_bytes() {
        reader.push(std::slice::from_ref(byte)).unwrap();
        if let Some(event) = reader
            .next_frame(|bytes| {
                examined.set(examined.get() + bytes.len());
                event_boundary(bytes)
            })
            .unwrap()
        {
            events.push(event.to_owned());
        }
    }
    assert_eq!(events, [data, "data: two".to_owned()]);
    let examined = examined.get();
    assert!(
        examined <= input.len() * 4,
        "scanned {examined} bytes for {} bytes of input",
        input.len()
    );
}

// A complete provider message can arrive before the HTTP body closes.
fn open_body(chunks: &[&str]) -> reqwest::Response {
    let bytes = chunks
        .iter()
        .map(|s| s.as_bytes().to_vec())
        .collect::<Vec<_>>();
    let body =
        stream::iter(bytes.into_iter().map(Ok::<_, std::io::Error>)).chain(stream::pending());
    reqwest::Response::from(axum::http::Response::new(reqwest::Body::wrap_stream(body)))
}

fn assert_reply(sink: FrameSink) {
    let frames = super::without_usage(sink.0.into_inner().unwrap());
    let [ModelStreamFrame::TextDelta(text), ModelStreamFrame::Final(reply)] = frames.as_slice()
    else {
        panic!("expected exactly one text delta and a final response");
    };
    assert_eq!(text, "Ready");
    assert_eq!(reply.content.text, "Ready");
    assert_eq!(
        (reply.usage.prompt_tokens, reply.usage.completion_tokens),
        (7, 2)
    );
}

#[test]
fn openai_waits_for_usage_but_not_http_eof_after_done() {
    let response = open_body(&[
        "data: {\"choices\":[{\"delta\":{\"content\":\"Ready\"},\"finish_reason\":\"stop\"}]}\n\n",
        "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":7,\"completion_tokens\":2}}\n\n",
        "data: [DO",
        "NE]\r\n\r\ndata: {\"choices\":[{\"delta\":{\"content\":\"late\"}}]}\n\n",
    ]);
    let sink = FrameSink(Mutex::default());
    let provider = crate::catalog::resolve_provider("openai").unwrap();
    consume_openai_sse(
        response,
        &sink,
        provider.definition,
        false,
        Default::default(),
    )
    .now_or_never()
    .expect("a complete [DONE] event ends the reply")
    .unwrap();
    assert_reply(sink);
}

#[test]
fn anthropic_finishes_at_message_stop_without_http_eof() {
    let response = open_body(&[
        "data: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":7}}}\n\n",
        "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"Ready\"}}\n\n",
        "data: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":2}}\n\n",
        "data: {\"type\":\"message_stop\"}\n\n",
    ]);
    let sink = FrameSink(Mutex::default());
    consume_anthropic_sse(response, &sink, false, Default::default())
        .now_or_never()
        .expect("message_stop ends the reply")
        .unwrap();
    assert_reply(sink);
}

#[test]
fn ollama_keeps_the_done_lines_text_and_counts_without_http_eof() {
    let response = open_body(&[
        "{\"message\":{\"content\":\"Ready\"},\"done\":true,\"prompt_eval_count\":7,\"eval_count\":2}\ntrailing bytes",
        "{\"message\":{\"content\":\"late\"},\"done\":false}\n",
    ]);
    let sink = FrameSink(Mutex::default());
    consume_ollama_ndjson(response, &sink, false)
        .now_or_never()
        .expect("the complete done line ends the reply")
        .unwrap();
    assert_reply(sink);
}
