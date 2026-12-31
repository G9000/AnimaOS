//! Metering the secondary model calls (spec §11): titles, compaction, and
//! profile generation has no run record, so their callers wrap
//! the adapter in [`Metered`] and hand what it kept to [`record_secondary`].

use std::sync::{Arc, Mutex as StdMutex, MutexGuard};
use std::time::Instant;

use anima_core::primitives::now_millis;
use anima_core::{
    AgentConfig, ModelAdapter, ModelGenerateRequest, ModelGenerateResponse, TokenUsage,
    TokenUsageStatus,
};
use async_trait::async_trait;
use uuid::Uuid;

use super::{usage_record_with_status, UsageCall, UsageSource};
use crate::app::SharedDaemonState;
use crate::history::HistoryError;

/// The agent id of a call made for no agent (profile generation
/// that names none).
pub(crate) const USAGE_NO_AGENT: &str = "system";

/// A `ModelAdapter` that forwards to `inner` and remembers each completed
/// `generate` and any usage observed before a failed stream.
/// `stream` is not overridden, so the default
/// (`generate`, then `Final`) is metered too.
pub(crate) struct Metered {
    inner: Arc<dyn ModelAdapter>,
    /// Never held across `.await`.
    calls: StdMutex<Vec<MeteredCall>>,
}

/// One completed call.
#[derive(Clone, Debug)]
pub(crate) struct MeteredCall {
    pub(crate) usage: TokenUsage,
    pub(crate) usage_status: TokenUsageStatus,
    pub(crate) at_ms: u64,
    pub(crate) duration_ms: u64,
    /// The provider and model of the config the call ran with, so one meter
    /// can hold calls on different models (a side-task model and the
    /// agent's own after it failed) and each is priced as what answered.
    pub(crate) provider: Option<String>,
    pub(crate) model: String,
}

impl Metered {
    fn record(
        &self,
        provider: Option<&str>,
        model: &str,
        at_ms: u64,
        started: Instant,
        usage: &TokenUsage,
        attested: Option<&TokenUsage>,
    ) {
        self.calls().push(MeteredCall {
            usage: usage.clone(),
            usage_status: usage.reporting_status(attested),
            at_ms,
            duration_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
            provider: provider.map(str::to_owned),
            model: model.to_owned(),
        });
    }
    pub(crate) fn new(inner: Arc<dyn ModelAdapter>) -> Self {
        Self {
            inner,
            calls: StdMutex::new(Vec::new()),
        }
    }

    /// The calls completed so far, oldest first; the meter is empty after.
    pub(crate) fn take(&self) -> Vec<MeteredCall> {
        std::mem::take(&mut *self.calls())
    }

    fn calls(&self) -> MutexGuard<'_, Vec<MeteredCall>> {
        self.calls
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

#[async_trait]
impl ModelAdapter for Metered {
    fn provider(&self) -> &str {
        self.inner.provider()
    }

    fn generated_usage_is_complete(&self, response: &ModelGenerateResponse) -> bool {
        self.inner.generated_usage_is_complete(response)
    }

    async fn generate_controlled(
        &self,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
        context: &anima_core::execution_limits::ModelCallContext,
    ) -> Result<ModelGenerateResponse, String> {
        let capture = MeteredFinal::new(self, None);
        let result = self
            .inner
            .stream_controlled(config, request, &capture, context)
            .await;
        let response = capture.finish(config)?;
        result?;
        response.ok_or("Metered model stream ended without a final response".into())
    }

    async fn stream_controlled(
        &self,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
        sink: &dyn anima_core::ModelStreamSink,
        context: &anima_core::execution_limits::ModelCallContext,
    ) -> Result<(), String> {
        let capture = MeteredFinal::new(self, Some(sink));
        let result = self
            .inner
            .stream_controlled(config, request, &capture, context)
            .await;
        let _ = capture.finish(config)?;
        result
    }

    async fn generate(
        &self,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
    ) -> Result<ModelGenerateResponse, String> {
        self.generate_with_usage(config, request)
            .await
            .map(|(response, _)| response)
    }

    async fn generate_with_usage(
        &self,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
    ) -> Result<(ModelGenerateResponse, bool), String> {
        let at_ms = now_millis();
        let started = Instant::now();
        let (response, complete) = self.inner.generate_with_usage(config, request).await?;
        let attested = complete.then_some(&response.usage);
        self.record(
            config.provider.as_deref(),
            &config.model,
            at_ms,
            started,
            &response.usage,
            attested,
        );
        Ok((response, complete))
    }
}

struct MeteredFinal<'a> {
    meter: &'a Metered,
    downstream: Option<&'a dyn anima_core::ModelStreamSink>,
    observation: StdMutex<MeteredObservation>,
}

struct MeteredObservation {
    at_ms: u64,
    started: Instant,
    source: Option<(Option<String>, String)>,
    response: Option<ModelGenerateResponse>,
    partial: Option<TokenUsage>,
    attested: Option<TokenUsage>,
}

impl Default for MeteredObservation {
    fn default() -> Self {
        Self {
            at_ms: now_millis(),
            started: Instant::now(),
            source: None,
            response: None,
            partial: None,
            attested: None,
        }
    }
}

impl MeteredObservation {
    fn record(
        self,
        meter: &Metered,
        provider: Option<&str>,
        model: &str,
    ) -> Option<ModelGenerateResponse> {
        let MeteredObservation {
            at_ms,
            started,
            source,
            mut response,
            partial,
            attested,
        } = self;
        let (provider, model) = source
            .as_ref()
            .map_or((provider, model), |(p, m)| (p.as_deref(), m.as_str()));
        let observed = attested.as_ref().or(partial.as_ref());
        if let Some(reply) = &mut response {
            if reply.usage == TokenUsage::default() {
                reply.usage = observed.cloned().unwrap_or_default();
            }
            meter.record(
                provider,
                model,
                at_ms,
                started,
                &reply.usage,
                attested.as_ref(),
            );
        } else if let Some(usage) = observed {
            meter.record(provider, model, at_ms, started, usage, attested.as_ref());
        }
        response
    }
}

impl<'a> MeteredFinal<'a> {
    fn new(meter: &'a Metered, downstream: Option<&'a dyn anima_core::ModelStreamSink>) -> Self {
        Self {
            meter,
            downstream,
            observation: StdMutex::default(),
        }
    }

    fn finish(self, config: &AgentConfig) -> Result<Option<ModelGenerateResponse>, String> {
        let observed = self
            .observation
            .into_inner()
            .map_err(|_| "Metered response unavailable")?;
        Ok(observed.record(self.meter, config.provider.as_deref(), &config.model))
    }
}

#[async_trait]
impl anima_core::ModelStreamSink for MeteredFinal<'_> {
    fn begin_attempt(&self, provider: Option<&str>, model: &str) {
        let observed = std::mem::replace(
            &mut *self
                .observation
                .lock()
                .unwrap_or_else(|error| error.into_inner()),
            MeteredObservation {
                source: Some((provider.map(str::to_owned), model.to_owned())),
                ..MeteredObservation::default()
            },
        );
        let _ = observed.record(self.meter, provider, model);
        if let Some(sink) = self.downstream {
            sink.begin_attempt(provider, model);
        }
    }

    async fn emit(&self, frame: anima_core::ModelStreamFrame) -> Result<(), String> {
        match &frame {
            anima_core::ModelStreamFrame::Served {
                provider, model, ..
            } => {
                self.observation
                    .lock()
                    .map_err(|_| "Metered response unavailable")?
                    .source = Some((Some(provider.clone()), model.clone()));
            }
            anima_core::ModelStreamFrame::Final(response) => {
                self.observation
                    .lock()
                    .map_err(|_| "Metered response unavailable")?
                    .response = Some(response.clone());
            }
            anima_core::ModelStreamFrame::Usage(usage) if usage != &TokenUsage::default() => {
                self.observation
                    .lock()
                    .map_err(|_| "Metered response unavailable")?
                    .partial = Some(usage.clone());
            }
            anima_core::ModelStreamFrame::TextDelta(text) if !text.is_empty() => {
                self.observation
                    .lock()
                    .map_err(|_| "Metered response unavailable")?
                    .partial
                    .get_or_insert_default();
            }
            _ => {}
        }
        match self.downstream {
            Some(sink) => sink.emit(frame).await,
            None => Ok(()),
        }
    }
    async fn complete_usage(&self, usage: TokenUsage) -> Result<(), String> {
        self.observation
            .lock()
            .map_err(|_| "Metered response unavailable")?
            .attested = Some(usage.clone());
        match self.downstream {
            Some(sink) => sink.complete_usage(usage).await,
            None => Ok(()),
        }
    }
}

/// What a secondary call was for. Its `provider` and `model` stand for a
/// metered call that kept none.
#[derive(Clone, Debug)]
pub(crate) struct SecondaryCall {
    pub(crate) agent_id: String,
    pub(crate) session_id: Option<String>,
    pub(crate) source: UsageSource,
    pub(crate) provider: String,
    pub(crate) model: String,
}

impl SecondaryCall {
    /// A call made with `config` (its provider falls back to `"unknown"`).
    pub(crate) fn for_config(
        agent_id: &str,
        session_id: Option<&str>,
        source: UsageSource,
        config: &AgentConfig,
    ) -> Self {
        Self {
            agent_id: agent_id.to_string(),
            session_id: session_id.map(str::to_string),
            source,
            provider: config.provider.clone().unwrap_or_else(|| "unknown".into()),
            model: config.model.clone(),
        }
    }
}

/// Prices the calls the meter holds with the overrides now in force (a
/// short state read lock) and queues the rows on the history service. Ids
/// are `usage_<uuid-v4>`. A completed call stays visible even without counts.
pub(crate) async fn record_secondary(
    state: &SharedDaemonState,
    transactions: Arc<tokio::sync::Mutex<()>>,
    meter: &Metered,
    call: SecondaryCall,
) -> Result<(), HistoryError> {
    let calls = meter.take();
    if calls.is_empty() {
        return Ok(());
    }
    let (overrides, history) = {
        let guard = state.read().await;
        (guard.pricing_overrides.clone(), guard.history.clone())
    };
    let records = calls
        .iter()
        .map(|metered| {
            let (provider, model) = match &metered.provider {
                Some(provider) => (provider.clone(), metered.model.clone()),
                None => (call.provider.clone(), call.model.clone()),
            };
            usage_record_with_status(
                &UsageCall {
                    id: format!("usage_{}", Uuid::new_v4()),
                    agent_id: call.agent_id.clone(),
                    session_id: call.session_id.clone(),
                    run_id: None,
                    source: call.source,
                    provider,
                    model,
                    duration_ms: metered.duration_ms,
                    created_at_ms: metered.at_ms,
                },
                &metered.usage,
                Some(metered.usage_status),
                &overrides,
            )
        })
        .collect();
    history
        .enqueue_usage_durable(state, transactions, records)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use anima_core::{Content, ModelStopReason, ModelStreamFrame, ModelStreamSink};
    use tokio::sync::{RwLock, Semaphore};

    use super::*;
    use crate::state::DaemonState;
    use crate::usage::{price_call, PricingOverride, PricingSource};

    enum Reply {
        Usage(TokenUsage),
        Unattested(TokenUsage),
        Fail,
        Hold(Arc<Semaphore>),
    }

    struct Fixed(Reply);

    #[async_trait]
    impl ModelAdapter for Fixed {
        fn single_attempt_contract(&self) -> bool {
            true
        }
        fn generated_usage_is_complete(&self, _: &anima_core::ModelGenerateResponse) -> bool {
            matches!(&self.0, Reply::Usage(_))
        }
        fn provider(&self) -> &str {
            "fixed"
        }

        async fn generate(
            &self,
            _config: &AgentConfig,
            _request: &ModelGenerateRequest,
        ) -> Result<ModelGenerateResponse, String> {
            match &self.0 {
                Reply::Usage(usage) | Reply::Unattested(usage) => Ok(ModelGenerateResponse {
                    content: Content {
                        text: "ok".into(),
                        ..Content::default()
                    },
                    tool_calls: None,
                    usage: usage.clone(),
                    stop_reason: ModelStopReason::End,
                }),
                Reply::Fail => Err("provider down".into()),
                Reply::Hold(entered) => {
                    entered.add_permits(1);
                    std::future::pending().await
                }
            }
        }
    }

    struct Frames(Mutex<Vec<ModelStreamFrame>>);

    #[async_trait]
    impl ModelStreamSink for Frames {
        async fn emit(&self, frame: ModelStreamFrame) -> Result<(), String> {
            self.0.lock().unwrap().push(frame);
            Ok(())
        }
    }

    fn tokens(prompt: u64, completion: u64) -> TokenUsage {
        TokenUsage {
            prompt_tokens: prompt,
            completion_tokens: completion,
            total_tokens: prompt + completion,
            ..TokenUsage::default()
        }
    }

    fn config() -> AgentConfig {
        AgentConfig {
            name: "meter".into(),
            model: "gpt-x-mini".into(),
            bio: None,
            lore: None,
            knowledge: None,
            topics: None,
            adjectives: None,
            style: None,
            provider: Some("openai".into()),
            system: None,
            tools: None,
            plugins: None,
            settings: None,
            fallbacks: Vec::new(),
        }
    }

    fn request() -> ModelGenerateRequest {
        ModelGenerateRequest {
            stable_system_len: None,
            system: String::new(),
            messages: Vec::new(),
            temperature: None,
            max_tokens: None,
        }
    }

    fn meter(reply: Reply) -> Metered {
        Metered::new(Arc::new(Fixed(reply)))
    }

    fn shared_state() -> SharedDaemonState {
        Arc::new(RwLock::new(DaemonState::new()))
    }

    #[tokio::test]
    async fn retries_preserve_reported_costs_without_transferring_attestations() {
        let meter = meter(Reply::Fail);
        let sink = MeteredFinal::new(&meter, None);
        sink.begin_attempt(Some("openai"), "gpt-x-mini");
        sink.complete_usage(tokens(7, 0)).await.unwrap();
        sink.begin_attempt(Some("skipped"), "no-counters");
        sink.begin_attempt(Some("anthropic"), "fallback");
        sink.emit(ModelStreamFrame::Served {
            provider: "anthropic".into(),
            model: "fallback".into(),
            reason: "overloaded".into(),
        })
        .await
        .unwrap();
        sink.emit(ModelStreamFrame::Final(ModelGenerateResponse {
            content: Content::default(),
            tool_calls: None,
            usage: TokenUsage::default(),
            stop_reason: ModelStopReason::End,
        }))
        .await
        .unwrap();
        assert_eq!(
            sink.finish(&config()).unwrap().unwrap().usage.total_tokens,
            0
        );
        let calls = meter.take();
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0].provider.as_deref(), Some("openai"));
        assert_eq!(calls[0].usage.total_tokens, 7);
        assert_eq!(calls[0].usage_status, TokenUsageStatus::Known);
        assert_eq!(calls[1].provider.as_deref(), Some("anthropic"));
        assert_eq!(calls[1].model, "fallback");
        assert_eq!(calls[1].usage_status, TokenUsageStatus::Unknown);
    }

    #[tokio::test]
    async fn metered_records_each_completed_generate_with_timing() {
        let meter = meter(Reply::Usage(tokens(10, 2)));
        assert_eq!(meter.provider(), "fixed");
        let before = now_millis();
        meter.generate(&config(), &request()).await.unwrap();
        meter.generate(&config(), &request()).await.unwrap();
        let after = now_millis();

        let calls = meter.take();
        assert_eq!(calls.len(), 2);
        for call in &calls {
            assert_eq!(call.usage, tokens(10, 2));
            assert!((before..=after).contains(&call.at_ms));
        }
        assert!(meter.take().is_empty(), "take empties the meter");
    }

    #[tokio::test]
    async fn a_failed_generate_records_nothing() {
        let meter = meter(Reply::Fail);
        assert!(meter.generate(&config(), &request()).await.is_err());
        assert!(meter.take().is_empty());
    }

    #[tokio::test]
    async fn a_cancelled_generate_records_nothing() {
        let entered = Arc::new(Semaphore::new(0));
        let meter = meter(Reply::Hold(Arc::clone(&entered)));
        {
            let config = config();
            let request = request();
            let call = meter.generate(&config, &request);
            tokio::pin!(call);
            tokio::select! {
                _ = &mut call => panic!("the call is held"),
                permit = entered.acquire() => permit.unwrap().forget(),
            }
            // `call` is dropped here, mid-call.
        }
        assert!(meter.take().is_empty());
    }

    #[tokio::test]
    async fn streaming_through_the_default_path_is_counted_once() {
        let meter = meter(Reply::Usage(tokens(7, 3)));
        let sink = Frames(Mutex::new(Vec::new()));
        meter.stream(&config(), &request(), &sink).await.unwrap();
        let frames = sink.0.into_inner().unwrap();
        assert_eq!(frames.len(), 1);
        assert!(matches!(frames[0], ModelStreamFrame::Final(_)));
        let calls = meter.take();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].usage, tokens(7, 3));
    }

    #[tokio::test]
    async fn record_secondary_is_a_noop_for_an_empty_meter() {
        let state = shared_state();
        let empty = meter(Reply::Fail);
        let _ = empty.generate(&config(), &request()).await;
        let call = SecondaryCall::for_config("agent-a", None, UsageSource::Title, &config());
        record_secondary(&state, Arc::new(tokio::sync::Mutex::new(())), &empty, call)
            .await
            .unwrap();

        assert!(state.read().await.history.pending_usage().is_empty());
    }

    #[tokio::test]
    async fn secondary_usage_distinguishes_zero_missing_and_partial_counts() {
        for (reply, status, total) in [
            (Reply::Usage(tokens(0, 0)), TokenUsageStatus::Known, 0),
            (
                Reply::Unattested(tokens(0, 0)),
                TokenUsageStatus::Unknown,
                0,
            ),
            (
                Reply::Unattested(tokens(9, 0)),
                TokenUsageStatus::Partial,
                9,
            ),
        ] {
            let state = shared_state();
            let meter = meter(reply);
            meter.generate(&config(), &request()).await.unwrap();
            record_secondary(
                &state,
                Arc::new(tokio::sync::Mutex::new(())),
                &meter,
                SecondaryCall::for_config("agent-a", None, UsageSource::Title, &config()),
            )
            .await
            .unwrap();
            let rows = state.read().await.history.pending_usage();
            assert_eq!(rows.len(), 1);
            assert_eq!(rows[0].usage_status, Some(status));
            assert_eq!(rows[0].total_tokens, total);
        }
    }

    #[tokio::test]
    async fn record_secondary_prices_with_the_overrides_in_force() {
        let state = shared_state();
        let overrides = vec![PricingOverride {
            provider: "openai".into(),
            model: "gpt-x".into(),
            input_micros_per_mtok: 3_000_000,
            output_micros_per_mtok: 9_000_000,
            cached_input_micros_per_mtok: None,
        }];
        state.write().await.set_pricing_overrides(overrides.clone());
        let meter = meter(Reply::Usage(tokens(1_000, 500)));
        let before = now_millis();
        meter.generate(&config(), &request()).await.unwrap();
        record_secondary(
            &state,
            Arc::new(tokio::sync::Mutex::new(())),
            &meter,
            SecondaryCall::for_config(
                "agent-a",
                Some("chat:a"),
                UsageSource::Compaction,
                &config(),
            ),
        )
        .await
        .unwrap();

        let rows = state.read().await.history.pending_usage();
        assert_eq!(rows.len(), 1);
        let row = &rows[0];
        assert!(row.id.starts_with("usage_"), "{}", row.id);
        assert_eq!(row.agent_id, "agent-a");
        assert_eq!(row.session_id.as_deref(), Some("chat:a"));
        assert_eq!(row.run_id, None);
        assert_eq!(row.source, UsageSource::Compaction);
        assert_eq!(
            (row.provider.as_str(), row.model.as_str()),
            ("openai", "gpt-x-mini")
        );
        assert_eq!((row.prompt_tokens, row.completion_tokens), (1_000, 500));
        assert!(row.created_at_ms >= before);
        assert_eq!(row.pricing_source, PricingSource::Override);
        assert_eq!(
            row.cost_micros,
            price_call("openai", "gpt-x-mini", &tokens(1_000, 500), &overrides).0
        );
        assert_eq!(row.cost_micros, Some(3_000 + 4_500));
        assert!(meter.take().is_empty(), "recording takes the calls");
    }

    #[tokio::test]
    async fn each_call_is_recorded_with_the_config_it_ran_with() {
        let state = shared_state();
        let meter = meter(Reply::Usage(tokens(10, 2)));
        let mut side = config();
        side.provider = Some("anthropic".into());
        side.model = "claude-haiku-x".into();
        meter.generate(&side, &request()).await.unwrap();
        meter.generate(&config(), &request()).await.unwrap();
        record_secondary(
            &state,
            Arc::new(tokio::sync::Mutex::new(())),
            &meter,
            SecondaryCall::for_config("agent-a", None, UsageSource::Title, &config()),
        )
        .await
        .unwrap();

        let rows = state.read().await.history.pending_usage();
        let mut models: Vec<_> = rows
            .iter()
            .map(|row| (row.provider.as_str(), row.model.as_str()))
            .collect();
        models.sort_unstable();
        assert_eq!(
            models,
            [("anthropic", "claude-haiku-x"), ("openai", "gpt-x-mini")]
        );
    }

    #[test]
    fn a_call_without_a_provider_is_unknown() {
        let mut config = config();
        config.provider = None;
        let call = SecondaryCall::for_config(USAGE_NO_AGENT, None, UsageSource::Profile, &config);
        assert_eq!(call.provider, "unknown");
        assert_eq!(call.agent_id, "system");
    }
}
