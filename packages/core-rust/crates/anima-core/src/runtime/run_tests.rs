//! Isolated per-run copies, run deltas, and run-scoped step keys.

use super::{new_room_id, AgentRuntime, MAX_RETAINED_EVENTS};
use crate::agent::{AgentConfig, AgentStatus, TokenUsage};
use crate::events::EventType;
use crate::model::{ModelAdapter, ModelGenerateRequest, ModelGenerateResponse, ModelStopReason};
use crate::primitives::{Content, DataValue, MessageRole, TaskStatus};
use async_trait::async_trait;
use futures::executor::block_on;
use std::sync::Arc;

struct EchoModel;

#[async_trait]
impl ModelAdapter for EchoModel {
    fn provider(&self) -> &str {
        "echo"
    }

    async fn generate(
        &self,
        _config: &AgentConfig,
        request: &ModelGenerateRequest,
    ) -> Result<ModelGenerateResponse, String> {
        let input = request
            .messages
            .last()
            .map(|message| message.content.text.clone())
            .unwrap_or_default();
        Ok(ModelGenerateResponse {
            content: text(&format!("echo: {input}")),
            tool_calls: None,
            usage: usage(),
            stop_reason: ModelStopReason::End,
        })
    }
}

fn usage() -> TokenUsage {
    TokenUsage {
        prompt_tokens: 5,
        completion_tokens: 7,
        total_tokens: 12,
        cached_prompt_tokens: 2,
        reasoning_tokens: 3,
    }
}

fn config() -> AgentConfig {
    AgentConfig {
        name: "isolated".into(),
        model: "echo-model".into(),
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
    }
}

fn text(value: &str) -> Content {
    Content {
        text: value.into(),
        ..Content::default()
    }
}

fn canonical() -> AgentRuntime {
    let mut runtime = AgentRuntime::new(config(), Arc::new(EchoModel));
    runtime.init();
    runtime
}

fn room_history(runtime: &AgentRuntime, room_id: &str) -> Vec<crate::primitives::Message> {
    runtime
        .messages()
        .iter()
        .filter(|message| message.room_id == room_id)
        .cloned()
        .collect()
}

fn isolated_copy(canonical: &AgentRuntime, room_id: &str) -> AgentRuntime {
    AgentRuntime::from_snapshot(
        canonical.run_snapshot(room_history(canonical, room_id)),
        Arc::new(EchoModel),
    )
}

fn run_in(
    runtime: &mut AgentRuntime,
    room_id: &str,
    input: &str,
) -> crate::primitives::TaskResult<Content> {
    let history = room_history(runtime, room_id);
    block_on(runtime.run_in_room_with_context(room_id.into(), history, text(input)))
}

#[test]
fn isolated_copy_carries_only_its_room_and_no_events() {
    let mut canonical = canonical();
    run_in(&mut canonical, "room-a", "in a");
    run_in(&mut canonical, "room-b", "in b");

    let copy = canonical.run_snapshot(room_history(&canonical, "room-b"));
    let full = canonical.snapshot();

    assert_eq!(copy.messages.len(), 2);
    assert_eq!(copy.message_count, 2);
    assert!(copy
        .messages
        .iter()
        .all(|message| message.room_id == "room-b"));
    assert!(
        copy.events.is_empty(),
        "a run copy never carries the event log"
    );
    assert_eq!(copy.event_count, full.event_count);
    assert_eq!(copy.step_count, full.step_count);
    assert_eq!(copy.state, full.state);
    assert_eq!(copy.last_task, full.last_task);
}

#[test]
fn applying_a_delta_merges_exactly_one_run_and_reverting_restores_the_record() {
    let mut canonical = canonical();
    run_in(&mut canonical, "room-a", "first");
    let before = canonical.snapshot();

    let mut isolated = isolated_copy(&canonical, "room-b");
    let base = isolated.run_base();
    let result = run_in(&mut isolated, "room-b", "second");
    let delta = isolated.run_delta_since(&base);

    assert_eq!(result.status, TaskStatus::Success);
    assert_eq!(
        delta
            .messages
            .iter()
            .map(|message| (message.role, message.room_id.as_str()))
            .collect::<Vec<_>>(),
        [
            (MessageRole::User, "room-b"),
            (MessageRole::Assistant, "room-b")
        ]
    );
    assert_eq!(delta.token_usage, usage());
    assert_eq!(delta.status, AgentStatus::Completed);
    assert_eq!(delta.last_task, Some(result));
    assert!(delta.event_total > 0);
    assert_eq!(delta.event_total, delta.events.len());
    assert_eq!(
        canonical.snapshot(),
        before,
        "building and running a copy never touches the canonical record"
    );

    let undo = canonical.apply_run_delta(&delta);
    let applied = canonical.snapshot();
    assert_eq!(
        &applied.messages[..before.messages.len()],
        &before.messages[..]
    );
    assert_eq!(
        &applied.messages[before.messages.len()..],
        &delta.messages[..]
    );
    assert_eq!(
        applied.state.token_usage.total_tokens,
        before.state.token_usage.total_tokens + 12
    );
    assert_eq!(
        applied.state.token_usage.cached_prompt_tokens,
        before.state.token_usage.cached_prompt_tokens + 2
    );
    assert_eq!(
        applied.state.token_usage.reasoning_tokens,
        before.state.token_usage.reasoning_tokens + 3
    );
    assert_eq!(applied.event_count, before.event_count + delta.event_total);
    assert_eq!(applied.step_count, before.step_count + delta.step_count);
    assert_eq!(applied.last_task, delta.last_task);
    assert_eq!(applied.state.status, AgentStatus::Completed);

    canonical.revert_run_delta(&delta, undo);
    assert_eq!(canonical.snapshot(), before);
}

#[test]
fn copies_from_one_base_merge_independently_and_revert_by_id() {
    let mut canonical = canonical();
    let before = canonical.snapshot();
    let mut first = isolated_copy(&canonical, "room-a");
    let mut second = isolated_copy(&canonical, "room-b");
    let (first_base, second_base) = (first.run_base(), second.run_base());
    run_in(&mut first, "room-a", "from a");
    run_in(&mut second, "room-b", "from b");
    let first_delta = first.run_delta_since(&first_base);
    let second_delta = second.run_delta_since(&second_base);

    let first_undo = canonical.apply_run_delta(&first_delta);
    canonical.apply_run_delta(&second_delta);
    canonical.revert_run_delta(&first_delta, first_undo);

    let merged = canonical.snapshot();
    assert_eq!(merged.messages, second_delta.messages);
    assert_eq!(merged.state.token_usage, usage());
    assert_eq!(
        merged.event_count,
        before.event_count + second_delta.event_total
    );
    assert_eq!(
        merged.last_task, second_delta.last_task,
        "reverting an earlier run keeps a later run's result"
    );
    assert_eq!(merged.state.status, AgentStatus::Completed);
}

#[test]
fn applying_a_delta_keeps_the_retained_event_cap() {
    let mut canonical = canonical();
    for _ in 0..MAX_RETAINED_EVENTS {
        canonical.record_event(EventType::AgentTokens, DataValue::Null);
    }
    let before_total = canonical.snapshot().event_count;
    let mut isolated = isolated_copy(&canonical, "room-a");
    let base = isolated.run_base();
    for _ in 0..100 {
        isolated.record_event(EventType::AgentTokens, DataValue::Null);
    }
    let delta = isolated.run_delta_since(&base);

    assert_eq!(delta.event_total, 100);
    canonical.apply_run_delta(&delta);
    let applied = canonical.snapshot();
    assert_eq!(applied.events.len(), MAX_RETAINED_EVENTS);
    assert_eq!(applied.event_count, before_total + 100);
    assert_eq!(
        applied.events.last().map(|event| &event.id),
        delta.events.last().map(|event| &event.id)
    );
}

#[test]
fn new_room_ids_are_unique_generated_rooms() {
    let first = new_room_id();
    let second = new_room_id();

    assert_ne!(first, second);
    assert!(first.starts_with("room-") && second.starts_with("room-"));
}

use crate::agent::{AgentState, ToolDescriptor};
use crate::model::ToolCall;
use crate::persistence::{in_memory::InMemoryAdapter, StepStatus};
use crate::primitives::{Message, TaskResult};
use std::collections::BTreeMap;

/// Asks for `memory_search` once, then answers.
struct SearchOnceModel;

#[async_trait]
impl ModelAdapter for SearchOnceModel {
    fn provider(&self) -> &str {
        "search-once"
    }

    async fn generate(
        &self,
        _config: &AgentConfig,
        request: &ModelGenerateRequest,
    ) -> Result<ModelGenerateResponse, String> {
        if request
            .messages
            .iter()
            .any(|message| message.role == MessageRole::Tool)
        {
            return Ok(ModelGenerateResponse {
                content: text("done"),
                tool_calls: None,
                usage: TokenUsage::default(),
                stop_reason: ModelStopReason::End,
            });
        }
        Ok(ModelGenerateResponse {
            content: Content::default(),
            tool_calls: Some(vec![ToolCall {
                id: "search-1".into(),
                name: "memory_search".into(),
                args: BTreeMap::new(),
            }]),
            usage: TokenUsage::default(),
            stop_reason: ModelStopReason::ToolCall,
        })
    }
}

fn search_config() -> AgentConfig {
    AgentConfig {
        tools: Some(vec![ToolDescriptor {
            name: "memory_search".into(),
            description: "Search memories".into(),
            parameters_schema: BTreeMap::new(),
            examples: None,
        }]),
        ..config()
    }
}

#[test]
fn step_keys_include_the_run_id_unless_a_durable_retry_key_is_present() {
    let message = Message {
        id: "msg-1".into(),
        agent_id: "agent-1".into(),
        room_id: "room-a".into(),
        content: text("search"),
        role: MessageRole::User,
        created_at_ms: 1,
    };
    let call = ToolCall {
        id: "search-1".into(),
        name: "memory_search".into(),
        args: BTreeMap::new(),
    };
    let key = |run_id: Option<&str>, message: &Message| {
        super::tool_step_idempotency_key("agent-1", run_id, message, 1, 0, &call)
    };

    assert_ne!(key(Some("run_a"), &message), key(Some("run_b"), &message));
    assert_ne!(key(Some("run_a"), &message), key(None, &message));

    let mut keyed = message.clone();
    keyed.content.metadata = Some(BTreeMap::from([(
        "idempotencyKey".to_string(),
        DataValue::String("telegram-a:update:42".into()),
    )]));
    assert_eq!(
        key(Some("run_a"), &keyed),
        key(Some("run_b"), &keyed),
        "a durable retry key keeps tool steps replay-safe when a restart re-runs the work under a new run"
    );
    assert_eq!(key(Some("run_a"), &keyed), key(None, &keyed));
}

#[test]
fn copies_running_concurrently_persist_separate_tool_steps() {
    let db = Arc::new(InMemoryAdapter::new());
    let mut canonical = AgentRuntime::new(search_config(), Arc::new(SearchOnceModel));
    canonical.init();
    let tool =
        |_: AgentState, _: Message, _: ToolCall| async move { TaskResult::success(text("hit"), 1) };
    let mut steps_per_run = Vec::new();
    for run_id in ["run_a", "run_b"] {
        let mut copy = AgentRuntime::from_snapshot(
            canonical.run_snapshot(Vec::new()),
            Arc::new(SearchOnceModel),
        );
        copy.set_database(db.clone());
        copy.set_run_id(run_id);
        assert_eq!(copy.run_id(), Some(run_id));
        let base = copy.run_base();
        let result = block_on(copy.run_in_room_with_context_and_tools(
            new_room_id(),
            Vec::new(),
            text("search"),
            tool,
        ));
        assert_eq!(result.status, TaskStatus::Success);
        steps_per_run.push(copy.run_delta_since(&base).step_count);
    }

    let steps = db.recorded_steps();
    assert_eq!(steps_per_run, [1, 1]);
    assert_eq!(
        steps.len(),
        2,
        "copies share a starting step index but keep separate step rows"
    );
    assert_eq!(steps[0].step_index, steps[1].step_index);
    assert_ne!(steps[0].idempotency_key, steps[1].idempotency_key);
    assert!(steps.iter().all(|step| step.status == StepStatus::Done));
}

#[test]
fn content_retry_key_reads_the_supported_metadata_names() {
    for name in ["retryKey", "retry_key", "idempotencyKey", "idempotency_key"] {
        let content = Content {
            metadata: Some(BTreeMap::from([(
                name.to_string(),
                DataValue::String("key-1".into()),
            )])),
            ..Content::default()
        };
        assert_eq!(super::content_retry_key(&content), Some("key-1"), "{name}");
    }
    let blank = Content {
        metadata: Some(BTreeMap::from([(
            "idempotencyKey".to_string(),
            DataValue::String(String::new()),
        )])),
        ..Content::default()
    };
    assert_eq!(super::content_retry_key(&blank), None);
    assert_eq!(super::content_retry_key(&Content::default()), None);
}

#[test]
fn retain_messages_removes_only_rejected_messages_and_keeps_counters() {
    let mut canonical = canonical();
    run_in(&mut canonical, "room-a", "first");
    run_in(&mut canonical, "room-b", "second");
    let before = canonical.snapshot();

    let removed = canonical.retain_messages(|message| message.room_id != "room-a");

    assert_eq!(removed.len(), 2);
    assert!(removed.iter().all(|message| message.room_id == "room-a"));
    assert_eq!(removed[0].role, MessageRole::User);
    assert_eq!(removed[1].role, MessageRole::Assistant);
    let after = canonical.snapshot();
    assert_eq!(after.messages.len(), 2);
    assert!(after
        .messages
        .iter()
        .all(|message| message.room_id == "room-b"));
    assert_eq!(after.message_count, 2);
    assert_eq!(after.event_count, before.event_count);
    assert_eq!(after.events, before.events);
    assert_eq!(after.step_count, before.step_count);
    assert_eq!(after.state.token_usage, before.state.token_usage);
    assert_eq!(after.state.status, before.state.status);
    assert_eq!(after.last_task, before.last_task);
    assert!(
        canonical.retain_messages(|_| true).is_empty(),
        "keeping everything removes nothing"
    );
}

#[test]
fn retain_messages_leaves_no_room_for_the_removed_messages() {
    let mut canonical = canonical();
    let status = canonical.state().status;
    canonical.apply_run_delta(&super::RuntimeRunDelta {
        messages: (0..1_000)
            .map(|index| Message {
                id: format!("msg-{index}"),
                agent_id: "agent-1".into(),
                room_id: if index < 990 { "room-old" } else { "room-kept" }.into(),
                content: text("hello"),
                role: MessageRole::User,
                created_at_ms: index,
            })
            .collect(),
        events: Vec::new(),
        event_total: 0,
        token_usage: TokenUsage::default(),
        step_count: 0,
        last_task: None,
        status,
    });

    let removed = canonical.retain_messages(|message| message.room_id == "room-kept");

    assert_eq!(removed.len(), 990);
    assert_eq!(canonical.messages().len(), 10);
    assert!(
        canonical.messages.capacity() <= 2 * canonical.messages.len(),
        "the transcript keeps room for {} messages after keeping 10",
        canonical.messages.capacity()
    );
}

/// Advertises another action until the supplied call configuration
/// explicitly removes capability; absent tools intentionally mean defaults.
#[derive(Default)]
struct BudgetWrapupModel {
    requests: std::sync::Mutex<Vec<(AgentConfig, ModelGenerateRequest)>>,
}

#[async_trait]
impl ModelAdapter for BudgetWrapupModel {
    fn provider(&self) -> &str {
        "budget-wrapup-test"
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
        let no_tools = config.tools.as_ref().is_some_and(Vec::is_empty);
        Ok(ModelGenerateResponse {
            content: text(if no_tools {
                "Confirmed: the read finished. The requested write remains undone."
            } else {
                "Reading"
            }),
            tool_calls: if no_tools {
                None
            } else {
                Some(vec![ToolCall {
                    id: "budget-read".into(),
                    name: "read".into(),
                    args: BTreeMap::new(),
                }])
            },
            usage: usage(),
            stop_reason: if no_tools {
                ModelStopReason::End
            } else {
                ModelStopReason::ToolCall
            },
        })
    }
}

fn budget_config(limit: usize) -> AgentConfig {
    let mut config = config();
    config.system = Some("Preserve the owner's identity guidance.".into());
    config.tools = Some(vec![ToolDescriptor {
        name: "read".into(),
        description: "Read the local input".into(),
        parameters_schema: BTreeMap::new(),
        examples: None,
    }]);
    config.settings = Some(crate::agent::AgentSettings {
        max_tool_iterations: Some(limit),
        temperature: Some(0.2),
        max_tokens: Some(128),
        ..Default::default()
    });
    config
}

#[tokio::test]
async fn tool_selection_observes_revocation_during_prompt_context_before_sending() {
    use super::prompt_context::{PromptContext, PromptContextSource};
    use std::collections::BTreeSet;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[derive(Default)]
    struct Scope {
        context_reads: AtomicUsize,
    }
    #[async_trait]
    impl PromptContextSource for Scope {
        async fn current(&self, _: &AgentState) -> PromptContext {
            tokio::task::yield_now().await;
            self.context_reads.fetch_add(1, Ordering::SeqCst);
            PromptContext {
                identity: Some("Owner identity".into()),
                withheld_tools: ["private".into()].into(),
                ..Default::default()
            }
        }
    }
    impl crate::ModelToolSelector for Scope {
        fn visible_tool_names(&self) -> BTreeSet<String> {
            let mut names = BTreeSet::from(["read".into(), "private".into()]);
            if self.context_reads.load(Ordering::SeqCst) < 2 {
                names.insert("write".into());
            }
            names
        }
    }

    let model = Arc::new(BudgetWrapupModel::default());
    let mut original = budget_config(2);
    let tools = original.tools.as_mut().unwrap();
    for name in ["write", "private"] {
        tools.push(ToolDescriptor {
            name: name.into(),
            ..tools[0].clone()
        });
    }
    let scope = Arc::new(Scope::default());
    let mut runtime = AgentRuntime::new(original.clone(), model.clone());
    runtime.set_prompt_context(scope.clone());
    runtime.set_model_tool_selector(Some(scope));
    runtime.add_tool_guidance(&["write"], "Write guidance".into());
    runtime.add_tool_guidance(&["private"], "Private guidance".into());
    for name in ["write", "private", "absent"] {
        runtime.set_model_tool_descriptor(ToolDescriptor {
            name: name.into(),
            description: "Turn-specific description".into(),
            ..original.tools.as_ref().unwrap()[0].clone()
        });
    }
    let result = runtime
        .run_with_context_and_tools(Vec::new(), text("Read twice"), |_, _, _| async {
            TaskResult::success(text("Read completed"), 1)
        })
        .await;

    assert_eq!(result.status, TaskStatus::Success);
    assert_eq!(runtime.config(), &original);
    let requests = model.requests.lock().unwrap();
    assert_eq!(requests.len(), 3);
    for (index, (config, request)) in requests.iter().enumerate() {
        assert_eq!(config.allows_tool("read"), index < 2);
        assert_eq!(config.allows_tool("write"), index == 0);
        assert!(!config.allows_tool("absent"));
        if let Some(tool) = config.tools.iter().flatten().find(|t| t.name == "write") {
            assert_eq!(tool.description, "Turn-specific description");
        }
        assert_eq!(request.system.contains("Write guidance"), index == 0);
        assert!(!config.allows_tool("private"));
        assert!(!request.system.contains("Private guidance"));
        assert!(request.system.contains("Owner identity"));
    }
    assert_eq!(requests[2].0.tools, Some(Vec::new()));
}

fn assert_budget_wrapup_retry_config(limit: usize) {
    for original_retries in [None, Some(0), Some(3)] {
        let model = Arc::new(BudgetWrapupModel::default());
        let mut original = budget_config(limit);
        original.settings.as_mut().unwrap().max_retries = original_retries;
        let mut runtime = AgentRuntime::new(original.clone(), model.clone());
        let calls = std::sync::atomic::AtomicUsize::new(0);
        let result = block_on(runtime.run_with_context_and_tools(
            Vec::new(),
            text("Read then report the remaining work"),
            |_, _, _| {
                calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                async { TaskResult::success(text("Read completed"), 1) }
            },
        ));
        let requests = model.requests.lock().unwrap();
        assert_eq!(requests.len(), limit + 1);
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), limit);
        assert_eq!(result.status, TaskStatus::Success);
        assert_eq!(runtime.config(), &original);
        assert_eq!(runtime.snapshot().state.config, original);
        if limit > 0 {
            assert_eq!(
                requests[0].0, original,
                "ordinary calls retain retry policy"
            );
        }
        let mut expected_shadow = original.clone();
        expected_shadow.tools = Some(Vec::new());
        expected_shadow.settings.as_mut().unwrap().max_retries = Some(0);
        assert_eq!(
            requests.last().unwrap().0,
            expected_shadow,
            "M26: the one tool-free wrap-up disables transport retries for cap {limit}, original retries {original_retries:?}"
        );
    }
}

#[test]
fn budget_wrapup_retry_config_zero_disables_transport_retries_without_mutation() {
    assert_budget_wrapup_retry_config(0);
}

#[test]
fn budget_wrapup_retry_config_one_preserves_ordinary_policy_and_disables_final_retries() {
    assert_budget_wrapup_retry_config(1);
}

#[test]
fn budget_wrapup_restricts_the_already_next_call_and_preserves_grants_on_reset() {
    let model = Arc::new(BudgetWrapupModel::default());
    let original = budget_config(1);
    let mut runtime = AgentRuntime::new(original.clone(), model.clone());
    runtime.init();
    let calls = std::sync::atomic::AtomicUsize::new(0);
    let first = block_on(runtime.run_with_context_and_tools(
        Vec::new(),
        text("Read then write"),
        |_, _, _| {
            calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            async { TaskResult::success(text("Read completed; no write performed."), 1) }
        },
    ));
    let requests = model.requests.lock().unwrap();
    assert_eq!(
        requests.len(),
        2,
        "one ordinary call and its existing next call"
    );
    assert_eq!(requests[1].0.tools, Some(Vec::new()), "M23: budget boundary must explicitly remove advertised tools before asking for the final answer");
    assert_eq!(requests[0].0, original);
    assert_eq!(requests[1].0.model, original.model);
    assert_eq!(requests[1].1.temperature, Some(0.2));
    assert_eq!(requests[1].1.max_tokens, Some(128));
    assert!(requests[1]
        .1
        .system
        .contains("Preserve the owner's identity guidance."));
    assert!(requests[1].1.system.contains("Tool-round budget exhausted"));
    assert!(requests[1].1.system.contains("remaining"));
    assert_eq!(
        requests[1]
            .1
            .messages
            .iter()
            .filter(|message| message.role == MessageRole::User)
            .count(),
        1,
        "wrap-up must not invent an owner instruction"
    );
    assert!(requests[1]
        .1
        .messages
        .iter()
        .any(|message| message.role == MessageRole::Tool
            && message.content.text.contains("Read completed")));
    drop(requests);
    assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1);
    assert_eq!(first.status, TaskStatus::Success);
    assert_eq!(
        first
            .data
            .as_ref()
            .unwrap()
            .metadata
            .as_ref()
            .unwrap()
            .get("budgetWrapup"),
        Some(&DataValue::Bool(true))
    );
    assert_eq!(runtime.config(), &original);
    assert_eq!(runtime.snapshot().state.config, original);
    assert_eq!(runtime.state().token_usage.total_tokens, 24);
    let mut restored = AgentRuntime::from_snapshot(runtime.snapshot(), model.clone());
    let second = block_on(restored.run_with_context_and_tools(
        Vec::new(),
        text("Next independent task"),
        |_, _, _| {
            calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            async { TaskResult::success(text("Read completed again"), 1) }
        },
    ));
    assert_eq!(second.status, TaskStatus::Success);
    assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 2);
    assert_eq!(
        model.requests.lock().unwrap()[2].0,
        original,
        "the next run resets its one-shot state and capability"
    );
    assert_eq!(restored.config(), &original);
}

#[test]
fn budget_wrapup_zero_shadows_absent_tools_and_dispatches_nothing() {
    let model = Arc::new(BudgetWrapupModel::default());
    let mut original = budget_config(0);
    original.tools = None;
    let mut runtime = AgentRuntime::new(original.clone(), model.clone());
    let result = block_on(runtime.run_with_context_and_tools(
        Vec::new(),
        text("Explain remaining work"),
        |_, _, _| async { panic!("zero tool-round budget must never dispatch a tool") },
    ));
    let requests = model.requests.lock().unwrap();
    assert_eq!(requests.len(), 1);
    assert_eq!(
        requests[0].0.tools,
        Some(Vec::new()),
        "M23: tools=None must not allow adapter defaults during wrap-up"
    );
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
    assert_eq!(runtime.config(), &original);
}

struct BudgetBoundaryModel {
    responses: std::sync::Mutex<std::collections::VecDeque<Result<ModelGenerateResponse, String>>>,
    requests: std::sync::Mutex<Vec<(AgentConfig, ModelGenerateRequest)>>,
}

impl BudgetBoundaryModel {
    fn new(responses: Vec<Result<ModelGenerateResponse, String>>) -> Arc<Self> {
        Arc::new(Self {
            responses: std::sync::Mutex::new(responses.into()),
            requests: std::sync::Mutex::new(Vec::new()),
        })
    }
}

#[async_trait]
impl ModelAdapter for BudgetBoundaryModel {
    fn provider(&self) -> &str {
        "budget-boundary"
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
        self.responses
            .lock()
            .unwrap()
            .pop_front()
            .expect("no unplanned model request")
    }
}

fn budget_reply(stop_reason: ModelStopReason, value: &str, calls: bool) -> ModelGenerateResponse {
    ModelGenerateResponse {
        content: Content {
            text: value.into(),
            metadata: Some(BTreeMap::from([(
                "budgetWrapup".into(),
                DataValue::Bool(true),
            )])),
            ..Content::default()
        },
        tool_calls: calls.then(|| {
            vec![ToolCall {
                id: "boundary-read".into(),
                name: "read".into(),
                args: BTreeMap::new(),
            }]
        }),
        usage: usage(),
        stop_reason,
    }
}

#[test]
fn follow_through_guidance_reaches_the_next_tool_turn_with_current_scope_and_evidence() {
    let outcome = "The opening sentence lists the wrong date.";
    let correction = "Only review the opening sentence.";
    for limit in [1, 2] {
        let model = BudgetBoundaryModel::new(vec![
            Ok(budget_reply(ModelStopReason::ToolCall, "Reading", true)),
            Ok(budget_reply(ModelStopReason::End, outcome, false)),
        ]);
        let original = budget_config(limit);
        let mut runtime = AgentRuntime::new(original.clone(), model.clone());
        let control = super::RunControl::new();
        runtime.set_run_control(control.clone());
        let result = block_on(runtime.run_with_context_and_tools(
            Vec::new(),
            text("Review the draft"),
            |_, _, _| {
                control.steering.push(text(correction)).unwrap();
                async { TaskResult::success(text("The draft gives yesterday's date."), 1) }
            },
        ));

        assert_eq!(result.data.unwrap().text, outcome);
        let requests = model.requests.lock().unwrap();
        assert_eq!(requests.len(), 2);
        let marker = "Compare the tool results with the outcome the user requested";
        assert!(!requests[0].1.system.contains(marker));
        let (config, request) = &requests[1];
        assert_eq!(request.messages.last().unwrap().content.text, correction);
        assert!(request
            .messages
            .iter()
            .any(|message| message.role == MessageRole::Tool
                && message.content.text.contains("yesterday's date")));
        assert!(request
            .system
            .contains("Preserve the owner's identity guidance."));
        if limit == 1 {
            assert_eq!(config.tools, Some(Vec::new()));
            assert!(request.system.contains("Tool-round budget exhausted"));
            assert!(!request.system.contains(marker));
        } else {
            assert_eq!(config, &original);
            assert_eq!(request.system.matches(marker).count(), 1);
        }
    }
}

#[test]
fn reply_constraints_follow_steering_and_preserve_unedited_model_evidence() {
    for limit in [1, 2] {
        let output = "Here is what I found.\n\nReady";
        let model = BudgetBoundaryModel::new(vec![
            Ok(budget_reply(ModelStopReason::ToolCall, "", true)),
            Ok(budget_reply(ModelStopReason::End, output, false)),
        ]);
        let mut runtime = AgentRuntime::new(budget_config(limit), model.clone());
        let control = super::RunControl::new();
        runtime.set_run_control(control.clone());
        let correction = "Reply only with the status.";
        let result = block_on(runtime.run_with_context_and_tools(
            Vec::new(),
            text("Read the status and explain it."),
            |_, _, _| {
                control.steering.push(text(correction)).unwrap();
                async { TaskResult::success(text("Ready"), 1) }
            },
        ));
        assert_eq!(result.data.unwrap().text, output);
        let requests = model.requests.lock().unwrap();
        assert_eq!(requests.len(), 2);
        for (_, request) in requests.iter() {
            assert_eq!(
                request
                    .system
                    .matches("latest explicit length and format")
                    .count(),
                1
            );
            assert!(!request.system.contains("citing concrete evidence"));
        }
        let (config, request) = &requests[1];
        assert_eq!(request.messages.last().unwrap().content.text, correction);
        assert!(request
            .system
            .contains("only the requested answer or question"));
        assert_eq!(
            request
                .system
                .matches("Lead with the answer or finished text")
                .count(),
            1
        );
        assert!(request.system.contains("no added labels"));
        assert!(!request.system.contains(correction));
        assert_eq!(config.tools.as_ref().unwrap().is_empty(), limit == 1);
        assert_eq!(request.system.contains("write-only"), limit != 1);
    }
}

#[test]
fn model_output_truncated_before_an_answer_fails_without_a_blank_reply_or_retry() {
    for (value, retry) in [("", false), (" \n\t", false), ("", true), (" \n\t", true)] {
        let model = BudgetBoundaryModel::new(vec![Ok(budget_reply(
            ModelStopReason::MaxTokens,
            value,
            false,
        ))]);
        let mut runtime = AgentRuntime::new(config(), model.clone());
        if retry {
            runtime.register_evaluator(Arc::new(BudgetRetryEvaluator));
        }
        runtime.init();

        let result = run_in(&mut runtime, "truncated-room", "Write the result");

        assert_eq!(result.status, TaskStatus::Error);
        assert!(result.error.unwrap().contains("output token limit"));
        assert_eq!(model.requests.lock().unwrap().len(), 1);
        assert_eq!(runtime.state().token_usage, usage());
        assert_eq!(
            runtime
                .events()
                .iter()
                .filter(|event| event.event_type == EventType::AgentTokens)
                .count(),
            1
        );
        assert!(!runtime
            .messages()
            .iter()
            .any(|m| m.role == MessageRole::Assistant));
    }
}

#[test]
fn model_output_truncated_preserves_an_attachment_without_text() {
    let mut response = budget_reply(ModelStopReason::MaxTokens, "", false);
    response.content.attachments = Some(vec![crate::Attachment {
        attachment_type: crate::AttachmentType::File,
        name: "answer.txt".into(),
        data: "42".into(),
        mime_type: Some("text/plain".into()),
    }]);
    let expected = response.content.attachments.clone();
    let mut runtime = AgentRuntime::new(config(), BudgetBoundaryModel::new(vec![Ok(response)]));
    runtime.init();

    let result = run_in(&mut runtime, "truncated-room", "Reply with the file");

    assert_eq!(result.status, TaskStatus::Success);
    assert_eq!(result.data.unwrap().attachments, expected);
}

#[test]
fn model_output_truncated_max_tokens_marks_short_terminal_output_without_changing_success() {
    let model = BudgetBoundaryModel::new(vec![Ok(ModelGenerateResponse {
        content: text("short partial"),
        tool_calls: None,
        usage: usage(),
        stop_reason: ModelStopReason::MaxTokens,
    })]);
    let mut runtime = AgentRuntime::new(config(), model);
    runtime.init();

    let result = run_in(&mut runtime, "truncated-room", "Write the result");

    assert_eq!(result.status, TaskStatus::Success);
    let content = result.data.as_ref().unwrap();
    assert_eq!(content.text, "short partial");
    assert_eq!(
        content
            .metadata
            .as_ref()
            .and_then(|metadata| metadata.get("modelOutputTruncated")),
        Some(&DataValue::Bool(true))
    );
    let saved = &runtime.messages().last().unwrap().content;
    assert_eq!(
        saved
            .metadata
            .as_ref()
            .and_then(|metadata| metadata.get("modelOutputTruncated")),
        Some(&DataValue::Bool(true)),
        "the persisted assistant result must retain provider truncation evidence"
    );
}

#[test]
fn model_output_truncated_end_response_does_not_keep_provider_supplied_provenance() {
    let model = BudgetBoundaryModel::new(vec![Ok(ModelGenerateResponse {
        content: Content {
            text: "complete output".into(),
            metadata: Some(BTreeMap::from([
                ("modelOutputTruncated".into(), DataValue::Bool(true)),
                ("sourceTag".into(), DataValue::String("preserved".into())),
            ])),
            ..Content::default()
        },
        tool_calls: None,
        usage: usage(),
        stop_reason: ModelStopReason::End,
    })]);
    let mut runtime = AgentRuntime::new(config(), model);
    runtime.init();

    let result = run_in(&mut runtime, "complete-room", "Write the result");

    assert_eq!(result.status, TaskStatus::Success);
    let content = result.data.as_ref().unwrap();
    assert_eq!(content.text, "complete output");
    let metadata = content.metadata.as_ref().unwrap();
    assert!(!metadata.contains_key("modelOutputTruncated"));
    assert_eq!(
        metadata.get("sourceTag"),
        Some(&DataValue::String("preserved".into()))
    );
}

#[test]
fn host_requested_final_reply_is_tool_free_and_cannot_dispatch_another_call() {
    struct Selector(std::sync::OnceLock<&'static str>);
    impl crate::ModelToolSelector for Selector {
        fn visible_tool_names(&self) -> std::collections::BTreeSet<String> {
            ["read".to_owned()].into()
        }
        fn final_reply_guidance(&self) -> Option<&'static str> {
            self.0.get().copied()
        }
    }
    let config = budget_config(5);
    let model = BudgetBoundaryModel::new(vec![
        Ok(budget_reply(ModelStopReason::ToolCall, "read", true)),
        Ok(budget_reply(ModelStopReason::ToolCall, "retry", true)),
    ]);
    let mut runtime = AgentRuntime::new(config.clone(), model.clone());
    let selector = Arc::new(Selector(Default::default()));
    runtime.set_model_tool_selector(Some(selector.clone()));
    let result = block_on(runtime.run_with_context_and_tools(
        Vec::new(),
        text("Check status"),
        |_, _, _| {
            selector.0.set("Report the uncertain outcome.").unwrap();
            async { TaskResult::error("tool failed", 1) }
        },
    ));
    assert_eq!(
        result.error.as_deref(),
        Some("tool call during host-requested final reply")
    );
    let requests = model.requests.lock().unwrap();
    assert_eq!(requests.len(), 2);
    assert!(requests[0].0.allows_tool("read"));
    assert!(!requests[0]
        .1
        .system
        .contains("Report the uncertain outcome."));
    assert!(requests[1]
        .1
        .system
        .contains("Report the uncertain outcome."));
    assert!(!requests[1].1.system.contains("Tool-round budget exhausted"));
    assert_eq!(requests[1].0.tools, Some(Vec::new()));
    assert_eq!(
        requests[1].0.settings.as_ref().unwrap().max_retries,
        Some(0)
    );
    assert_eq!(runtime.config(), &config);
}

#[test]
fn budget_wrapup_rejects_tools_empty_and_truncated_replies_without_retry_or_unpaired_calls() {
    for (reason, value, tool_calls, expected) in [
        (
            ModelStopReason::ToolCall,
            "need another action",
            true,
            "tool iteration limit exceeded",
        ),
        (
            ModelStopReason::End,
            "pretend this is final",
            true,
            "tool iteration limit exceeded",
        ),
        (
            ModelStopReason::End,
            "<tool_call>\n<function=read>\n<parameter=path>note</parameter>\n</function>\n</tool_call>",
            false,
            "tool iteration limit exceeded",
        ),
        (
            ModelStopReason::End,
            "  \n\t",
            false,
            "budget wrap-up returned empty text",
        ),
        (
            ModelStopReason::MaxTokens,
            "partial wrap-up",
            false,
            "budget wrap-up was truncated",
        ),
    ] {
        let model = BudgetBoundaryModel::new(vec![
            Ok(budget_reply(ModelStopReason::ToolCall, "read first", true)),
            Ok(budget_reply(reason, value, tool_calls)),
            Ok(budget_reply(ModelStopReason::End, "forbidden retry", false)),
        ]);
        let mut runtime = AgentRuntime::new(budget_config(1), model.clone());
        let calls = std::sync::atomic::AtomicUsize::new(0);
        let result = block_on(runtime.run_with_context_and_tools(
            Vec::new(),
            text("Read then write"),
            |_, _, _| {
                calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                async { TaskResult::success(text("read complete"), 1) }
            },
        ));
        assert_eq!(result.status, TaskStatus::Error, "{reason:?}");
        assert_eq!(result.error.as_deref(), Some(expected));
        assert_eq!(model.requests.lock().unwrap().len(), 2);
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1);
        assert_eq!(runtime.state().token_usage.total_tokens, 24);
        assert_eq!(
            runtime
                .messages()
                .iter()
                .filter(|message| message.role == MessageRole::Tool)
                .count(),
            1
        );
        assert_eq!(
            runtime
                .messages()
                .iter()
                .filter(|message| message
                    .content
                    .metadata
                    .as_ref()
                    .is_some_and(|metadata| metadata.contains_key("toolCalls")))
                .count(),
            1,
            "rejected wrap-up must not record unpaired assistant calls"
        );
        assert!(
            runtime.messages().iter().all(|message| !message
                .content
                .metadata
                .as_ref()
                .is_some_and(|metadata| metadata.contains_key("budgetWrapup"))),
            "provider metadata cannot fabricate accepted wrap-up provenance"
        );
        assert!(runtime
            .messages()
            .last()
            .unwrap()
            .content
            .metadata
            .as_ref()
            .is_some_and(|metadata| metadata.get("incomplete") == Some(&DataValue::Bool(true))));
    }
}

#[test]
fn budget_wrapup_rejects_bare_calls_to_an_earlier_tool_in_the_same_turn() {
    let mut second = budget_reply(ModelStopReason::ToolCall, "", true);
    let call = &mut second.tool_calls.as_mut().unwrap()[0];
    call.id = "boundary-stop".into();
    call.name = "stop".into();
    let model = BudgetBoundaryModel::new(vec![
        Ok(budget_reply(ModelStopReason::ToolCall, "", true)),
        Ok(second),
        Ok(budget_reply(
            ModelStopReason::End,
            "<tool_call>\n<function=read>\n<parameter=path>note</parameter>\n</function>\n</tool_call>",
            false,
        )),
    ]);
    let mut config = budget_config(2);
    let tools = config.tools.as_mut().unwrap();
    let mut stop = tools[0].clone();
    stop.name = "stop".into();
    tools.push(stop);
    let mut runtime = AgentRuntime::new(config, model.clone());
    let result = block_on(runtime.run_with_context_and_tools(
        Vec::new(),
        text("Read, then stop"),
        |_, _, _| async { TaskResult::success(text("done"), 0) },
    ));
    assert_eq!(result.status, TaskStatus::Error);
    assert_eq!(
        result.error.as_deref(),
        Some("tool iteration limit exceeded")
    );
    assert_eq!(model.requests.lock().unwrap().len(), 3);
    assert_eq!(
        runtime
            .messages()
            .iter()
            .filter(|message| message.role == MessageRole::Tool)
            .count(),
        2
    );
}

#[test]
fn budget_wrapup_keeps_examples_and_ordinary_markup_as_text() {
    let literal = "<tool_call><function=read></function></tool_call>";
    for answer in [
        "Example: <tool_call><function=read></function></tool_call>",
        "```xml\n<tool_call><function=read></function></tool_call>\n```",
        "<tool_call>unavailable</tool_call>",
        "<tool_call><function=other></function></tool_call>",
        literal,
    ] {
        let model = BudgetBoundaryModel::new(vec![
            Ok(budget_reply(ModelStopReason::ToolCall, "", true)),
            Ok(budget_reply(ModelStopReason::End, answer, false)),
        ]);
        let mut runtime = AgentRuntime::new(budget_config(1), model.clone());
        let result = block_on(runtime.run_with_context_and_tools(
            Vec::new(),
            text("Describe the file"),
            |_, _, _| async { TaskResult::success(text(literal), 0) },
        ));
        assert_eq!(result.data.unwrap().text, answer);
        assert_eq!(model.requests.lock().unwrap().len(), 2);
    }
}

struct BudgetRetryEvaluator;

#[async_trait]
impl crate::components::Evaluator for BudgetRetryEvaluator {
    fn name(&self) -> &str {
        "budget-retry"
    }
    fn description(&self) -> &str {
        "Reject the one-shot wrap-up draft"
    }
    async fn validate(&self, _: &AgentRuntime, _: &Message) -> Result<bool, String> {
        Ok(true)
    }
    async fn evaluate(
        &self,
        _: &AgentRuntime,
        _: &Message,
        _: &Content,
    ) -> Result<crate::components::EvaluatorResult, String> {
        Ok(crate::components::EvaluatorResult::retry(
            "correct the draft",
        ))
    }
}

#[test]
fn budget_wrapup_evaluator_retry_is_terminal_and_never_tagged_accepted() {
    let model = BudgetBoundaryModel::new(vec![
        Ok(budget_reply(ModelStopReason::ToolCall, "read first", true)),
        Ok(budget_reply(
            ModelStopReason::End,
            "a rejected final draft",
            false,
        )),
        Ok(budget_reply(
            ModelStopReason::End,
            "forbidden evaluator retry",
            false,
        )),
    ]);
    let mut runtime = AgentRuntime::new(budget_config(1), model.clone());
    runtime.register_evaluator(Arc::new(BudgetRetryEvaluator));
    let result = block_on(runtime.run_with_context_and_tools(
        Vec::new(),
        text("Read"),
        |_, _, _| async { TaskResult::success(text("read complete"), 1) },
    ));
    assert_eq!(
        result.error.as_deref(),
        Some("evaluator retry limit exceeded")
    );
    assert_eq!(model.requests.lock().unwrap().len(), 2);
    assert!(runtime.messages().iter().all(|message| !message
        .content
        .metadata
        .as_ref()
        .is_some_and(|metadata| metadata.contains_key("budgetWrapup"))));
    assert_eq!(
        runtime
            .messages()
            .iter()
            .filter(|message| message.role == MessageRole::System)
            .count(),
        0,
        "there is no evaluator retry turn"
    );
}

#[test]
fn budget_wrapup_can_report_an_ordinary_tool_error_but_never_recovers_provider_failure() {
    let model = BudgetBoundaryModel::new(vec![
        Ok(budget_reply(ModelStopReason::ToolCall, "read first", true)),
        Ok(budget_reply(
            ModelStopReason::End,
            "The read failed; the requested work remains unfinished.",
            false,
        )),
    ]);
    let mut runtime = AgentRuntime::new(budget_config(1), model.clone());
    let result = block_on(runtime.run_with_context_and_tools(
        Vec::new(),
        text("Read"),
        |_, _, _| async { TaskResult::error("file unavailable", 1) },
    ));
    assert_eq!(result.status, TaskStatus::Success);
    assert!(model.requests.lock().unwrap()[1]
        .1
        .messages
        .iter()
        .any(|message| message.role == MessageRole::Tool
            && message.content.text.contains("file unavailable")));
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

    for failure_on_wrapup in [false, true] {
        let mut responses = Vec::new();
        if failure_on_wrapup {
            responses.push(Ok(budget_reply(
                ModelStopReason::ToolCall,
                "read first",
                true,
            )));
        }
        responses.push(Err("provider disconnected".into()));
        responses.push(Ok(budget_reply(
            ModelStopReason::End,
            "forbidden recovery",
            false,
        )));
        let model = BudgetBoundaryModel::new(responses);
        let mut runtime = AgentRuntime::new(budget_config(1), model.clone());
        let result = block_on(runtime.run_with_context_and_tools(
            Vec::new(),
            text("Read"),
            |_, _, _| async { TaskResult::success(text("read complete"), 1) },
        ));
        assert_eq!(result.error.as_deref(), Some("provider disconnected"));
        assert_eq!(
            model.requests.lock().unwrap().len(),
            if failure_on_wrapup { 2 } else { 1 }
        );
    }
}

#[test]
fn budget_wrapup_is_not_claimed_for_natural_answers_and_default_budget_is_eight_rounds() {
    let model = BudgetBoundaryModel::new(vec![Ok(budget_reply(
        ModelStopReason::End,
        "natural completion",
        false,
    ))]);
    let mut runtime = AgentRuntime::new(budget_config(1), model.clone());
    let result = block_on(runtime.run_with_context_and_tools(
        Vec::new(),
        text("Explain"),
        |_, _, _| async { panic!("natural answer needs no tool") },
    ));
    assert_eq!(result.status, TaskStatus::Success);
    assert!(!result
        .data
        .as_ref()
        .unwrap()
        .metadata
        .as_ref()
        .unwrap()
        .contains_key("budgetWrapup"));
    assert_eq!(model.requests.lock().unwrap()[0].0, budget_config(1));

    let model = Arc::new(BudgetWrapupModel::default());
    let mut config = budget_config(1);
    config.settings = None;
    let mut runtime = AgentRuntime::new(config.clone(), model.clone());
    let calls = std::sync::atomic::AtomicUsize::new(0);
    let result =
        block_on(
            runtime.run_with_context_and_tools(Vec::new(), text("Read"), |_, _, _| {
                calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                async { TaskResult::success(text("read complete"), 1) }
            }),
        );
    assert_eq!(result.status, TaskStatus::Success);
    assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 8);
    let requests = model.requests.lock().unwrap();
    assert_eq!(requests.len(), 9);
    assert!(requests[..8]
        .iter()
        .all(|(ordinary, _)| ordinary == &config));
    assert_eq!(
        requests[8].0.settings.as_ref().unwrap().max_retries,
        Some(0),
        "absent settings get a temporary retry limit only for wrap-up"
    );
    assert_eq!(runtime.config(), &config);
    assert_eq!(runtime.snapshot().state.config, config);
}

#[test]
fn budget_wrapup_counts_a_parallel_last_batch_as_one_round_and_keeps_paired_results() {
    let mut batch = budget_reply(ModelStopReason::ToolCall, "two reads", false);
    batch.tool_calls = Some(
        ["read-a", "read-b"]
            .into_iter()
            .map(|id| ToolCall {
                id: id.into(),
                name: "read".into(),
                args: BTreeMap::new(),
            })
            .collect(),
    );
    let model = BudgetBoundaryModel::new(vec![
        Ok(batch),
        Ok(budget_reply(
            ModelStopReason::End,
            "Both reads completed; the write remains undone.",
            false,
        )),
    ]);
    let mut runtime = AgentRuntime::new(budget_config(1), model.clone());
    let dispatched = std::sync::atomic::AtomicUsize::new(0);
    let result = block_on(runtime.run_with_context_and_tools(
        Vec::new(),
        text("Read two files then write"),
        |_, _, call| {
            dispatched.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            async move { TaskResult::success(text(&format!("{} completed", call.id)), 1) }
        },
    ));
    assert_eq!(result.status, TaskStatus::Success);
    assert_eq!(dispatched.load(std::sync::atomic::Ordering::SeqCst), 2);
    let requests = model.requests.lock().unwrap();
    assert_eq!(
        requests.len(),
        2,
        "two parallel tools still consume only one tool round"
    );
    assert_eq!(requests[1].0.tools, Some(Vec::new()));
    let tool_results: Vec<_> = requests[1]
        .1
        .messages
        .iter()
        .filter(|message| message.role == MessageRole::Tool)
        .collect();
    assert_eq!(tool_results.len(), 2);
    for (message, id) in tool_results.iter().zip(["read-a", "read-b"]) {
        assert_eq!(
            message.content.metadata.as_ref().unwrap().get("toolCallId"),
            Some(&DataValue::String(id.into()))
        );
        assert!(message.content.text.contains(id));
    }
    assert_eq!(
        runtime
            .messages()
            .iter()
            .filter(|message| message.role == MessageRole::Tool)
            .count(),
        2
    );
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
}

const EXACT_FAILURE_HINT: &str = "This same tool call has returned the same error three times. Inspect the latest error, change the inputs or approach, or explain the blocker.";
const REPEATED_SUCCESS_HINT: &str = "This same tool call has returned the same result three times. If that result is sufficient, use it; otherwise change the inputs or approach, or continue necessary polling.";
const REPEATED_TOOL_CYCLE_HINT: &str = "The same sequence of tool calls has returned the same results three times. If those results are sufficient, use them; otherwise change the inputs or approach, or continue necessary polling.";

fn cycle_round(id: &str, position: usize) -> ModelGenerateResponse {
    let mut response = exact_failure_round(id);
    response.tool_calls.as_mut().unwrap()[0]
        .args
        .insert("position".into(), DataValue::Number(position as f64));
    response
}

fn cycle_success(call: &ToolCall) -> TaskResult<Content> {
    TaskResult::success(text(&format!("poll result {:?}", call.args["position"])), 1)
}

#[test]
fn repeated_tool_cycle_adds_one_hint_after_six_fresh_successes_and_preserves_effect_witnesses() {
    let rounds = (0..7).map(|index| Ok(cycle_round(&format!("cycle-{index}"), index % 2)));
    let model = BudgetBoundaryModel::new(
        rounds
            .chain([Ok(budget_reply(
                ModelStopReason::End,
                "Use the actual settled results",
                false,
            ))])
            .collect(),
    );
    let original_config = budget_config(8);
    let mut runtime = AgentRuntime::new(original_config.clone(), model.clone());
    runtime.set_run_id("run_cycle_red");
    let db = Arc::new(InMemoryAdapter::new());
    runtime.set_database(db.clone());
    let frames = Arc::new(RefusalFrames::default());
    runtime.set_run_observer(frames.clone());
    let effects = std::sync::Mutex::new(Vec::new());
    let result = block_on(runtime.run_with_context_and_tools(
        Vec::new(),
        text("Read both inputs"),
        |_, _, call| {
            let position = &call.args["position"];
            let content = if position == &DataValue::Number(0.0) {
                "private-cycle-A"
            } else {
                "private-cycle-B"
            };
            let duration = effects.lock().unwrap().len() as u64 + 10;
            let success = TaskResult::success(text(content), duration);
            effects.lock().unwrap().push((call.id, success.clone()));
            async move { success }
        },
    ));
    assert_eq!(result.status, TaskStatus::Success);
    assert_eq!(runtime.config(), &original_config);
    let effects = effects.lock().unwrap();
    assert_eq!(
        effects.len(),
        7,
        "all requested physical callbacks still execute, including after advice"
    );
    let messages: Vec<_> = runtime
        .messages()
        .iter()
        .filter(|message| message.role == MessageRole::Tool)
        .collect();
    assert_eq!(messages.len(), 7);
    for (message, (id, success)) in messages.iter().zip(effects.iter()) {
        let metadata = message.content.metadata.as_ref().unwrap();
        assert_eq!(
            metadata.get("toolCallId"),
            Some(&DataValue::String(id.clone()))
        );
        assert_eq!(
            metadata.get("taskResult"),
            Some(&crate::runtime_serde::task_result_data_value(success))
        );
    }
    let steps = db.recorded_steps();
    assert_eq!(steps.len(), 7);
    assert!(steps.iter().all(|step| step.status == StepStatus::Done));
    let frames = frames.0.lock().unwrap();
    assert_eq!(
        frames
            .iter()
            .filter(|frame| matches!(frame, super::RunFrame::ToolStarted { .. }))
            .count(),
        7
    );
    let finished: Vec<_> = frames
        .iter()
        .filter_map(|frame| match frame {
            super::RunFrame::ToolFinished {
                tool_call_id,
                duration_ms,
                recovered,
                result,
                ..
            } => Some((tool_call_id, duration_ms, recovered, result)),
            _ => None,
        })
        .collect();
    assert_eq!(finished.len(), 7);
    for (((id, duration, recovered, rendered), (actual_id, success)), message) in
        finished.iter().zip(effects.iter()).zip(messages.iter())
    {
        assert_eq!(*id, actual_id);
        assert_eq!(
            message.content.metadata.as_ref().unwrap()[super::TOOL_DURATION_METADATA_KEY],
            DataValue::Number(**duration as f64)
        );
        assert!(!**recovered);
        assert_eq!(*rendered, &success.data.as_ref().unwrap().text);
    }
    let requests = model.requests.lock().unwrap();
    assert_eq!(requests.len(), 8, "the advisory adds no model request");
    assert!(requests
        .iter()
        .all(|(config, _)| config == &original_config));
    assert!(requests[..6]
        .iter()
        .all(|(_, request)| !request.system.contains(REPEATED_TOOL_CYCLE_HINT)));
    assert_eq!(
        requests[6]
            .1
            .system
            .matches(REPEATED_TOOL_CYCLE_HINT)
            .count(),
        1,
        "M29: three complete alternating laps must add the fixed hint on the already-next request"
    );
    assert!(!requests[7].1.system.contains(REPEATED_TOOL_CYCLE_HINT));
    for private in [
        "private-cycle-A",
        "private-cycle-B",
        "private-argument-sentinel",
        "cycle-5",
    ] {
        assert!(!requests[6].1.system.contains(private));
    }
    assert!(runtime
        .messages()
        .iter()
        .all(|message| !message.content.text.contains(REPEATED_TOOL_CYCLE_HINT)));
}

#[test]
fn repeated_tool_cycle_explicit_period_caps_zero_and_stop_keep_wrapup_accounting() {
    for (period, cap, stop) in [
        (2, 0, false),
        (1, 6, false),
        (2, 6, false),
        (3, 9, false),
        (4, 12, false),
        (2, 6, true),
    ] {
        let model = BudgetBoundaryModel::new(
            (0..cap)
                .map(|index| Ok(cycle_round(&format!("cap-{index}"), index % period)))
                .chain([Ok(budget_reply(
                    ModelStopReason::End,
                    "actual results and remaining work",
                    false,
                ))])
                .collect(),
        );
        let original = budget_config(cap);
        let control = super::RunControl::new();
        let mut runtime = AgentRuntime::new(original.clone(), model.clone());
        runtime.set_run_control(control.clone());
        let callbacks = std::sync::atomic::AtomicUsize::new(0);
        let result =
            block_on(
                runtime.run_with_context_and_tools(Vec::new(), text("Read"), |_, _, call| {
                    let count = callbacks.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
                    if stop && count == cap {
                        control.cancel.cancel();
                    }
                    let success = cycle_success(&call);
                    async move { success }
                }),
            );
        assert_eq!(callbacks.load(std::sync::atomic::Ordering::SeqCst), cap);
        assert_eq!(
            runtime
                .messages()
                .iter()
                .filter(|message| message.role == MessageRole::Tool)
                .count(),
            cap
        );
        assert_eq!(runtime.config(), &original);
        let requests = model.requests.lock().unwrap();
        assert!(requests[..cap]
            .iter()
            .all(|(config, request)| config == &original
                && !request.system.contains(REPEATED_TOOL_CYCLE_HINT)));
        if stop {
            assert_eq!(result.error.as_deref(), Some(super::RUN_STOPPED_ERROR));
            assert_eq!(requests.len(), cap, "Stop prevents the already-next call");
        } else {
            assert_eq!(result.status, TaskStatus::Success);
            assert_eq!(requests.len(), cap + 1);
            let (shadow, request) = requests.last().unwrap();
            assert_eq!(shadow.tools, Some(Vec::new()));
            assert_eq!(shadow.settings.as_ref().unwrap().max_retries, Some(0));
            assert_eq!(
                request.system.matches(REPEATED_TOOL_CYCLE_HINT).count(),
                usize::from(cap > 0 && period > 1)
            );
            if period == 1 {
                assert_eq!(
                    requests
                        .iter()
                        .filter(|(_, request)| request.system.contains(REPEATED_SUCCESS_HINT))
                        .count(),
                    1,
                    "constant results receive only M27's distinct advisory"
                );
            }
            assert!(request.system.contains("Tool-round budget exhausted"));
            assert_eq!(
                result.data.as_ref().unwrap().metadata.as_ref().unwrap()["budgetWrapup"],
                DataValue::Bool(true)
            );
        }
    }
}

#[test]
fn repeated_tool_cycle_refusal_parallel_error_and_evaluator_boundaries_clear_candidates() {
    let mut parallel = cycle_round("parallel-B", 1);
    parallel
        .tool_calls
        .as_mut()
        .unwrap()
        .push(cycle_round("parallel-A", 0).tool_calls.unwrap().remove(0));
    for (middle, revision) in [
        (unconfigured_round("refused"), false),
        (parallel, false),
        (cycle_round("error-reset", 1), false),
        (
            budget_reply(ModelStopReason::End, "revise this draft", false),
            true,
        ),
    ] {
        let before = (0..5).map(|index| cycle_round(&format!("before-{index}"), index % 2));
        let after = (0..3).map(|index| cycle_round(&format!("after-{index}"), (index + 1) % 2));
        let rounds: Vec<_> = before.chain([middle]).chain(after).collect();
        let expected_calls: Vec<_> = rounds
            .iter()
            .flat_map(|round| round.tool_calls.clone().unwrap_or_default())
            .collect();
        let physical_count = expected_calls
            .iter()
            .filter(|call| call.name == "read")
            .count();
        let model = BudgetBoundaryModel::new(
            rounds
                .into_iter()
                .map(Ok)
                .chain([if revision {
                    Err("terminal provider failure after revision".into())
                } else {
                    Ok(budget_reply(ModelStopReason::End, "settled results", false))
                }])
                .collect(),
        );
        let mut runtime = AgentRuntime::new(budget_config(10), model.clone());
        if revision {
            runtime.register_evaluator(Arc::new(BudgetRetryEvaluator));
        }
        let callbacks = std::sync::atomic::AtomicUsize::new(0);
        let result =
            block_on(
                runtime.run_with_context_and_tools(Vec::new(), text("Read"), |_, _, call| {
                    callbacks.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    let result = if call.id == "error-reset" {
                        TaskResult::error("ordinary read error", 1)
                    } else {
                        cycle_success(&call)
                    };
                    async move { result }
                }),
            );
        assert_eq!(
            result.status,
            if revision {
                TaskStatus::Error
            } else {
                TaskStatus::Success
            }
        );
        assert_eq!(
            callbacks.load(std::sync::atomic::Ordering::SeqCst),
            physical_count
        );
        let pairs: Vec<_> = runtime
            .messages()
            .iter()
            .filter(|message| message.role == MessageRole::Tool)
            .map(|message| message.content.metadata.as_ref().unwrap()["toolCallId"].clone())
            .collect();
        assert_eq!(
            pairs,
            expected_calls
                .into_iter()
                .map(|call| DataValue::String(call.id))
                .collect::<Vec<_>>()
        );
        let requests = model.requests.lock().unwrap();
        assert_eq!(requests.len(), 10);
        assert!(requests
            .iter()
            .all(|(_, request)| !request.system.contains(REPEATED_TOOL_CYCLE_HINT)));
    }
}

#[test]
fn repeated_tool_cycle_restored_recovery_does_not_fill_laps_and_fresh_invocations_reset() {
    let mut input = text("Read both inputs");
    input.metadata = Some(BTreeMap::from([(
        "retryKey".into(),
        DataValue::String("cycle-recovery".into()),
    )]));
    let model = BudgetBoundaryModel::new(
        (0..5)
            .map(|index| Ok(cycle_round(&format!("seed-{index}"), index % 2)))
            .chain([Ok(budget_reply(
                ModelStopReason::End,
                "five fresh calls",
                false,
            ))])
            .collect(),
    );
    let db = Arc::new(InMemoryAdapter::new());
    let mut runtime = AgentRuntime::new(budget_config(8), model);
    runtime.set_database(db.clone());
    let first = block_on(runtime.run_with_context_and_tools(
        Vec::new(),
        input.clone(),
        |_, _, call| async move { cycle_success(&call) },
    ));
    assert_eq!(first.status, TaskStatus::Success);
    assert_eq!(db.recorded_steps().len(), 5);
    let snapshot = runtime.snapshot();
    assert!(!serde_json::to_string(&snapshot)
        .unwrap()
        .contains(REPEATED_TOOL_CYCLE_HINT));
    let restored_model = BudgetBoundaryModel::new(
        (0..6)
            .map(|index| Ok(cycle_round(&format!("recover-{index}"), index % 2)))
            .chain([Ok(budget_reply(
                ModelStopReason::End,
                "five recovered and one fresh",
                false,
            ))])
            .collect(),
    );
    let mut restored = AgentRuntime::from_snapshot(snapshot, restored_model.clone());
    restored.set_database(db);
    let frames = Arc::new(RefusalFrames::default());
    restored.set_run_observer(frames.clone());
    let callbacks = std::sync::atomic::AtomicUsize::new(0);
    let result = block_on(
        restored.run_with_context_and_tools(Vec::new(), input, |_, _, call| {
            callbacks.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            async move { cycle_success(&call) }
        }),
    );
    assert_eq!(result.status, TaskStatus::Success);
    assert_eq!(callbacks.load(std::sync::atomic::Ordering::SeqCst), 1);
    assert_eq!(
        frames
            .0
            .lock()
            .unwrap()
            .iter()
            .filter(|frame| matches!(
                frame,
                super::RunFrame::ToolFinished {
                    recovered: true,
                    ..
                }
            ))
            .count(),
        5
    );
    let requests = restored_model.requests.lock().unwrap();
    assert_eq!(requests.len(), 7);
    assert!(requests
        .iter()
        .all(|(_, request)| !request.system.contains(REPEATED_TOOL_CYCLE_HINT)));
    drop(requests);
    // New invocations, including a restored warned run, may each advise once.
    let fresh_model = BudgetBoundaryModel::new(
        (0..3)
            .flat_map(|run| {
                (0..6)
                    .map(move |index| Ok(cycle_round(&format!("fresh-{run}-{index}"), index % 2)))
                    .chain([Ok(budget_reply(
                        ModelStopReason::End,
                        "fresh cycle settled",
                        false,
                    ))])
            })
            .collect(),
    );
    let mut fresh = AgentRuntime::new(budget_config(8), fresh_model.clone());
    for run in 0..3 {
        if run == 2 {
            fresh = AgentRuntime::from_snapshot(fresh.snapshot(), fresh_model.clone());
        }
        let result = block_on(fresh.run_with_context_and_tools(
            Vec::new(),
            text("Fresh task"),
            |_, _, call| async move { cycle_success(&call) },
        ));
        assert_eq!(result.status, TaskStatus::Success);
    }
    let requests = fresh_model.requests.lock().unwrap();
    assert_eq!(requests.len(), 21);
    for (index, (_, request)) in requests.iter().enumerate() {
        assert_eq!(
            request.system.matches(REPEATED_TOOL_CYCLE_HINT).count(),
            usize::from(index == 6 || index == 13 || index == 20)
        );
    }
}

#[test]
fn repeated_success_result_adds_one_factual_hint_without_changing_requests_or_results() {
    let model = BudgetBoundaryModel::new(vec![
        Ok(exact_failure_round("fresh-1")),
        Ok(exact_failure_round("fresh-2")),
        Ok(exact_failure_round("fresh-3")),
        Ok(exact_failure_round("fresh-4")),
        Ok(budget_reply(
            ModelStopReason::End,
            "Use the confirmed result",
            false,
        )),
    ]);
    let original_config = budget_config(8);
    let mut runtime = AgentRuntime::new(original_config.clone(), model.clone());
    let db = Arc::new(InMemoryAdapter::new());
    runtime.set_database(db.clone());
    let frames = Arc::new(RefusalFrames::default());
    runtime.set_run_observer(frames.clone());
    let mut input = text("Read the input");
    input.metadata = Some(BTreeMap::from([(
        "retryKey".into(),
        DataValue::String("success-replay".into()),
    )]));
    let originals = std::sync::Mutex::new(Vec::new());
    let result =
        block_on(
            runtime.run_with_context_and_tools(Vec::new(), input.clone(), |_, _, call| {
                let duration = originals.lock().unwrap().len() as u64 + 10;
                let success = TaskResult::success(text("private-result-sentinel"), duration);
                originals.lock().unwrap().push((call.id, success.clone()));
                async move { success }
            }),
        );
    assert_eq!(result.status, TaskStatus::Success);
    let requests = model.requests.lock().unwrap();
    assert_eq!(
        requests.len(),
        5,
        "the advice uses the already-next request"
    );
    assert!(requests
        .iter()
        .all(|(config, _)| config == &original_config));
    assert!(requests[..3]
        .iter()
        .all(|(_, request)| !request.system.contains(REPEATED_SUCCESS_HINT)));
    let originals = originals.lock().unwrap();
    assert_eq!(originals.len(), 4);
    let messages: Vec<_> = runtime
        .messages()
        .iter()
        .filter(|message| message.role == MessageRole::Tool)
        .collect();
    assert_eq!(messages.len(), 4);
    for (message, (id, original)) in messages.iter().zip(originals.iter()) {
        let metadata = message.content.metadata.as_ref().unwrap();
        assert_eq!(
            metadata.get("toolCallId"),
            Some(&DataValue::String(id.clone()))
        );
        assert_eq!(
            metadata.get("taskResult"),
            Some(&crate::runtime_serde::task_result_data_value(original))
        );
    }
    assert_eq!(
        requests[3].1.system.matches(REPEATED_SUCCESS_HINT).count(),
        1,
        "M27: three fresh identical successes must add one fixed factual hint"
    );
    assert!(requests[3].1.system.ends_with(REPEATED_SUCCESS_HINT));
    assert!(
        !requests[4].1.system.contains(REPEATED_SUCCESS_HINT),
        "one hint is consumed once per exact streak"
    );
    for private in [
        "private-result-sentinel",
        "private-argument-sentinel",
        "fresh-3",
    ] {
        assert!(!requests[3].1.system.contains(private));
    }
    assert!(runtime
        .messages()
        .iter()
        .all(|message| message.role != MessageRole::System
            && !message.content.text.contains(REPEATED_SUCCESS_HINT)));
    assert_eq!(db.recorded_steps().len(), 4);
    let physical = frames.0.lock().unwrap();
    assert_eq!(
        physical
            .iter()
            .filter(|frame| matches!(frame, super::RunFrame::ToolStarted { .. }))
            .count(),
        4
    );
    assert_eq!(
        physical
            .iter()
            .filter(|frame| matches!(
                frame,
                super::RunFrame::ToolFinished {
                    recovered: false,
                    ..
                }
            ))
            .count(),
        4
    );
    let snapshot = runtime.snapshot();
    assert!(!serde_json::to_string(&snapshot)
        .unwrap()
        .contains(REPEATED_SUCCESS_HINT));
    // The same durable retry key recovers four results; only the following two
    // are fresh. Cached evidence must not carry the streak into a restored run.
    let restored_model = BudgetBoundaryModel::new(
        (1..=6)
            .map(|index| Ok(exact_failure_round(&format!("restored-{index}"))))
            .chain([Ok(budget_reply(
                ModelStopReason::End,
                "recovered confirmed results",
                false,
            ))])
            .collect(),
    );
    let mut restored = AgentRuntime::from_snapshot(snapshot, restored_model.clone());
    restored.set_database(db);
    let fresh = std::sync::atomic::AtomicUsize::new(0);
    let result = block_on(
        restored.run_with_context_and_tools(Vec::new(), input, |_, _, _| {
            fresh.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            async { TaskResult::success(text("private-result-sentinel"), 99) }
        }),
    );
    assert_eq!(result.status, TaskStatus::Success);
    assert_eq!(fresh.load(std::sync::atomic::Ordering::SeqCst), 2);
    let requests = restored_model.requests.lock().unwrap();
    assert_eq!(requests.len(), 7);
    assert!(requests
        .iter()
        .all(|(_, request)| !request.system.contains(REPEATED_SUCCESS_HINT)));
}

#[test]
fn repeated_success_result_refusal_parallel_and_evaluator_revision_reset_the_streak() {
    let mut parallel = exact_failure_round("parallel-a");
    parallel.tool_calls.as_mut().unwrap().push(
        exact_failure_round("parallel-b")
            .tool_calls
            .unwrap()
            .remove(0),
    );
    for (middle, evaluator_revision) in [
        (unconfigured_round("refusal"), false),
        (parallel, false),
        (
            budget_reply(ModelStopReason::End, "draft to revise", false),
            true,
        ),
    ] {
        let expected_ids: Vec<_> = [
            exact_failure_round("before-1"),
            exact_failure_round("before-2"),
            middle.clone(),
            exact_failure_round("after-1"),
            exact_failure_round("after-2"),
        ]
        .into_iter()
        .flat_map(|response| {
            response
                .tool_calls
                .unwrap_or_default()
                .into_iter()
                .map(|call| DataValue::String(call.id))
        })
        .collect();
        let physical_calls = expected_ids.len()
            - usize::from(
                middle
                    .tool_calls
                    .as_ref()
                    .is_some_and(|calls| calls[0].name == "private-unknown-name"),
            );
        let model = BudgetBoundaryModel::new(vec![
            Ok(exact_failure_round("before-1")),
            Ok(exact_failure_round("before-2")),
            Ok(middle),
            Ok(exact_failure_round("after-1")),
            Ok(exact_failure_round("after-2")),
            if evaluator_revision {
                Err("terminal provider failure after revision".into())
            } else {
                Ok(budget_reply(ModelStopReason::End, "use the results", false))
            },
        ]);
        let mut runtime = AgentRuntime::new(budget_config(8), model.clone());
        if evaluator_revision {
            runtime.register_evaluator(Arc::new(BudgetRetryEvaluator));
        }
        let frames = Arc::new(RefusalFrames::default());
        runtime.set_run_observer(frames.clone());
        let callbacks = std::sync::atomic::AtomicUsize::new(0);
        let result =
            block_on(
                runtime.run_with_context_and_tools(Vec::new(), text("Read"), |_, _, _| {
                    callbacks.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    async { TaskResult::success(text("unchanged polling result"), 1) }
                }),
            );
        assert_eq!(
            result.status,
            if evaluator_revision {
                TaskStatus::Error
            } else {
                TaskStatus::Success
            }
        );
        assert_eq!(
            callbacks.load(std::sync::atomic::Ordering::SeqCst),
            physical_calls
        );
        let requests = model.requests.lock().unwrap();
        assert_eq!(requests.len(), 6);
        assert!(requests
            .iter()
            .all(|(_, request)| !request.system.contains(REPEATED_SUCCESS_HINT)));
        let pairs: Vec<_> = runtime
            .messages()
            .iter()
            .filter(|message| message.role == MessageRole::Tool)
            .map(|message| message.content.metadata.as_ref().unwrap()["toolCallId"].clone())
            .collect();
        assert_eq!(pairs, expected_ids);
        let frames = frames.0.lock().unwrap();
        assert_eq!(
            frames
                .iter()
                .filter(|frame| matches!(frame, super::RunFrame::ToolStarted { .. }))
                .count(),
            physical_calls
        );
        assert_eq!(
            frames
                .iter()
                .filter(|frame| matches!(frame, super::RunFrame::ToolFinished { .. }))
                .count(),
            physical_calls
        );
    }
}

#[test]
fn repeated_success_result_respects_zero_budget_wrapup_and_stop_before_continuation() {
    for (cap, stop) in [(0, false), (3, false), (3, true)] {
        let model = BudgetBoundaryModel::new(
            (1..=cap)
                .map(|index| Ok(exact_failure_round(&format!("call-{index}"))))
                .chain([Ok(budget_reply(
                    ModelStopReason::End,
                    "remaining work honestly reported",
                    false,
                ))])
                .collect(),
        );
        let original = budget_config(cap);
        let control = super::RunControl::new();
        let mut runtime = AgentRuntime::new(original.clone(), model.clone());
        runtime.set_run_control(control.clone());
        let callbacks = std::sync::atomic::AtomicUsize::new(0);
        let result =
            block_on(
                runtime.run_with_context_and_tools(Vec::new(), text("Read"), |_, _, _| {
                    let completed = callbacks.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
                    if stop && completed == cap {
                        control.cancel.cancel();
                    }
                    async { TaskResult::success(text("same result"), 1) }
                }),
            );
        assert_eq!(callbacks.load(std::sync::atomic::Ordering::SeqCst), cap);
        assert_eq!(
            runtime
                .messages()
                .iter()
                .filter(|message| message.role == MessageRole::Tool)
                .count(),
            cap
        );
        assert_eq!(runtime.config(), &original);
        let requests = model.requests.lock().unwrap();
        if stop {
            assert_eq!(result.error.as_deref(), Some(super::RUN_STOPPED_ERROR));
            assert_eq!(
                requests.len(),
                cap,
                "Stop prevents any advice or wrap-up request"
            );
            assert!(requests
                .iter()
                .all(|(_, request)| !request.system.contains(REPEATED_SUCCESS_HINT)));
        } else {
            assert_eq!(result.status, TaskStatus::Success);
            assert_eq!(requests.len(), cap + 1);
            let (shadow, request) = requests.last().unwrap();
            assert_eq!(shadow.tools, Some(Vec::new()));
            assert_eq!(shadow.settings.as_ref().unwrap().max_retries, Some(0));
            assert_eq!(
                request.system.matches(REPEATED_SUCCESS_HINT).count(),
                usize::from(cap == 3)
            );
            assert!(request.system.contains("Tool-round budget exhausted"));
            assert_eq!(
                result.data.as_ref().unwrap().metadata.as_ref().unwrap()["budgetWrapup"],
                DataValue::Bool(true)
            );
        }
    }
}

fn exact_failure_round(id: &str) -> ModelGenerateResponse {
    let mut response = budget_reply(ModelStopReason::ToolCall, "attempting the read", false);
    response.tool_calls = Some(vec![ToolCall {
        id: id.into(),
        name: "read".into(),
        args: BTreeMap::from([
            (
                "path".into(),
                DataValue::String("private-argument-sentinel".into()),
            ),
            (
                "options".into(),
                DataValue::Object(BTreeMap::from([
                    ("z".into(), DataValue::Number(1.0)),
                    ("a".into(), DataValue::Bool(true)),
                ])),
            ),
        ]),
    }]);
    response
}

#[path = "parallel_failure_tests.rs"]
mod parallel_failures;

#[test]
fn recording_a_private_argument_preserves_dispatch_and_original_retry_identity() {
    struct PrivatePath;
    impl super::RunObserver for PrivatePath {
        fn on_frame(&self, frame: super::RunFrame) {
            if let super::RunFrame::ToolStarted { tool_call, .. } = frame {
                assert!(!tool_call.args.contains_key("path"));
            }
        }
        fn recorded_tool_call<'a>(&self, call: &'a ToolCall) -> std::borrow::Cow<'a, ToolCall> {
            let mut copy = call.clone();
            copy.args.remove("path");
            std::borrow::Cow::Owned(copy)
        }
    }
    let model = BudgetBoundaryModel::new(vec![
        Ok(exact_failure_round("private")),
        Ok(budget_reply(ModelStopReason::End, "Checked.", false)),
    ]);
    let mut runtime = AgentRuntime::new(budget_config(1), model);
    let db = Arc::new(InMemoryAdapter::new());
    runtime.set_database(db.clone());
    runtime.set_run_id("redacted");
    runtime.set_run_observer(Arc::new(PrivatePath));
    let result = block_on(runtime.run_with_context_and_tools(
        Vec::new(),
        text("Read the input"),
        |agent, message, call| {
            assert_eq!(
                call.args["path"],
                DataValue::String("private-argument-sentinel".into())
            );
            let steps = db.recorded_steps();
            assert_eq!(steps.len(), 1);
            assert_eq!(steps[0].status, StepStatus::Pending);
            assert_eq!(
                steps[0].idempotency_key,
                super::tool_step_idempotency_key(
                    &agent.id,
                    Some("redacted"),
                    &message,
                    1,
                    0,
                    &call
                )
            );
            assert!(steps[0].input.as_ref().unwrap()["args"]
                .get("path")
                .is_none());
            async { TaskResult::success(text("Checked"), 0) }
        },
    ));
    assert_eq!(result.status, TaskStatus::Success);
    let steps = db.recorded_steps();
    assert_eq!(steps.len(), 1);
    assert_eq!(steps[0].status, StepStatus::Done);
    assert!(steps[0].input.as_ref().unwrap()["args"]
        .get("path")
        .is_none());
}

#[test]
fn varied_failures_prompt_a_different_approach_without_spending_an_extra_round() {
    let model = BudgetBoundaryModel::new(
        (0..8)
            .map(|index| Ok(cycle_round(&format!("attempt-{index}"), index)))
            .chain([Ok(budget_reply(ModelStopReason::End, "Blocked.", false))])
            .collect(),
    );
    let mut runtime = AgentRuntime::new(budget_config(12), model.clone());
    let result = block_on(runtime.run_with_context_and_tools(
        Vec::new(),
        text("Inspect these inputs"),
        |_, _, call| async move {
            if call.id == "attempt-3" {
                TaskResult::success(text("available"), 0)
            } else {
                TaskResult::error(format!("private error {}", call.id), 0)
            }
        },
    ));
    assert_eq!(result.status, TaskStatus::Success);
    let requests = model.requests.lock().unwrap();
    assert_eq!(requests.len(), 9);
    for (index, (config, request)) in requests.iter().enumerate() {
        assert!(config.allows_tool("read"));
        assert_eq!(
            request
                .system
                .contains("Three attempts with this tool failed"),
            matches!(index, 3 | 7)
        );
        assert!(!request.system.contains(EXACT_FAILURE_HINT));
        assert!(!request.system.contains("private error"));
        assert!(!request.system.contains("private-argument-sentinel"));
    }
}

#[test]
fn autonomy_six_exact_failures_force_one_existing_tools_disabled_wrapup() {
    let model = BudgetBoundaryModel::new(
        (0..6)
            .map(|index| Ok(exact_failure_round(&format!("failure-{index}"))))
            .chain([Ok(budget_reply(
                ModelStopReason::End,
                "The tool remains unavailable; work is unfinished.",
                false,
            ))])
            .collect(),
    );
    let mut runtime = AgentRuntime::new(budget_config(20), model.clone());
    let calls = std::sync::atomic::AtomicUsize::new(0);
    let result =
        block_on(
            runtime.run_with_context_and_tools(Vec::new(), text("Read input"), |_, _, _| {
                calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                async { crate::TaskResult::<Content>::error("exact unavailable", 0) }
            }),
        );
    assert_eq!(result.status, TaskStatus::Success);
    assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 6);
    let requests = model.requests.lock().unwrap();
    assert_eq!(requests.len(), 7);
    assert_eq!(requests[6].0.tools, Some(Vec::new()));
    assert!(requests[6].1.system.contains("Six consecutive"));
    assert_eq!(
        runtime
            .messages()
            .iter()
            .filter(|message| message.role == MessageRole::Tool)
            .count(),
        6
    );
}

#[test]
fn autonomy_a_new_owner_steer_resets_the_exact_failure_limit() {
    let model = BudgetBoundaryModel::new(
        (0..7)
            .map(|index| Ok(exact_failure_round(&format!("failure-{index}"))))
            .chain([Ok(budget_reply(
                ModelStopReason::End,
                "New instructions received.",
                false,
            ))])
            .collect(),
    );
    let mut runtime = AgentRuntime::new(budget_config(20), model.clone());
    let control = super::RunControl::new();
    runtime.set_run_control(control.clone());
    let calls = std::sync::atomic::AtomicUsize::new(0);
    let result =
        block_on(
            runtime.run_with_context_and_tools(Vec::new(), text("Read input"), |_, _, _| {
                let count = calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
                if count == 6 {
                    control
                        .steering
                        .push(text("The input was repaired; inspect it again."))
                        .unwrap();
                }
                async { crate::TaskResult::<Content>::error("exact unavailable", 0) }
            }),
        );
    assert_eq!(result.status, TaskStatus::Success);
    assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 7);
    let requests = model.requests.lock().unwrap();
    assert!(requests[6]
        .0
        .tools
        .as_ref()
        .is_some_and(|tools| !tools.is_empty()));
    assert!(requests[6]
        .1
        .messages
        .iter()
        .any(|message| message.content.text.contains("input was repaired")));
}

#[test]
fn autonomy_successful_polling_keeps_tools_available_beyond_the_failure_limit() {
    let model = BudgetBoundaryModel::new(
        (0..8)
            .map(|index| Ok(exact_failure_round(&format!("poll-{index}"))))
            .chain([Ok(budget_reply(
                ModelStopReason::End,
                "Polling finished.",
                false,
            ))])
            .collect(),
    );
    let mut runtime = AgentRuntime::new(budget_config(20), model.clone());
    let result = block_on(runtime.run_with_context_and_tools(
        Vec::new(),
        text("Wait for the task"),
        |_, _, _| async { crate::TaskResult::success(text("still running"), 0) },
    ));
    assert_eq!(result.status, TaskStatus::Success);
    let requests = model.requests.lock().unwrap();
    assert_eq!(requests.len(), 9);
    assert!(requests
        .iter()
        .all(|(config, _)| config.tools.as_ref().is_some_and(|tools| !tools.is_empty())));
}

#[test]
fn exact_failure_warning_appears_once_on_the_existing_next_request_without_changing_results() {
    let model = BudgetBoundaryModel::new(vec![
        Ok(exact_failure_round("attempt-1")),
        Ok(exact_failure_round("attempt-2")),
        Ok(exact_failure_round("attempt-3")),
        Ok(budget_reply(
            ModelStopReason::End,
            "The exact error remains a blocker.",
            false,
        )),
    ]);
    let mut runtime = AgentRuntime::new(budget_config(8), model.clone());
    let actual_results = std::sync::Mutex::new(Vec::new());
    let result = block_on(runtime.run_with_context_and_tools(
        Vec::new(),
        text("Read the input"),
        |_, _, call| {
            let duration = actual_results.lock().unwrap().len() as u64 + 10;
            let failure =
                TaskResult::<Content>::error("private-error-sentinel: unavailable", duration);
            actual_results
                .lock()
                .unwrap()
                .push((call.id, failure.clone()));
            async move { failure }
        },
    ));
    assert_eq!(
        result.status,
        TaskStatus::Success,
        "the advisory does not fail the run"
    );
    let requests = model.requests.lock().unwrap();
    assert_eq!(
        requests.len(),
        4,
        "the advisory never adds a provider request"
    );
    assert!(requests[..3]
        .iter()
        .all(|(_, request)| !request.system.contains(EXACT_FAILURE_HINT)));
    assert_eq!(
        requests[3].1.system.matches(EXACT_FAILURE_HINT).count(),
        1,
        "M24: three exact typed failures must add one fixed hint to the existing next request"
    );
    assert!(requests[3].1.system.ends_with(EXACT_FAILURE_HINT));
    assert!(!requests[3].1.system.contains("private-argument-sentinel"));
    assert!(!requests[3].1.system.contains("private-error-sentinel"));
    assert!(!requests[3].1.system.contains("attempt-3"));
    assert_eq!(
        requests[3]
            .1
            .messages
            .iter()
            .filter(|message| message.role == MessageRole::User)
            .count(),
        1
    );
    let actual_results = actual_results.lock().unwrap();
    let tool_messages: Vec<_> = runtime
        .messages()
        .iter()
        .filter(|message| message.role == MessageRole::Tool)
        .collect();
    assert_eq!(tool_messages.len(), 3);
    for (message, (id, original)) in tool_messages.iter().zip(actual_results.iter()) {
        let metadata = message.content.metadata.as_ref().unwrap();
        assert_eq!(
            metadata.get("toolCallId"),
            Some(&DataValue::String(id.clone()))
        );
        assert_eq!(
            metadata.get("taskResult"),
            Some(&crate::runtime_serde::task_result_data_value(original)),
            "the detector cannot replace or augment the real result"
        );
    }
    assert!(
        runtime
            .messages()
            .iter()
            .all(|message| message.role != MessageRole::System
                && !message.content.text.contains(EXACT_FAILURE_HINT)),
        "the transient hint is never a transcript row"
    );
    drop(requests);
    drop(actual_results);
    let snapshot = runtime.snapshot();
    assert!(!serde_json::to_string(&snapshot)
        .unwrap()
        .contains(EXACT_FAILURE_HINT));
    let next_model = BudgetBoundaryModel::new(vec![
        Ok(exact_failure_round("fresh-1")),
        Ok(exact_failure_round("fresh-2")),
        Ok(budget_reply(ModelStopReason::End, "Still blocked", false)),
    ]);
    let mut restored = AgentRuntime::from_snapshot(snapshot, next_model.clone());
    block_on(restored.run_with_context_and_tools(
        Vec::new(),
        text("Try an independent task"),
        |_, _, _| async { TaskResult::error("private-error-sentinel: unavailable", 99) },
    ));
    assert!(
        next_model
            .requests
            .lock()
            .unwrap()
            .iter()
            .all(|(_, request)| !request.system.contains(EXACT_FAILURE_HINT)),
        "restored independent runs start a new streak"
    );
}

#[test]
fn exact_failure_warning_never_adds_a_request_after_stop_at_the_budget_boundary() {
    let model = BudgetBoundaryModel::new(vec![
        Ok(exact_failure_round("one")),
        Ok(exact_failure_round("two")),
        Ok(exact_failure_round("three")),
        Ok(budget_reply(
            ModelStopReason::End,
            "forbidden wrap-up",
            false,
        )),
    ]);
    let control = super::RunControl::new();
    let mut runtime = AgentRuntime::new(budget_config(3), model.clone());
    runtime.set_run_control(control.clone());
    let callbacks = std::sync::atomic::AtomicUsize::new(0);
    let result =
        block_on(
            runtime.run_with_context_and_tools(Vec::new(), text("Read"), |_, _, _| {
                if callbacks.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 2 {
                    control.cancel.cancel();
                }
                async { TaskResult::error("same exact failure", 1) }
            }),
        );
    assert_eq!(result.error.as_deref(), Some(super::RUN_STOPPED_ERROR));
    assert_eq!(callbacks.load(std::sync::atomic::Ordering::SeqCst), 3);
    assert_eq!(
        model.requests.lock().unwrap().len(),
        3,
        "a prepared advisory cannot request another turn or wrap-up after Stop"
    );
    assert_eq!(
        runtime
            .messages()
            .iter()
            .filter(|message| message.role == MessageRole::Tool)
            .count(),
        3
    );
}

#[test]
fn exact_failure_warning_parallel_round_resets_the_streak_and_preserves_every_pair() {
    let mut parallel = exact_failure_round("parallel-a");
    parallel.tool_calls.as_mut().unwrap().push(
        exact_failure_round("parallel-b")
            .tool_calls
            .unwrap()
            .remove(0),
    );
    let model = BudgetBoundaryModel::new(vec![
        Ok(exact_failure_round("one")),
        Ok(exact_failure_round("two")),
        Ok(parallel),
        Ok(exact_failure_round("after-one")),
        Ok(exact_failure_round("after-two")),
        Ok(budget_reply(
            ModelStopReason::End,
            "The attempts remain blocked",
            false,
        )),
    ]);
    let mut runtime = AgentRuntime::new(budget_config(8), model.clone());
    let callbacks = std::sync::atomic::AtomicUsize::new(0);
    let result =
        block_on(
            runtime.run_with_context_and_tools(Vec::new(), text("Read"), |_, _, _| {
                callbacks.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                async { TaskResult::error("same exact failure", 1) }
            }),
        );
    assert_eq!(result.status, TaskStatus::Success);
    assert_eq!(callbacks.load(std::sync::atomic::Ordering::SeqCst), 6);
    let requests = model.requests.lock().unwrap();
    assert_eq!(requests.len(), 6);
    assert!(requests
        .iter()
        .all(|(_, request)| !request.system.contains(EXACT_FAILURE_HINT)));
    let pairs: Vec<_> = runtime
        .messages()
        .iter()
        .filter(|message| message.role == MessageRole::Tool)
        .map(|message| {
            message
                .content
                .metadata
                .as_ref()
                .unwrap()
                .get("toolCallId")
                .unwrap()
                .clone()
        })
        .collect();
    assert_eq!(
        pairs,
        [
            "one",
            "two",
            "parallel-a",
            "parallel-b",
            "after-one",
            "after-two"
        ]
        .map(|id| DataValue::String(id.into()))
    );
}

const UNCONFIGURED_REFUSAL: &str = "This tool is not configured for this agent. Continue only with configured tools, or explain the limitation.";

#[derive(Default)]
struct RefusalFrames(std::sync::Mutex<Vec<super::RunFrame>>);
impl super::RunObserver for RefusalFrames {
    fn on_frame(&self, frame: super::RunFrame) {
        self.0.lock().unwrap().push(frame);
    }
}

fn unconfigured_round(id: &str) -> ModelGenerateResponse {
    let mut response = exact_failure_round(id);
    response.tool_calls.as_mut().unwrap()[0].name = "private-unknown-name".into();
    response
}

#[test]
fn unconfigured_tool_recovery_pairs_one_refusal_then_dispatches_only_the_configured_correction() {
    let model = BudgetBoundaryModel::new(vec![
        Ok(unconfigured_round("unknown-once")),
        Ok(exact_failure_round("configured-once")),
        Ok(budget_reply(
            ModelStopReason::End,
            "The configured read completed; other work remains.",
            false,
        )),
    ]);
    let original = budget_config(2);
    let mut runtime = AgentRuntime::new(original.clone(), model.clone());
    let frames = Arc::new(RefusalFrames::default());
    runtime.set_run_observer(frames.clone());
    runtime.set_run_id("run_refusal");
    let db = Arc::new(InMemoryAdapter::new());
    runtime.set_database(db.clone());
    let callbacks = std::sync::Mutex::new(Vec::new());
    let result = block_on(runtime.run_with_context_and_tools(
        Vec::new(),
        text("Read the input"),
        |_, _, call| {
            callbacks.lock().unwrap().push((call.id, call.name));
            async { TaskResult::success(text("confirmed actual read"), 1) }
        },
    ));
    assert_eq!(result.status, TaskStatus::Success, "M25: one valid unconfigured request should receive a paired refusal and one ordinary correction opportunity");
    let requests = model.requests.lock().unwrap();
    assert_eq!(requests.len(), 3);
    assert_eq!(
        requests[1].0, original,
        "the correction receives only the original grants"
    );
    assert_eq!(
        requests[2].0.tools,
        Some(Vec::new()),
        "both validation and execution consumed their existing rounds"
    );
    assert_eq!(runtime.config(), &original);
    assert_eq!(
        callbacks.lock().unwrap().as_slice(),
        &[("configured-once".into(), "read".into())]
    );
    let tool_messages: Vec<_> = runtime
        .messages()
        .iter()
        .filter(|message| message.role == MessageRole::Tool)
        .collect();
    assert_eq!(tool_messages.len(), 2);
    let refusal = tool_messages[0].content.metadata.as_ref().unwrap();
    assert_eq!(
        refusal.get("toolCallId"),
        Some(&DataValue::String("unknown-once".into()))
    );
    assert_eq!(
        refusal.get("taskResult"),
        Some(&crate::runtime_serde::task_result_data_value(
            &TaskResult::<Content>::error(UNCONFIGURED_REFUSAL, 0)
        ))
    );
    assert!(!tool_messages[0]
        .content
        .text
        .contains("private-unknown-name"));
    assert!(!tool_messages[0]
        .content
        .text
        .contains("private-argument-sentinel"));
    assert!(tool_messages[1]
        .content
        .text
        .contains("confirmed actual read"));
    let frames = frames.0.lock().unwrap();
    let started: Vec<_> = frames
        .iter()
        .filter_map(|frame| {
            if let super::RunFrame::ToolStarted { tool_call, .. } = frame {
                Some(tool_call.id.as_str())
            } else {
                None
            }
        })
        .collect();
    assert_eq!(
        started,
        ["configured-once"],
        "the refused action has no start/receipt opportunity"
    );
    assert_eq!(
        frames
            .iter()
            .filter(|frame| matches!(frame, super::RunFrame::ToolFinished { .. }))
            .count(),
        1
    );
    assert_eq!(
        db.recorded_steps().len(),
        1,
        "the refusal never enters native tool-step persistence"
    );
    assert_eq!(
        db.recorded_steps()[0].input.as_ref().unwrap()["name"],
        "read"
    );
    assert_eq!(runtime.state().token_usage.total_tokens, 36);
}

#[test]
fn unconfigured_tool_recovery_second_denial_is_terminal_and_fresh_runs_reset() {
    let model = BudgetBoundaryModel::new(vec![
        Ok(unconfigured_round("first")),
        Ok(unconfigured_round("second")),
        Ok(budget_reply(
            ModelStopReason::End,
            "forbidden third turn",
            false,
        )),
    ]);
    let mut runtime = AgentRuntime::new(budget_config(8), model.clone());
    let result = block_on(runtime.run_with_context_and_tools(
        Vec::new(),
        text("Read"),
        |_, _, _| async { panic!("an unknown call must not execute") },
    ));
    assert_eq!(result.status, TaskStatus::Error);
    assert_eq!(model.requests.lock().unwrap().len(), 2);
    assert_eq!(
        runtime
            .messages()
            .iter()
            .filter(|message| message.role == MessageRole::Tool)
            .count(),
        1
    );
    assert_eq!(
        runtime
            .messages()
            .iter()
            .filter(|message| message
                .content
                .metadata
                .as_ref()
                .is_some_and(|metadata| metadata.contains_key("toolCalls")))
            .count(),
        1,
        "the second denial has no unmatched call row"
    );
    let next = BudgetBoundaryModel::new(vec![
        Ok(unconfigured_round("fresh")),
        Ok(budget_reply(
            ModelStopReason::End,
            "The action was refused; no effect occurred.",
            false,
        )),
    ]);
    let mut restored = AgentRuntime::from_snapshot(runtime.snapshot(), next.clone());
    let result = block_on(restored.run_with_context_and_tools(
        Vec::new(),
        text("New task"),
        |_, _, _| async { panic!("recovery cannot grant the unknown tool") },
    ));
    assert_eq!(result.status, TaskStatus::Success);
    assert_eq!(next.requests.lock().unwrap().len(), 2);
}

#[test]
fn unconfigured_tool_recovery_zero_and_one_round_budgets_keep_no_tools_priority() {
    for limit in [0, 1] {
        let model = BudgetBoundaryModel::new(vec![
            Ok(unconfigured_round("unknown")),
            Ok(budget_reply(
                ModelStopReason::End,
                "The tool was refused; the task remains unfinished.",
                false,
            )),
        ]);
        let mut runtime = AgentRuntime::new(budget_config(limit), model.clone());
        let result = block_on(runtime.run_with_context_and_tools(
            Vec::new(),
            text("Read"),
            |_, _, _| async { panic!("there is no admitted effect") },
        ));
        let requests = model.requests.lock().unwrap();
        assert_eq!(requests.len(), limit + 1);
        assert_eq!(requests.last().unwrap().0.tools, Some(Vec::new()));
        assert_eq!(
            runtime
                .messages()
                .iter()
                .filter(|message| message.role == MessageRole::Tool)
                .count(),
            limit
        );
        if limit == 0 {
            assert_eq!(
                result.error.as_deref(),
                Some("tool iteration limit exceeded")
            );
        } else {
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
        }
    }
}

#[test]
fn unconfigured_tool_recovery_malformed_and_mixed_batches_never_dispatch_or_pair() {
    let mut empty_name = unconfigured_round("empty-name");
    empty_name.tool_calls.as_mut().unwrap()[0].name.clear();
    let mut empty_id = unconfigured_round("");
    empty_id.tool_calls.as_mut().unwrap()[0].id = "  ".into();
    let mut long_id =
        unconfigured_round(&"i".repeat(crate::capability::MAX_CAPABILITY_ID_BYTES + 1));
    long_id.content.text = "long id".into();
    let mut nonfinite = unconfigured_round("invalid-number");
    nonfinite.tool_calls.as_mut().unwrap()[0]
        .args
        .insert("n".into(), DataValue::Number(f64::INFINITY));
    let mut oversized = unconfigured_round("large-args");
    oversized.tool_calls.as_mut().unwrap()[0].args.insert(
        "payload".into(),
        DataValue::String("x".repeat(crate::capability::MAX_CAPABILITY_ARGUMENT_BYTES + 1)),
    );
    let mut long_name = unconfigured_round("long-name");
    long_name.tool_calls.as_mut().unwrap()[0].name =
        "n".repeat(crate::capability::MAX_CAPABILITY_ID_BYTES + 1);
    let mut deep = unconfigured_round("deep-args");
    let mut nested = DataValue::Null;
    for _ in 0..=crate::capability::MAX_CAPABILITY_ARGUMENT_DEPTH {
        nested = DataValue::Array(vec![nested]);
    }
    deep.tool_calls.as_mut().unwrap()[0]
        .args
        .insert("deep".into(), nested);
    let mut mixed = unconfigured_round("unknown");
    mixed.tool_calls.as_mut().unwrap().push(
        exact_failure_round("allowed-sibling")
            .tool_calls
            .unwrap()
            .remove(0),
    );
    let mut empty_batch = unconfigured_round("empty");
    empty_batch.tool_calls = Some(Vec::new());
    for invalid in [
        empty_name,
        empty_id,
        long_id,
        long_name,
        nonfinite,
        oversized,
        deep,
        mixed,
        empty_batch,
    ] {
        let model = BudgetBoundaryModel::new(vec![
            Ok(invalid),
            Ok(budget_reply(
                ModelStopReason::End,
                "forbidden continuation",
                false,
            )),
        ]);
        let mut runtime = AgentRuntime::new(budget_config(8), model.clone());
        let frames = Arc::new(RefusalFrames::default());
        runtime.set_run_observer(frames.clone());
        let db = Arc::new(InMemoryAdapter::new());
        runtime.set_database(db.clone());
        let result = block_on(runtime.run_with_context_and_tools(
            Vec::new(),
            text("Read"),
            |_, _, _| async { panic!("invalid/mixed requests may not admit effects") },
        ));
        assert_eq!(result.status, TaskStatus::Error);
        assert_eq!(model.requests.lock().unwrap().len(), 1);
        assert!(db.recorded_steps().is_empty());
        assert!(frames.0.lock().unwrap().iter().all(|frame| !matches!(
            frame,
            super::RunFrame::ToolStarted { .. } | super::RunFrame::ToolFinished { .. }
        )));
        assert!(runtime
            .messages()
            .iter()
            .all(|message| message.role != MessageRole::Tool));
    }
}

#[test]
fn unconfigured_tool_recovery_reused_ids_and_ambiguous_history_stay_terminal() {
    let mut denied = unconfigured_round("read-once");
    denied.content.text = "refused duplicate identity".into();
    let model = BudgetBoundaryModel::new(vec![Ok(exact_failure_round("read-once")), Ok(denied)]);
    let mut runtime = AgentRuntime::new(budget_config(8), model.clone());
    let callbacks = std::sync::atomic::AtomicUsize::new(0);
    let result =
        block_on(
            runtime.run_with_context_and_tools(Vec::new(), text("Read"), |_, _, _| {
                callbacks.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                async { TaskResult::success(text("the legitimate read finished"), 1) }
            }),
        );
    assert_eq!(result.status, TaskStatus::Error);
    assert_eq!(callbacks.load(std::sync::atomic::Ordering::SeqCst), 1);
    assert_eq!(model.requests.lock().unwrap().len(), 2);
    assert_eq!(
        runtime
            .messages()
            .iter()
            .filter(|message| message.role == MessageRole::Tool)
            .count(),
        1
    );

    let model = BudgetBoundaryModel::new(vec![Ok(unconfigured_round("new-id"))]);
    let mut runtime = AgentRuntime::new(budget_config(8), model.clone());
    let ambiguous = Message {
        id: "legacy-result".into(),
        agent_id: runtime.state().id.clone(),
        room_id: "old-room".into(),
        content: text("unpaired result"),
        role: MessageRole::Tool,
        created_at_ms: 1,
    };
    let result = block_on(runtime.run_with_context_and_tools(
        vec![ambiguous],
        text("Read"),
        |_, _, _| async { panic!("ambiguous history cannot gain recovery") },
    ));
    assert_eq!(result.status, TaskStatus::Error);
    assert_eq!(model.requests.lock().unwrap().len(), 1);
}

struct StopAfterRefusal(super::CancelSignal);
impl super::RunObserver for StopAfterRefusal {
    fn on_frame(&self, frame: super::RunFrame) {
        if matches!(frame, super::RunFrame::StepFinished { .. }) {
            self.0.cancel();
        }
    }
}

#[test]
fn unconfigured_tool_recovery_preserves_paired_refusal_but_stop_prevents_continuation() {
    let model = BudgetBoundaryModel::new(vec![
        Ok(unconfigured_round("unknown")),
        Ok(budget_reply(
            ModelStopReason::End,
            "forbidden continuation",
            false,
        )),
    ]);
    let control = super::RunControl::new();
    let mut runtime = AgentRuntime::new(budget_config(8), model.clone());
    runtime.set_run_control(control.clone());
    runtime.set_run_observer(Arc::new(StopAfterRefusal(control.cancel)));
    let result = block_on(runtime.run_with_context_and_tools(
        Vec::new(),
        text("Read"),
        |_, _, _| async { panic!("a refusal is not execution") },
    ));
    assert_eq!(result.error.as_deref(), Some(super::RUN_STOPPED_ERROR));
    assert_eq!(model.requests.lock().unwrap().len(), 1);
    let results: Vec<_> = runtime
        .messages()
        .iter()
        .filter(|message| message.role == MessageRole::Tool)
        .collect();
    assert_eq!(results.len(), 1);
    assert!(results[0].content.text.contains(UNCONFIGURED_REFUSAL));
}

#[test]
fn unconfigured_tool_recovery_resets_the_exact_failure_advisory_without_extra_turns() {
    let model = BudgetBoundaryModel::new(vec![
        Ok(exact_failure_round("before-1")),
        Ok(exact_failure_round("before-2")),
        Ok(unconfigured_round("refused")),
        Ok(exact_failure_round("after-1")),
        Ok(exact_failure_round("after-2")),
        Ok(budget_reply(
            ModelStopReason::End,
            "The reads failed and the unknown action was refused.",
            false,
        )),
    ]);
    let mut runtime = AgentRuntime::new(budget_config(8), model.clone());
    let callbacks = std::sync::atomic::AtomicUsize::new(0);
    let result =
        block_on(
            runtime.run_with_context_and_tools(Vec::new(), text("Read"), |_, _, _| {
                callbacks.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                async { TaskResult::error("same exact error", 1) }
            }),
        );
    assert_eq!(result.status, TaskStatus::Success);
    assert_eq!(callbacks.load(std::sync::atomic::Ordering::SeqCst), 4);
    let requests = model.requests.lock().unwrap();
    assert_eq!(requests.len(), 6);
    assert!(requests
        .iter()
        .all(|(_, request)| !request.system.contains(EXACT_FAILURE_HINT)));
    assert_eq!(
        runtime
            .messages()
            .iter()
            .filter(|message| message.role == MessageRole::Tool)
            .count(),
        5
    );
}

#[test]
fn unconfigured_tool_recovery_never_reinterprets_a_configured_host_refusal_or_cancellation() {
    let model = BudgetBoundaryModel::new(vec![
        Ok(exact_failure_round("configured")),
        Ok(budget_reply(
            ModelStopReason::End,
            "forbidden continuation",
            false,
        )),
    ]);
    let control = super::RunControl::new();
    let mut runtime = AgentRuntime::new(budget_config(1), model.clone());
    runtime.set_run_control(control.clone());
    let result =
        block_on(
            runtime.run_with_context_and_tools(Vec::new(), text("Read"), |_, _, _| {
                control.cancel.cancel();
                async { TaskResult::error("tool 'read' is not configured for this agent", 23) }
            }),
        );
    assert_eq!(result.error.as_deref(), Some(super::RUN_STOPPED_ERROR));
    assert_eq!(model.requests.lock().unwrap().len(), 1);
    let actual = runtime
        .messages()
        .iter()
        .find(|message| message.role == MessageRole::Tool)
        .unwrap();
    assert_eq!(
        actual.content.metadata.as_ref().unwrap().get("taskResult"),
        Some(&crate::runtime_serde::task_result_data_value(
            &TaskResult::<Content>::error("tool 'read' is not configured for this agent", 23)
        ))
    );
    assert!(!actual.content.text.contains(UNCONFIGURED_REFUSAL));
}

fn tool_rounds_used(config: AgentConfig, host_default: Option<usize>) -> usize {
    let model = Arc::new(BudgetWrapupModel::default());
    let mut runtime = AgentRuntime::new(config, model);
    if let Some(rounds) = host_default {
        runtime.set_default_tool_iterations(rounds);
    }
    let calls = std::sync::atomic::AtomicUsize::new(0);
    block_on(runtime.run_with_context_and_tools(
        Vec::new(),
        text("Read until told to stop"),
        |_, _, _| {
            calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            async { TaskResult::success(text("Read completed"), 1) }
        },
    ));
    calls.load(std::sync::atomic::Ordering::SeqCst)
}

#[test]
fn a_host_default_sets_the_tool_budget_only_when_the_agent_leaves_it_unset() {
    let mut unset = budget_config(0);
    unset.settings.as_mut().unwrap().max_tool_iterations = None;
    assert_eq!(
        tool_rounds_used(unset.clone(), None),
        super::MAX_TOOL_ITERATIONS
    );
    assert_eq!(tool_rounds_used(unset, Some(12)), 12);
    // The agent's own setting always wins.
    assert_eq!(tool_rounds_used(budget_config(3), Some(12)), 3);
}
