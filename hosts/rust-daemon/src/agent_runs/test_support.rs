//! Fixtures for the M3 coordinator and route tests: a model that streams
//! scripted steps and can hold each call open.

use std::collections::{BTreeMap, VecDeque};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use anima_core::{
    AgentConfig, AgentSettings, CancelSignal, Content, DataValue, Message, MessageRole,
    ModelAdapter, ModelGenerateRequest, ModelGenerateResponse, ModelStopReason, ModelStreamFrame,
    ModelStreamSink, TokenUsage, ToolCall,
};
use async_trait::async_trait;
use tokio::sync::{RwLock, Semaphore};

use super::{
    AcceptRun, AcceptedRun, AgentRunCoordinator, AgentRunRequest, RunRoom, SessionRunMode,
};
use crate::approvals::{
    ApprovalDecisionKind, ApprovalGate, ApprovalPolicy, ApprovalRequest, ApprovalTimeouts,
    PolicyAction, RiskClass,
};
use crate::live::{LiveDelivery, LiveEvent, LiveSubscription};
use crate::runs::{RunLink, RunRecord, RunSource, RunStart, RunStatus};
use crate::sessions::{SessionKind, SessionOrigin, SessionRecord, TitleSource};
use crate::state::{DaemonState, OwnerDecision};
use crate::tools::ToolExecutionContext;

/// Shared state for tests outside the coordinator module without broadening production fields.
pub(crate) fn coordinator_state(
    coordinator: &AgentRunCoordinator,
) -> crate::app::SharedDaemonState {
    Arc::clone(&coordinator.state)
}

/// A discovery fixture needs the same setting in the captured and live configuration.
pub(crate) async fn discovery_config(
    state: &crate::app::SharedDaemonState,
    agent: &anima_core::AgentState,
) -> anima_core::AgentConfig {
    let mut guard = state.write().await;
    let mut original = guard.agents[&agent.id].config().clone();
    original
        .settings
        .get_or_insert_with(Default::default)
        .additional
        .insert("toolDiscovery".into(), anima_core::DataValue::Bool(true));
    guard.restore_agent_config(&agent.id, original.clone());
    original
}

/// One scripted model call.
#[derive(Clone, Debug)]
pub(crate) enum Step {
    /// Streams these chunks, then finishes with their concatenation.
    Text(Vec<&'static str>),
    /// A streamed final reply with explicit control over the usage attestation.
    Report { usage: TokenUsage, complete: bool },
    /// Asks for these tool calls.
    Tools(Vec<ToolCall>),
    /// Fails the call with this error.
    Fail(&'static str),
    /// An overloaded stream failed before text, after reporting counters.
    FailAfterUsage { usage: TokenUsage, complete: bool },
    /// Streams these chunks, then never finishes: the call ends only when
    /// the run drops it (a stop).
    Hold(Vec<&'static str>),
    /// Reports this usage, as a provider does before its last chunk, then
    /// holds like `Hold`.
    HoldAfterUsage(TokenUsage, Vec<&'static str>),
    /// Panics, as a crashing adapter would.
    Panic(&'static str),
}

/// Holds each model call open: a call adds an `entered` permit when it
/// starts, then waits for one `release` permit.
#[derive(Clone)]
pub(crate) struct Gate {
    pub(crate) entered: Arc<Semaphore>,
    pub(crate) release: Arc<Semaphore>,
}

impl Gate {
    pub(crate) fn new() -> Self {
        Self {
            entered: Arc::new(Semaphore::new(0)),
            release: Arc::new(Semaphore::new(0)),
        }
    }

    /// Waits until a model call is being held.
    pub(crate) async fn entered(&self) {
        tokio::time::timeout(Duration::from_secs(5), self.entered.acquire())
            .await
            .expect("a model call starts within five seconds")
            .expect("the gate stays open")
            .forget();
    }

    /// Lets one held model call continue.
    pub(crate) fn release(&self) {
        self.release.add_permits(1);
    }
}

/// A model adapter that answers each streamed call (every run's model call)
/// with the next scripted step (`Step::Text(vec!["done"])` once the script
/// runs out), and each `generate` call (the secondary calls: compaction and
/// titles) with the next secondary step (`Step::Fail` once those run out, so
/// no test gets a summary or a title it did not script).
pub(crate) struct ScriptedModel {
    steps: StdMutex<VecDeque<Step>>,
    secondary: StdMutex<VecDeque<Step>>,
    pub(crate) next_secondary_gate: StdMutex<Option<Gate>>,
    gate: Option<Gate>,
    requests: StdMutex<Vec<ModelGenerateRequest>>,
    configs: StdMutex<Vec<AgentConfig>>,
    secondary_requests: StdMutex<Vec<ModelGenerateRequest>>,
    secondary_configs: StdMutex<Vec<AgentConfig>>,
}

impl ScriptedModel {
    pub(crate) fn new(steps: Vec<Step>) -> Arc<Self> {
        Self::build(steps, Vec::new(), None)
    }

    /// Holds each streamed call at `gate` before answering it.
    pub(crate) fn gated(steps: Vec<Step>, gate: Gate) -> Arc<Self> {
        Self::build(steps, Vec::new(), Some(gate))
    }

    /// Also scripts the `generate` calls (a summary or a title).
    pub(crate) fn with_secondary(steps: Vec<Step>, secondary: Vec<Step>) -> Arc<Self> {
        Self::build(steps, secondary, None)
    }

    fn build(steps: Vec<Step>, secondary: Vec<Step>, gate: Option<Gate>) -> Arc<Self> {
        Arc::new(Self {
            steps: StdMutex::new(steps.into()),
            secondary: StdMutex::new(secondary.into()),
            next_secondary_gate: StdMutex::new(None),
            gate,
            requests: StdMutex::new(Vec::new()),
            configs: StdMutex::new(Vec::new()),
            secondary_requests: StdMutex::new(Vec::new()),
            secondary_configs: StdMutex::new(Vec::new()),
        })
    }

    /// Every streamed request (the runs' model calls), oldest first.
    pub(crate) fn requests(&self) -> Vec<ModelGenerateRequest> {
        self.requests.lock().unwrap().clone()
    }
    pub(crate) fn configs(&self) -> Vec<AgentConfig> {
        self.configs.lock().unwrap().clone()
    }
    pub(crate) fn enqueue(&self, step: Step) {
        self.steps.lock().unwrap().push_back(step);
    }

    /// The config of every `generate` call, oldest first.
    pub(crate) fn secondary_configs(&self) -> Vec<AgentConfig> {
        self.secondary_configs.lock().unwrap().clone()
    }

    /// Every `generate` request (compaction and titles), oldest first.
    pub(crate) fn secondary_requests(&self) -> Vec<ModelGenerateRequest> {
        self.secondary_requests.lock().unwrap().clone()
    }

    async fn next(&self, request: &ModelGenerateRequest) -> Step {
        self.requests.lock().unwrap().push(request.clone());
        if let Some(gate) = &self.gate {
            gate.entered.add_permits(1);
            gate.release
                .acquire()
                .await
                .expect("the gate stays open")
                .forget();
        }
        self.steps
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(Step::Text(vec!["done"]))
    }

    fn next_secondary(&self, request: &ModelGenerateRequest) -> Step {
        self.secondary_requests
            .lock()
            .unwrap()
            .push(request.clone());
        self.secondary
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(Step::Fail("no secondary reply scripted"))
    }
}

fn response(text: String, tool_calls: Option<Vec<ToolCall>>) -> ModelGenerateResponse {
    let stop_reason = if tool_calls.is_some() {
        ModelStopReason::ToolCall
    } else {
        ModelStopReason::End
    };
    ModelGenerateResponse {
        content: Content {
            text,
            ..Content::default()
        },
        tool_calls,
        usage: TokenUsage {
            prompt_tokens: 10,
            completion_tokens: 2,
            total_tokens: 12,
            ..TokenUsage::default()
        },
        stop_reason,
    }
}

pub(crate) fn scripted_secondary(context: &anima_core::execution_limits::ModelCallContext) -> bool {
    ["compaction:", "title:", "side-question:"]
        .iter()
        .any(|prefix| context.logical_call_id.starts_with(prefix))
}

#[async_trait]
impl ModelAdapter for ScriptedModel {
    fn single_attempt_contract(&self) -> bool {
        true
    }
    fn generated_usage_is_complete(&self, _: &ModelGenerateResponse) -> bool {
        true
    }

    async fn stream_controlled(
        &self,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
        sink: &dyn ModelStreamSink,
        context: &anima_core::execution_limits::ModelCallContext,
    ) -> Result<(), String> {
        let (request, mut permit) = context.reserve_prepared(config, request).await?;
        permit.revalidate().await?;
        let observed = permit.stream_sink(sink);
        // These producers historically called generate; learning/evaluation used
        // stream and retain the main scripted queue. Both pass the same physical
        // admission/settlement boundary as a single transport send.
        let secondary = scripted_secondary(context);
        let result = if !secondary {
            context
                .bounded(self.stream(config, &request, &observed))
                .await
        } else {
            context
                .bounded(async {
                    let response = self.generate(config, &request).await?;
                    observed.complete_usage(response.usage.clone()).await?;
                    observed.emit(ModelStreamFrame::Final(response)).await
                })
                .await
        };
        drop(observed);
        let retired = result.is_ok() || context.check_live().is_ok();
        let _ = permit
            .finish_with_retirement(permit.observed_outcome(), retired)
            .await;
        result
    }
    fn provider(&self) -> &str {
        "scripted"
    }

    async fn generate(
        &self,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
    ) -> Result<ModelGenerateResponse, String> {
        self.secondary_configs.lock().unwrap().push(config.clone());
        let gate = self.next_secondary_gate.lock().unwrap().take();
        if let Some(gate) = gate {
            gate.entered.add_permits(1);
            gate.release.acquire().await.unwrap().forget();
        }
        match self.next_secondary(request) {
            Step::Text(chunks) => Ok(response(chunks.concat(), None)),
            Step::Report { .. } | Step::FailAfterUsage { .. } => {
                Err("Report requires the streaming fixture".into())
            }
            Step::Tools(calls) => Ok(response(String::new(), Some(calls))),
            Step::Fail(error) => Err(error.to_string()),
            Step::Hold(_) | Step::HoldAfterUsage(..) => std::future::pending().await,
            Step::Panic(message) => panic!("{message}"),
        }
    }

    async fn stream(
        &self,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
        sink: &dyn ModelStreamSink,
    ) -> Result<(), String> {
        self.configs.lock().unwrap().push(config.clone());
        match self.next(request).await {
            Step::FailAfterUsage { usage, complete } => {
                sink.emit(ModelStreamFrame::Usage(usage.clone())).await?;
                if complete {
                    sink.complete_usage(usage).await?;
                }
                Err("Anthropic stream error: overloaded_error".into())
            }
            Step::Report { usage, complete } => {
                let mut response = response("ok".into(), None);
                if complete {
                    sink.complete_usage(usage.clone()).await?;
                }
                response.usage = usage;
                sink.emit(ModelStreamFrame::Final(response)).await
            }
            Step::Text(chunks) => {
                for chunk in &chunks {
                    sink.emit(ModelStreamFrame::TextDelta((*chunk).to_string()))
                        .await?;
                }
                let response = response(chunks.concat(), None);
                sink.complete_usage(response.usage.clone()).await?;
                sink.emit(ModelStreamFrame::Final(response)).await
            }
            Step::Tools(calls) => {
                let response = response(String::new(), Some(calls));
                sink.complete_usage(response.usage.clone()).await?;
                sink.emit(ModelStreamFrame::Final(response)).await
            }
            Step::Fail(error) => Err(error.to_string()),
            Step::HoldAfterUsage(usage, chunks) => {
                sink.emit(ModelStreamFrame::Usage(usage)).await?;
                for chunk in &chunks {
                    sink.emit(ModelStreamFrame::TextDelta((*chunk).to_string()))
                        .await?;
                }
                std::future::pending().await
            }
            Step::Hold(chunks) => {
                for chunk in &chunks {
                    sink.emit(ModelStreamFrame::TextDelta((*chunk).to_string()))
                        .await?;
                }
                std::future::pending().await
            }
            Step::Panic(message) => panic!("{message}"),
        }
    }
}

pub(crate) fn calculate_call(id: &str, expression: &str) -> ToolCall {
    ToolCall {
        id: id.into(),
        name: "calculate".into(),
        args: BTreeMap::from([(
            "expression".to_string(),
            DataValue::String(expression.into()),
        )]),
    }
}

/// An agent that may use `calculate`.
pub(crate) fn companion_config(name: &str) -> AgentConfig {
    AgentConfig {
        name: name.into(),
        model: "gpt-5.4".into(),
        bio: None,
        lore: None,
        knowledge: None,
        topics: None,
        adjectives: None,
        style: None,
        provider: Some("openai".into()),
        system: None,
        tools: Some(
            crate::tools::ToolRegistry::new()
                .resolve_descriptors(["calculate"])
                .unwrap(),
        ),
        plugins: None,
        settings: Some(AgentSettings::default()),
        fallbacks: Vec::new(),
    }
}

/// `config` with the owner's talk-with-agents grant added.
pub(crate) fn talking(mut config: AgentConfig) -> AgentConfig {
    let mut tools = config.tools.take().unwrap_or_default();
    for tool in crate::tools::ToolRegistry::new()
        .resolve_descriptors(crate::agent_runs::PEER_TOOLS)
        .unwrap()
    {
        if !tools.iter().any(|held| held.name == tool.name) {
            tools.push(tool);
        }
    }
    config.tools = Some(tools);
    config
}

/// Adds the talk-with-agents grant to an existing agent.
pub(crate) async fn grant_talk(coordinator: &AgentRunCoordinator, agent_id: &str) {
    let config = talking(
        coordinator.state.read().await.agents[agent_id]
            .config()
            .clone(),
    );
    coordinator
        .state
        .write()
        .await
        .update_agent(
            agent_id,
            anima_core::AgentConfigUpdate {
                tools: config.tools,
                ..Default::default()
            },
        )
        .unwrap();
}

/// A coordinator over a fresh daemon whose one agent (`companion_config`)
/// uses `model`.
pub(crate) async fn coordinator_with(
    model: Arc<dyn ModelAdapter>,
) -> (AgentRunCoordinator, String) {
    let mut fixture = DaemonState::with_model_adapter(model);
    // This deterministic fixture explicitly exercises host execution. Production
    // defaults remain isolated-only; security refusal tests construct their own state.
    fixture.execution = Arc::new(
        crate::execution_backends::ExecutionService::default().with_host_execution_for_test(),
    );
    let state = Arc::new(RwLock::new(fixture));
    let agent_id = state
        .write()
        .await
        .create_agent(companion_config("companion"))
        .unwrap()
        .state
        .id;
    (
        AgentRunCoordinator::new(state, Arc::new(Semaphore::new(8))),
        agent_id,
    )
}

pub(crate) fn chat_request(agent_id: &str, room_id: &str, text: &str) -> AgentRunRequest {
    AgentRunRequest {
        agent_id: agent_id.into(),
        content: Content {
            text: text.into(),
            ..Content::default()
        },
        room: RunRoom::Stable(room_id.into()),
        idempotency_key: None,
        source: RunSource::Api,
        source_ref: None,
        parent: None,
    }
}

/// A subscription's next event, failing the test after five seconds.
pub(crate) async fn next_event(subscription: &mut LiveSubscription) -> Arc<LiveEvent> {
    let delivery = tokio::time::timeout(Duration::from_secs(5), subscription.next())
        .await
        .expect("an event arrives within five seconds")
        .expect("the channel stays open");
    let LiveDelivery::Event(event) = delivery else {
        panic!("the subscription lagged");
    };
    event
}

/// A subscription's events as JSON, up to and including the first of
/// `type_name`.
pub(crate) async fn events_until(
    subscription: &mut LiveSubscription,
    type_name: &str,
) -> Vec<serde_json::Value> {
    let mut events = Vec::new();
    loop {
        let event = next_event(subscription).await;
        let value = event.to_json(events.len() as u64 + 1);
        let done = value["type"] == type_name;
        events.push(value);
        if done {
            return events;
        }
    }
}

/// Adds an owner-titled chat `session_id` to `agent_id`.
pub(crate) async fn add_chat(coordinator: &AgentRunCoordinator, agent_id: &str, session_id: &str) {
    coordinator
        .state
        .write()
        .await
        .sessions
        .insert(SessionRecord::new(
            agent_id,
            session_id,
            SessionKind::Chat,
            SessionOrigin::Web,
            "Chat".into(),
            TitleSource::Owner,
            1,
        ));
}

/// A web message to queue whose text is its key.
pub(crate) fn accept(agent_id: &str, session_id: &str, key: &str) -> AcceptRun {
    AcceptRun {
        plan: false,
        outcome: None,
        attachment_ids: Vec::new(),
        agent_id: agent_id.into(),
        session_id: session_id.into(),
        text: key.into(),
        idempotency_key: key.into(),
        mode: SessionRunMode::Queue,
        source: RunSource::Web,
        source_ref: None,
        skill: None,
    }
}

/// Accepts `key` as a web message (its text is the key) and returns the run id.
pub(crate) async fn accept_web(
    coordinator: &AgentRunCoordinator,
    agent_id: &str,
    session_id: &str,
    key: &str,
) -> String {
    let start = coordinator.web_start(agent_id.into(), session_id.into(), key.into(), key.into());
    match coordinator
        .accept_run(accept(agent_id, session_id, key), start)
        .await
        .unwrap()
    {
        AcceptedRun::Created(record) => record.id,
        other => panic!("expected a new run, got {other:?}"),
    }
}

/// Waits (up to five seconds) until the ledger holds `run_id` with `status`.
pub(crate) async fn wait_for(coordinator: &AgentRunCoordinator, run_id: &str, status: RunStatus) {
    for _ in 0..500 {
        if coordinator
            .state
            .read()
            .await
            .runs
            .get(run_id)
            .is_some_and(|record| record.status == status)
        {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("run {run_id} never became {status:?}");
}

/// Whether `event` (as JSON) ends a run.
pub(crate) fn is_terminal(event: &serde_json::Value) -> bool {
    matches!(
        event["type"].as_str(),
        Some("run.completed" | "run.failed" | "run.cancelled" | "run.interrupted")
    )
}

/// A subscription's events for the next 200 ms, as JSON.
pub(crate) async fn quiet_for(subscription: &mut LiveSubscription) -> Vec<serde_json::Value> {
    let mut events = Vec::new();
    while let Ok(Some(LiveDelivery::Event(event))) =
        tokio::time::timeout(Duration::from_millis(200), subscription.next()).await
    {
        events.push(event.to_json(0));
    }
    events
}

/// A `memory_add` call (write class, spec §7.1) storing `text`.
pub(crate) fn remember_call(id: &str, text: &str) -> ToolCall {
    ToolCall {
        id: id.into(),
        name: "memory_add".into(),
        args: BTreeMap::from([("content".to_string(), DataValue::String(text.into()))]),
    }
}

/// A coordinator whose one agent may use `calculate` and `memory_add`,
/// under `policy`, waiting at most `timeouts` for the owner.
pub(crate) async fn approving_coordinator(
    model: Arc<dyn ModelAdapter>,
    policy: ApprovalPolicy,
    timeouts: ApprovalTimeouts,
) -> (AgentRunCoordinator, String) {
    let mut fixture = DaemonState::with_model_adapter(model);
    fixture.execution = Arc::new(
        crate::execution_backends::ExecutionService::default().with_host_execution_for_test(),
    );
    let state = Arc::new(RwLock::new(fixture));
    let agent_id = {
        let mut guard = state.write().await;
        let mut config = companion_config("companion");
        config.tools = Some(
            crate::tools::ToolRegistry::new()
                .resolve_descriptors(["calculate", "memory_add"])
                .unwrap(),
        );
        let agent_id = guard.create_agent(config).unwrap().state.id;
        guard.approvals.set_policy(&agent_id, policy);
        agent_id
    };
    (
        AgentRunCoordinator::new(state, Arc::new(Semaphore::new(8)))
            .with_approval_timeouts(timeouts),
        agent_id,
    )
}

/// A tool context for `run` with its approval gate, as `run_locked` builds one.
pub(crate) async fn gated_context(
    coordinator: &AgentRunCoordinator,
    run: &RunLink,
    cancel: CancelSignal,
) -> ToolExecutionContext {
    let state = coordinator.state.read().await;
    state
        .tool_execution_context()
        .with_team(coordinator.clone(), false)
        .with_run_link(Some(run.clone()))
        .with_cancel(Some(cancel.clone()))
        .with_approvals(Some(ApprovalGate::new(
            coordinator.clone(),
            run.clone(),
            RunSource::Web,
            cancel,
            crate::approvals::plan::PlanReview::new(
                state.runs.get(&run.run_id).is_some_and(|r| r.plan),
            ),
        )))
}

/// Waits (up to five seconds) until at least `count` approvals are pending;
/// returns them oldest first.
pub(crate) async fn pending_approvals(
    coordinator: &AgentRunCoordinator,
    count: usize,
) -> Vec<ApprovalRequest> {
    for _ in 0..500 {
        let pending = coordinator
            .state
            .read()
            .await
            .approvals
            .pending()
            .into_iter()
            .cloned()
            .collect::<Vec<_>>();
        if pending.len() >= count {
            return pending;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("{count} approvals never became pending");
}

/// The owner's `kind` at `revision`, without a note or a matcher.
pub(crate) fn decision(kind: ApprovalDecisionKind, revision: u64) -> OwnerDecision {
    OwnerDecision {
        kind,
        note: None,
        matcher: None,
        revision,
    }
}

/// The texts of `agent_id`'s committed tool results, oldest first.
pub(crate) async fn tool_results(coordinator: &AgentRunCoordinator, agent_id: &str) -> Vec<String> {
    coordinator.state.read().await.agents[agent_id]
        .messages()
        .iter()
        .filter(|message| message.role == MessageRole::Tool)
        .map(|message| message.content.text.clone())
        .collect()
}

/// A running ledger run of `agent_id` in a new chat `session_id`, for tool
/// calls made outside a coordinator run.
pub(crate) async fn ledger_run(
    coordinator: &AgentRunCoordinator,
    agent_id: &str,
    session_id: &str,
) -> RunLink {
    add_chat(coordinator, agent_id, session_id).await;
    let record = RunRecord::running(
        RunStart {
            agent_id: agent_id.into(),
            session_id: session_id.into(),
            source: RunSource::Web,
            source_ref: None,
            idempotency_key: None,
            text: "use a tool".into(),
            model: "gpt-5.4".into(),
            provider: None,
            parent_run_id: None,
        },
        anima_core::primitives::now_millis(),
    );
    let link = RunLink {
        run_id: record.id.clone(),
        session_id: session_id.into(),
        agent_id: agent_id.into(),
    };
    coordinator.state.write().await.runs.insert(record);
    link
}

/// The user message a direct tool call is made for.
pub(crate) fn tool_input(agent_id: &str, room_id: &str) -> Message {
    Message {
        id: "msg-tool-input".into(),
        agent_id: agent_id.into(),
        room_id: room_id.into(),
        content: Content {
            text: "use a tool".into(),
            ..Content::default()
        },
        role: MessageRole::User,
        created_at_ms: 1,
    }
}

pub(crate) fn ask_before_writes() -> ApprovalPolicy {
    ApprovalPolicy::default().with(RiskClass::Write, PolicyAction::Ask)
}

/// Timeouts that never fire during a test.
pub(crate) fn patient() -> ApprovalTimeouts {
    ApprovalTimeouts {
        default: Duration::from_secs(30),
        telegram: Duration::from_secs(15),
    }
}
