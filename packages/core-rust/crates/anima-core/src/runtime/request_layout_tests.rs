//! What stays the same between requests comes first, so providers can reuse it.
use super::*;
use crate::{ModelGenerateResponse, ProviderResult};
use async_trait::async_trait;
use futures::executor::block_on;
use std::sync::atomic::AtomicUsize;
use std::sync::Mutex;

struct Recorder(Mutex<Vec<ModelGenerateRequest>>);

#[async_trait]
impl ModelAdapter for Recorder {
    fn provider(&self) -> &str {
        "recorder"
    }

    async fn generate(
        &self,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
    ) -> Result<ModelGenerateResponse, String> {
        self.0.lock().unwrap().push(request.clone());
        let last = request.messages.last().unwrap();
        let act = config.allows_tool("look")
            && (last.role == MessageRole::User || last.content.text == "again");
        Ok(ModelGenerateResponse {
            content: text(if act { "" } else { "done" }),
            tool_calls: act.then(|| {
                vec![ToolCall {
                    id: format!("call-{}", request.messages.len()),
                    name: "look".into(),
                    args: BTreeMap::new(),
                }]
            }),
            usage: TokenUsage::default(),
            stop_reason: if act {
                ModelStopReason::ToolCall
            } else {
                ModelStopReason::End
            },
        })
    }
}

/// A clock that moves on every read, or notes that never change.
struct Details {
    fixed: bool,
    reads: AtomicUsize,
}

#[async_trait]
impl Provider for Details {
    fn name(&self) -> &str {
        if self.fixed {
            "notes"
        } else {
            "clock"
        }
    }
    fn description(&self) -> &str {
        "Test details"
    }
    fn refresh_each_model_request(&self) -> bool {
        !self.fixed
    }
    fn stable_between_messages(&self) -> bool {
        self.fixed
    }
    async fn get(&self, _: &AgentRuntime, _: &Message) -> Result<ProviderResult, String> {
        let read = self.reads.fetch_add(1, Ordering::SeqCst);
        Ok(ProviderResult {
            text: if self.fixed {
                "saved summary".into()
            } else {
                format!("tick {read}")
            },
            metadata: None,
        })
    }
}

fn text(value: &str) -> Content {
    Content {
        text: value.into(),
        ..Default::default()
    }
}

fn runtime(tool_rounds: Option<usize>) -> (AgentRuntime, Arc<Recorder>) {
    let model = Arc::new(Recorder(Mutex::default()));
    let mut config: AgentConfig = serde_json::from_value(serde_json::json!({
        "name": "Ada", "model": "recorder", "system": "Custom owner voice",
        "tools": [{"name": "look", "description": "Look", "parameters_schema": {}}],
    }))
    .unwrap();
    config
        .settings
        .get_or_insert_with(Default::default)
        .max_tool_iterations = tool_rounds;
    let mut runtime = AgentRuntime::new(config, model.clone());
    for fixed in [false, true] {
        runtime.register_provider(Arc::new(Details {
            fixed,
            reads: AtomicUsize::new(0),
        }));
    }
    runtime.init();
    (runtime, model)
}

fn send(runtime: &mut AgentRuntime, input: &str, result: &'static str) {
    let history = runtime.messages().to_vec();
    let reply = block_on(runtime.run_in_room_with_context_and_tools(
        "room".into(),
        history,
        text(input),
        |_, _, _| async move { TaskResult::success(text(result), 1) },
    ));
    assert_eq!(reply.status, TaskStatus::Success);
}

#[test]
fn only_the_end_of_the_instructions_changes_between_steps_and_messages() {
    let (mut runtime, model) = runtime(None);
    send(&mut runtime, "First", "seen");
    send(&mut runtime, "Second", "seen");
    let requests = model.0.lock().unwrap();
    assert_eq!(requests.len(), 4);
    let (fixed, _) = requests[0].cacheable_system().unwrap();
    assert!(fixed.starts_with("Custom owner voice"));
    assert!(fixed.contains(TOOL_USE_GUIDANCE));
    assert!(fixed.contains("[notes]: saved summary"));
    assert!(fixed.ends_with(REPLY_FORMAT_GUIDANCE));
    for (step, request) in requests.iter().enumerate() {
        let (same, changing) = request.cacheable_system().unwrap();
        assert_eq!(same, fixed, "request {step}");
        assert!(changing.starts_with(CURRENT_CONTEXT_HEADING));
        assert!(changing.contains(&format!("[clock]: tick {step}")));
        assert_eq!(
            changing.contains(TOOL_FOLLOW_THROUGH_GUIDANCE),
            step % 2 == 1
        );
    }
    for pair in requests.windows(2) {
        assert!(pair[1].messages.starts_with(&pair[0].messages));
    }
}

#[test]
fn the_tool_free_final_reply_keeps_its_context_but_expects_no_reuse() {
    let (mut runtime, model) = runtime(Some(1));
    send(&mut runtime, "First", "again");
    let requests = model.0.lock().unwrap();
    let last = requests.last().unwrap();
    assert!(last.cacheable_system().is_none());
    for part in ["Custom owner voice", "saved summary", "[clock]: tick"] {
        assert!(last.system.contains(part), "{part}");
    }
    assert!(last.system.ends_with(BUDGET_WRAPUP_GUIDANCE));
}

#[test]
fn instructions_for_one_message_change_without_touching_the_beginning() {
    let (mut runtime, model) = runtime(Some(1));
    send(&mut runtime, "Typed", "seen");
    runtime.add_message_guidance(&[], "Answer aloud.".into());
    runtime.add_message_guidance(&["look"], "Who is around.".into());
    runtime.add_message_guidance(&["hidden"], "Never shown.".into());
    send(&mut runtime, "Spoken", "again");
    let requests = model.0.lock().unwrap();
    let (typed, spoken, last) = (&requests[0], &requests[2], requests.last().unwrap());
    let (fixed, changing) = spoken.cacheable_system().unwrap();
    assert_eq!(fixed, typed.cacheable_system().unwrap().0);
    let (background, instructions) = changing.split_once(REQUEST_INSTRUCTIONS_HEADING).unwrap();
    assert!(background.contains("[clock]: tick"));
    assert_eq!(instructions, "\n\nAnswer aloud.\n\nWho is around.");
    assert!(!typed.system.contains(REQUEST_INSTRUCTIONS_HEADING));
    assert!(last.cacheable_system().is_none());
    assert!(last.system.contains("Answer aloud.") && !last.system.contains("Who is around."));
    assert!(!spoken.system.contains("Never shown."));
}

#[test]
fn a_shortened_history_is_reported_after_the_fixed_part() {
    struct Letters;
    impl crate::ContextTokenEstimator for Letters {
        fn message_tokens(&self, message: &Message) -> u64 {
            message.content.text.len() as u64
        }
        fn text_tokens(&self, _: &str) -> u64 {
            0
        }
    }
    let (mut runtime, model) = runtime(None);
    runtime.set_request_budget(crate::request_budget::RequestBudget::new(200, Letters));
    let long: &'static str = Box::leak("x".repeat(150).into_boxed_str());
    send(&mut runtime, "First", long);
    send(&mut runtime, "Second", long);
    let requests = model.0.lock().unwrap();
    let (first, last) = (&requests[0], requests.last().unwrap());
    assert!(last.messages.len() < 6, "the first turn was left out");
    let (fixed, changing) = last.cacheable_system().unwrap();
    assert_eq!(fixed, first.cacheable_system().unwrap().0);
    assert!(changing.contains("Earlier turns were omitted"));
}

#[test]
fn a_split_outside_the_text_is_ignored() {
    let request = |system: &str, stable_system_len| ModelGenerateRequest {
        system: system.into(),
        stable_system_len,
        messages: Vec::new(),
        temperature: None,
        max_tokens: None,
    };
    assert_eq!(
        request("fixed\n\nnow", Some(5)).cacheable_system(),
        Some(("fixed", "now"))
    );
    for (system, length) in [
        ("fixed", None),
        ("fixed", Some(9)),
        ("é", Some(1)),
        ("now", Some(0)),
    ] {
        assert_eq!(request(system, length).cacheable_system(), None);
    }
}
