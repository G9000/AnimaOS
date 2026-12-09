//! One retry for a request the provider rejected as longer than its context.
//!
//! The run's context is selected from an estimate, so a provider can still
//! reject a request as too long. Instead of failing the run, the request copy
//! is shrunk once: large tool output in earlier turns is replaced by a short
//! marker, then earlier whole turns are left out, then large tool output in
//! the current turn other than the newest. Saved history is never changed.
use std::collections::BTreeMap;

use anima_core::{turn_starts, DataValue, Message, MessageRole, ModelGenerateRequest};

/// Tool output smaller than this is never replaced.
const MIN_OMITTED_BYTES: usize = 2_048;
/// The shrunk request aims for at most this share of the original's size.
const TARGET_PERCENT: usize = 60;

fn bytes(message: &Message) -> usize {
    serde_json::to_vec(&message.content).map_or(message.content.text.len(), |bytes| bytes.len())
}

fn total(messages: &[Message]) -> usize {
    messages.iter().map(bytes).sum()
}

/// Replaces a large tool result's output, and its duplicate under
/// `taskResult`, with a marker. False when there is nothing to replace.
fn omit(message: &mut Message) -> bool {
    if message.role != MessageRole::Tool || bytes(message) < MIN_OMITTED_BYTES {
        return false;
    }
    let marker = format!(
        "[Earlier tool output omitted: the request was longer than the model's context. {} bytes were left out of this request only. Do not repeat settled actions to recover it.]",
        bytes(message)
    );
    message.content.text = marker.clone();
    message.content.attachments = None;
    if let Some(DataValue::Object(result)) = message
        .content
        .metadata
        .as_mut()
        .and_then(|metadata| metadata.get_mut("taskResult"))
    {
        result.insert(
            "data".into(),
            DataValue::Object(BTreeMap::from([(
                "text".into(),
                DataValue::String(marker.clone()),
            )])),
        );
        if matches!(result.get("error"), Some(DataValue::String(_))) {
            result.insert("error".into(), DataValue::String(marker));
        }
    }
    true
}

/// `request` made smaller for one retry, or `None` when nothing can be left out.
pub(crate) fn shrink_overflowing_request(
    request: &ModelGenerateRequest,
) -> Option<ModelGenerateRequest> {
    let mut messages = request.messages.clone();
    let target = total(&messages) * TARGET_PERCENT / 100;
    let current = turn_starts(&messages).last().unwrap_or(0);
    let mut changed = false;

    // 1. Large tool output in earlier turns, oldest first.
    for index in 0..current {
        if total(&messages) <= target {
            break;
        }
        changed |= omit(&mut messages[index]);
    }
    // 2. Earlier whole turns, oldest first; a request still opens a turn.
    while total(&messages) > target {
        let starts: Vec<usize> = turn_starts(&messages).collect();
        let &[_, next, ..] = starts.as_slice() else {
            break;
        };
        messages.drain(..next);
        changed = true;
    }
    // 3. Large tool output in the current turn, except the newest result.
    let current = turn_starts(&messages).last().unwrap_or(0);
    let newest_tool = messages
        .iter()
        .rposition(|message| message.role == MessageRole::Tool);
    for index in current..messages.len() {
        if total(&messages) <= target {
            break;
        }
        if Some(index) != newest_tool {
            changed |= omit(&mut messages[index]);
        }
    }
    changed.then(|| ModelGenerateRequest {
        messages,
        ..request.clone()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use anima_core::Content;

    fn message(id: &str, role: MessageRole, text: &str) -> Message {
        Message {
            id: id.into(),
            agent_id: "a".into(),
            room_id: "r".into(),
            content: Content {
                text: text.into(),
                ..Content::default()
            },
            role,
            created_at_ms: 1,
        }
    }

    fn request(messages: Vec<Message>) -> ModelGenerateRequest {
        ModelGenerateRequest {
            system: "system".into(),
            messages,
            temperature: Some(0.2),
            max_tokens: Some(100),
        }
    }

    fn ids(request: &ModelGenerateRequest) -> Vec<&str> {
        request.messages.iter().map(|m| m.id.as_str()).collect()
    }

    #[test]
    fn earlier_tool_output_goes_first_and_the_turns_stay_whole() {
        let mut tool = message("t1", MessageRole::Tool, &"x".repeat(20_000));
        tool.content.metadata = Some(BTreeMap::from([(
            "taskResult".into(),
            DataValue::Object(BTreeMap::from([
                ("status".into(), DataValue::String("success".into())),
                ("data".into(), DataValue::String("x".repeat(20_000))),
            ])),
        )]));
        let original = request(vec![
            message("u1", MessageRole::User, "read it"),
            message("a1", MessageRole::Assistant, "calling"),
            tool,
            message("a1b", MessageRole::Assistant, "done"),
            message("u2", MessageRole::User, "and now?"),
        ]);
        let smaller = shrink_overflowing_request(&original).unwrap();
        assert_eq!(ids(&smaller), ["u1", "a1", "t1", "a1b", "u2"]);
        let omitted = &smaller.messages[2];
        assert!(omitted
            .content
            .text
            .starts_with("[Earlier tool output omitted"));
        let serialized = serde_json::to_string(&omitted.content).unwrap();
        assert!(
            !serialized.contains(&"x".repeat(100)),
            "the duplicate goes too"
        );
        assert_eq!(smaller.system, original.system);
        assert_eq!(smaller.max_tokens, original.max_tokens);
    }

    #[test]
    fn earlier_turns_are_left_out_when_output_is_not_enough() {
        let original = request(vec![
            message("u1", MessageRole::User, &"a".repeat(10_000)),
            message("a1", MessageRole::Assistant, &"b".repeat(10_000)),
            message("u2", MessageRole::User, &"c".repeat(10_000)),
            message("a2", MessageRole::Assistant, &"d".repeat(10_000)),
            message("u3", MessageRole::User, "latest"),
        ]);
        let smaller = shrink_overflowing_request(&original).unwrap();
        assert_eq!(ids(&smaller), ["u2", "a2", "u3"]);
        assert_eq!(smaller.messages[0].role, MessageRole::User);
    }

    #[test]
    fn the_current_turn_keeps_its_newest_result_and_a_lone_turn_can_fail() {
        let original = request(vec![
            message("u1", MessageRole::User, "do it"),
            message("t1", MessageRole::Tool, &"x".repeat(20_000)),
            message("t2", MessageRole::Tool, &"y".repeat(20_000)),
        ]);
        let smaller = shrink_overflowing_request(&original).unwrap();
        assert!(smaller.messages[1]
            .content
            .text
            .starts_with("[Earlier tool output omitted"));
        assert_eq!(smaller.messages[2].content.text, "y".repeat(20_000));

        let small = request(vec![message("u1", MessageRole::User, "hi")]);
        assert!(shrink_overflowing_request(&small).is_none());
    }
}
