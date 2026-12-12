use std::collections::{BTreeMap, VecDeque};
use std::sync::{Arc, Mutex};

use anima_harness::anima_core::{
    AgentConfig, Content, DataValue, EventType, ModelAdapter, ModelGenerateRequest,
    ModelGenerateResponse, ModelStopReason, TaskStatus, TokenUsage, ToolCall, ToolDescriptor,
};
use anima_harness::{Harness, HarnessError, HarnessTool};
use async_trait::async_trait;

#[derive(Clone, Default)]
struct ScriptedAdapter {
    responses: Arc<Mutex<VecDeque<ModelGenerateResponse>>>,
    requests: Arc<Mutex<Vec<ModelGenerateRequest>>>,
}

impl ScriptedAdapter {
    fn with_responses(responses: Vec<ModelGenerateResponse>) -> Self {
        Self {
            responses: Arc::new(Mutex::new(responses.into())),
            requests: Arc::new(Mutex::new(Vec::new())),
        }
    }
}

#[async_trait]
impl ModelAdapter for ScriptedAdapter {
    fn provider(&self) -> &str {
        "scripted"
    }

    fn single_attempt_contract(&self) -> bool {
        true
    }
    fn generated_usage_is_complete(&self, _response: &ModelGenerateResponse) -> bool {
        true
    }

    async fn generate(
        &self,
        _config: &AgentConfig,
        request: &ModelGenerateRequest,
    ) -> Result<ModelGenerateResponse, String> {
        self.requests.lock().unwrap().push(request.clone());
        self.responses
            .lock()
            .unwrap()
            .pop_front()
            .ok_or_else(|| "no scripted response left".to_owned())
    }
}

fn text_response(text: &str) -> ModelGenerateResponse {
    ModelGenerateResponse {
        content: Content {
            text: text.to_owned(),
            attachments: None,
            metadata: None,
        },
        tool_calls: None,
        usage: TokenUsage::default(),
        stop_reason: ModelStopReason::End,
    }
}

fn tool_call_response(name: &str, args: BTreeMap<String, DataValue>) -> ModelGenerateResponse {
    ModelGenerateResponse {
        content: Content::default(),
        tool_calls: Some(vec![ToolCall {
            id: format!("call-{name}"),
            name: name.to_owned(),
            args,
        }]),
        usage: TokenUsage::default(),
        stop_reason: ModelStopReason::ToolCall,
    }
}

#[derive(Clone, Default)]
struct EchoTool {
    calls: Arc<Mutex<Vec<BTreeMap<String, DataValue>>>>,
}

#[async_trait]
impl HarnessTool for EchoTool {
    fn descriptor(&self) -> ToolDescriptor {
        ToolDescriptor {
            name: "echo".to_owned(),
            description: "Echo the `text` argument back.".to_owned(),
            parameters_schema: BTreeMap::new(),
            examples: None,
        }
    }

    async fn execute(&self, args: BTreeMap<String, DataValue>) -> Result<Content, String> {
        let text = match args.get("text") {
            Some(DataValue::String(text)) => text.clone(),
            _ => return Err("missing string argument: text".to_owned()),
        };
        self.calls.lock().unwrap().push(args);
        Ok(Content {
            text,
            attachments: None,
            metadata: None,
        })
    }
}

fn harness_with(adapter: ScriptedAdapter) -> Harness {
    Harness::builder()
        .model("test-model")
        .adapter(Arc::new(adapter))
        .build()
        .expect("harness should build")
}

#[tokio::test]
async fn run_returns_model_text() {
    let adapter = ScriptedAdapter::with_responses(vec![text_response("hello there")]);
    let mut harness = harness_with(adapter);

    let result = harness.run("hi").await;

    assert_eq!(result.status, TaskStatus::Success);
    assert_eq!(
        result.data.map(|content| content.text).as_deref(),
        Some("hello there")
    );
}

#[tokio::test]
async fn run_dispatches_tool_calls_then_returns_final_text() {
    let adapter = ScriptedAdapter::with_responses(vec![
        tool_call_response(
            "echo",
            BTreeMap::from([("text".to_owned(), DataValue::String("ping".to_owned()))]),
        ),
        text_response("done"),
    ]);
    let echo = EchoTool::default();
    let calls = echo.calls.clone();
    let mut harness = Harness::builder()
        .model("test-model")
        .adapter(Arc::new(adapter))
        .tool(echo)
        .build()
        .expect("harness should build");

    let result = harness.run("use the tool").await;

    assert_eq!(result.status, TaskStatus::Success);
    assert_eq!(
        result.data.map(|content| content.text).as_deref(),
        Some("done")
    );
    assert_eq!(
        calls.lock().unwrap().as_slice(),
        &[BTreeMap::from([(
            "text".to_owned(),
            DataValue::String("ping".to_owned())
        )])]
    );
}

#[tokio::test]
async fn one_unknown_tool_is_refused_without_dispatch_and_can_finish_honestly() {
    let adapter = ScriptedAdapter::with_responses(vec![
        tool_call_response("missing", BTreeMap::new()),
        text_response("The requested tool was refused; no action was performed."),
    ]);
    let requests = adapter.requests.clone();
    let mut harness = harness_with(adapter);
    let original = harness.config().clone();

    let result = harness.run("use an unknown tool").await;

    assert_eq!(result.status, TaskStatus::Success);
    assert!(result
        .data
        .as_ref()
        .unwrap()
        .text
        .contains("refused; no action"));
    assert_eq!(requests.lock().unwrap().len(), 2);
    assert_eq!(harness.config(), &original);
    let refused: Vec<_> = harness
        .messages()
        .iter()
        .filter(|message| message.role == anima_core::MessageRole::Tool)
        .collect();
    assert_eq!(refused.len(), 1);
    let result = refused[0]
        .content
        .metadata
        .as_ref()
        .unwrap()
        .get("taskResult")
        .unwrap();
    let DataValue::Object(result) = result else {
        panic!("the refusal is a typed error");
    };
    assert_eq!(
        result.get("status"),
        Some(&DataValue::String("error".into()))
    );
    assert!(
        harness.snapshot().events.iter().all(|event| !matches!(
            event.event_type,
            EventType::ToolBefore | EventType::ToolAfter
        )),
        "the refusal never enters ToolSet dispatch"
    );
}

#[tokio::test]
async fn tool_iteration_limit_is_enforced() {
    let adapter = ScriptedAdapter::with_responses(vec![
        tool_call_response("echo", BTreeMap::new()),
        tool_call_response("echo", BTreeMap::new()),
        text_response("unreachable"),
    ]);
    let mut harness = Harness::builder()
        .model("test-model")
        .adapter(Arc::new(adapter))
        .tool(EchoTool::default())
        .max_tool_iterations(1)
        .build()
        .expect("harness should build");

    let result = harness.run("loop forever").await;

    assert_eq!(result.status, TaskStatus::Error);
    assert_eq!(
        result.error.as_deref(),
        Some("tool iteration limit exceeded")
    );
}

#[derive(Clone, Default)]
struct BudgetAwareAdapter {
    requests: Arc<Mutex<Vec<(AgentConfig, ModelGenerateRequest)>>>,
}

#[async_trait]
impl ModelAdapter for BudgetAwareAdapter {
    fn provider(&self) -> &str {
        "budget-aware"
    }

    fn single_attempt_contract(&self) -> bool {
        true
    }
    fn generated_usage_is_complete(&self, _response: &ModelGenerateResponse) -> bool {
        true
    }

    async fn generate(
        &self,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
    ) -> Result<ModelGenerateResponse, String> {
        self.requests
            .lock()
            .unwrap()
            .push((config.clone(), request.clone()));
        if config.tools.as_ref().is_some_and(Vec::is_empty) {
            Ok(text_response(
                "Echo confirmed. The remaining requested action is unfinished.",
            ))
        } else {
            Ok(tool_call_response(
                "echo",
                BTreeMap::from([("text".into(), DataValue::String("confirmed echo".into()))]),
            ))
        }
    }
}

#[tokio::test]
async fn budget_wrapup_uses_one_tool_free_next_call_without_mutating_harness_grants() {
    let adapter = BudgetAwareAdapter::default();
    let requests = adapter.requests.clone();
    let echo = EchoTool::default();
    let calls = echo.calls.clone();
    let mut harness = Harness::builder()
        .model("test-model")
        .adapter(Arc::new(adapter))
        .tool(echo)
        .max_tool_iterations(1)
        .build()
        .unwrap();
    let original = harness.config().clone();
    let result = harness.run("Echo then do the remaining action").await;
    let requests = requests.lock().unwrap();
    assert_eq!(requests.len(), 2);
    assert_eq!(
        requests[1].0.tools,
        Some(Vec::new()),
        "M23: the existing next call must receive an explicit empty tool configuration"
    );
    assert!(requests[1].1.system.contains("Tool-round budget exhausted"));
    assert_eq!(
        requests[1]
            .1
            .messages
            .iter()
            .filter(|message| message.role == anima_core::MessageRole::User)
            .count(),
        1
    );
    assert!(requests[1]
        .1
        .messages
        .iter()
        .any(|message| message.role == anima_core::MessageRole::Tool
            && message.content.text.contains("confirmed echo")));
    assert_eq!(calls.lock().unwrap().len(), 1);
    assert_eq!(result.status, TaskStatus::Success);
    assert_eq!(
        result
            .data
            .as_ref()
            .unwrap()
            .metadata
            .as_ref()
            .unwrap()
            .get("budgetWrapup"),
        Some(&DataValue::Bool(true))
    );
    assert_eq!(harness.config(), &original);
}

#[tokio::test]
async fn events_are_emitted_to_listener() {
    let events: Arc<Mutex<Vec<EventType>>> = Arc::new(Mutex::new(Vec::new()));
    let listener_events = events.clone();
    let adapter = ScriptedAdapter::with_responses(vec![text_response("ok")]);
    let mut harness = Harness::builder()
        .model("test-model")
        .adapter(Arc::new(adapter))
        .on_event(move |event| listener_events.lock().unwrap().push(event.event_type))
        .build()
        .expect("harness should build");

    let result = harness.run("hi").await;

    assert_eq!(result.status, TaskStatus::Success);
    let events = events.lock().unwrap();
    assert!(events.contains(&EventType::AgentSpawned));
    assert!(events.contains(&EventType::TaskStarted));
    assert!(events.contains(&EventType::TaskCompleted));
}

#[tokio::test]
async fn chat_includes_previous_messages_in_history() {
    let adapter = ScriptedAdapter::with_responses(vec![text_response("one"), text_response("two")]);
    let requests = adapter.requests.clone();
    let mut harness = harness_with(adapter);

    let first = harness.chat("first").await;
    let second = harness.chat("second").await;

    assert_eq!(first.status, TaskStatus::Success);
    assert_eq!(second.status, TaskStatus::Success);
    let requests = requests.lock().unwrap();
    assert_eq!(requests.len(), 2);
    assert!(
        requests[1].messages.len() > requests[0].messages.len(),
        "second chat request should include prior conversation history"
    );
}

#[tokio::test]
async fn chat_refits_after_tool_execution_without_losing_the_active_exchange() {
    let output = "q".repeat(760);
    let old = "p".repeat(4_400);
    let adapter = ScriptedAdapter::with_responses(vec![
        text_response("previous"),
        tool_call_response(
            "echo",
            BTreeMap::from([("text".into(), DataValue::String(output.clone()))]),
        ),
        text_response("done"),
    ]);
    let requests = adapter.requests.clone();
    let tool = EchoTool::default();
    let calls = tool.calls.clone();
    let mut harness = Harness::builder()
        .model("test-model")
        .adapter(Arc::new(adapter))
        .system("Keep this system instruction.")
        .context_window_tokens(1800)
        .max_tokens(200)
        .tool(tool)
        .build()
        .unwrap();
    assert_eq!(harness.chat(&old).await.status, TaskStatus::Success);
    assert_eq!(
        harness.chat("echo the sample").await.status,
        TaskStatus::Success
    );
    let requests = requests.lock().unwrap();
    assert_eq!(requests.len(), 3);
    assert_eq!(calls.lock().unwrap().len(), 1);
    assert_eq!(requests[1].messages[0].content.text, old);
    let final_request = &requests[2];
    assert_eq!(final_request.messages.len(), 3);
    assert_eq!(final_request.messages[0].content.text, "echo the sample");
    assert!(final_request.messages[1]
        .content
        .metadata
        .as_ref()
        .unwrap()
        .contains_key("toolCalls"));
    assert_eq!(final_request.messages[2].content.text, output);
    assert!(final_request
        .system
        .contains("Keep this system instruction."));
    assert!(final_request.system.contains("Earlier turns were omitted"));
    let estimate = harness.last_request_estimate().unwrap();
    assert_eq!(estimate.omitted_messages, 2);
    assert!(estimate.input_tokens() <= 1510);
    assert!(estimate.tool_tokens > 0 && estimate.system_tokens > 0);
    assert_eq!(harness.messages()[0].content.text, old);
    assert_eq!(harness.snapshot().messages.len(), 6);
}

#[tokio::test]
async fn restored_chat_retains_the_window_and_keeps_the_newest_complete_turn() {
    let adapter = ScriptedAdapter::with_responses(vec![
        text_response("old"),
        text_response("recent"),
        text_response("answer"),
    ]);
    let requests = adapter.requests.clone();
    let mut harness = Harness::builder()
        .model("test-model")
        .adapter(Arc::new(adapter.clone()))
        .system("Be brief.")
        .context_window_tokens(256)
        .build()
        .unwrap();
    let long = "λ".repeat(1_500);
    assert_eq!(harness.chat(&long).await.status, TaskStatus::Success);
    let oversized = harness.last_request_estimate().unwrap();
    assert!(oversized.input_tokens() > 256);
    assert_eq!(oversized.omitted_messages, 0);
    assert_eq!(harness.chat("newest").await.status, TaskStatus::Success);
    let mut restored = Harness::restore(harness.snapshot(), Arc::new(adapter), Default::default());
    restored
        .set_execution_context(harness.execution_context().unwrap().clone())
        .unwrap();
    assert_eq!(restored.chat("now").await.status, TaskStatus::Success);
    let requests = requests.lock().unwrap();
    assert_eq!(
        requests[0].messages[0].content.text, long,
        "never clip active input"
    );
    assert_eq!(
        requests[2]
            .messages
            .iter()
            .map(|m| m.content.text.as_str())
            .collect::<Vec<_>>(),
        ["newest", "recent", "now"]
    );
    assert_eq!(
        restored.last_request_estimate().unwrap().omitted_messages,
        2
    );
    assert_eq!(restored.messages().len(), 6);
}

#[test]
fn a_custom_context_window_must_leave_room_for_input() {
    // At 114 the reply and framing leave only the role overhead.
    for window in [0, 100, 101, 102, 114] {
        assert!(matches!(
            Harness::builder()
                .model("test")
                .adapter(Arc::new(ScriptedAdapter::default()))
                .context_window_tokens(window)
                .max_tokens(101)
                .build(),
            Err(HarnessError::InvalidExecutionOptions(_))
        ));
    }
}

#[tokio::test]
async fn snapshot_round_trip_preserves_conversation() {
    let adapter = ScriptedAdapter::with_responses(vec![text_response("remembered")]);
    let mut harness = Harness::builder()
        .name("snapshot-agent")
        .model("test-model")
        .adapter(Arc::new(adapter.clone()))
        .tool(EchoTool::default())
        .build()
        .expect("harness should build");
    let result = harness.run("hi").await;
    assert_eq!(result.status, TaskStatus::Success);

    let snapshot = harness.snapshot();
    let restored = Harness::restore(snapshot, Arc::new(adapter), Default::default());

    assert_eq!(restored.config().name, "snapshot-agent");
    assert_eq!(restored.messages(), harness.messages());
}

#[test]
fn builder_requires_a_model() {
    let adapter = ScriptedAdapter::default();
    let result = Harness::builder().adapter(Arc::new(adapter)).build();
    assert_eq!(result.err(), Some(HarnessError::MissingModel));
}

#[test]
fn builder_rejects_unknown_providers() {
    let result = Harness::builder()
        .provider("not-a-provider")
        .model("test-model")
        .build();
    assert_eq!(
        result.err(),
        Some(HarnessError::UnknownProvider("not-a-provider".to_owned()))
    );
}

#[test]
fn builder_requires_a_provider_without_custom_adapter() {
    let result = Harness::builder().model("test-model").build();
    assert_eq!(result.err(), Some(HarnessError::MissingProvider));
}
