//! One retry for a request the provider rejected as longer than its context.
//!
//! The run's context is selected from an estimate, so a provider can still
//! reject a request as too long. Instead of failing the run, the request copy
//! is shrunk once: large tool output in earlier turns is replaced by a short
//! marker, then earlier whole turns are left out, then large tool output in
//! the current turn other than the newest. Saved history is never changed.
use std::collections::BTreeMap;

use anima_core::request_budget::active_turn_start;
use anima_core::{DataValue, Message, MessageRole, ModelGenerateRequest};

/// Tool output smaller than this is never replaced.
const MIN_OMITTED_BYTES: usize = 2_048;
/// The shrunk request aims for at most this share of the original's size.
const TARGET_PERCENT: usize = 60;

fn bytes(message: &Message) -> usize {
    serde_json::to_vec(&message.content).map_or(message.content.text.len(), |bytes| bytes.len())
}

/// A retry can omit settled output, but must preserve explicit failure,
/// incomplete and approval evidence, and must actually shrink the request.
fn omit(message: &mut Message, size: &mut usize, total: &mut usize) {
    if message.role != MessageRole::Tool
        || *size < MIN_OMITTED_BYTES
        || message.content.text.len() < MIN_OMITTED_BYTES
        || message
            .content
            .attachments
            .as_ref()
            .is_some_and(|a| !a.is_empty())
    {
        return;
    }
    if let Some(meta) = &message.content.metadata {
        if meta
            .get("toolStatus")
            .is_some_and(|status| !matches!(status, DataValue::String(s) if s == "success"))
            || meta.get("taskResult").is_some_and(|result| {
                let DataValue::Object(result) = result else {
                    return true;
                };
                !matches!(result.get("status"), Some(DataValue::String(s)) if s == "success")
                    || result.get("error").is_some_and(|v| v != &DataValue::Null)
            })
            || anima_core::tool_output_pruning::has_protected_metadata(meta)
        {
            return;
        }
    }
    let marker = format!(
        "[Earlier tool output omitted: the request was longer than the model's context. {} bytes were left out of this request only. Do not repeat settled actions to recover it.]",
        *size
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
            DataValue::Object(BTreeMap::from([("text".into(), DataValue::String(marker))])),
        );
    }
    let projected = bytes(message);
    *total = total.saturating_sub(size.saturating_sub(projected));
    *size = projected;
}

/// Compute sizes once and cut the history prefix once. The original input,
/// any later steering and the newest tool batch belong to one active turn.
pub(crate) fn shrink_overflowing_request(
    request: &ModelGenerateRequest,
) -> Option<ModelGenerateRequest> {
    let mut smaller = request.clone();
    let messages = &mut smaller.messages;
    let mut sizes = messages.iter().map(bytes).collect::<Vec<_>>();
    let original = sizes.iter().sum::<usize>();
    let target = original.saturating_mul(TARGET_PERCENT) / 100;
    let mut total = original;
    let current = active_turn_start(messages);
    for index in 0..current {
        if total <= target {
            break;
        }
        omit(&mut messages[index], &mut sizes[index], &mut total);
    }

    let mut drop_until = 0;
    for next in anima_core::turn_starts(messages).skip(1) {
        if total <= target {
            break;
        }
        total -= sizes[drop_until..next].iter().sum::<usize>();
        drop_until = next;
    }

    if let Some(newest) = messages.iter().rposition(|m| m.role == MessageRole::Tool) {
        let step = |m: &Message| {
            m.content
                .metadata
                .as_ref()
                .and_then(|meta| meta.get(anima_core::STEP_ID_METADATA_KEY))
                .cloned()
        };
        let newest_step = step(&messages[newest]);
        for index in current..newest {
            if total <= target {
                break;
            }
            if newest_step.is_none() || step(&messages[index]) != newest_step {
                omit(&mut messages[index], &mut sizes[index], &mut total);
            }
        }
    }
    messages.drain(..drop_until);
    (total < original).then_some(smaller)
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
            stable_system_len: None,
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
    fn steering_failure_and_the_latest_parallel_batch_remain_in_the_original_turn() {
        let mut steer = message("steer", MessageRole::User, "preserve edits");
        steer.content.metadata = Some(BTreeMap::from([(
            anima_core::STEER_METADATA_KEY.into(),
            DataValue::Bool(true),
        )]));
        let mut failure = message("failed", MessageRole::Tool, &"f".repeat(8_000));
        failure.content.metadata = Some(BTreeMap::from([(
            "toolStatus".into(),
            DataValue::String("error".into()),
        )]));
        let parallel = |id: &str| {
            let mut tool = message(id, MessageRole::Tool, &"q".repeat(8_000));
            tool.content.metadata = Some(BTreeMap::from([(
                anima_core::STEP_ID_METADATA_KEY.into(),
                DataValue::String("batch".into()),
            )]));
            tool
        };
        let original = request(vec![
            message("prior", MessageRole::User, "past"),
            message("answer", MessageRole::Assistant, "ok"),
            message("task", MessageRole::User, "do this"),
            failure,
            parallel("first"),
            parallel("second"),
            steer,
        ]);
        let smaller = shrink_overflowing_request(&original).unwrap();
        assert_eq!(smaller.messages, original.messages[2..]);
        assert!(shrink_overflowing_request(&smaller).is_none());
    }

    #[test]
    fn overflow_will_not_rewrite_attachments_or_uncertain_tool_outcomes() {
        let mut tool = message("prior", MessageRole::Tool, &"z".repeat(10_000));
        let mut attached = tool.clone();
        attached.content.attachments = Some(vec![anima_core::Attachment {
            attachment_type: anima_core::AttachmentType::Image,
            name: "evidence.png".into(),
            data: "uploads/evidence.png".into(),
            mime_type: None,
        }]);
        tool.content.metadata = Some(BTreeMap::from([("taskResult".into(), DataValue::Null)]));
        for result in [tool, attached] {
            let original = request(vec![
                message("task", MessageRole::User, "review this"),
                result,
                message("latest", MessageRole::Tool, "last result"),
            ]);
            assert!(shrink_overflowing_request(&original).is_none());
        }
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
