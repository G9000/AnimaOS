//! Opt-in real subscription chats: how much of each request ChatGPT reuses, and
//! whether a chat keeps the tools it found. Only counts and times are printed.
use super::*;
use crate::agent_runs::test_support::companion_config;
use crate::approvals::{ApprovalPolicy, PolicyAction, RiskClass};
use crate::chatgpt_auth::ChatGptAuth;
use anima_core::execution_limits::ModelCallContext;
use anima_core::{
    ModelAdapter, ModelGenerateRequest, ModelGenerateResponse, ModelStreamFrame, ModelStreamSink,
    TokenUsage,
};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const MESSAGES: [&str; 3] = [
    "Please save a note for me: the blue bicycle needs a new chain.",
    "Save another note: the green bicycle needs brake pads.",
    "And one more note: the spare helmet is size medium.",
];

#[derive(Clone, Debug)]
struct Call {
    message: usize,
    usage: TokenUsage,
    elapsed: Duration,
    tools: Vec<String>,
    offered: Vec<String>,
}

/// Sends every request to the subscription and keeps its counters.
struct Meter {
    inner: Arc<crate::runtime_model::RuntimeModelAdapter>,
    /// Otherwise requests go out whole and unlabeled, as they did before reuse.
    reuse: bool,
    message: Mutex<usize>,
    calls: Mutex<Vec<Call>>,
}

struct Watch<'a> {
    sink: &'a dyn ModelStreamSink,
    last: Mutex<Option<ModelGenerateResponse>>,
}

#[async_trait::async_trait]
impl ModelStreamSink for Watch<'_> {
    async fn emit(&self, frame: ModelStreamFrame) -> Result<(), String> {
        if let ModelStreamFrame::Final(response) = &frame {
            *self.last.lock().unwrap() = Some(response.clone());
        }
        self.sink.emit(frame).await
    }
    fn begin_attempt(&self, provider: Option<&str>, model: &str) {
        self.sink.begin_attempt(provider, model);
    }
    async fn complete_usage(&self, usage: TokenUsage) -> Result<(), String> {
        self.sink.complete_usage(usage).await
    }
}

#[async_trait::async_trait]
impl ModelAdapter for Meter {
    fn provider(&self) -> &str {
        self.inner.provider()
    }
    fn single_attempt_contract(&self) -> bool {
        self.inner.single_attempt_contract()
    }
    async fn generate(
        &self,
        _: &AgentConfig,
        _: &ModelGenerateRequest,
    ) -> Result<ModelGenerateResponse, String> {
        Err("this check only streams chat replies".into())
    }
    async fn stream_controlled(
        &self,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
        sink: &dyn ModelStreamSink,
        context: &ModelCallContext,
    ) -> Result<(), String> {
        let mut request = request.clone();
        if !self.reuse {
            request.stable_system_len = None;
        }
        let watch = Watch {
            sink,
            last: Mutex::default(),
        };
        let started = Instant::now();
        self.inner
            .stream_controlled(config, &request, &watch, context)
            .await?;
        let elapsed = started.elapsed();
        if let Some(response) = watch.last.into_inner().unwrap() {
            self.calls.lock().unwrap().push(Call {
                message: *self.message.lock().unwrap(),
                usage: response.usage,
                elapsed,
                tools: response
                    .tool_calls
                    .unwrap_or_default()
                    .into_iter()
                    .map(|call| call.name)
                    .collect(),
                offered: config
                    .tools
                    .iter()
                    .flatten()
                    .map(|tool| tool.name.clone())
                    .collect(),
            });
        }
        Ok(())
    }
}

async fn chat(inner: Arc<crate::runtime_model::RuntimeModelAdapter>, reuse: bool) -> Vec<Call> {
    let meter = Arc::new(Meter {
        inner,
        reuse,
        message: Mutex::default(),
        calls: Mutex::default(),
    });
    let mut state = DaemonState::with_model_adapter(meter.clone());
    let mut config = companion_config("Reuse check");
    config.provider = Some("chatgpt".into());
    config.model = "gpt-6-luna".into();
    // Why: a beginning no earlier chat has sent, so only this chat can be reused.
    config.system = Some(format!("Check {}. Be brief.", uuid::Uuid::new_v4()));
    config.tools = Some(
        state
            .tool_registry
            .resolve_descriptors([
                "search_tools",
                "describe_tool",
                "memory_add",
                "memory_search",
                "todo_read",
                "todo_write",
                "calculate",
            ])
            .unwrap(),
    );
    let settings = config.settings.as_mut().unwrap();
    settings.max_tool_iterations = Some(5);
    settings.max_retries = Some(0);
    settings.timeout_ms = Some(60_000);
    for (key, value) in [
        ("toolDiscovery", true),
        ("autoTitle", false),
        ("autoCompact", false),
        ("completionReview", false),
        ("agentFilesProfileEnabled", false),
    ] {
        settings
            .additional
            .insert(key.into(), DataValue::Bool(value));
    }
    let id = state.create_agent(config).unwrap().state.id;
    state.approvals.set_policy(
        &id,
        ApprovalPolicy::default()
            .with(RiskClass::Read, PolicyAction::Allow)
            .with(RiskClass::Write, PolicyAction::Allow),
    );
    let coordinator = AgentRunCoordinator::new(
        Arc::new(tokio::sync::RwLock::new(state)),
        Arc::new(Semaphore::new(1)),
    );
    for (index, text) in MESSAGES.into_iter().enumerate() {
        *meter.message.lock().unwrap() = index + 1;
        let outcome = coordinator
            .run(chat_request(&id, "chat:reuse-live", text))
            .await
            .unwrap();
        assert_eq!(
            outcome.result.status, "success",
            "{:?}",
            outcome.result.error
        );
    }
    let calls = meter.calls.lock().unwrap().clone();
    calls
}

fn report(name: &str, chats: &[Vec<Call>]) -> f64 {
    for (chat, calls) in chats.iter().enumerate() {
        for call in calls {
            println!(
                "REUSE {name} chat {} message {} prompt {:>6} reused {:>6} written {:>4} seconds {:>5.1} tools {:?}",
                chat + 1,
                call.message,
                call.usage.prompt_tokens,
                call.usage.cached_prompt_tokens,
                call.usage.completion_tokens,
                call.elapsed.as_secs_f64(),
                call.tools
            );
        }
    }
    let calls: Vec<_> = chats.iter().flatten().collect();
    let sum = |count: fn(&TokenUsage) -> u64| calls.iter().map(|c| count(&c.usage)).sum::<u64>();
    let (prompt, reused) = (sum(|u| u.prompt_tokens), sum(|u| u.cached_prompt_tokens));
    let mut seconds: Vec<_> = calls.iter().map(|c| c.elapsed.as_secs_f64()).collect();
    seconds.sort_by(f64::total_cmp);
    let share = reused as f64 / prompt as f64;
    println!(
        "REUSE {name} total calls {} prompt {prompt} reused {reused} ({:.1}%) median seconds {:.1}",
        calls.len(),
        share * 100.0,
        seconds[seconds.len() / 2]
    );
    share
}

#[tokio::test]
#[ignore = "explicit opt-in: four short synthetic chats on the signed-in ChatGPT subscription"]
async fn live_chat_reuses_its_beginning_and_keeps_the_tool_it_found() {
    let auth = ChatGptAuth::new();
    let expires = auth.status().await.unwrap().credential_expires_at_ms;
    // Why: renewing the sign-in belongs to the running app, not to a check.
    assert!(
        expires.is_some_and(|at| at > anima_core::primitives::now_millis() + 600_000),
        "needs a ChatGPT sign-in valid for ten more minutes"
    );
    let model = Arc::new(crate::runtime_model::RuntimeModelAdapter::from_env(auth));
    let (before_a, after_a, before_b, after_b) =
        tokio::time::timeout(Duration::from_secs(240), async {
            tokio::join!(
                chat(model.clone(), false),
                chat(model.clone(), true),
                chat(model.clone(), false),
                chat(model.clone(), true),
            )
        })
        .await
        .expect("bounded live chats");
    report("before", &[before_a, before_b]);
    let after = [after_a, after_b];
    let share = report("after", &after);
    for calls in &after {
        for call in calls {
            let used = calls
                .iter()
                .filter(|earlier| earlier.message < call.message)
                .flat_map(|earlier| &earlier.tools);
            for tool in used {
                assert!(call.offered.contains(tool), "{tool} must stay on offer");
            }
        }
    }
    assert!(share > 0.4, "reused {:.1}%", share * 100.0);
}
