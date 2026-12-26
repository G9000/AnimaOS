use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use futures::executor::block_on;

use super::*;
use crate::agent::{AgentConfig, TokenUsage};
use crate::context_window::{select_context, turn_starts, TokenEstimator};
use crate::model::{ModelAdapter, ModelGenerateRequest};
use crate::primitives::TaskStatus;
use crate::request_budget::{active_turn_start, RequestBudget};
use crate::{AgentRuntime, RunControl};

struct Model {
    reply: &'static str,
    stop: ModelStopReason,
    requests: Mutex<Vec<ModelGenerateRequest>>,
}

#[async_trait]
impl ModelAdapter for Model {
    fn provider(&self) -> &str {
        "opening"
    }

    async fn generate(
        &self,
        _config: &AgentConfig,
        request: &ModelGenerateRequest,
    ) -> Result<ModelGenerateResponse, String> {
        self.requests.lock().unwrap().push(request.clone());
        Ok(ModelGenerateResponse {
            content: Content {
                text: self.reply.into(),
                ..Content::default()
            },
            tool_calls: None,
            usage: TokenUsage::default(),
            stop_reason: self.stop,
        })
    }
}

fn runtime(reply: &'static str, stop: ModelStopReason) -> (AgentRuntime, Arc<Model>) {
    let model = Arc::new(Model {
        reply,
        stop,
        requests: Mutex::default(),
    });
    let config = AgentConfig {
        name: "Ada".into(),
        model: "test".into(),
        bio: None,
        lore: None,
        knowledge: None,
        topics: None,
        adjectives: None,
        style: None,
        provider: None,
        system: None,
        tools: None,
        plugins: None,
        settings: None,
        fallbacks: Vec::new(),
    };
    let mut runtime = AgentRuntime::new(config, model.clone());
    runtime.init();
    (runtime, model)
}

fn owner(id: &str) -> Message {
    Message {
        id: id.into(),
        ..cue("agent", "room")
    }
}

fn greeting() -> Message {
    let mut message = owner("hello");
    message.role = MessageRole::Assistant;
    message.content.text = "Hello".into();
    message.content.metadata = Some(BTreeMap::from([(
        OPENING_METADATA_KEY.into(),
        DataValue::Bool(true),
    )]));
    message
}

fn ids(messages: &[Message]) -> Vec<&str> {
    messages.iter().map(|message| message.id.as_str()).collect()
}

#[test]
fn an_opening_turn_records_only_the_agents_message() {
    let (mut runtime, model) = runtime("Hello there.", ModelStopReason::End);
    let control = RunControl::default();
    let steered = Content {
        text: "steered".into(),
        ..Content::default()
    };
    control.steering.push(steered).unwrap();
    runtime.set_run_control(control);
    let result = block_on(runtime.open_conversation("room".into()));
    assert_eq!(result.status, TaskStatus::Success);
    let [only] = runtime.messages() else {
        panic!("one message expected: {:?}", runtime.messages());
    };
    assert!(is_opening_message(only));
    assert_eq!(only.content.text, "Hello there.");
    let events = serde_json::to_string(runtime.events()).unwrap();
    assert!(!events.contains(CUE));
    let requests = model.requests.lock().unwrap();
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].messages.len(), 1);
    assert_eq!(requests[0].messages[0].role, MessageRole::User);
}

#[test]
fn the_turn_after_an_opening_still_sends_a_user_message_first() {
    let (mut runtime, model) = runtime("Nice to meet you.", ModelStopReason::End);
    let result = block_on(runtime.run_in_room_with_context(
        "room".into(),
        vec![greeting()],
        Content {
            text: "I am Sam".into(),
            ..Content::default()
        },
    ));
    assert_eq!(result.status, TaskStatus::Success);
    let requests = model.requests.lock().unwrap();
    let roles: Vec<_> = requests[0].messages.iter().map(|m| m.role).collect();
    assert_eq!(
        roles,
        [MessageRole::User, MessageRole::Assistant, MessageRole::User]
    );
    assert_eq!(requests[0].messages[1].content.text, "Hello");
    assert!(runtime.messages().iter().all(|m| m.content.text != CUE));
    assert!(runtime.messages().iter().all(|m| !is_opening_message(m)));
}

#[test]
fn empty_and_cut_off_openings_fail_without_the_marker() {
    for (reply, stop) in [
        ("  ", ModelStopReason::End),
        ("Hello, I", ModelStopReason::MaxTokens),
    ] {
        let (mut runtime, _) = runtime(reply, stop);
        let result = block_on(runtime.open_conversation("room".into()));
        assert_eq!(result.status, TaskStatus::Error);
        assert!(runtime.messages().iter().all(|m| !is_opening_message(m)));
    }
}

#[test]
fn context_selection_keeps_an_opening_message() {
    let history = [greeting(), owner("u1")];
    assert_eq!(turn_starts(&history).collect::<Vec<_>>(), [0, 1]);
    let selected = select_context(&history, None, 10_000, &TokenEstimator::default());
    assert_eq!(ids(&selected.messages), ["hello", "u1"]);
    let later = [owner("u0"), greeting()];
    assert_eq!(turn_starts(&later).collect::<Vec<_>>(), [0]);
}

#[test]
fn trimming_drops_the_cue_and_the_opening_together() {
    let mut conversation = with_cue(vec![greeting()]);
    assert_eq!(ids(&conversation), ["opening-cue", "hello"]);
    conversation.push(owner("u1"));
    assert_eq!(active_turn_start(&conversation), 2);
    let budget = RequestBudget::new(40, TokenEstimator::default());
    let estimate = budget.estimate("", &conversation, &[], 2);
    assert_eq!(estimate.omitted_messages, 2);
}
