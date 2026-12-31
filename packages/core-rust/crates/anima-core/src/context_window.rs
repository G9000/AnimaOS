//! Context-window selection (spec §5.2): which of a session's earlier
//! messages a run sends to the model within its token budget. Pure: hosts
//! pass the history, an optional summary, the budget, and an estimator.

use std::borrow::Borrow;

use crate::primitives::{AttachmentType, Content, Message, MessageRole};
use crate::runtime_serde::data_value_json;

/// Characters per estimated token (spec §5.2).
pub const CHARS_PER_TOKEN: u64 = 4;
/// Tokens added per message for role and framing.
pub const MESSAGE_OVERHEAD_TOKENS: u64 = 8;
/// The calibration factor is clamped to this range (spec §5.2).
pub const MIN_CALIBRATION: f64 = 0.5;
pub const MAX_CALIBRATION: f64 = 2.0;
/// Images sent as images per window; older ones become text (spec §5.2).
pub const MAX_CONTEXT_IMAGES: usize = 4;

/// Host-supplied costs for the content actually sent through its model adapter.
/// Implementations can account for derived content without teaching the engine
/// about service metadata, document formats, or provider-specific rendering.
pub trait ContextTokenEstimator {
    fn message_tokens(&self, message: &Message) -> u64;
    fn text_tokens(&self, text: &str) -> u64;

    /// Opt in only when identical messages have a stable cost for an entire run.
    fn stable_message_costs(&self) -> bool {
        false
    }

    /// Implementations that know the provider format can use its actual
    /// schema serialization. The engine fallback counts full descriptors.
    fn tool_tokens(&self, tools: &[crate::ToolDescriptor]) -> u64 {
        if tools.is_empty() {
            return 0;
        }
        serde_json::to_string(tools).map_or(u64::MAX, |json| self.text_tokens(&json))
    }
}

/// Where each turn of `messages` starts, oldest first; `messages` are one
/// room's messages in transcript order. A turn starts at an original user
/// message. Mid-turn steering belongs to that request, just like assistant,
/// tool and system messages. A cut made only at these indices never separates an
/// assistant tool-call message from its tool results (providers reject a
/// tool result whose call is missing). Messages before the first user
/// message end a turn whose start is gone, unless the agent opened the
/// conversation: that first message is a turn of its own. Context selection, hot-tail
/// pruning, and the silent check-in grouping all cut here.
pub fn turn_starts<M: Borrow<Message>>(
    messages: &[M],
) -> impl DoubleEndedIterator<Item = usize> + '_ {
    messages
        .iter()
        .enumerate()
        .filter(|(index, message)| {
            let message = Borrow::<Message>::borrow(*message);
            if *index == 0 && crate::is_opening_message(message) {
                return true;
            }
            message.role == MessageRole::User
                && message
                    .content
                    .metadata
                    .as_ref()
                    .and_then(|m| m.get(crate::STEER_METADATA_KEY))
                    != Some(&crate::DataValue::Bool(true))
        })
        .map(|(index, _)| index)
}

/// Estimates tokens as characters ÷ 4 plus 8 per message plus serialized
/// tool-call arguments ÷ 4, times a per-session calibration (spec §5.2).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TokenEstimator {
    calibration: f64,
}

impl Default for TokenEstimator {
    fn default() -> Self {
        Self { calibration: 1.0 }
    }
}

impl TokenEstimator {
    pub fn new(calibration: f64) -> Self {
        Self {
            calibration: clamp_calibration(calibration),
        }
    }

    pub fn calibration(&self) -> f64 {
        self.calibration
    }

    /// The uncalibrated estimate of one message.
    pub fn raw_message_tokens(message: &Message) -> u64 {
        Self::ordinary_content_tokens(&message.content)
    }

    fn ordinary_content_tokens(content: &Content) -> u64 {
        let text = content.text.chars().count() as u64;
        let calls = content
            .metadata
            .as_ref()
            .and_then(|metadata| metadata.get("toolCalls"))
            .map_or(0, |calls| data_value_json(calls).chars().count() as u64);
        text.div_ceil(CHARS_PER_TOKEN) + MESSAGE_OVERHEAD_TOKENS + calls.div_ceil(CHARS_PER_TOKEN)
    }

    pub fn message_tokens(&self, message: &Message) -> u64 {
        self.content_tokens(&message.content)
    }

    /// Estimates ordinary text, framing and tool-call arguments.
    pub fn content_tokens(&self, content: &Content) -> u64 {
        self.scale(Self::ordinary_content_tokens(content))
    }

    /// The estimate of `text` sent as one message (a summary or an input).
    pub fn text_tokens(&self, text: &str) -> u64 {
        self.scale(
            (text.chars().count() as u64).div_ceil(CHARS_PER_TOKEN) + MESSAGE_OVERHEAD_TOKENS,
        )
    }

    fn scale(&self, tokens: u64) -> u64 {
        (tokens as f64 * self.calibration).ceil() as u64
    }
}

impl ContextTokenEstimator for TokenEstimator {
    fn stable_message_costs(&self) -> bool {
        true
    }

    fn message_tokens(&self, message: &Message) -> u64 {
        TokenEstimator::message_tokens(self, message)
    }

    fn text_tokens(&self, text: &str) -> u64 {
        TokenEstimator::text_tokens(self, text)
    }
}

/// The next run's calibration from this run's first model call: the
/// provider-reported prompt tokens over the estimate, clamped (spec §5.2).
pub fn calibration_factor(reported_prompt_tokens: u64, estimated_tokens: u64) -> f64 {
    if reported_prompt_tokens == 0 || estimated_tokens == 0 {
        return 1.0;
    }
    clamp_calibration(reported_prompt_tokens as f64 / estimated_tokens as f64)
}

fn clamp_calibration(value: f64) -> f64 {
    if value.is_finite() {
        value.clamp(MIN_CALIBRATION, MAX_CALIBRATION)
    } else {
        1.0
    }
}

/// A session summary (spec §5.4): text standing in for every message up to
/// and including `through_message_id`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ContextSummary {
    pub text: String,
    /// Must be the id of a turn-final message (the last message of a turn,
    /// the one before the next user message). The selection starts at the
    /// first user message after it, so with an id inside a turn the rest of
    /// that turn (for example tool results whose call the summary covers)
    /// would be neither summarized, sent, nor reported as dropped.
    pub through_message_id: String,
}

/// What a run sends and what it leaves out (spec §5.2–§5.3).
#[derive(Clone, Debug, PartialEq)]
pub struct ContextSelection {
    /// Whole turns, oldest first, with the image cap applied.
    pub messages: Vec<Message>,
    /// Whole turns left out that no summary covers, oldest first.
    pub dropped: Vec<Message>,
    /// Messages the summary covers.
    pub summarized: usize,
    /// The estimate of `messages` plus the summary.
    pub estimated_tokens: u64,
}

/// Selects `history` (model-visible, oldest first) within `budget_tokens`.
pub fn select_context(
    history: &[Message],
    summary: Option<&ContextSummary>,
    budget_tokens: u64,
    estimator: &dyn ContextTokenEstimator,
) -> ContextSelection {
    let covered = summary
        .and_then(|summary| {
            history
                .iter()
                .position(|message| message.id == summary.through_message_id)
        })
        .map_or(0, |index| index + 1);
    let candidates = &history[covered..];
    let summary_tokens = summary.map_or(0, |summary| estimator.text_tokens(&summary.text));
    let starts: Vec<usize> = turn_starts(candidates).collect();
    let Some(&first_turn) = starts.first() else {
        return ContextSelection {
            messages: Vec::new(),
            dropped: Vec::new(),
            summarized: covered,
            estimated_tokens: summary_tokens,
        };
    };
    let mut remaining = budget_tokens.saturating_sub(summary_tokens);
    let mut spent = 0u64;
    let mut keep_from = candidates.len();
    for (index, &start) in starts.iter().enumerate().rev() {
        let end = starts.get(index + 1).copied().unwrap_or(candidates.len());
        let cost: u64 = candidates[start..end]
            .iter()
            .map(|message| estimator.message_tokens(message))
            .sum();
        if cost > remaining {
            break;
        }
        remaining -= cost;
        spent += cost;
        keep_from = start;
    }
    let mut messages = candidates[keep_from..].to_vec();
    cap_images(&mut messages);
    ContextSelection {
        messages,
        dropped: candidates[first_turn..keep_from].to_vec(),
        summarized: covered,
        estimated_tokens: summary_tokens + spent,
    }
}

/// Safe, bounded notes never interpolate an inline payload or an absolute workspace path.
pub fn image_reference_text(name: &str, path: &str, reason: Option<&str>) -> String {
    fn inline(value: &str) -> bool {
        value
            .trim_start()
            .get(..5)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case("data:"))
    }
    fn label(value: &str, limit: usize) -> String {
        if inline(value) {
            return "[inline image]".into();
        }
        value
            .chars()
            .filter(|character| !character.is_control())
            .take(limit)
            .collect()
    }
    let path = path.trim_start();
    let path = if inline(path) {
        "[inline image]".into()
    } else if path.starts_with(['/', '\\'])
        || path.as_bytes().get(1) == Some(&b':')
        || path.len() > 4096
        || path.contains("://")
    {
        "[untrusted image reference]".into()
    } else {
        label(path, 1024)
    };
    let name = label(name, 256);
    match reason {
        Some(reason) => format!("[Image {name} at {path}: {}]", label(reason, 160)),
        None => format!("[image: {name} ({path})]"),
    }
}

/// Keeps the newest `MAX_CONTEXT_IMAGES` image attachments; older ones
/// become bounded references in their message's text.
fn cap_images(messages: &mut [Message]) {
    let mut kept = 0;
    for message in messages.iter_mut().rev() {
        let Some(attachments) = message.content.attachments.take() else {
            continue;
        };
        let mut remaining = Vec::with_capacity(attachments.len());
        let mut notes = Vec::new();
        for attachment in attachments {
            if attachment.attachment_type != AttachmentType::Image {
                remaining.push(attachment);
            } else if kept < MAX_CONTEXT_IMAGES {
                kept += 1;
                remaining.push(attachment);
            } else {
                notes.push(image_reference_text(
                    &attachment.name,
                    &attachment.data,
                    None,
                ));
            }
        }
        message.content.attachments = (!remaining.is_empty()).then_some(remaining);
        for note in notes {
            message.content.text.push('\n');
            message.content.text.push_str(&note);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::primitives::{Attachment, AttachmentType, Content, DataValue, Message, MessageRole};
    use std::collections::BTreeMap;

    /// A message whose text is `chars` characters: `chars / 4` tokens plus
    /// the 8-token overhead.
    fn message(id: &str, role: MessageRole, chars: usize) -> Message {
        Message {
            id: id.into(),
            agent_id: "agent-1".into(),
            room_id: "chat:a".into(),
            content: Content {
                text: "x".repeat(chars),
                ..Content::default()
            },
            role,
            created_at_ms: 1,
        }
    }

    /// A user + assistant turn of 16 + 16 tokens.
    fn turn(n: usize) -> Vec<Message> {
        vec![
            message(&format!("u{n}"), MessageRole::User, 32),
            message(&format!("a{n}"), MessageRole::Assistant, 32),
        ]
    }

    fn ids(messages: &[Message]) -> Vec<&str> {
        messages.iter().map(|message| message.id.as_str()).collect()
    }

    #[test]
    fn request_costs_reuse_only_stable_canonical_messages_in_one_run() {
        use crate::request_budget::{RequestBudget, RunCosts};
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };

        struct Counts {
            calls: Arc<AtomicUsize>,
            stable: bool,
        }
        impl ContextTokenEstimator for Counts {
            fn message_tokens(&self, message: &Message) -> u64 {
                self.calls.fetch_add(1, Ordering::Relaxed);
                message.content.text.len() as u64
            }
            fn text_tokens(&self, text: &str) -> u64 {
                text.len() as u64
            }
            fn stable_message_costs(&self) -> bool {
                self.stable
            }
        }

        for stable in [false, true] {
            let calls = Arc::new(AtomicUsize::new(0));
            let budget = RequestBudget::new(
                256,
                Counts {
                    calls: calls.clone(),
                    stable,
                },
            );
            let mut costs = RunCosts::new(2, Some(&budget));
            let mut messages = turn(1);
            messages.push(message("input", MessageRole::User, 10));
            messages.push(message("tool", MessageRole::Tool, 50));
            let view = message("tool", MessageRole::Tool, 4);
            let pruning = Default::default();
            let mut project = |messages: &[Message], system: &str, views: &[(usize, &Message)]| {
                calls.store(0, Ordering::Relaxed);
                let (selected, estimate) = budget.project_with_views(
                    &mut system.to_owned(),
                    messages,
                    &[],
                    &mut costs,
                    &pruning,
                    views,
                );
                (
                    selected.into_owned(messages).len(),
                    estimate.message_tokens,
                    calls.load(Ordering::Relaxed),
                )
            };
            assert_eq!(project(&messages, "", &[]), (4, 124, 4));
            messages.push(message("steering", MessageRole::User, 5));
            assert_eq!(
                project(&messages, "", &[(3, &view)]),
                (5, 83, if stable { 2 } else { 5 })
            );
            assert_eq!(
                project(&messages, &"x".repeat(210), &[]),
                (3, 65, if stable { 0 } else { 3 })
            );
            assert_eq!(
                project(&messages, "", &[]),
                (5, 129, if stable { 0 } else { 5 })
            );
            assert_eq!(messages[3].content.text.len(), 50);
            let mut next_run = RunCosts::new(2, Some(&budget));
            messages[0].content.text = "new".into();
            let (_, estimate) = budget.project_with_views(
                &mut String::new(),
                &messages,
                &[],
                &mut next_run,
                &pruning,
                &[],
            );
            assert_eq!(estimate.message_tokens, 100);
        }
    }

    #[test]
    fn request_views_move_unchanged_rows_and_restore_every_original_after_trimming() {
        use crate::request_budget::RequestProjection;
        use std::borrow::Cow;

        let mut messages = turn(1);
        messages.push(message("one", MessageRole::Tool, 8_192));
        messages.push(message("input", MessageRole::User, 16_384));
        messages.push(message("two", MessageRole::Tool, 4_096));
        let original = messages.clone();
        let pointers = |rows: &[Message]| {
            rows.iter()
                .map(|m| m.content.text.as_ptr())
                .collect::<Vec<_>>()
        };
        let buffers = pointers(&messages);
        let hint = message("two", MessageRole::Tool, 7);
        for omitted in [0, 2, 3, 5] {
            let project = |rows: &[Message]| {
                let mut views: Vec<_> = rows.iter().map(Cow::Borrowed).collect();
                views[2] = Cow::Owned(message("one", MessageRole::Tool, 5));
                views[4] = Cow::Borrowed(&hint);
                RequestProjection::from_views(rows, views, omitted)
            };
            let copied = project(&messages).into_owned(&messages);
            let mut projection = project(&messages);
            let rows = projection.take_from(&mut messages);
            assert_eq!(rows, copied);
            assert_eq!(messages.as_slice(), &original[..omitted]);
            for (index, row) in rows.iter().enumerate() {
                match index + omitted {
                    2 => assert_eq!(row.content.text.len(), 5),
                    4 => assert_eq!(row, &hint),
                    i => assert_eq!(row.content.text.as_ptr(), buffers[i]),
                }
            }
            projection.restore(&mut messages, rows);
            assert_eq!(messages, original);
            assert_eq!(pointers(&messages), buffers);
        }
    }

    fn image(name: &str) -> Attachment {
        Attachment {
            attachment_type: AttachmentType::Image,
            name: name.into(),
            data: format!("uploads/{name}"),
            mime_type: Some("image/png".into()),
        }
    }

    #[test]
    fn older_image_notes_never_expand_inline_data_or_expose_private_paths() {
        let mut history = turn(1);
        let mut inline = image("first.png");
        inline.data = format!("data:image/png;base64,{}", "secret".repeat(20_000));
        let mut path = image("other.png");
        path.data = r"C:\private\secret.png".into();
        history[0].content.attachments = Some(vec![inline, path]);
        history.extend(turn(2));
        history[2].content.attachments = Some(vec![image("last.png"); MAX_CONTEXT_IMAGES]);
        let selection = select_context(&history, None, 10_000, &TokenEstimator::default());
        let old = &selection.messages[0].content;
        assert!(old.attachments.is_none());
        assert!(old.text.contains("[inline image]"));
        assert!(old.text.contains("[untrusted image reference]"));
        assert!(!old.text.contains("secret"));
        assert!(old.text.len() < 256);
        assert!(
            history[0].content.attachments.as_ref().unwrap()[0]
                .data
                .len()
                > 100_000
        );
    }

    #[test]
    fn request_budget_protects_steering_and_current_tools_even_when_the_active_turn_is_oversized() {
        use crate::request_budget::{active_turn_start, model_input_budget, RequestBudget};
        let mut messages = turn(1);
        messages.push(message("active", MessageRole::User, 200));
        messages.push(message("call", MessageRole::Assistant, 80));
        messages.push(message("result", MessageRole::Tool, 3000));
        let mut steer = message("clarification", MessageRole::User, 60);
        steer.content.metadata = Some(BTreeMap::from([(
            crate::STEER_METADATA_KEY.to_owned(),
            DataValue::Bool(true),
        )]));
        messages.push(steer);
        let mut request = crate::ModelGenerateRequest {
            stable_system_len: None,
            messages,
            system: "pinned".into(),
            max_tokens: Some(100),
            temperature: None,
        };
        let start = active_turn_start(&request.messages);
        assert_eq!(start, 2);
        let budget = RequestBudget::new(
            model_input_budget(300, request.max_tokens),
            TokenEstimator::default(),
        );
        let protected = request.messages[start..].to_vec();
        let (selected, estimate) = budget.project(
            &mut request.system,
            &request.messages,
            &[],
            start,
            &Default::default(),
        );
        assert!(estimate.input_tokens() > 300);
        assert_eq!(estimate.omitted_messages, 2);
        assert_eq!(selected, protected);
        assert!(request.system.starts_with("pinned"));
    }

    #[test]
    fn schema_growth_alone_can_displace_history_and_keeps_steered_turns_together() {
        use crate::request_budget::RequestBudget;
        let mut messages = turn(1);
        let mut steer = message("steer", MessageRole::User, 32);
        steer.content.metadata = Some(BTreeMap::from([(
            crate::STEER_METADATA_KEY.into(),
            DataValue::Bool(true),
        )]));
        messages.push(steer);
        messages.push(message("reply", MessageRole::Assistant, 32));
        messages.extend(turn(2));
        messages.push(message("active", MessageRole::User, 32));
        let mut request = crate::ModelGenerateRequest {
            stable_system_len: None,
            messages,
            system: "system".into(),
            max_tokens: None,
            temperature: None,
        };
        let tools = [crate::ToolDescriptor {
            name: "read".into(),
            description: "read".repeat(200),
            parameters_schema: BTreeMap::new(),
            examples: None,
        }];
        let estimator = TokenEstimator::default();
        let tools_cost = estimator.text_tokens(&serde_json::to_string(&tools).unwrap());
        let budget = RequestBudget::new(tools_cost + 103, estimator);
        assert_eq!(
            budget
                .estimate(&request.system, &request.messages, &[], 6)
                .omitted_messages,
            0
        );
        let (selected, estimate) = budget.project(
            &mut request.system,
            &request.messages,
            &tools,
            6,
            &Default::default(),
        );
        assert_eq!(ids(&selected), ["u2", "a2", "active"]);
        // The earlier session selection must use that same boundary.
        let history = select_context(&request.messages[..6], None, 64, &estimator);
        assert_eq!(ids(&history.messages), ["u2", "a2"]);
        assert_eq!(ids(&history.dropped), ["u1", "a1", "steer", "reply"]);
        assert_eq!(estimate.omitted_messages, 4);
        assert_eq!(estimate.tool_tokens, tools_cost);
        assert_eq!(
            estimate.system_tokens,
            estimator.text_tokens(&request.system)
        );
        assert_eq!(estimate.message_tokens, 48);
        assert!(estimate.input_tokens() <= tools_cost + 103);
    }

    #[test]
    fn turn_starts_mark_each_user_message() {
        let messages = vec![
            message("t", MessageRole::Tool, 4),
            message("u1", MessageRole::User, 4),
            message("a1", MessageRole::Assistant, 4),
            message("s1", MessageRole::System, 4),
            message("u2", MessageRole::User, 4),
        ];
        assert_eq!(turn_starts(&messages).collect::<Vec<_>>(), [1, 4]);
        assert_eq!(turn_starts(&messages).next_back(), Some(4));
        let borrowed: Vec<&Message> = messages.iter().collect();
        assert_eq!(turn_starts(&borrowed).collect::<Vec<_>>(), [1, 4]);
    }

    #[test]
    fn estimates_count_characters_overhead_tool_arguments_and_calibration() {
        let plain = message("m", MessageRole::User, 40);
        assert_eq!(TokenEstimator::raw_message_tokens(&plain), 10 + 8);
        assert_eq!(TokenEstimator::default().message_tokens(&plain), 18);
        assert_eq!(TokenEstimator::new(1.5).message_tokens(&plain), 27);
        let mut calls = message("c", MessageRole::Assistant, 0);
        calls.content.metadata = Some(BTreeMap::from([(
            "toolCalls".to_string(),
            DataValue::Array(vec![DataValue::String("ab".repeat(10))]),
        )]));
        // `["abab…"]` is 24 characters: 6 tokens on top of the overhead.
        assert_eq!(TokenEstimator::raw_message_tokens(&calls), 8 + 6);
        assert_eq!(TokenEstimator::default().text_tokens("abcd"), 1 + 8);
        assert_eq!(TokenEstimator::new(0.1).calibration(), MIN_CALIBRATION);
        assert_eq!(TokenEstimator::new(9.0).calibration(), MAX_CALIBRATION);
        assert_eq!(TokenEstimator::new(f64::NAN).calibration(), 1.0);
    }

    #[test]
    fn calibration_is_reported_over_estimated_and_clamped() {
        assert_eq!(calibration_factor(150, 100), 1.5);
        assert_eq!(calibration_factor(1_000, 100), MAX_CALIBRATION);
        assert_eq!(calibration_factor(10, 100), MIN_CALIBRATION);
        assert_eq!(calibration_factor(0, 100), 1.0);
        assert_eq!(calibration_factor(100, 0), 1.0);
    }

    #[test]
    fn selection_keeps_the_newest_whole_turns_within_the_budget() {
        let history: Vec<Message> = (1..=3).flat_map(turn).collect();

        let selection = select_context(&history, None, 64, &TokenEstimator::default());

        assert_eq!(ids(&selection.messages), ["u2", "a2", "u3", "a3"]);
        assert_eq!(ids(&selection.dropped), ["u1", "a1"]);
        assert_eq!(selection.summarized, 0);
        assert_eq!(selection.estimated_tokens, 64);
        let everything = select_context(&history, None, 1_000, &TokenEstimator::default());
        assert_eq!(everything.messages.len(), 6);
        assert!(everything.dropped.is_empty());
    }

    #[test]
    fn selection_uses_adapter_costs_for_whole_turns_and_summary() {
        struct AdapterEstimator;
        impl ContextTokenEstimator for AdapterEstimator {
            fn message_tokens(&self, _message: &Message) -> u64 {
                50
            }

            fn text_tokens(&self, _text: &str) -> u64 {
                10
            }
        }
        let history: Vec<Message> = (1..=3).flat_map(turn).collect();
        let summary = ContextSummary {
            text: "summary".into(),
            through_message_id: "a1".into(),
        };
        let selected = select_context(&history, Some(&summary), 110, &AdapterEstimator);
        assert_eq!(ids(&selected.messages), ["u3", "a3"]);
        assert_eq!(ids(&selected.dropped), ["u2", "a2"]);
        assert_eq!(selected.estimated_tokens, 110);
        assert!(select_context(&history, None, 99, &AdapterEstimator)
            .messages
            .is_empty());
    }

    /// Task 3 review carry-forward: the first run of a new session has no
    /// history, or (after a restart mid-turn or a prune) no user message.
    #[test]
    fn an_empty_history_or_one_without_a_user_message_selects_and_drops_nothing() {
        let empty = select_context(&[], None, 1_000, &TokenEstimator::default());
        assert!(empty.messages.is_empty());
        assert!(empty.dropped.is_empty());
        assert_eq!(empty.summarized, 0);
        assert_eq!(empty.estimated_tokens, 0);

        let no_user = vec![
            message("orphan-result", MessageRole::Tool, 32),
            message("orphan-reply", MessageRole::Assistant, 32),
        ];
        let selection = select_context(&no_user, None, 1_000, &TokenEstimator::default());
        assert!(
            selection.messages.is_empty(),
            "no turn opens in this history"
        );
        assert!(
            selection.dropped.is_empty(),
            "messages without a turn opening are left out silently"
        );
        assert_eq!(selection.estimated_tokens, 0);

        let summary = ContextSummary {
            text: "s".repeat(64),
            through_message_id: "orphan-result".into(),
        };
        let summarized =
            select_context(&no_user, Some(&summary), 1_000, &TokenEstimator::default());
        assert!(summarized.messages.is_empty());
        assert_eq!(summarized.summarized, 1);
        assert_eq!(summarized.estimated_tokens, 24, "only the summary counts");
    }

    #[test]
    fn a_tool_call_turn_is_never_split_from_its_results() {
        let mut history = turn(1);
        history.extend([
            message("u2", MessageRole::User, 32),
            message("call", MessageRole::Assistant, 32),
            message("result", MessageRole::Tool, 32),
            message("a2", MessageRole::Assistant, 32),
        ]);
        history.extend(turn(3));

        // 80 tokens fit the newest turn (32) but not the 64-token tool turn.
        let selection = select_context(&history, None, 80, &TokenEstimator::default());

        assert_eq!(ids(&selection.messages), ["u3", "a3"]);
        assert_eq!(
            ids(&selection.dropped),
            ["u1", "a1", "u2", "call", "result", "a2"]
        );
    }

    #[test]
    fn a_history_that_starts_mid_turn_loses_its_leading_messages() {
        let mut history = vec![
            message("orphan-result", MessageRole::Tool, 32),
            message("orphan-reply", MessageRole::Assistant, 32),
        ];
        history.extend(turn(1));

        let selection = select_context(&history, None, 1_000, &TokenEstimator::default());

        assert_eq!(ids(&selection.messages), ["u1", "a1"]);
        assert!(
            selection.dropped.is_empty(),
            "a turn whose opening is gone is structural, not trimmed context"
        );
    }

    #[test]
    fn a_single_turn_larger_than_the_budget_is_dropped_whole() {
        let mut history = turn(1);
        history.extend([
            message("u2", MessageRole::User, 32),
            message("huge", MessageRole::Tool, 4_000),
        ]);

        let selection = select_context(&history, None, 100, &TokenEstimator::default());

        assert!(
            selection.messages.is_empty(),
            "the current message still goes alone"
        );
        assert_eq!(ids(&selection.dropped), ["u1", "a1", "u2", "huge"]);
        assert_eq!(selection.estimated_tokens, 0);
    }

    #[test]
    fn a_summary_covers_its_messages_and_counts_against_the_budget() {
        let history: Vec<Message> = (1..=3).flat_map(turn).collect();
        let summary = ContextSummary {
            text: "s".repeat(64),
            through_message_id: "a1".into(),
        };

        // 24 summary tokens + 32 fit exactly one uncovered turn.
        let selection = select_context(&history, Some(&summary), 56, &TokenEstimator::default());

        assert_eq!(ids(&selection.messages), ["u3", "a3"]);
        assert_eq!(ids(&selection.dropped), ["u2", "a2"]);
        assert_eq!(selection.summarized, 2);
        assert_eq!(selection.estimated_tokens, 56);

        let gone = ContextSummary {
            text: "s".repeat(64),
            through_message_id: "pruned-long-ago".into(),
        };
        let selection = select_context(&history, Some(&gone), 120, &TokenEstimator::default());
        assert_eq!(selection.messages.len(), 6);
        assert_eq!(selection.summarized, 0);
        assert_eq!(selection.estimated_tokens, 120, "the summary still counts");
    }

    #[test]
    fn only_the_newest_four_images_are_sent_as_images() {
        let mut history = Vec::new();
        for n in 1..=3 {
            let mut user = message(&format!("u{n}"), MessageRole::User, 4);
            user.content.attachments = Some(vec![
                image(&format!("{n}-a.png")),
                image(&format!("{n}-b.png")),
            ]);
            history.push(user);
            history.push(message(&format!("a{n}"), MessageRole::Assistant, 4));
        }

        let selection = select_context(&history, None, 10_000, &TokenEstimator::default());

        let oldest = &selection.messages[0];
        assert_eq!(oldest.content.attachments, None);
        assert!(oldest
            .content
            .text
            .ends_with("\n[image: 1-a.png (uploads/1-a.png)]\n[image: 1-b.png (uploads/1-b.png)]"));
        let kept: usize = selection
            .messages
            .iter()
            .filter_map(|message| message.content.attachments.as_ref())
            .map(Vec::len)
            .sum();
        assert_eq!(kept, MAX_CONTEXT_IMAGES);
        assert!(
            history[0].content.attachments.is_some(),
            "the history is untouched"
        );
    }
}
