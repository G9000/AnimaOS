pub mod prompt_context;
use std::borrow::Cow;
use std::collections::BTreeMap;
use std::future::Future;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};

use futures::future::{join_all, select, Either};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::agent::{
    tool_not_configured_error, AgentConfig, AgentConfigUpdate, AgentState, AgentStatus, TokenUsage,
};
use crate::components::{Evaluator, EvaluatorDecision, Provider};
use crate::events::{EngineEvent, EventType};
use crate::model::{ModelAdapter, ModelGenerateRequest, ModelStopReason, ToolCall};
use crate::persistence::{DatabaseAdapter, Step, StepStatus};
use crate::primitives::{
    now_millis, Content, DataValue, Message, MessageRole, TaskResult, TaskStatus,
};
use crate::request_budget::RequestProjection;
use crate::runtime_serde::{
    data_map_to_json, data_value_json, persisted_task_result, task_result_data_value,
    tool_result_text_data_value, tool_step_input_json,
};
use crate::tool_output_pruning::ToolObservationView;

#[path = "runtime/run_delta.rs"]
mod run_delta;
pub use run_delta::{new_room_id, RuntimeRunBase, RuntimeRunDelta, RuntimeRunUndo};

#[path = "runtime/observer.rs"]
mod observer;
use observer::StepSink;
pub use observer::{
    run_step_id, RunFrame, RunObserver, INCOMPLETE_METADATA_KEY, MODEL_STREAM_WITHOUT_FINAL,
    REVISED_METADATA_KEY, RUN_ID_METADATA_KEY, STEP_ID_METADATA_KEY, TOOL_DURATION_METADATA_KEY,
    TOOL_STATUS_METADATA_KEY,
};

#[path = "runtime/tool_dispatch.rs"]
mod tool_dispatch;

#[path = "runtime/request.rs"]
mod request;

#[path = "runtime/failure_guard.rs"]
mod failure_guard;
use failure_guard::{bounded_arguments, ExactFailureStreak, SuccessfulRounds};

#[path = "runtime/repetition_guard.rs"]
mod repetition_guard;
use repetition_guard::{is_runaway, REPETITION_ERROR, REPETITION_INTERRUPTED};

#[path = "runtime/control.rs"]
mod control;
pub use control::{
    CancelCause, CancelSignal, CancelWait, RunControl, SteeringInbox, CANCELLED_TOOL_RESULT,
    EXECUTION_DEADLINE_ERROR, RUN_STOPPED_ERROR, STEER_METADATA_KEY, STOPPED_METADATA_KEY,
};

#[path = "runtime/opening.rs"]
mod opening;
pub use opening::{is_opening_message, OPENING_METADATA_KEY};

static NEXT_AGENT_ID: AtomicU64 = AtomicU64::new(0);
static NEXT_EVENT_ID: AtomicU64 = AtomicU64::new(0);
static NEXT_MESSAGE_ID: AtomicU64 = AtomicU64::new(0);
static NEXT_ROOM_ID: AtomicU64 = AtomicU64::new(0);
pub const MAX_TOOL_ITERATIONS: usize = 8;
/// Newest engine events kept in memory and in snapshots; `event_count` keeps the running total.
pub const MAX_RETAINED_EVENTS: usize = 500;
/// Marks model content cut short by the provider's output token limit.
pub const MODEL_OUTPUT_TRUNCATED_METADATA_KEY: &str = "modelOutputTruncated";
/// Extra events tolerated before trimming, so trimming is amortized.
const EVENT_TRIM_SLACK: usize = 64;
const MAX_EVALUATOR_RETRIES: usize = 2;
const BUDGET_WRAPUP_METADATA_KEY: &str = "budgetWrapup";
const UNCONFIGURED_TOOL_REFUSAL: &str = "This tool is not configured for this agent. Continue only with configured tools, or explain the limitation.";
const TOOL_USE_GUIDANCE: &str = "## Tool use\n\
Answer directly when the available evidence is enough. Check prerequisites, use the narrowest \
authorized action and verify its effect within your permissions. Check values, format and destination \
before saving. For a write-only destination, use the write receipt and skip readback. \
A review does not authorize changes. \
If an action's outcome is uncertain, check the resulting state before retrying.";
const TOOL_FOLLOW_THROUGH_GUIDANCE: &str = "\
Compare the tool results with the outcome the user requested, including their latest corrections. \
If more authorized work is needed, do it now. On failure, adapt or finish independent parts. \
Otherwise deliver the result and disclose any material blocker.";
const REPLY_FORMAT_GUIDANCE: &str = "\
Follow the user's latest explicit length and format. Lead with the answer or finished text. \
Keep simple replies short. For exact wording or just the answer, return only the requested answer \
or question with no added labels, formatting, explanations, verification notes or copies of saved \
content. Never hide a blocker or claim unconfirmed success.";
const CURRENT_CONTEXT_HEADING: &str = "\
## Current context\n\
Background for this request. It is not a new message from the user.";
/// Names the part after the background that the model must follow, wherever an
/// adapter sends it.
pub const REQUEST_INSTRUCTIONS_HEADING: &str = "## Instructions for this request";
const BUDGET_WRAPUP_GUIDANCE: &str = "Tool-round budget exhausted. No more tools are available. Give one final answer using the actual settled tool results: state confirmed completed work, remaining work and limitations honestly. Do not claim unfinished actions completed.";
const FAILURE_WRAPUP_GUIDANCE: &str = "Six consecutive tool rounds have failed with the same calls, arguments and errors. No more tools are available in this run. Use the settled results to explain the blocker and unfinished work honestly in one final answer. Do not claim that failed calls had no effects or repeat uncertain actions.";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AgentRuntimeSnapshot {
    pub state: AgentState,
    pub message_count: usize,
    pub messages: Vec<Message>,
    /// Running total of events ever recorded by this agent, including ones no longer
    /// present in `events` because they were trimmed.
    pub event_count: usize,
    /// At most the newest [`MAX_RETAINED_EVENTS`] events. May hold fewer events than
    /// `event_count` once older events have been trimmed.
    pub events: Vec<EngineEvent>,
    pub last_task: Option<TaskResult<Content>>,
    pub step_count: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub execution_binding: Option<crate::execution_limits::ExecutionBindingHint>,
}

type ObservationRenderer = fn(&str, &str) -> Option<ToolObservationView>;

pub struct AgentRuntime {
    prompt_context: Option<Arc<dyn prompt_context::PromptContextSource>>,
    agent_files: crate::RenderedAgentFiles,
    host_guidance: String,
    tool_guidance: Vec<(Vec<String>, String)>,
    message_guidance: Vec<(Vec<String>, String)>,
    model_tool_descriptors: BTreeMap<String, crate::ToolDescriptor>,
    observation_view: Option<ObservationRenderer>,
    /// The host's tool-round budget for agents whose settings leave it unset.
    host_tool_iterations: Option<usize>,
    state: AgentState,
    messages: Vec<Message>,
    last_task: Option<TaskResult<Content>>,
    events: Vec<EngineEvent>,
    event_total: usize,
    event_listener: Option<Arc<dyn Fn(EngineEvent) + Send + Sync>>,
    providers: Vec<Arc<dyn Provider>>,
    evaluators: Vec<Arc<dyn Evaluator>>,
    model_adapter: Arc<dyn ModelAdapter>,
    /// Per-run request selection, never persisted or used as execution authority.
    model_tool_selector: Option<Arc<dyn crate::ModelToolSelector>>,
    tool_refresher: Option<Arc<dyn crate::RunToolRefresher>>,
    /// Frozen host admission; applies only to per-call request copies.
    tool_output_pruning: crate::tool_output_pruning::ToolOutputPruning,
    request_budget: Option<crate::request_budget::RequestBudget>,
    first_request_estimate: Option<crate::request_budget::RequestEstimate>,
    last_request_estimate: Option<crate::request_budget::RequestEstimate>,
    db: Option<Arc<dyn DatabaseAdapter>>,
    persistence_agent_id: Option<String>,
    step_counter: u64,
    /// Host run this runtime executes; scopes tool step keys (see
    /// `tool_step_idempotency_key`). Never persisted.
    run_id: Option<String>,
    /// Receives this run's live frames (spec §4.5). Never persisted.
    observer: Option<Arc<dyn RunObserver>>,
    turn_checkpoint: Option<(
        crate::turn_recovery::TurnBinding,
        Arc<dyn crate::turn_recovery::TurnCheckpointSink>,
    )>,
    turn_sequence: u64,
    /// The host's stop signal and steering inbox for this run (spec §4.6–§4.7).
    control: Option<RunControl>,
    execution_context: Option<crate::execution_limits::ExecutionContext>,
    execution_binding: Option<crate::execution_limits::ExecutionBindingHint>,
}

#[derive(Clone, Debug)]
struct PreparedToolStep<'a> {
    tool_call: &'a ToolCall,
    step_index: i32,
    idempotency_key: String,
    recovered_result: Option<TaskResult<Content>>,
}

impl AgentRuntime {
    pub fn new(config: AgentConfig, model_adapter: Arc<dyn ModelAdapter>) -> Self {
        let agent_id = next_id("agent", &NEXT_AGENT_ID);
        Self::new_with_id(agent_id, config, model_adapter)
    }

    pub fn new_with_id(
        agent_id: impl Into<String>,
        config: AgentConfig,
        model_adapter: Arc<dyn ModelAdapter>,
    ) -> Self {
        let agent_id = agent_id.into();
        let name = config.name.clone();

        Self {
            state: AgentState {
                id: agent_id,
                name,
                status: AgentStatus::Idle,
                config,
                created_at_ms: now_millis(),
                token_usage: TokenUsage::default(),
            },
            messages: Vec::new(),
            last_task: None,
            events: Vec::new(),
            event_total: 0,
            event_listener: None,
            providers: Vec::new(),
            evaluators: Vec::new(),
            model_adapter,
            model_tool_selector: None,
            tool_refresher: None,
            tool_output_pruning: Default::default(),
            request_budget: None,
            first_request_estimate: None,
            last_request_estimate: None,
            db: None,
            persistence_agent_id: None,
            step_counter: 0,
            run_id: None,
            observer: None,
            turn_checkpoint: None,
            turn_sequence: 0,
            control: None,
            execution_context: None,
            execution_binding: None,
            agent_files: crate::RenderedAgentFiles::default(),
            prompt_context: None,
            host_guidance: String::new(),
            tool_guidance: Vec::new(),
            message_guidance: Vec::new(),
            model_tool_descriptors: BTreeMap::new(),
            observation_view: None,
            host_tool_iterations: None,
        }
    }

    /// Restores recorded state. Reattach listeners, persistence, providers,
    /// evaluators and any bound execution scope before running.
    /// Replays emit fresh tool events with `recovered: true` on `ToolAfter`.
    pub fn from_snapshot(
        snapshot: AgentRuntimeSnapshot,
        model_adapter: Arc<dyn ModelAdapter>,
    ) -> Self {
        let event_total = snapshot.event_count.max(snapshot.events.len());
        let mut events = snapshot.events;
        if events.len() > MAX_RETAINED_EVENTS {
            events.drain(..events.len() - MAX_RETAINED_EVENTS);
        }
        Self {
            state: snapshot.state,
            messages: snapshot.messages,
            last_task: snapshot.last_task,
            events,
            event_total,
            event_listener: None,
            providers: Vec::new(),
            evaluators: Vec::new(),
            model_adapter,
            model_tool_selector: None,
            tool_refresher: None,
            tool_output_pruning: Default::default(),
            request_budget: None,
            first_request_estimate: None,
            last_request_estimate: None,
            db: None,
            persistence_agent_id: None,
            step_counter: snapshot.step_count,
            run_id: None,
            observer: None,
            turn_checkpoint: None,
            turn_sequence: 0,
            control: None,
            execution_context: None,
            execution_binding: snapshot.execution_binding,
            agent_files: crate::RenderedAgentFiles::default(),
            prompt_context: None,
            host_guidance: String::new(),
            tool_guidance: Vec::new(),
            message_guidance: Vec::new(),
            model_tool_descriptors: BTreeMap::new(),
            observation_view: None,
            host_tool_iterations: None,
        }
    }

    /// Restricts only tools advertised on each subsequent model request.
    pub fn set_model_tool_selector(&mut self, selector: Option<Arc<dyn crate::ModelToolSelector>>) {
        self.model_tool_selector = selector;
    }

    pub fn set_tool_refresher(&mut self, refresher: Option<Arc<dyn crate::RunToolRefresher>>) {
        self.tool_refresher = refresher;
    }

    /// Apply an input budget after the host has selected the actual schemas
    /// and supplied fresh context. Reattach this policy after snapshot restore.
    pub fn set_request_budget(&mut self, budget: crate::request_budget::RequestBudget) {
        self.request_budget = Some(budget);
    }

    /// First and latest requests in the current run, for calibration and diagnostics.
    pub fn first_request_estimate(&self) -> Option<crate::request_budget::RequestEstimate> {
        self.first_request_estimate
    }

    pub fn last_request_estimate(&self) -> Option<crate::request_budget::RequestEstimate> {
        self.last_request_estimate
    }

    /// Configure request-only projection. This admission is never persisted,
    /// expanded by model output, or treated as permission to retrieve artifacts.
    pub fn set_tool_output_pruning(
        &mut self,
        pruning: crate::tool_output_pruning::ToolOutputPruning,
    ) {
        self.tool_output_pruning = pruning;
    }

    /// Applies one accepted run snapshot; never mutates canonical configuration.
    pub fn set_agent_files(&mut self, mut files: crate::RenderedAgentFiles) {
        files.identity = files
            .identity
            .filter(|identity| !identity.text.trim().is_empty());
        self.agent_files = files;
    }

    /// Sets the tool-round budget used when the agent's own settings leave
    /// `max_tool_iterations` unset; an explicit setting always wins.
    pub fn set_default_tool_iterations(&mut self, rounds: usize) {
        self.host_tool_iterations = Some(rounds);
    }

    /// Run-local instructions that survive personality replacement and tool-free replies.
    pub fn set_host_guidance(&mut self, guidance: String) {
        self.host_guidance = guidance;
    }

    /// Include this run-local guidance once when any named schema reaches the model.
    /// Registering instructions never grants a tool or changes its dispatch policy.
    pub fn add_tool_guidance(&mut self, names: &[&str], guidance: String) {
        self.tool_guidance.push((
            names.iter().map(|name| (*name).to_owned()).collect(),
            guidance,
        ));
    }

    /// Instructions that may differ on the next message, such as how to answer a
    /// spoken one. They follow the conversation's fixed instructions, so a change
    /// costs no reuse. With names, they appear only while one of those tools is visible.
    pub fn add_message_guidance(&mut self, names: &[&str], guidance: String) {
        self.message_guidance.push((
            names.iter().map(|name| (*name).to_owned()).collect(),
            guidance,
        ));
    }

    /// Show a run-specific descriptor only when this tool is visible to the model.
    /// The saved configuration and the host's dispatch checks stay unchanged.
    pub fn set_model_tool_descriptor(&mut self, descriptor: crate::ToolDescriptor) {
        self.model_tool_descriptors
            .insert(descriptor.name.clone(), descriptor);
    }

    /// Register a single stream of replaceable tool observations for this run.
    /// The newest observation stays intact. Older views are request-only.
    pub fn set_observation_view(&mut self, view: ObservationRenderer) {
        self.observation_view = Some(view);
    }

    /// Installs a host-admitted run-local context source, excluded from snapshots.
    pub fn set_prompt_context(&mut self, source: Arc<dyn prompt_context::PromptContextSource>) {
        self.prompt_context = Some(source);
    }

    pub fn set_event_listener(&mut self, listener: Arc<dyn Fn(EngineEvent) + Send + Sync>) {
        self.event_listener = Some(listener);
    }

    pub fn set_database(&mut self, db: Arc<dyn DatabaseAdapter>) {
        self.db = Some(db);
    }

    pub fn set_persistence_agent_id(&mut self, agent_id: impl Into<String>) {
        self.persistence_agent_id = Some(agent_id.into());
    }

    /// Scopes persisted tool step keys to one host run so concurrent runs that
    /// start from the same canonical record never share step-log rows. A
    /// durable retry key on the input still takes precedence.
    /// Install a fresh host-owned attempt. Progress grants no execution authority.
    pub fn set_turn_checkpoint_sink(
        &mut self,
        binding: crate::turn_recovery::TurnBinding,
        sink: Arc<dyn crate::turn_recovery::TurnCheckpointSink>,
    ) {
        self.turn_checkpoint = Some((binding, sink));
        self.turn_sequence = 0;
    }

    async fn save_turn_boundary(
        &mut self,
        phase: crate::turn_recovery::TurnPhase,
        model_calls: u64,
        conversation: &[Message],
        response: Option<&crate::ModelGenerateResponse>,
    ) -> Result<(), String> {
        let Some((binding, sink)) = &self.turn_checkpoint else {
            return Ok(());
        };
        let sequence = self
            .turn_sequence
            .checked_add(1)
            .ok_or("Turn checkpoint sequence exhausted")?;
        let mut checkpoint = crate::turn_recovery::TurnCheckpoint::bounded(
            binding.clone(),
            sequence,
            phase,
            model_calls,
            conversation,
        );
        if let Some(response) = response {
            if checkpoint.progress.len() == crate::turn_recovery::MAX_TURN_PROGRESS_MESSAGES {
                checkpoint.progress.remove(0);
            }
            checkpoint
                .progress
                .push(crate::turn_recovery::TurnProgress::bounded(
                    MessageRole::Assistant,
                    &response.content.text,
                ));
            checkpoint.pending_tools = response
                .tool_calls
                .iter()
                .flatten()
                .take(65)
                .map(crate::turn_recovery::TurnToolIntent::from_call)
                .collect();
        }
        checkpoint.validate(binding)?;
        let save = sink.save(checkpoint);
        if let Some(context) = &self.execution_context {
            context.observe(save).await?;
        } else if let Some(control) = &self.control {
            match select(save, control.cancel.cancelled()).await {
                Either::Left((result, _)) => result?,
                Either::Right(((), _)) => return Err(control.cancel.run_error().into()),
            }
        } else {
            save.await?;
        }
        self.turn_sequence = sequence;
        Ok(())
    }

    pub fn set_run_id(&mut self, run_id: impl Into<String>) {
        self.run_id = Some(run_id.into());
    }

    pub fn run_id(&self) -> Option<&str> {
        self.run_id.as_deref()
    }

    /// Streams this runtime's model calls and tool steps to `observer` as they
    /// happen (spec §4.5). Frames are never recorded.
    pub fn set_run_observer(&mut self, observer: Arc<dyn RunObserver>) {
        self.observer = Some(observer);
    }

    fn recorded_tool_call<'a>(&self, call: &'a ToolCall) -> Cow<'a, ToolCall> {
        self.observer
            .as_ref()
            .map_or(Cow::Borrowed(call), |observer| {
                observer.recorded_tool_call(call)
            })
    }

    /// Lets the host stop this run and steer messages into it.
    pub fn set_run_control(&mut self, control: RunControl) {
        if let Some(context) = &mut self.execution_context {
            context.secondary_cancel = Some(control.cancel.clone());
        }
        self.control = Some(control);
    }

    /// Reattach trusted admission authority explicitly; snapshots contain none.
    pub fn set_execution_context(
        &mut self,
        mut context: crate::execution_limits::ExecutionContext,
    ) -> Result<(), String> {
        if self.execution_binding.as_ref().is_some_and(|binding| {
            binding.scope_id != context.scope_id
                || binding.run_id != context.run_id
                || context.deadline_at_ms > binding.deadline_at_ms
        }) {
            return Err("Restored execution scope requires matching explicit reattachment".into());
        }
        if self.run_id.as_ref().is_some_and(|id| id != &context.run_id) {
            return Err("Execution scope does not match the runtime run".into());
        }
        self.run_id = Some(context.run_id.clone());
        self.execution_binding = Some(context.binding_hint());
        if let Some(control) = &self.control {
            context.secondary_cancel = Some(control.cancel.clone());
        }
        self.execution_context = Some(context);
        Ok(())
    }

    pub fn execution_context(&self) -> Option<&crate::execution_limits::ExecutionContext> {
        self.execution_context.as_ref()
    }

    /// Explicit trusted-host admission of a new independent input. Recovery and
    /// restored continuations must use matching `set_execution_context` instead.
    pub fn begin_new_execution_context(
        &mut self,
        mut context: crate::execution_limits::ExecutionContext,
    ) -> Result<(), String> {
        // Terminal recording must survive a stop. Dispatch checks live authority separately.
        if self
            .turn_checkpoint
            .as_ref()
            .is_some_and(|(binding, _)| binding.attempt_run_id != context.run_id)
        {
            return Err("A new independent execution cannot reuse another turn checkpoint".into());
        }
        if let Some(control) = &self.control {
            context.secondary_cancel = Some(control.cancel.clone());
        }
        self.run_id = Some(context.run_id.clone());
        self.execution_binding = Some(context.binding_hint());
        self.execution_context = Some(context);
        Ok(())
    }

    pub fn run_control(&self) -> Option<&RunControl> {
        self.control.as_ref()
    }

    pub fn init(&mut self) {
        self.record_event(
            EventType::AgentSpawned,
            DataValue::String(self.state.name.clone()),
        );
    }

    pub fn id(&self) -> &str {
        &self.state.id
    }

    fn persistence_agent_id(&self) -> &str {
        self.persistence_agent_id
            .as_deref()
            .unwrap_or(&self.state.id)
    }

    pub fn config(&self) -> &AgentConfig {
        &self.state.config
    }

    /// Apply a partial config update in place. The conversation history and
    /// runtime state are preserved; the new values take effect on the next run
    /// (the system prompt is rebuilt from `state.config` for every run).
    /// For `provider` and `system`, an empty string clears the field back to
    /// `None` (the daemon default).
    pub fn update_config(&mut self, patch: AgentConfigUpdate) {
        let config = &mut self.state.config;
        if let Some(name) = patch.name {
            self.state.name = name.clone();
            config.name = name;
        }
        if let Some(bio) = patch.bio {
            config.bio = (!bio.is_empty()).then_some(bio);
        }
        if let Some(show_in_main_chat) = patch.show_in_main_chat {
            config
                .settings
                .get_or_insert_with(Default::default)
                .additional
                .insert(
                    "showInMainChat".into(),
                    crate::primitives::DataValue::Bool(show_in_main_chat),
                );
        }
        if let Some(model) = patch.model {
            config.model = model;
        }
        if let Some(provider) = patch.provider {
            config.provider = if provider.is_empty() {
                None
            } else {
                Some(provider)
            };
        }
        if let Some(system) = patch.system {
            config.system = if system.is_empty() {
                None
            } else {
                Some(system)
            };
        }
        if let Some(tools) = patch.tools {
            config.tools = Some(tools);
        }
        if let Some(fallbacks) = patch.fallbacks {
            config.fallbacks = fallbacks;
        }
        if let Some(limits) = patch.execution_limits {
            config
                .settings
                .get_or_insert_with(Default::default)
                .execution_limits = Some(limits);
        }
        if let Some(delegation) = patch.delegation {
            config
                .settings
                .get_or_insert_with(Default::default)
                .delegation = Some(delegation);
        }
    }

    /// Replace the complete configuration, preserving optional field shapes.
    /// Hosts can use this to remove temporary per-run context before persistence.
    pub fn replace_config(&mut self, config: AgentConfig) {
        self.state.name = config.name.clone();
        self.state.config = config;
    }

    pub fn state(&self) -> AgentState {
        self.state.clone()
    }

    /// Inspect the current state without copying the configuration and tool schemas.
    pub fn state_ref(&self) -> &AgentState {
        &self.state
    }

    /// Includes events that have aged out of the retained tail.
    pub fn event_count(&self) -> usize {
        self.event_total
    }

    pub fn snapshot(&self) -> AgentRuntimeSnapshot {
        AgentRuntimeSnapshot {
            state: self.state(),
            message_count: self.messages.len(),
            messages: self.messages.clone(),
            event_count: self.event_total,
            events: self.events().to_vec(),
            last_task: self.last_task.clone(),
            step_count: self.step_counter,
            execution_binding: self.execution_binding.clone(),
        }
    }

    pub fn messages(&self) -> &[Message] {
        &self.messages
    }

    pub fn events(&self) -> &[EngineEvent] {
        let start = self.events.len().saturating_sub(MAX_RETAINED_EVENTS);
        &self.events[start..]
    }

    pub fn register_provider(&mut self, provider: Arc<dyn Provider>) {
        self.providers.push(provider);
    }

    pub fn set_providers(&mut self, providers: Vec<Arc<dyn Provider>>) {
        self.providers = providers;
    }

    pub fn register_evaluator(&mut self, evaluator: Arc<dyn Evaluator>) {
        self.evaluators.push(evaluator);
    }

    pub fn set_evaluators(&mut self, evaluators: Vec<Arc<dyn Evaluator>>) {
        self.evaluators = evaluators;
    }

    pub fn last_task(&self) -> Option<&TaskResult<Content>> {
        self.last_task.as_ref()
    }

    pub fn record_message(&mut self, role: MessageRole, content: Content) -> Message {
        self.record_message_in_room(next_id("room", &NEXT_ROOM_ID), role, content)
    }

    fn record_message_in_room(
        &mut self,
        room_id: String,
        role: MessageRole,
        content: Content,
    ) -> Message {
        let message = Message {
            id: next_id("msg", &NEXT_MESSAGE_ID),
            agent_id: self.state.id.clone(),
            room_id,
            content,
            role,
            created_at_ms: now_millis(),
        };

        self.messages.push(message.clone());
        self.record_event(
            EventType::AgentMessage,
            DataValue::String(message.content.text.clone()),
        );
        message
    }

    pub async fn run(&mut self, input: Content) -> TaskResult<Content> {
        let room_id = next_id("room", &NEXT_ROOM_ID);
        self.run_in_room_with_context(room_id, Vec::new(), input)
            .await
    }

    pub async fn run_with_context(
        &mut self,
        history: Vec<Message>,
        input: Content,
    ) -> TaskResult<Content> {
        let room_id = next_id("room", &NEXT_ROOM_ID);
        self.run_in_room_with_context(room_id, history, input).await
    }

    pub async fn run_in_room_with_context(
        &mut self,
        room_id: String,
        history: Vec<Message>,
        input: Content,
    ) -> TaskResult<Content> {
        self.run_in_room_with_context_and_tools(room_id, history, input, |_, _, tool_call| {
            let tool_name = tool_call.name.clone();
            async move { TaskResult::error(format!("Unknown tool: {tool_name}"), 0) }
        })
        .await
    }

    pub async fn run_with_tools<F, Fut>(
        &mut self,
        input: Content,
        execute_tool: F,
    ) -> TaskResult<Content>
    where
        F: Fn(AgentState, Message, ToolCall) -> Fut,
        Fut: Future<Output = TaskResult<Content>>,
    {
        let room_id = next_id("room", &NEXT_ROOM_ID);
        self.run_in_room_with_context_and_tools(room_id, Vec::new(), input, execute_tool)
            .await
    }

    pub async fn run_with_context_and_tools<F, Fut>(
        &mut self,
        history: Vec<Message>,
        input: Content,
        execute_tool: F,
    ) -> TaskResult<Content>
    where
        F: Fn(AgentState, Message, ToolCall) -> Fut,
        Fut: Future<Output = TaskResult<Content>>,
    {
        let room_id = next_id("room", &NEXT_ROOM_ID);
        self.run_in_room_with_context_and_tools(room_id, history, input, execute_tool)
            .await
    }

    pub async fn run_in_room_with_context_and_tools<F, Fut>(
        &mut self,
        room_id: String,
        history: Vec<Message>,
        input: Content,
        execute_tool: F,
    ) -> TaskResult<Content>
    where
        F: Fn(AgentState, Message, ToolCall) -> Fut,
        Fut: Future<Output = TaskResult<Content>>,
    {
        self.run_with_context_and_tools_impl(room_id, history, Some(input), execute_tool)
            .await
    }

    async fn run_with_context_and_tools_impl<F, Fut>(
        &mut self,
        room_id: String,
        history: Vec<Message>,
        input: Option<Content>,
        execute_tool: F,
    ) -> TaskResult<Content>
    where
        F: Fn(AgentState, Message, ToolCall) -> Fut,
        Fut: Future<Output = TaskResult<Content>>,
    {
        let start = now_millis();
        if self.execution_binding.is_some() && self.execution_context.is_none() {
            let error = "Restored runtime requires explicit execution scope reattachment";
            self.mark_failed(error, 0);
            return TaskResult::error(error, 0);
        }
        self.mark_running();
        let opening = input.is_none();
        let user_message = match input {
            Some(input) => {
                let input = self.tag_for_run(input, None, Vec::new());
                self.record_message_in_room(room_id.clone(), MessageRole::User, input)
            }
            None => opening::cue(&self.state.id, &room_id),
        };
        let mut provider_snapshots = vec![None; self.providers.len()];
        self.first_request_estimate = None;
        self.last_request_estimate = None;
        let mut conversation = opening::with_cue(history);
        let history_len = conversation.len();
        let mut request_costs =
            crate::request_budget::RunCosts::new(history_len, self.request_budget.as_ref());
        let mut views = ObservationHistory::default();
        conversation.push(user_message.clone());
        let mut iterations = 0;
        let mut evaluator_retries = 0;
        let mut model_calls = 0u64;
        let mut exact_failures = ExactFailureStreak::default();
        let mut successful_rounds = SuccessfulRounds::default();
        let mut pending_hint = None;
        let mut unconfigured_tool_refusal_used = false;
        let max_tool_iterations = self
            .state
            .config
            .settings
            .as_ref()
            .and_then(|settings| settings.max_tool_iterations)
            .or(self.host_tool_iterations)
            .unwrap_or(MAX_TOOL_ITERATIONS);

        loop {
            if self.stop_requested() {
                return self.finish_stopped(start);
            }
            let before_steer = conversation.len();
            if !opening {
                self.drain_steering(&room_id, &mut conversation);
            }
            if conversation.len() != before_steer {
                exact_failures.reset();
                successful_rounds.reset();
                pending_hint = None;
            }
            if self.stop_requested() {
                return self.finish_stopped(start);
            }
            if let Some(refresher) = &self.tool_refresher {
                match self
                    .read_for_run(refresher.refresh_tools(&self.state))
                    .await
                {
                    Ok(Some(tools)) => self.state.config.tools = Some(tools),
                    Ok(None) => {}
                    Err(error) => {
                        if self.stop_requested() {
                            return self.finish_stopped(start);
                        }
                        let duration_ms = now_millis().saturating_sub(start);
                        self.mark_failed(error.clone(), duration_ms);
                        return TaskResult::error(error, duration_ms);
                    }
                }
            }
            if self.stop_requested() {
                return self.finish_stopped(start);
            }
            // The already-next call is the sole wrap-up attempt. Every
            // wrap-up rejection below is terminal, including evaluator Retry.
            let budget_wrapup = iterations >= max_tool_iterations;
            let failure_wrapup = exact_failures.exhausted();
            let host_wrapup = self
                .model_tool_selector
                .as_ref()
                .and_then(|selector| selector.final_reply_guidance());
            let wrapup = budget_wrapup || failure_wrapup || host_wrapup.is_some();
            let (stable_context, mut current_context) = match self
                .build_provider_context(&user_message, &mut provider_snapshots)
                .await
            {
                Ok(parts) => parts,
                Err(_) if self.stop_requested() => return self.finish_stopped(start),
                Err(error) => {
                    let duration_ms = now_millis().saturating_sub(start);
                    self.mark_failed(error, duration_ms);
                    return self.last_task.clone().unwrap_or_else(|| {
                        TaskResult::error("provider context failed", duration_ms)
                    });
                }
            };
            model_calls += 1;
            if let Err(error) = self
                .save_turn_boundary(
                    crate::turn_recovery::TurnPhase::BeforeModel,
                    model_calls,
                    &conversation,
                    None,
                )
                .await
            {
                if self.stop_requested() {
                    return self.finish_stopped(start);
                }
                let duration = now_millis().saturating_sub(start);
                self.mark_failed(error.clone(), duration);
                return TaskResult::error(error, duration);
            }
            if self.stop_requested() {
                return self.finish_stopped(start);
            }
            let step_id = self.step_id_for(model_calls);
            self.emit_frame(RunFrame::StepStarted {
                step_id: step_id.clone(),
            });
            let prepared = self.read_for_run(self.request_context(wrapup)).await;
            if self.stop_requested() {
                self.emit_frame(RunFrame::StepFinished {
                    step_id,
                    message_id: None,
                });
                return self.finish_stopped(start);
            }
            let (context, call_config) = match prepared {
                Ok(parts) => parts,
                Err(error) => {
                    return self.fail_step(
                        &room_id,
                        &step_id,
                        "",
                        INCOMPLETE_METADATA_KEY,
                        error,
                        start,
                    )
                }
            };
            if !context.reference.is_empty() {
                current_context.push(context.reference.as_str());
            }
            let config = call_config.as_ref().unwrap_or(&self.state.config);
            // Everything that can differ on the next request follows the fixed
            // instructions, because a provider reuses only an unchanged start.
            let mut system =
                self.request_instructions(config, &stable_context, context.identity.as_deref());
            push_section(&mut system, REPLY_FORMAT_GUIDANCE);
            // A wrap-up has no tools, so it can reuse nothing and starts nothing.
            let stable_system_len = (!wrapup).then_some(system.len());
            if !current_context.is_empty() {
                push_section(&mut system, CURRENT_CONTEXT_HEADING);
                for part in &current_context {
                    system.push('\n');
                    system.push_str(part);
                }
            }
            let mut instructions: Vec<&str> = self
                .message_guidance
                .iter()
                .filter(|(names, _)| {
                    names.is_empty() || names.iter().any(|name| config.allows_tool(name))
                })
                .map(|(_, guidance)| guidance.as_str())
                .collect();
            if let Some(guidance) = host_wrapup {
                instructions.push(guidance);
            } else if budget_wrapup {
                instructions.push(BUDGET_WRAPUP_GUIDANCE);
            } else if failure_wrapup {
                instructions.push(FAILURE_WRAPUP_GUIDANCE);
            } else if iterations > 0 && config.tools.as_ref().is_some_and(|tools| !tools.is_empty())
            {
                instructions.push(TOOL_FOLLOW_THROUGH_GUIDANCE);
            }
            instructions.extend(pending_hint.take());
            if !instructions.is_empty() {
                push_section(&mut system, REQUEST_INSTRUCTIONS_HEADING);
                for guidance in instructions {
                    push_section(&mut system, guidance);
                }
            }
            let projections = views.for_request(config);
            let mut projection = if let Some(budget) = &self.request_budget {
                let (selected, estimate) = budget.project_with_views(
                    &mut system,
                    &conversation,
                    config.tools.as_deref().unwrap_or_default(),
                    &mut request_costs,
                    &self.tool_output_pruning,
                    &projections,
                );
                self.first_request_estimate.get_or_insert(estimate);
                self.last_request_estimate = Some(estimate);
                selected
            } else if projections.is_empty() && self.tool_output_pruning.eligible.is_empty() {
                RequestProjection::default()
            } else {
                RequestProjection::from_views(
                    &conversation,
                    self.tool_output_pruning
                        .project_with_views(&conversation, &projections),
                    0,
                )
            };
            let request = ModelGenerateRequest {
                system,
                stable_system_len,
                messages: projection.take_from(&mut conversation),
                temperature: self
                    .state
                    .config
                    .settings
                    .as_ref()
                    .and_then(|settings| settings.temperature),
                max_tokens: self
                    .state
                    .config
                    .settings
                    .as_ref()
                    .and_then(|settings| settings.max_tokens),
            };
            if self.stop_requested() {
                self.emit_frame(RunFrame::StepFinished {
                    step_id,
                    message_id: None,
                });
                return self.finish_stopped(start);
            }
            let sink = StepSink::new(self.observer.clone(), step_id.clone());
            let cancel = self.control.as_ref().map(|control| control.cancel.clone());
            let streamed = {
                let model_context = self.execution_context.clone().map(|execution| {
                    crate::execution_limits::ModelCallContext::new(
                        execution,
                        Uuid::new_v4().to_string(),
                    )
                });
                let call = Box::pin(async {
                    if let Some(context) = &model_context {
                        if self.run_id.as_deref() != Some(context.execution.run_id.as_str()) {
                            return Err("Execution scope does not match the runtime run".into());
                        }
                        self.model_adapter
                            .stream_controlled(config, &request, &sink, context)
                            .await
                    } else {
                        self.model_adapter.stream(config, &request, &sink).await
                    }
                });
                let guarded_call = Box::pin(async {
                    match select(call, sink.repetition_cancelled()).await {
                        Either::Left((outcome, _)) => outcome,
                        Either::Right(((), _)) => Err(REPETITION_ERROR.to_string()),
                    }
                });
                match cancel {
                    Some(cancel) => match select(guarded_call, cancel.cancelled()).await {
                        Either::Left((streamed, _)) => Some(streamed),
                        Either::Right(((), _)) => None,
                    },
                    None => Some(guarded_call.await),
                }
            };
            // Even a partial stream or failed attempt must leave canonical evidence intact.
            projection.restore(&mut conversation, request.messages);
            self.apply_token_usage(&sink.take_retry_usage());
            // An adapter can observe cancellation before the outer select does.
            let Some(streamed) = streamed.filter(|_| !self.stop_requested()) else {
                if let Some(response) = sink.take_response() {
                    self.apply_token_usage(&response.usage);
                    self.emit_response_usage(&sink, &step_id, &response.usage);
                    self.record_stopped_model_response(&room_id, &step_id, &response);
                } else {
                    self.record_partial_usage(&sink);
                    let message_id = self.record_unfinished_step(
                        &room_id,
                        &step_id,
                        &sink.take_streamed_text(),
                        STOPPED_METADATA_KEY,
                    );
                    self.emit_frame(RunFrame::StepFinished {
                        step_id,
                        message_id,
                    });
                }
                return self.finish_stopped(start);
            };
            let stream_failure = if sink.repetition_detected() {
                Some(REPETITION_ERROR.to_string())
            } else {
                streamed.err()
            };
            let outcome = match sink.take_response() {
                Some(response) => Ok(response),
                None => Err(stream_failure
                    .clone()
                    .unwrap_or_else(|| MODEL_STREAM_WITHOUT_FINAL.to_string())),
            };

            match outcome {
                Ok(mut response) => {
                    self.apply_token_usage(&response.usage);
                    if let Err(error) = self
                        .save_turn_boundary(
                            crate::turn_recovery::TurnPhase::ModelResponded,
                            model_calls,
                            &conversation,
                            Some(&response),
                        )
                        .await
                    {
                        // This usage was already incurred, even if progress
                        // persistence failed. It remains telemetry, never authority.
                        self.emit_response_usage(&sink, &step_id, &response.usage);
                        if self.stop_requested() {
                            self.record_stopped_model_response(&room_id, &step_id, &response);
                            return self.finish_stopped(start);
                        }
                        self.record_unexecuted_model_response(
                            &room_id,
                            &step_id,
                            &response,
                            &error,
                            INCOMPLETE_METADATA_KEY,
                        );
                        let duration = now_millis().saturating_sub(start);
                        self.mark_failed(error.clone(), duration);
                        return TaskResult::error(error, duration);
                    }
                    // Runtime provenance comes from the actual stop reason and
                    // acceptance, rather than provider-supplied metadata.
                    if let Some(metadata) = response.content.metadata.as_mut() {
                        metadata.remove(BUDGET_WRAPUP_METADATA_KEY);
                        metadata.remove("noProgressWrapup");
                        metadata.remove(OPENING_METADATA_KEY);
                        metadata.remove(MODEL_OUTPUT_TRUNCATED_METADATA_KEY);
                    }
                    if response.stop_reason == ModelStopReason::MaxTokens {
                        response
                            .content
                            .metadata
                            .get_or_insert_with(BTreeMap::new)
                            .insert(
                                MODEL_OUTPUT_TRUNCATED_METADATA_KEY.into(),
                                DataValue::Bool(true),
                            );
                    }
                    self.emit_response_usage(&sink, &step_id, &response.usage);

                    if let Some(error) = stream_failure.or_else(|| {
                        self.execution_context
                            .as_ref()
                            .and_then(|context| context.failure())
                    }) {
                        self.record_unexecuted_model_response(
                            &room_id,
                            &step_id,
                            &response,
                            &error,
                            INCOMPLETE_METADATA_KEY,
                        );
                        if self.stop_requested() {
                            return self.finish_stopped(start);
                        }
                        let duration = now_millis().saturating_sub(start);
                        self.mark_failed(error.clone(), duration);
                        return TaskResult::error(error, duration);
                    }

                    if is_runaway(&response.content.text) {
                        return self.fail_step(
                            &room_id,
                            &step_id,
                            REPETITION_INTERRUPTED,
                            INCOMPLETE_METADATA_KEY,
                            REPETITION_ERROR,
                            start,
                        );
                    }

                    if wrapup {
                        let rejection = if response.stop_reason == ModelStopReason::ToolCall
                            || response
                                .tool_calls
                                .as_ref()
                                .is_some_and(|calls| !calls.is_empty())
                            || repeats_tool_markup(
                                &response.content.text,
                                &conversation[history_len..],
                            ) {
                            Some(if host_wrapup.is_some() {
                                "tool call during host-requested final reply"
                            } else if budget_wrapup {
                                "tool iteration limit exceeded"
                            } else {
                                "exact failure limit exceeded"
                            })
                        } else if response.stop_reason == ModelStopReason::MaxTokens {
                            Some(if budget_wrapup {
                                "budget wrap-up was truncated"
                            } else {
                                "failure wrap-up was truncated"
                            })
                        } else if response.content.text.trim().is_empty() {
                            Some(if budget_wrapup {
                                "budget wrap-up returned empty text"
                            } else {
                                "failure wrap-up returned empty text"
                            })
                        } else {
                            None
                        };
                        if let Some(error) = rejection {
                            return self.fail_step(
                                &room_id,
                                &step_id,
                                &response.content.text,
                                INCOMPLETE_METADATA_KEY,
                                error,
                                start,
                            );
                        }
                    }

                    match response.stop_reason {
                        ModelStopReason::End | ModelStopReason::MaxTokens => {
                            if response.stop_reason == ModelStopReason::MaxTokens
                                && response.content.text.trim().is_empty()
                                && response
                                    .content
                                    .attachments
                                    .as_ref()
                                    .is_none_or(Vec::is_empty)
                            {
                                self.record_token_event();
                                return self.fail_step(
                                    &room_id,
                                    &step_id,
                                    "",
                                    INCOMPLETE_METADATA_KEY,
                                    "The model reached its output token limit before producing a reply. Increase the output limit or choose another model.",
                                    start,
                                );
                            }
                            exact_failures.reset();
                            successful_rounds.reset();
                            let evaluation = self
                                .run_evaluators(&user_message, &response.content, !wrapup)
                                .await;
                            // Only a terminal validator may deliver an answer during timeout grace.
                            if self.stop_requested()
                                && !wrapup
                                && self
                                    .evaluators
                                    .iter()
                                    .any(|review| review.requires_tool_budget())
                            {
                                self.record_stopped_model_response(&room_id, &step_id, &response);
                                return self.finish_stopped(start);
                            }
                            let evaluation = match evaluation {
                                Ok(decision) => decision,
                                Err(error) => {
                                    return self.fail_step(
                                        &room_id,
                                        &step_id,
                                        &response.content.text,
                                        INCOMPLETE_METADATA_KEY,
                                        error,
                                        start,
                                    );
                                }
                            };

                            match evaluation {
                                EvaluatorDecision::Accept => {
                                    if opening {
                                        if let Err(error) = opening::accept(&mut response) {
                                            return self.fail_step(
                                                &room_id,
                                                &step_id,
                                                &response.content.text,
                                                INCOMPLETE_METADATA_KEY,
                                                error,
                                                start,
                                            );
                                        }
                                    }
                                    if budget_wrapup {
                                        response
                                            .content
                                            .metadata
                                            .get_or_insert_with(BTreeMap::new)
                                            .insert(
                                                BUDGET_WRAPUP_METADATA_KEY.into(),
                                                DataValue::Bool(true),
                                            );
                                    }
                                    if failure_wrapup {
                                        response
                                            .content
                                            .metadata
                                            .get_or_insert_with(BTreeMap::new)
                                            .insert(
                                                "noProgressWrapup".into(),
                                                DataValue::Bool(true),
                                            );
                                    }
                                    let duration_ms = now_millis().saturating_sub(start);
                                    let message_id = self.mark_completed_in_room(
                                        room_id.clone(),
                                        response.content.clone(),
                                        duration_ms,
                                        Some(&step_id),
                                    );
                                    self.emit_frame(RunFrame::StepFinished {
                                        step_id: step_id.clone(),
                                        message_id: Some(message_id),
                                    });
                                    self.record_token_event();
                                    return self.last_task.clone().unwrap_or_else(|| {
                                        TaskResult::success(response.content, duration_ms)
                                    });
                                }
                                EvaluatorDecision::Retry { feedback } => {
                                    if wrapup || evaluator_retries >= MAX_EVALUATOR_RETRIES {
                                        return self.fail_step(
                                            &room_id,
                                            &step_id,
                                            &response.content.text,
                                            REVISED_METADATA_KEY,
                                            "evaluator retry limit exceeded",
                                            start,
                                        );
                                    }

                                    evaluator_retries += 1;
                                    // The earlier draft stays, marked revised:
                                    // nothing streamed is retracted (spec §4.5).
                                    let revised = self.tag_for_run(
                                        response.content.clone(),
                                        Some(&step_id),
                                        vec![(REVISED_METADATA_KEY, DataValue::Bool(true))],
                                    );
                                    let assistant_message = self.record_message_in_room(
                                        room_id.clone(),
                                        MessageRole::Assistant,
                                        revised,
                                    );
                                    self.emit_frame(RunFrame::StepFinished {
                                        step_id: step_id.clone(),
                                        message_id: Some(assistant_message.id.clone()),
                                    });
                                    conversation.push(assistant_message);
                                    let feedback = self.tag_for_run(
                                        Content {
                                            text: format!(
                                                "Evaluator requested a revision: {feedback}\nRevise your previous answer and try again."
                                            ),
                                            ..Content::default()
                                        },
                                        None,
                                        Vec::new(),
                                    );
                                    conversation.push(self.record_message_in_room(
                                        room_id.clone(),
                                        MessageRole::System,
                                        feedback,
                                    ));
                                    self.record_token_event();
                                    continue;
                                }
                                EvaluatorDecision::Abort { reason } => {
                                    return self.fail_step(
                                        &room_id,
                                        &step_id,
                                        &response.content.text,
                                        REVISED_METADATA_KEY,
                                        reason,
                                        start,
                                    );
                                }
                            }
                        }
                        ModelStopReason::ToolCall => {
                            if iterations >= max_tool_iterations {
                                return self.fail_step(
                                    &room_id,
                                    &step_id,
                                    &response.content.text,
                                    INCOMPLETE_METADATA_KEY,
                                    "tool iteration limit exceeded",
                                    start,
                                );
                            }

                            let Some(tool_calls) =
                                response.tool_calls.take().filter(|calls| !calls.is_empty())
                            else {
                                return self.fail_step(
                                    &room_id,
                                    &step_id,
                                    &response.content.text,
                                    INCOMPLETE_METADATA_KEY,
                                    "model requested tools without tool calls",
                                    start,
                                );
                            };

                            if let Some(denied) = tool_calls
                                .iter()
                                .find(|tool_call| !self.state.config.allows_tool(&tool_call.name))
                            {
                                if !unconfigured_tool_refusal_used
                                    && tool_calls.len() == 1
                                    && recoverable_unconfigured_call(
                                        denied,
                                        &conversation,
                                        &self.messages,
                                    )
                                {
                                    unconfigured_tool_refusal_used = true;
                                    iterations += 1;
                                    exact_failures.reset();
                                    successful_rounds.reset();
                                    pending_hint = None;
                                    // Pair the refusal without dispatching or persisting a step.
                                    let assistant = self.tag_for_run(
                                        content_with_tool_calls(
                                            self,
                                            response.content,
                                            &tool_calls,
                                        ),
                                        Some(&step_id),
                                        Vec::new(),
                                    );
                                    let assistant = self.record_message_in_room(
                                        room_id.clone(),
                                        MessageRole::Assistant,
                                        assistant,
                                    );
                                    self.emit_frame(RunFrame::StepFinished {
                                        step_id: step_id.clone(),
                                        message_id: Some(assistant.id.clone()),
                                    });
                                    conversation.push(assistant);
                                    let refusal = self.tag_for_run(
                                        content_from_tool_result(
                                            denied,
                                            TaskResult::error(UNCONFIGURED_TOOL_REFUSAL, 0),
                                            false,
                                        ),
                                        Some(&step_id),
                                        Vec::new(),
                                    );
                                    conversation.push(self.record_message_in_room(
                                        room_id.clone(),
                                        MessageRole::Tool,
                                        refusal,
                                    ));
                                    self.record_token_event();
                                    continue;
                                }
                                let error = tool_not_configured_error(&denied.name);
                                return self.fail_step(
                                    &room_id,
                                    &step_id,
                                    &response.content.text,
                                    INCOMPLETE_METADATA_KEY,
                                    error,
                                    start,
                                );
                            }

                            iterations += 1;
                            let assistant_content = self.tag_for_run(
                                content_with_tool_calls(self, response.content, &tool_calls),
                                Some(&step_id),
                                Vec::new(),
                            );
                            let assistant_message = self.record_message_in_room(
                                room_id.clone(),
                                MessageRole::Assistant,
                                assistant_content,
                            );
                            self.emit_frame(RunFrame::StepFinished {
                                step_id: step_id.clone(),
                                message_id: Some(assistant_message.id.clone()),
                            });
                            conversation.push(assistant_message);

                            let prepared_steps = match self
                                .prepare_tool_steps(&user_message, iterations, &tool_calls)
                                .await
                            {
                                Ok(steps) => steps,
                                Err(error) => {
                                    // Pair rejected calls without recording them as executed.
                                    for tool_call in &tool_calls {
                                        let content = self.tag_for_run(
                                            content_from_tool_result(
                                                tool_call,
                                                TaskResult::error(error.clone(), 0),
                                                false,
                                            ),
                                            Some(&step_id),
                                            self.tool_markers(TaskStatus::Error, 0),
                                        );
                                        self.record_message_in_room(
                                            room_id.clone(),
                                            MessageRole::Tool,
                                            content,
                                        );
                                    }
                                    self.record_token_event();
                                    if self.stop_requested() {
                                        return self.finish_stopped(start);
                                    }
                                    let duration = now_millis().saturating_sub(start);
                                    self.mark_failed(error.clone(), duration);
                                    return TaskResult::error(error, duration);
                                }
                            };

                            for tool_call in &tool_calls {
                                self.record_event(
                                    EventType::ToolBefore,
                                    tool_before_event_data(&self.recorded_tool_call(tool_call)),
                                );
                            }

                            let budget_failure = OnceLock::new();
                            let tool_results = join_all(prepared_steps.into_iter().map(|step| {
                                self.execute_tool_step(
                                    step,
                                    &step_id,
                                    &user_message,
                                    &execute_tool,
                                    &budget_failure,
                                )
                            }))
                            .await;

                            let failure_hint = exact_failures.observe_round(&tool_results);
                            let success_hint = successful_rounds.observe_round(&tool_results);
                            pending_hint = failure_hint.or(success_hint);

                            self.record_save_failures(&tool_results);
                            let mut finished_frames = Vec::new();
                            for step in tool_results {
                                if self.observer.is_some() {
                                    finished_frames.push(step.finished_frame(&step_id));
                                }
                                if step.recovered {
                                    self.record_event(
                                        EventType::AgentMessage,
                                        DataValue::String(format!(
                                            "reused persisted tool step: name={}, idempotency_key={}",
                                            step.tool_call.name, step.idempotency_key
                                        )),
                                    );
                                }
                                let status = step.result.status;
                                self.record_event(
                                    EventType::ToolAfter,
                                    tool_after_event_data(
                                        &step.tool_call.name,
                                        status.as_str(),
                                        step.duration_ms,
                                        &step.result,
                                        step.recovered,
                                    ),
                                );
                                let build_content = |result| {
                                    self.tag_for_run(
                                        content_from_tool_result(
                                            step.tool_call,
                                            result,
                                            step.recovered,
                                        ),
                                        Some(&step_id),
                                        self.tool_markers(status, step.duration_ms),
                                    )
                                };
                                let view = self.observation_view.and_then(|render| {
                                    let data = plain_observation(&step.result)?;
                                    let view = render(&step.tool_call.name, &data.text)?;
                                    let replace = |text| {
                                        build_content(TaskResult::success(
                                            Content {
                                                text,
                                                ..Default::default()
                                            },
                                            step.result.duration_ms,
                                        ))
                                    };
                                    let earlier = (!view.earlier.is_empty()
                                        && view.earlier.len() < data.text.len())
                                    .then(|| replace(view.earlier));
                                    let hint = view.current_hint.map(|(tool, hint)| {
                                        (tool, replace(format!("{}\n{hint}", data.text)))
                                    });
                                    Some((earlier, hint))
                                });
                                let tool_content = build_content(step.result);
                                let tool_message = self.record_message_in_room(
                                    room_id.clone(),
                                    MessageRole::Tool,
                                    tool_content,
                                );
                                if let Some((earlier, hint)) = view {
                                    views.observe(conversation.len(), &tool_message, earlier, hint);
                                }
                                conversation.push(tool_message);
                            }

                            if let Err(error) = self
                                .save_turn_boundary(
                                    crate::turn_recovery::TurnPhase::ToolsSettled,
                                    model_calls,
                                    &conversation,
                                    None,
                                )
                                .await
                            {
                                if self.stop_requested() {
                                    return self.finish_stopped(start);
                                }
                                let duration = now_millis().saturating_sub(start);
                                self.mark_failed(error.clone(), duration);
                                return TaskResult::error(error, duration);
                            }
                            for frame in finished_frames {
                                self.emit_frame(frame);
                            }

                            self.record_token_event();
                            if self.stop_requested() {
                                return self.finish_stopped(start);
                            }
                            if let Some(error) = budget_failure.into_inner() {
                                let duration = now_millis().saturating_sub(start);
                                self.mark_failed(error.clone(), duration);
                                return TaskResult::error(error, duration);
                            }
                        }
                    }
                }
                Err(error) => {
                    // A failed stream still incurs the usage already reported.
                    self.record_partial_usage(&sink);
                    return self.fail_step(
                        &room_id,
                        &step_id,
                        &sink.take_streamed_text(),
                        INCOMPLETE_METADATA_KEY,
                        error,
                        start,
                    );
                }
            }
        }
    }

    /// `<runId>:<n>` for this run's `-th model call; `run:<n>` when the
    /// host set no run id.
    fn step_id_for(&self, step: u64) -> String {
        run_step_id(self.run_id.as_deref().unwrap_or("run"), step)
    }

    fn emit_response_usage(&self, sink: &StepSink, step: &str, usage: &TokenUsage) {
        if let Some(served) = sink.take_served() {
            self.emit_frame(RunFrame::ModelServed {
                step_id: step.into(),
                provider: served.provider,
                model: served.model,
                reason: served.reason,
            });
        }
        sink.report_usage(usage);
    }

    /// A stop during response persistence cannot leave an observed tool request
    /// without its cancelled protocol results. This records data only.
    fn record_stopped_model_response(
        &mut self,
        room: &str,
        step: &str,
        response: &crate::ModelGenerateResponse,
    ) {
        let reason = self
            .winning_cancel()
            .map_or(CANCELLED_TOOL_RESULT, |cancel| cancel.tool_result());
        self.record_unexecuted_model_response(room, step, response, reason, STOPPED_METADATA_KEY);
    }

    fn record_unexecuted_model_response(
        &mut self,
        room: &str,
        step: &str,
        response: &crate::ModelGenerateResponse,
        reason: &str,
        marker: &'static str,
    ) {
        let calls = response.tool_calls.as_deref().unwrap_or_default();
        if calls.is_empty() {
            let message_id =
                self.record_unfinished_step(room, step, &response.content.text, marker);
            self.emit_frame(RunFrame::StepFinished {
                step_id: step.into(),
                message_id,
            });
        } else {
            let assistant = self.tag_for_run(
                content_with_tool_calls(self, response.content.clone(), calls),
                Some(step),
                Vec::new(),
            );
            let message =
                self.record_message_in_room(room.into(), MessageRole::Assistant, assistant);
            self.emit_frame(RunFrame::StepFinished {
                step_id: step.into(),
                message_id: Some(message.id),
            });
            for call in calls {
                let cancelled = self.tag_for_run(
                    content_from_tool_result(call, TaskResult::error(reason, 0), false),
                    Some(step),
                    self.tool_markers(TaskStatus::Error, 0),
                );
                self.record_message_in_room(room.into(), MessageRole::Tool, cancelled);
            }
        }
        self.record_token_event();
    }

    fn emit_frame(&self, frame: RunFrame) {
        if let Some(observer) = &self.observer {
            observer.on_frame(frame);
        }
    }

    /// `content` with `markers` added to its metadata and, when the host set
    /// a run id, the run id (and the step id of a model call or tool result).
    fn tag_for_run(
        &self,
        mut content: Content,
        step_id: Option<&str>,
        markers: Vec<(&str, DataValue)>,
    ) -> Content {
        let run_id = self.run_id.as_deref();
        if run_id.is_none() && markers.is_empty() {
            return content;
        }
        let metadata = content.metadata.get_or_insert_with(BTreeMap::new);
        for (key, value) in markers {
            metadata.insert(key.to_string(), value);
        }
        if let Some(run_id) = run_id {
            metadata.insert(
                RUN_ID_METADATA_KEY.to_string(),
                DataValue::String(run_id.to_string()),
            );
            if let Some(step_id) = step_id {
                metadata.insert(
                    STEP_ID_METADATA_KEY.to_string(),
                    DataValue::String(step_id.to_string()),
                );
            }
        }
        content
    }

    /// A tool result's status and duration, recorded for host runs only.
    fn tool_markers(&self, status: TaskStatus, duration_ms: u64) -> Vec<(&'static str, DataValue)> {
        if self.run_id.is_none() {
            return Vec::new();
        }
        vec![
            (
                TOOL_STATUS_METADATA_KEY,
                DataValue::String(status.as_str().to_string()),
            ),
            (
                TOOL_DURATION_METADATA_KEY,
                DataValue::Number(duration_ms as f64),
            ),
        ]
    }

    /// Records the text of a model call that cannot finish as an assistant
    /// message marked `marker`; `None` when it has no text. Only the text is
    /// kept, never a tool call, so the transcript never holds a call without
    /// its result.
    fn record_unfinished_step(
        &mut self,
        room_id: &str,
        step_id: &str,
        text: &str,
        marker: &'static str,
    ) -> Option<String> {
        if text.is_empty() {
            return None;
        }
        let content = self.tag_for_run(
            Content {
                text: text.to_string(),
                ..Content::default()
            },
            Some(step_id),
            vec![(marker, DataValue::Bool(true))],
        );
        Some(
            self.record_message_in_room(room_id.to_string(), MessageRole::Assistant, content)
                .id,
        )
    }

    /// Ends the run on a model call that cannot continue: its text stays
    /// (marked `marker`), the step finishes, and the run fails with `error`.
    fn fail_step(
        &mut self,
        room_id: &str,
        step_id: &str,
        text: &str,
        marker: &'static str,
        error: impl Into<String>,
        start: u64,
    ) -> TaskResult<Content> {
        let message_id = self.record_unfinished_step(room_id, step_id, text, marker);
        self.emit_frame(RunFrame::StepFinished {
            step_id: step_id.to_string(),
            message_id,
        });
        let error = error.into();
        let duration_ms = now_millis().saturating_sub(start);
        self.mark_failed(error.clone(), duration_ms);
        self.last_task
            .clone()
            .unwrap_or_else(|| TaskResult::error(error, duration_ms))
    }

    fn stop_requested(&self) -> bool {
        self.winning_cancel().is_some()
    }

    fn winning_cancel(&self) -> Option<&CancelSignal> {
        self.control
            .as_ref()
            .map(|control| &control.cancel)
            .filter(|cancel| cancel.is_cancelled())
            .or_else(|| {
                self.execution_context
                    .as_ref()
                    .map(|context| &context.cancel)
                    .filter(|cancel| cancel.is_cancelled())
            })
    }

    /// Ends a stopped run (spec §4.6): the result is the `stopped` error and
    /// the agent goes back to `Idle`; a stop is never a failure.
    fn finish_stopped(&mut self, start: u64) -> TaskResult<Content> {
        let duration_ms = now_millis().saturating_sub(start);
        self.mark_cancelled(duration_ms)
    }

    /// Records the winning cooperative cancellation when a host's grace expires.
    /// Completed effects and previously recorded text/usage remain unchanged.
    pub fn mark_cancelled(&mut self, duration_ms: u64) -> TaskResult<Content> {
        let error = self
            .winning_cancel()
            .map_or(RUN_STOPPED_ERROR, |cancel| cancel.run_error());
        let result = TaskResult::error(error, duration_ms);
        if error != RUN_STOPPED_ERROR {
            self.mark_failed(error, duration_ms);
            return result;
        }
        self.state.status = AgentStatus::Idle;
        self.last_task = Some(result.clone());
        self.record_event(EventType::TaskFailed, DataValue::String(error.to_string()));
        result
    }

    /// Records every steered message (spec §4.7) as a user message marked
    /// `steer: true` and appends it to the conversation.
    fn drain_steering(&mut self, room_id: &str, conversation: &mut Vec<Message>) {
        let Some(control) = self.control.clone() else {
            return;
        };
        for item in control.steering.drain() {
            let content = self.tag_for_run(
                item,
                None,
                vec![(STEER_METADATA_KEY, DataValue::Bool(true))],
            );
            let text = content.text.clone();
            let message =
                self.record_message_in_room(room_id.to_string(), MessageRole::User, content);
            self.emit_frame(RunFrame::Steered {
                message_id: message.id.clone(),
                text,
                content: message.content.clone(),
            });
            conversation.push(message);
        }
    }

    pub fn mark_running(&mut self) {
        self.state.status = AgentStatus::Running;
        self.record_event(EventType::AgentStarted, DataValue::Null);
        self.record_event(EventType::TaskStarted, DataValue::Null);
    }

    pub fn mark_completed(&mut self, content: Content, duration_ms: u64) {
        self.mark_completed_in_room(next_id("room", &NEXT_ROOM_ID), content, duration_ms, None);
    }

    /// Records the final reply (tagged for the host run) and the task result
    /// (untagged); returns the reply's message id.
    fn mark_completed_in_room(
        &mut self,
        room_id: String,
        content: Content,
        duration_ms: u64,
        step_id: Option<&str>,
    ) -> String {
        self.state.status = AgentStatus::Completed;
        let recorded = self.tag_for_run(content.clone(), step_id, Vec::new());
        let message_id = self
            .record_message_in_room(room_id, MessageRole::Assistant, recorded)
            .id;
        self.last_task = Some(TaskResult::success(content.clone(), duration_ms));
        self.record_event(EventType::AgentCompleted, DataValue::String(content.text));
        self.record_event(EventType::TaskCompleted, DataValue::Null);
        message_id
    }

    pub fn mark_failed(&mut self, error: impl Into<String>, duration_ms: u64) {
        let error = error.into();
        self.state.status = AgentStatus::Failed;
        self.last_task = Some(TaskResult::error(error.clone(), duration_ms));
        self.record_event(EventType::AgentFailed, DataValue::String(error.clone()));
        self.record_event(EventType::TaskFailed, DataValue::String(error));
    }

    pub fn stop(&mut self) {
        self.state.status = AgentStatus::Terminated;
        self.record_event(EventType::AgentTerminated, DataValue::Null);
    }

    fn record_event(&mut self, event_type: EventType, data: DataValue) {
        let event = EngineEvent {
            id: next_id("event", &NEXT_EVENT_ID),
            event_type,
            agent_id: Some(self.state.id.clone()),
            timestamp_ms: now_millis(),
            data,
        };
        self.events.push(event);
        self.event_total += 1;
        if self.events.len() > MAX_RETAINED_EVENTS + EVENT_TRIM_SLACK {
            let excess = self.events.len() - MAX_RETAINED_EVENTS;
            self.events.drain(..excess);
        }
        if let (Some(listener), Some(event)) = (&self.event_listener, self.events.last()) {
            listener(event.clone());
        }
    }

    #[cfg(test)]
    fn build_system_prompt(&self, context_parts: &[String]) -> String {
        let context = context_parts.iter().map(String::as_str).collect::<Vec<_>>();
        self.request_instructions(&self.state.config, &context, None)
    }

    fn request_instructions(
        &self,
        config: &AgentConfig,
        context_parts: &[&str],
        identity: Option<&str>,
    ) -> String {
        let mut parts: Vec<Cow<'_, str>> = Vec::new();

        let identity = identity.filter(|text| !text.trim().is_empty()).or_else(|| {
            self.agent_files
                .identity
                .as_ref()
                .map(|file| file.text.as_str())
        });
        let after_knowledge = if let Some(voice) = identity {
            parts.push(Cow::Borrowed(voice));
            Vec::new()
        } else {
            let (before, after) = config.legacy_personality_parts();
            parts.extend(before.into_iter().map(Cow::Owned));
            after
        };
        if let Some(knowledge) = config
            .knowledge
            .as_ref()
            .filter(|values| !values.is_empty())
        {
            let mut text = String::from("## What You Know");
            for entry in knowledge {
                text.push_str("\n- ");
                text.push_str(entry);
            }
            parts.push(Cow::Owned(text));
        }
        parts.extend(after_knowledge.into_iter().map(Cow::Owned));
        if !self.agent_files.project_context.is_empty() {
            parts.push(Cow::Borrowed(&self.agent_files.project_context));
        }
        if !self.host_guidance.is_empty() {
            parts.push(Cow::Borrowed(&self.host_guidance));
        }
        if config.tools.as_ref().is_some_and(|tools| !tools.is_empty()) {
            parts.push(Cow::Borrowed(TOOL_USE_GUIDANCE));
            for (names, guidance) in &self.tool_guidance {
                if names.iter().any(|name| config.allows_tool(name)) {
                    parts.push(Cow::Borrowed(guidance));
                }
            }
        }
        let mut system = parts.join("\n\n");
        if !context_parts.is_empty() {
            push_section(&mut system, "## Context");
            for part in context_parts {
                system.push('\n');
                system.push_str(part);
            }
        }
        system
    }

    /// Context that stays the same between messages, then the rest.
    async fn build_provider_context<'a>(
        &self,
        message: &Message,
        snapshots: &'a mut [Option<String>],
    ) -> Result<(Vec<&'a str>, Vec<&'a str>), String> {
        let mut stable = Vec::new();
        let mut current = Vec::with_capacity(self.providers.len());
        let mut providers = self.providers.iter().zip(snapshots).collect::<Vec<_>>();
        providers.sort_by_key(|(provider, _)| std::cmp::Reverse(provider.priority()));

        for (provider, snapshot) in providers {
            if provider.refresh_each_model_request() || snapshot.is_none() {
                let result = self.read_for_run(provider.get(self, message)).await?;
                if let Some(stop) = self.winning_cancel() {
                    return Err(stop.run_error().into());
                }
                let part = if result.text.trim().is_empty() {
                    String::new()
                } else {
                    format!("[{}]: {}", provider.name(), result.text)
                };
                *snapshot = Some(part);
            }
            if let Some(part) = snapshot.as_deref().filter(|part| !part.is_empty()) {
                if provider.stable_between_messages() {
                    stable.push(part);
                } else {
                    current.push(part);
                }
            }
        }
        Ok((stable, current))
    }

    async fn run_evaluators(
        &self,
        message: &Message,
        response: &Content,
        tools_available: bool,
    ) -> Result<EvaluatorDecision, String> {
        let mut evaluators = self.evaluators.iter().collect::<Vec<_>>();
        evaluators.sort_by_key(|evaluator| std::cmp::Reverse(evaluator.priority()));

        for evaluator in evaluators {
            if !tools_available && evaluator.requires_tool_budget() {
                continue;
            }
            if evaluator.validate(self, message).await? {
                let result = evaluator.evaluate(self, message, response).await?;
                match result.decision {
                    EvaluatorDecision::Accept => {}
                    EvaluatorDecision::Retry { feedback } => {
                        return Ok(EvaluatorDecision::Retry { feedback })
                    }
                    EvaluatorDecision::Abort { reason } => {
                        return Ok(EvaluatorDecision::Abort { reason })
                    }
                }
            }
        }
        Ok(EvaluatorDecision::Accept)
    }

    async fn prepare_tool_steps<'a>(
        &mut self,
        user_message: &Message,
        iteration: usize,
        tool_calls: &'a [ToolCall],
    ) -> Result<Vec<PreparedToolStep<'a>>, String> {
        if let Some(cancel) = self.winning_cancel() {
            return Err(cancel.tool_result().into());
        }
        let first = self.step_counter;
        self.step_counter = first
            .checked_add(tool_calls.len() as u64)
            .filter(|&next| next <= i32::MAX as u64 + 1)
            .ok_or("Tool batch not executed: step index out of range")?;
        let mut prepared_steps = Vec::with_capacity(tool_calls.len());
        let persistence_agent_id = self.persistence_agent_id();

        for (i, tool_call) in tool_calls.iter().enumerate() {
            let idempotency_key = tool_step_idempotency_key(
                persistence_agent_id,
                self.run_id.as_deref(),
                user_message,
                iteration,
                i,
                tool_call,
            );
            let recovered_result = if let Some(db) = &self.db {
                let stored = self.read_for_run(async {
                    db.get_step_by_idempotency_key(persistence_agent_id, &idempotency_key)
                    .await.map_err(|error| format!(
                        "Tool batch not executed: failed to load persisted step {idempotency_key}: {error}. Prior effects are unknown; reconcile before retrying."
                    ))
                }).await;
                if let Some(cancel) = self.winning_cancel() {
                    return Err(cancel.tool_result().into());
                }
                match stored? {
                    Some(step) if step.agent_id != persistence_agent_id
                        || step.idempotency_key != idempotency_key
                        || step.step_type != "tool" => {
                        return Err("Tool batch not executed: persisted step does not match the requested tool step. Reconcile before retrying.".into());
                    }
                    Some(step) => Some(
                        persisted_task_result(&step)
                            .map_err(|error| format!(
                                "Tool batch not executed: failed to recover persisted step {}: {error}. Reconcile before retrying.", step.id
                            ))?
                            .ok_or_else(|| format!(
                                "Tool batch not executed: persisted step {} is pending; prior effects are unknown. Reconcile before retrying.", step.id
                            ))?,
                    ),
                    None => None,
                }
            } else {
                None
            };

            prepared_steps.push(PreparedToolStep {
                tool_call,
                step_index: (first + i as u64) as i32,
                idempotency_key,
                recovered_result,
            });
        }

        // All lookups must succeed before the first pending write.
        if let Some(db) = &self.db {
            for prepared_step in prepared_steps
                .iter()
                .filter(|step| step.recovered_result.is_none())
            {
                let step = Step {
                    id: Uuid::new_v4().to_string(),
                    agent_id: persistence_agent_id.to_owned(),
                    step_index: prepared_step.step_index,
                    idempotency_key: prepared_step.idempotency_key.clone(),
                    step_type: "tool".to_string(),
                    status: StepStatus::Pending,
                    input: Some(tool_step_input_json(
                        &self.recorded_tool_call(prepared_step.tool_call),
                    )),
                    output: None,
                };
                db.write_step(&step).await.map_err(|error| format!(
                    "Tool batch not executed: failed to persist pending step {}: {error}. Persistence outcome is unknown; reconcile before retrying.", step.id
                ))?;
            }
        }
        Ok(prepared_steps)
    }

    /// Records the usage a call reported before it was stopped or failed.
    fn record_partial_usage(&mut self, sink: &StepSink) {
        if let Some(usage) = sink.partial_usage() {
            self.apply_token_usage(&usage);
            sink.report_usage(&usage);
        }
    }

    fn apply_token_usage(&mut self, usage: &TokenUsage) {
        self.state.token_usage.saturating_add(usage);
    }

    fn record_token_event(&mut self) {
        let mut usage = BTreeMap::new();
        usage.insert(
            "promptTokens".to_string(),
            DataValue::Number(self.state.token_usage.prompt_tokens as f64),
        );
        usage.insert(
            "completionTokens".to_string(),
            DataValue::Number(self.state.token_usage.completion_tokens as f64),
        );
        usage.insert(
            "totalTokens".to_string(),
            DataValue::Number(self.state.token_usage.total_tokens as f64),
        );
        self.record_event(EventType::AgentTokens, DataValue::Object(usage));
    }
}

fn push_section(system: &mut String, text: &str) {
    if !system.is_empty() {
        system.push_str("\n\n");
    }
    system.push_str(text);
}

fn content_with_tool_calls(
    runtime: &AgentRuntime,
    mut content: Content,
    tool_calls: &[ToolCall],
) -> Content {
    let mut metadata = content.metadata.take().unwrap_or_default();
    metadata.insert(
        "toolCalls".into(),
        DataValue::Array(
            tool_calls
                .iter()
                .map(|tool_call| {
                    let tool_call = runtime.recorded_tool_call(tool_call);
                    let mut value = BTreeMap::new();
                    value.insert("id".into(), DataValue::String(tool_call.id.clone()));
                    value.insert("name".into(), DataValue::String(tool_call.name.clone()));
                    value.insert("args".into(), DataValue::Object(tool_call.args.clone()));
                    DataValue::Object(value)
                })
                .collect(),
        ),
    );
    content.metadata = Some(metadata);
    content
}

// Some providers repeat an earlier operation as bare markup once schemas vanish.
// Reject only a standalone repeat in the final reply. Never dispatch text.
fn repeats_tool_markup(reply: &str, turn: &[Message]) -> bool {
    let text = reply.trim();
    let Some(body) = text
        .strip_prefix("<tool_call>")
        .and_then(|s| s.strip_suffix("</tool_call>"))
    else {
        return false;
    };
    let Some((name, _)) = body
        .trim()
        .strip_prefix("<function=")
        .and_then(|s| s.strip_suffix("</function>"))
        .and_then(|s| s.split_once('>'))
    else {
        return false;
    };
    if body.contains("</tool_call>")
        || turn.iter().any(|m| {
            matches!(m.role, MessageRole::User | MessageRole::Tool) && m.content.text.contains(text)
        })
    {
        return false;
    }
    turn.iter()
        .filter(|m| m.role == MessageRole::Assistant)
        .filter_map(|m| m.content.metadata.as_ref()?.get("toolCalls"))
        .any(|value| {
            let DataValue::Array(calls) = value else {
                return false;
            };
            calls.iter().any(|call| {
                matches!(call, DataValue::Object(call) if matches!(call.get("name"), Some(DataValue::String(n)) if n == name))
            })
        })
}

fn recoverable_unconfigured_call(
    call: &ToolCall,
    conversation: &[Message],
    retained: &[Message],
) -> bool {
    let bounded_id = |value: &str| {
        value.len() <= crate::capability::MAX_CAPABILITY_ID_BYTES && !value.trim().is_empty()
    };
    if !bounded_id(&call.id) || !bounded_id(&call.name) || bounded_arguments(&call.args).is_none() {
        return false;
    }
    // Retained history also protects direct run_with_tools invocations that
    // omit prior model history while keeping cached/native call records.
    for message in conversation.iter().chain(retained) {
        let metadata = message.content.metadata.as_ref();
        if message.role == MessageRole::Tool {
            let Some(DataValue::String(id)) =
                metadata.and_then(|metadata| metadata.get("toolCallId"))
            else {
                return false;
            };
            if !bounded_id(id) || id == &call.id {
                return false;
            }
        } else if message.role == MessageRole::Assistant {
            if let Some(calls) = metadata.and_then(|metadata| metadata.get("toolCalls")) {
                let DataValue::Array(calls) = calls else {
                    return false;
                };
                if calls.is_empty() {
                    return false;
                }
                for previous in calls {
                    let DataValue::Object(previous) = previous else {
                        return false;
                    };
                    let Some(DataValue::String(id)) = previous.get("id") else {
                        return false;
                    };
                    if !bounded_id(id) || id == &call.id {
                        return false;
                    }
                }
            }
        }
    }
    true
}

#[derive(Default)]
struct ObservationHistory {
    earlier: Vec<(usize, Message)>,
    latest: Option<(usize, Message)>,
    hint: Option<(&'static str, usize, Message)>,
}

impl ObservationHistory {
    fn observe(
        &mut self,
        index: usize,
        original: &Message,
        shorter: Option<Content>,
        hint: Option<(&'static str, Content)>,
    ) {
        if let Some(previous) = self.latest.take() {
            self.earlier.push(previous);
        }
        let view = |content| Message {
            content,
            id: original.id.clone(),
            agent_id: original.agent_id.clone(),
            room_id: original.room_id.clone(),
            created_at_ms: original.created_at_ms,
            role: original.role,
        };
        self.latest = shorter.map(|content| (index, view(content)));
        self.hint = hint.map(|(tool, content)| (tool, index, view(content)));
    }

    fn for_request(&self, config: &AgentConfig) -> Vec<(usize, &Message)> {
        let mut result = self
            .earlier
            .iter()
            .map(|(i, m)| (*i, m))
            .collect::<Vec<_>>();
        if let Some((tool, index, message)) = &self.hint {
            if config.allows_tool(tool) {
                result.push((*index, message));
            }
        }
        result
    }
}

fn plain_observation(result: &TaskResult<Content>) -> Option<&Content> {
    let data = result.data.as_ref()?;
    if result.status != TaskStatus::Success
        || result.error.is_some()
        || data.attachments.is_some()
        || data.metadata.is_some()
    {
        return None;
    }
    Some(data)
}

fn content_from_tool_result(
    tool_call: &ToolCall,
    result: TaskResult<Content>,
    recovered: bool,
) -> Content {
    let mut metadata = BTreeMap::new();
    metadata.insert("toolCallId".into(), DataValue::String(tool_call.id.clone()));
    if recovered {
        metadata.insert("recoveredFromPersistence".into(), DataValue::Bool(true));
    }
    let task_result = task_result_data_value(&result);
    let mut content = match (result.status, result.data) {
        (TaskStatus::Success, Some(content)) => content,
        _ => Content {
            text: data_value_json(&task_result),
            ..Default::default()
        },
    };
    metadata.insert("taskResult".into(), task_result);
    content
        .metadata
        .get_or_insert_with(BTreeMap::new)
        .extend(metadata);
    content
}

fn tool_before_event_data(tool_call: &ToolCall) -> DataValue {
    let mut value = BTreeMap::new();
    value.insert("name".into(), DataValue::String(tool_call.name.clone()));
    value.insert("args".into(), DataValue::Object(tool_call.args.clone()));
    value.insert("status".into(), DataValue::String("running".to_string()));
    value.insert("durationMs".into(), DataValue::Number(0.0));
    DataValue::Object(value)
}

fn tool_after_event_data(
    name: &str,
    status: &str,
    duration_ms: u64,
    result: &TaskResult<Content>,
    recovered: bool,
) -> DataValue {
    let mut value = BTreeMap::new();
    value.insert("name".into(), DataValue::String(name.to_string()));
    value.insert("status".into(), DataValue::String(status.to_string()));
    value.insert("durationMs".into(), DataValue::Number(duration_ms as f64));
    value.insert("recovered".into(), DataValue::Bool(recovered));
    value.insert("result".into(), tool_result_text_data_value(result));
    DataValue::Object(value)
}

fn tool_step_idempotency_key(
    agent_id: &str,
    run_id: Option<&str>,
    message: &Message,
    iteration: usize,
    tool_position: usize,
    tool_call: &ToolCall,
) -> String {
    // A durable retry key keeps its original scope even after a restart.
    let scope = match (message_retry_key(message), run_id) {
        (Some(key), _) => format!("{agent_id}\n{key}"),
        (None, Some(run)) => format!("{agent_id}\n{run}\n{}\n{}", message.id, message.room_id),
        (None, None) => format!("{agent_id}\n{}\n{}", message.id, message.room_id),
    };
    let seed = format!(
        "{scope}\n{iteration}\n{tool_position}\n{}\n{}",
        tool_call.name,
        data_map_to_json(&tool_call.args)
    );
    Uuid::new_v5(&Uuid::NAMESPACE_OID, seed.as_bytes()).to_string()
}

/// The durable retry key a host put on a run's input, if any (`retryKey`,
/// `retry_key`, `idempotencyKey`, or `idempotency_key` metadata).
pub fn content_retry_key(content: &Content) -> Option<&str> {
    let metadata = content.metadata.as_ref()?;
    ["retryKey", "retry_key", "idempotencyKey", "idempotency_key"]
        .iter()
        .find_map(|key| match metadata.get(*key) {
            Some(DataValue::String(value)) if !value.is_empty() => Some(value.as_str()),
            _ => None,
        })
}

fn message_retry_key(message: &Message) -> Option<&str> {
    content_retry_key(&message.content)
}

fn next_id(prefix: &str, counter: &AtomicU64) -> String {
    let next = counter.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}-{}-{next}", now_millis())
}

#[cfg(test)]
#[path = "runtime/tests.rs"]
mod tests;

#[cfg(test)]
#[path = "runtime/run_tests.rs"]
mod run_tests;

#[cfg(test)]
#[path = "runtime/observer_tests.rs"]
mod observer_tests;

#[cfg(test)]
#[path = "runtime/control_tests.rs"]
mod control_tests;

#[cfg(test)]
#[path = "runtime/agent_files_tests.rs"]
mod agent_files_tests;

#[cfg(test)]
#[path = "runtime/request_layout_tests.rs"]
mod request_layout_tests;
