use std::collections::BTreeSet;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use anima_core::{
    classify_model_error, model_transport_delay, AgentConfig, ModelAdapter, ModelFailureKind,
    ModelGenerateRequest, ModelGenerateResponse, ModelStreamFrame, ModelStreamSink,
};
use async_trait::async_trait;
use reqwest::Client;

use crate::anthropic::{build_anthropic_body, parse_anthropic_response};
use crate::attachments::{request_contains_images, request_error, IMAGE_REQUEST_FAILED};
use crate::catalog::{resolve_provider, ProviderKind};
use crate::controlled::{json_usage_complete, PreparedAttempt};
use crate::google::{build_google_body, parse_google_response};
use crate::ollama::{build_ollama_body, parse_ollama_response};
use crate::openai_compatible::{build_openai_compatible_body, parse_openai_compatible_response};
use crate::stream::{
    consume_anthropic_sse, consume_google_sse, consume_ollama_ndjson, consume_openai_sse,
    ResponseModel,
};
use crate::transport::{transport_error, with_retry_hint};
use crate::ProviderDefinition;
use crate::{ProviderAdapterConfig, RateLimits};
use anima_core::execution_limits::ModelCallContext;

const ANTHROPIC_API_VERSION: &str = "2023-06-01";

/// How one OpenAI-compatible endpoint wants its request shaped.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct OpenAiRequestShape {
    /// Send `stream_options.include_usage` on streamed requests.
    pub(crate) stream_usage: bool,
    /// The endpoint may refuse that field, so a refusal is answered by sending
    /// the same request without it.
    pub(crate) stream_usage_may_be_refused: bool,
    /// Send `max_completion_tokens` instead of `max_tokens`.
    pub(crate) max_completion_tokens: bool,
    /// Leave `temperature` out.
    pub(crate) omit_temperature: bool,
    /// Send changing instructions as a system message after the conversation,
    /// so the provider can reuse everything before it.
    pub(crate) changing_system_last: bool,
}

/// `stream_options.include_usage` goes to OpenAI and DeepSeek, to vLLM and
/// Ollama (with tools, Ollama streams through its OpenAI-compatible endpoint),
/// and to every provider at a base URL other than its own. That last group is
/// how llama.cpp, LM Studio and similar servers are configured, and they report
/// stream usage only when asked. A strict proxy there may refuse the field,
/// which must not cost the reply: see `stream_usage_may_be_refused`. Other
/// hosted providers never get it at their own endpoint; Groq and Moonshot
/// report stream usage in their own fields without it. OpenAI's own endpoint gets
/// `max_completion_tokens`, which its reasoning models require instead of
/// `max_tokens` (spec §12.4), and no `temperature` for those reasoning models,
/// which reject any but the default (so a 0.2 compaction or title call still
/// works for them). Only that endpoint gets a system message after the
/// conversation: several other providers and local chat templates refuse one.
pub(crate) fn openai_request_shape(
    definition: &ProviderDefinition,
    base_url: &str,
    model: &str,
) -> OpenAiRequestShape {
    let default_endpoint = is_default_endpoint(definition, base_url);
    let self_hosted = !default_endpoint || matches!(definition.id, "vllm" | "ollama");
    OpenAiRequestShape {
        stream_usage: self_hosted || matches!(definition.id, "openai" | "deepseek"),
        stream_usage_may_be_refused: self_hosted,
        max_completion_tokens: definition.id == "openai" && default_endpoint,
        omit_temperature: definition.id == "openai"
            && default_endpoint
            && is_openai_reasoning_model(model),
        changing_system_last: definition.id == "openai" && default_endpoint,
    }
}

fn is_default_endpoint(definition: &ProviderDefinition, base_url: &str) -> bool {
    base_url
        .trim_end_matches('/')
        .eq_ignore_ascii_case(definition.default_base_url.trim_end_matches('/'))
}

/// OpenAI's reasoning model ids: `o1*`, `o3*`, `o4*`, and `gpt-5*` except the
/// `-chat` variants, which are ordinary chat models.
fn is_openai_reasoning_model(model: &str) -> bool {
    let model = model.trim().to_ascii_lowercase();
    ["o1", "o3", "o4"]
        .iter()
        .any(|prefix| model.starts_with(prefix))
        || (model.starts_with("gpt-5") && !model.contains("-chat"))
}

pub(crate) fn shape_openai_body(
    body: &mut serde_json::Value,
    shape: OpenAiRequestShape,
    request: &ModelGenerateRequest,
) {
    let Some(object) = body.as_object_mut() else {
        return;
    };
    // Custom compatible endpoints have no verified reasoning capability.
    if !shape.max_completion_tokens {
        object.remove("reasoning_effort");
    }
    if shape.omit_temperature {
        object.remove("temperature");
    }
    if shape.max_completion_tokens {
        if let Some(max_tokens) = object.remove("max_tokens") {
            object.insert("max_completion_tokens".into(), max_tokens);
        }
    }
    if let Some((stable, current)) = request
        .cacheable_system()
        .filter(|(_, current)| shape.changing_system_last && !current.is_empty())
    {
        if let Some(messages) = object
            .get_mut("messages")
            .and_then(serde_json::Value::as_array_mut)
        {
            messages[0]["content"] = stable.into();
            messages.push(serde_json::json!({"role": "system", "content": current}));
        }
    }
}

/// How one streamed request ended.
enum StreamAttempt {
    Done,
    /// A 429 or 5xx that may be retried once, after this wait.
    Retry(Duration),
    /// Refused as invalid while carrying the optional `stream_options`.
    UsageRefused,
}

/// Whether a success answer is plain JSON rather than a stream.
fn is_json_response(response: &reqwest::Response) -> bool {
    response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| {
            value
                .trim_start()
                .to_ascii_lowercase()
                .starts_with("application/json")
        })
}

async fn emit_final(
    sink: &dyn ModelStreamSink,
    response: ModelGenerateResponse,
    complete_usage: bool,
) -> Result<(), String> {
    if complete_usage {
        sink.complete_usage(response.usage.clone()).await?;
    }
    sink.emit(ModelStreamFrame::Final(response))
        .await
        .map_err(|_| "provider stream consumer failed".to_owned())
}

#[derive(Clone)]
pub struct ProviderModelAdapter {
    client: Client,
    stream_client: Client,
    config: ProviderAdapterConfig,
    execution: Option<ModelCallContext>,
    /// `(endpoint, model)` pairs that refused `stream_options` and then
    /// answered without it. Shared by clones, forgotten on restart.
    usage_refused: Arc<Mutex<BTreeSet<(String, String)>>>,
}

#[derive(Clone)]
struct CallCredential {
    api_key: Option<String>,
    base_url: String,
    limits: Option<RateLimits>,
}

impl CallCredential {
    fn observe(&self, provider: &str, response: &reqwest::Response) {
        if let Some(limits) = &self.limits {
            limits.observe(provider, response);
        }
    }
}

impl ProviderModelAdapter {
    pub fn new(config: ProviderAdapterConfig) -> Self {
        Self::try_new(config).expect("bounded provider transport initialization failed")
    }

    pub fn try_new(config: ProviderAdapterConfig) -> Result<Self, String> {
        Ok(Self {
            stream_client: crate::transport::provider_stream_client()?,
            ..Self::with_client(config, crate::transport::bounded_provider_client()?)
        })
    }

    /// Uses one client for every request, streamed or not, so its limits are the caller's.
    pub fn with_client(config: ProviderAdapterConfig, client: Client) -> Self {
        Self {
            stream_client: client.clone(),
            client,
            config,
            execution: None,
            usage_refused: Arc::default(),
        }
    }

    fn credential_for(&self, provider: &str, default_base_url: &str) -> CallCredential {
        let saved = self.config.providers.get(provider);
        CallCredential {
            api_key: saved.and_then(|c| c.api_key.clone()),
            base_url: saved.map_or(default_base_url, |c| &c.base_url).to_owned(),
            limits: None,
        }
    }

    fn key_required(
        &self,
        credential: &CallCredential,
        env_name: &str,
        label: &str,
    ) -> Result<String, String> {
        credential
            .api_key
            .clone()
            .filter(|key| !key.trim().is_empty())
            .ok_or_else(|| format!("{env_name} is not configured for host-supplied {label} models"))
    }

    fn refused_usage(&self) -> std::sync::MutexGuard<'_, BTreeSet<(String, String)>> {
        self.usage_refused
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// Waits before the one retry; stopping the run ends the wait.
    async fn pause_before_retry(&self, wait: Duration) -> Result<(), String> {
        let pause = async {
            model_transport_delay(wait).await;
            Ok(())
        };
        match &self.execution {
            Some(context) => context.bounded(pause).await,
            None => pause.await,
        }
    }

    async fn generate_anthropic(
        &self,
        credential: CallCredential,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
        reuse: bool,
    ) -> Result<(ModelGenerateResponse, bool), String> {
        let api_key = self.key_required(&credential, "ANTHROPIC_API_KEY", "anthropic")?;
        let response = self
            .client
            .post(join_base_url(&credential.base_url, "/v1/messages"))
            .header("content-type", "application/json")
            .header("x-api-key", api_key)
            .header("anthropic-version", ANTHROPIC_API_VERSION)
            .json(&build_anthropic_body(config, request, reuse)?)
            .send()
            .await
            .map_err(|error| transport_error("Anthropic", "request", error))?;
        credential.observe("anthropic", &response);
        let payload = response_payload(
            response,
            "Anthropic",
            credential.api_key.as_deref(),
            request_contains_images(request),
        )
        .await?;
        Ok((
            parse_anthropic_response(&payload)?,
            json_usage_complete(&payload, "anthropic"),
        ))
    }

    async fn generate_google(
        &self,
        credential: CallCredential,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
    ) -> Result<(ModelGenerateResponse, bool), String> {
        let api_key = self.key_required(&credential, "GOOGLE_API_KEY", "google")?;
        let endpoint = format!(
            "{}/v1beta/models/{}:generateContent",
            credential.base_url.trim_end_matches('/'),
            config.model
        );
        let response = self
            .client
            .post(endpoint)
            .header("content-type", "application/json")
            .header("x-goog-api-key", api_key)
            .json(&build_google_body(config, request)?)
            .send()
            .await
            .map_err(|error| transport_error("Google", "request", error))?;
        let payload = response_payload(
            response,
            "Google",
            credential.api_key.as_deref(),
            request_contains_images(request),
        )
        .await?;
        Ok((
            parse_google_response(&payload)?,
            json_usage_complete(&payload, "google"),
        ))
    }

    async fn generate_openai_compatible(
        &self,
        provider: &ProviderDefinition,
        endpoint: String,
        credential: &CallCredential,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
        shape: OpenAiRequestShape,
    ) -> Result<(ModelGenerateResponse, bool), String> {
        let provider_name = provider.label;
        let api_key = credential.api_key.as_deref();
        let mut body = build_openai_compatible_body(config, request)?;
        shape_openai_body(&mut body, shape, request);
        let mut builder = self
            .client
            .post(endpoint)
            .header("content-type", "application/json")
            .json(&body);
        if let Some(api_key) = api_key {
            builder = builder.bearer_auth(api_key);
        }
        let response = builder
            .send()
            .await
            .map_err(|error| transport_error(provider_name, "request", error))?;
        credential.observe(provider.id, &response);
        let payload = response_payload(
            response,
            provider_name,
            api_key,
            request_contains_images(request),
        )
        .await?;
        Ok((
            parse_openai_compatible_response(&payload, provider_name)?,
            json_usage_complete(&payload, "openai"),
        ))
    }

    async fn generate_ollama_native(
        &self,
        credential: &CallCredential,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
    ) -> Result<(ModelGenerateResponse, bool), String> {
        let mut builder = self
            .client
            .post(ollama_native_endpoint(&credential.base_url))
            .header("content-type", "application/json")
            .json(&build_ollama_body(config, request)?);
        if let Some(api_key) = credential
            .api_key
            .as_deref()
            .filter(|key| !key.trim().is_empty())
        {
            builder = builder.bearer_auth(api_key);
        }
        let response = builder
            .send()
            .await
            .map_err(|error| transport_error("Ollama", "request", error))?;
        let payload = response_payload(
            response,
            "Ollama",
            credential.api_key.as_deref(),
            request_contains_images(request),
        )
        .await?;
        Ok((
            parse_ollama_response(&payload)?,
            json_usage_complete(&payload, "ollama"),
        ))
    }

    async fn stream_anthropic(
        &self,
        credential: CallCredential,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
        sink: &dyn ModelStreamSink,
        reuse: bool,
    ) -> Result<(), String> {
        let api_key = self.key_required(&credential, "ANTHROPIC_API_KEY", "anthropic")?;
        let mut retried = false;
        loop {
            let mut attempt =
                PreparedAttempt::new(self.execution.as_ref(), config, request).await?;
            let observed = attempt.sink(sink);
            let request = &attempt.request;
            let result = attempt
                .bounded(async {
                    let sink: &dyn ModelStreamSink = &observed;
                    let mut body = build_anthropic_body(config, request, reuse)?;
                    body["stream"] = serde_json::Value::Bool(true);
                    let response = self
                        .stream_client
                        .post(join_base_url(&credential.base_url, "/v1/messages"))
                        .header("content-type", "application/json")
                        .header("x-api-key", &api_key)
                        .header("anthropic-version", ANTHROPIC_API_VERSION)
                        .json(&body)
                        .send()
                        .await
                        .map_err(|error| {
                            after_retry(
                                retried,
                                transport_error("Anthropic", "stream request", error),
                            )
                        })?;
                    credential.observe("anthropic", &response);
                    if response.status().is_success() {
                        let mut model = ResponseModel::for_call(self.execution.as_ref(), config);
                        if is_json_response(&response) {
                            let payload = response_payload(
                                response,
                                "Anthropic",
                                Some(&api_key),
                                request_contains_images(request),
                            )
                            .await?;
                            let parsed = parse_anthropic_response(&payload)?;
                            model.observe(payload.get("model"));
                            model.emit("anthropic", sink).await?;
                            return emit_final(
                                sink,
                                parsed,
                                json_usage_complete(&payload, "anthropic"),
                            )
                            .await
                            .map(|()| StreamAttempt::Done);
                        }
                        return consume_anthropic_sse(
                            response,
                            sink,
                            request_contains_images(request),
                            model,
                        )
                        .await
                        .map(|()| StreamAttempt::Done);
                    }
                    let status = response.status();
                    let error = response_payload(
                        response,
                        "Anthropic",
                        Some(&api_key),
                        request_contains_images(request),
                    )
                    .await
                    .unwrap_err();
                    match retry_wait(config, retried, status, &error) {
                        Some(wait) => Ok(StreamAttempt::Retry(wait)),
                        None => Err(after_retry(retried, error)),
                    }
                })
                .await;
            drop(observed);
            attempt.finish(&result).await;
            match result {
                Ok(StreamAttempt::Retry(wait)) => {
                    self.pause_before_retry(wait).await?;
                    retried = true;
                }
                result => return result.map(|_| ()),
            }
        }
    }

    async fn stream_openai_compatible(
        &self,
        provider: &ProviderDefinition,
        endpoint: String,
        credential: &CallCredential,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
        sink: &dyn ModelStreamSink,
        shape: OpenAiRequestShape,
    ) -> Result<(), String> {
        let provider_name = provider.label;
        let api_key = credential.api_key.as_deref();
        let route = (endpoint, config.model.clone());
        let endpoint = &route.0;
        let mut ask_usage = shape.stream_usage && !self.refused_usage().contains(&route);
        let mut usage_refused = false;
        let mut retried = false;
        loop {
            let mut attempt =
                PreparedAttempt::new(self.execution.as_ref(), config, request).await?;
            let observed = attempt.sink(sink);
            let request = &attempt.request;
            // Token counts are optional and the reply is not. A refused request
            // produced nothing, so it is sent again without the field inside the
            // same attempt; `bounded` still rechecks authority before each send.
            let result = loop {
                let result = attempt
                    .bounded(async {
                        let sink: &dyn ModelStreamSink = &observed;
                        let mut body = build_openai_compatible_body(config, request)?;
                        shape_openai_body(&mut body, shape, request);
                        body["stream"] = serde_json::Value::Bool(true);
                        if ask_usage {
                            body["stream_options"] = serde_json::json!({ "include_usage": true });
                        }
                        let mut builder = self
                            .stream_client
                            .post(endpoint)
                            .header("content-type", "application/json")
                            .json(&body);
                        if let Some(api_key) = api_key {
                            builder = builder.bearer_auth(api_key);
                        }
                        let response = builder.send().await.map_err(|error| {
                            after_retry(
                                retried,
                                transport_error(provider_name, "stream request", error),
                            )
                        })?;
                        credential.observe(provider.id, &response);
                        if response.status().is_success() {
                            if usage_refused {
                                self.refused_usage().insert(route.clone());
                            }
                            let mut model =
                                ResponseModel::for_call(self.execution.as_ref(), config);
                            if is_json_response(&response) {
                                let payload = response_payload(
                                    response,
                                    provider_name,
                                    api_key,
                                    request_contains_images(request),
                                )
                                .await?;
                                let parsed =
                                    parse_openai_compatible_response(&payload, provider_name)?;
                                model.observe(payload.get("model"));
                                model.emit(provider.id, sink).await?;
                                return emit_final(
                                    sink,
                                    parsed,
                                    json_usage_complete(&payload, "openai"),
                                )
                                .await
                                .map(|()| StreamAttempt::Done);
                            }
                            return consume_openai_sse(
                                response,
                                sink,
                                provider,
                                request_contains_images(request),
                                model,
                            )
                            .await
                            .map(|()| StreamAttempt::Done);
                        }
                        // Servers word this refusal differently, so any "invalid
                        // request" answer counts. If something else was wrong,
                        // the second answer says so.
                        if ask_usage
                            && shape.stream_usage_may_be_refused
                            && matches!(response.status().as_u16(), 400 | 422)
                        {
                            return Ok(StreamAttempt::UsageRefused);
                        }
                        let status = response.status();
                        let error = response_payload(
                            response,
                            provider_name,
                            api_key,
                            request_contains_images(request),
                        )
                        .await
                        .unwrap_err();
                        match retry_wait(config, retried, status, &error) {
                            Some(wait) => Ok(StreamAttempt::Retry(wait)),
                            None => Err(after_retry(retried, error)),
                        }
                    })
                    .await;
                match result {
                    Ok(StreamAttempt::UsageRefused) => {
                        ask_usage = false;
                        usage_refused = true;
                    }
                    result => break result,
                }
            };
            drop(observed);
            attempt.finish(&result).await;
            match result {
                Ok(StreamAttempt::Retry(wait)) => {
                    self.pause_before_retry(wait).await?;
                    retried = true;
                }
                result => return result.map(|_| ()),
            }
        }
    }

    async fn stream_google(
        &self,
        credential: CallCredential,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
        sink: &dyn ModelStreamSink,
    ) -> Result<(), String> {
        let api_key = self.key_required(&credential, "GOOGLE_API_KEY", "google")?;
        let endpoint = format!(
            "{}/v1beta/models/{}:streamGenerateContent?alt=sse",
            credential.base_url.trim_end_matches('/'),
            config.model
        );
        let mut retried = false;
        loop {
            let mut attempt =
                PreparedAttempt::new(self.execution.as_ref(), config, request).await?;
            let observed = attempt.sink(sink);
            let request = &attempt.request;
            let result = attempt
                .bounded(async {
                    let sink: &dyn ModelStreamSink = &observed;
                    let response = self
                        .stream_client
                        .post(&endpoint)
                        .header("content-type", "application/json")
                        .header("x-goog-api-key", &api_key)
                        .json(&build_google_body(config, request)?)
                        .send()
                        .await
                        .map_err(|error| {
                            after_retry(retried, transport_error("Google", "stream request", error))
                        })?;
                    if response.status().is_success() {
                        if is_json_response(&response) {
                            let payload = response_payload(
                                response,
                                "Google",
                                Some(&api_key),
                                request_contains_images(request),
                            )
                            .await?;
                            return emit_final(
                                sink,
                                parse_google_response(&payload)?,
                                json_usage_complete(&payload, "google"),
                            )
                            .await
                            .map(|()| StreamAttempt::Done);
                        }
                        return consume_google_sse(
                            response,
                            sink,
                            &api_key,
                            request_contains_images(request),
                        )
                        .await
                        .map(|()| StreamAttempt::Done);
                    }
                    let status = response.status();
                    let error = response_payload(
                        response,
                        "Google",
                        Some(&api_key),
                        request_contains_images(request),
                    )
                    .await
                    .unwrap_err();
                    match retry_wait(config, retried, status, &error) {
                        Some(wait) => Ok(StreamAttempt::Retry(wait)),
                        None => Err(after_retry(retried, error)),
                    }
                })
                .await;
            drop(observed);
            attempt.finish(&result).await;
            match result {
                Ok(StreamAttempt::Retry(wait)) => {
                    self.pause_before_retry(wait).await?;
                    retried = true;
                }
                result => return result.map(|_| ()),
            }
        }
    }

    async fn stream_ollama_native(
        &self,
        credential: &CallCredential,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
        sink: &dyn ModelStreamSink,
    ) -> Result<(), String> {
        let mut attempt = PreparedAttempt::new(self.execution.as_ref(), config, request).await?;
        let observed = attempt.sink(sink);
        let request = &attempt.request;
        let result = attempt
            .bounded(async {
                let sink: &dyn ModelStreamSink = &observed;
                let mut body = build_ollama_body(config, request)?;
                body["stream"] = serde_json::Value::Bool(true);
                let api_key = credential
                    .api_key
                    .as_deref()
                    .filter(|key| !key.trim().is_empty());
                let mut builder = self
                    .stream_client
                    .post(ollama_native_endpoint(&credential.base_url))
                    .header("content-type", "application/json")
                    .json(&body);
                if let Some(api_key) = api_key {
                    builder = builder.bearer_auth(api_key);
                }
                let response = builder
                    .send()
                    .await
                    .map_err(|error| transport_error("Ollama", "stream request", error))?;
                if !response.status().is_success() {
                    return Err(response_payload(
                        response,
                        "Ollama",
                        api_key,
                        request_contains_images(request),
                    )
                    .await
                    .unwrap_err());
                }
                if is_json_response(&response) {
                    let payload = response_payload(
                        response,
                        "Ollama",
                        api_key,
                        request_contains_images(request),
                    )
                    .await?;
                    return emit_final(
                        sink,
                        parse_ollama_response(&payload)?,
                        json_usage_complete(&payload, "ollama"),
                    )
                    .await;
                }
                consume_ollama_ndjson(response, sink, request_contains_images(request)).await
            })
            .await;
        drop(observed);
        attempt.finish(&result).await;
        result
    }
}

impl ProviderModelAdapter {
    async fn generate_inner(
        &self,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
    ) -> Result<(ModelGenerateResponse, bool), String> {
        let requested = config
            .provider
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .unwrap_or("deterministic")
            .to_ascii_lowercase();
        let entry = resolve_provider(&requested)
            .ok_or_else(|| format!("unknown model provider: {requested}"))?;
        let definition = &entry.definition;
        let credential = self.credential_for(definition.id, definition.default_base_url);
        self.with_key_rotation(
            definition,
            &credential,
            || true,
            |credential| self.generate_with(&entry, credential, config, request),
        )
        .await
    }

    async fn generate_with(
        &self,
        entry: &crate::catalog::CatalogEntry,
        credential: CallCredential,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
    ) -> Result<(ModelGenerateResponse, bool), String> {
        let definition = &entry.definition;
        match entry.kind {
            ProviderKind::Anthropic => {
                let reuse = is_default_endpoint(definition, &credential.base_url);
                self.generate_anthropic(credential, config, request, reuse)
                    .await
            }
            ProviderKind::Google => self.generate_google(credential, config, request).await,
            ProviderKind::OpenAiCompatible => {
                if definition.requires_key {
                    self.key_required(
                        &credential,
                        definition
                            .api_key_envs
                            .first()
                            .copied()
                            .unwrap_or("API_KEY"),
                        definition.label,
                    )?;
                }
                if definition.id == "ollama" && config.tools.as_ref().is_none_or(Vec::is_empty) {
                    return self
                        .generate_ollama_native(&credential, config, request)
                        .await;
                }
                self.generate_openai_compatible(
                    definition,
                    join_base_url(&credential.base_url, "/chat/completions"),
                    &credential,
                    config,
                    request,
                    openai_request_shape(definition, &credential.base_url, &config.model),
                )
                .await
            }
        }
    }

    async fn stream_inner(
        &self,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
        sink: &dyn ModelStreamSink,
    ) -> Result<(), String> {
        let requested = config
            .provider
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .unwrap_or("deterministic")
            .to_ascii_lowercase();
        let entry = resolve_provider(&requested)
            .ok_or_else(|| format!("unknown model provider: {requested}"))?;
        let definition = &entry.definition;
        let credential = self.credential_for(definition.id, definition.default_base_url);
        // Another key may only take over a stream that has not yet told the
        // consumer anything, or the reply would repeat or mix two answers.
        let counted = FrameCountingSink {
            inner: sink,
            frames: AtomicUsize::new(0),
        };
        self.with_key_rotation(
            definition,
            &credential,
            || counted.frames.load(Ordering::SeqCst) == 0,
            |credential| self.stream_with(&entry, credential, config, request, &counted),
        )
        .await
    }

    async fn stream_with(
        &self,
        entry: &crate::catalog::CatalogEntry,
        credential: CallCredential,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
        sink: &dyn ModelStreamSink,
    ) -> Result<(), String> {
        let definition = &entry.definition;
        match entry.kind {
            ProviderKind::Anthropic => {
                let reuse = is_default_endpoint(definition, &credential.base_url);
                self.stream_anthropic(credential, config, request, sink, reuse)
                    .await
            }
            ProviderKind::Google => self.stream_google(credential, config, request, sink).await,
            ProviderKind::OpenAiCompatible => {
                if definition.requires_key {
                    self.key_required(
                        &credential,
                        definition
                            .api_key_envs
                            .first()
                            .copied()
                            .unwrap_or("API_KEY"),
                        definition.label,
                    )?;
                }
                if definition.id == "ollama" && config.tools.as_ref().is_none_or(Vec::is_empty) {
                    return self
                        .stream_ollama_native(&credential, config, request, sink)
                        .await;
                }
                self.stream_openai_compatible(
                    definition,
                    join_base_url(&credential.base_url, "/chat/completions"),
                    &credential,
                    config,
                    request,
                    sink,
                    openai_request_shape(definition, &credential.base_url, &config.model),
                )
                .await
            }
        }
    }

    /// Runs `attempt` with a key from the key source. A failure that blames the
    /// key (rate limit, auth, billing) is reported and the attempt repeats with
    /// the next untried pick, at most once per distinct key the source hands
    /// out. When the source holds keys but every one rests, nothing is sent and
    /// the error says why and until when (`every_key_resting`).
    /// Without a key source, or when it has no key for the provider, the one
    /// attempt runs with the configured credential, exactly as before.
    async fn with_key_rotation<T, Fut>(
        &self,
        definition: &ProviderDefinition,
        credential: &CallCredential,
        may_rotate: impl Fn() -> bool,
        mut attempt: impl FnMut(CallCredential) -> Fut,
    ) -> Result<T, String>
    where
        Fut: std::future::Future<Output = Result<T, String>>,
    {
        let Some(source) = self.config.key_source.as_deref() else {
            return attempt(credential.clone()).await;
        };
        let provider = definition.id;
        let mut tried: Vec<String> = Vec::new();
        let mut last_error: Option<String> = None;
        loop {
            let picked = source
                .pick_untried(provider, &tried)
                .filter(|(key_id, _)| !tried.contains(key_id));
            let Some((key_id, key)) = picked else {
                return match last_error {
                    Some(error) => Err(error),
                    // The source holds keys for this provider but none is
                    // ready: send nothing (the configured credential may be
                    // that very key, resting) and report why, so fallback
                    // can engage.
                    None if source.holds_keys(provider) => Err(every_key_resting(
                        definition.label,
                        source.resting(provider),
                    )),
                    None => attempt(credential.clone()).await,
                };
            };
            tried.push(key_id.clone());
            let mut keyed = credential.clone();
            keyed.api_key = Some(key);
            keyed.limits = source.rate_limits(provider, &key_id);
            match attempt(keyed).await {
                Ok(value) => {
                    source.report(provider, &key_id, None);
                    return Ok(value);
                }
                Err(error) => {
                    let failure = classify_model_error(&error);
                    source.report(provider, &key_id, Some(&failure));
                    if failure.kind.rotates_key() && may_rotate() {
                        last_error = Some(error);
                        continue;
                    }
                    return Err(error);
                }
            }
        }
    }
}

/// The error for a call whose keys all rest: the status matches the cause
/// (402 out of credit, 401 key rejected, 429 rate limited) and says until when,
/// so it classifies as that cause with a retry hint. Without a cause, a 429.
fn every_key_resting(label: &str, resting: Option<crate::KeysResting>) -> String {
    let Some(resting) = resting else {
        return format!("{label} API error (429): every key is resting");
    };
    let (status, cause) = match resting.kind {
        ModelFailureKind::Billing => (402, "out of credit"),
        ModelFailureKind::AuthFailed => (401, "key rejected"),
        _ => (429, "rate limited"),
    };
    let until = resting
        .ready_at
        .map(|at| format!(" until {at}"))
        .unwrap_or_default();
    format!(
        "{label} API error ({status}): every key is resting \u{2014} {cause}{until} (retry after {}s)",
        resting.ready_in_s.max(1)
    )
}

/// Counts the frames a stream attempt has handed to the consumer.
struct FrameCountingSink<'a> {
    inner: &'a dyn ModelStreamSink,
    frames: AtomicUsize,
}

#[async_trait]
impl ModelStreamSink for FrameCountingSink<'_> {
    async fn emit(&self, frame: ModelStreamFrame) -> Result<(), String> {
        self.frames.fetch_add(1, Ordering::SeqCst);
        self.inner.emit(frame).await
    }
    async fn complete_usage(&self, usage: anima_core::TokenUsage) -> Result<(), String> {
        self.inner.complete_usage(usage).await
    }
}

#[async_trait]
impl ModelAdapter for ProviderModelAdapter {
    fn provider(&self) -> &str {
        "providers"
    }

    async fn generate_controlled(
        &self,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
        context: &ModelCallContext,
    ) -> Result<ModelGenerateResponse, String> {
        let sink = ControlledFinal(std::sync::Mutex::new(None));
        self.stream_controlled(config, request, &sink, context)
            .await?;
        sink.0
            .into_inner()
            .map_err(|_| "Provider response unavailable")?
            .ok_or("Provider stream ended without a final response".into())
    }

    async fn stream_controlled(
        &self,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
        sink: &dyn ModelStreamSink,
        context: &ModelCallContext,
    ) -> Result<(), String> {
        context.check_live()?;
        let mut adapter = self.clone();
        adapter.execution = Some(context.clone());
        adapter.stream(config, request, sink).await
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
        self.generate_inner(config, request)
            .await
            .map_err(|error| request_error(error, request_contains_images(request)))
    }

    async fn stream(
        &self,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
        sink: &dyn ModelStreamSink,
    ) -> Result<(), String> {
        self.stream_inner(config, request, sink)
            .await
            .map_err(|error| request_error(error, request_contains_images(request)))
    }
}

struct ControlledFinal(std::sync::Mutex<Option<ModelGenerateResponse>>);
#[async_trait]
impl ModelStreamSink for ControlledFinal {
    async fn emit(&self, frame: ModelStreamFrame) -> Result<(), String> {
        if let ModelStreamFrame::Final(response) = frame {
            *self.0.lock().map_err(|_| "Provider response unavailable")? = Some(response);
        }
        Ok(())
    }
}

fn retryable(status: reqwest::StatusCode) -> bool {
    status.as_u16() == 429 || status.is_server_error()
}

fn transport_retries_enabled(config: &AgentConfig) -> bool {
    config
        .settings
        .as_ref()
        .and_then(|settings| settings.max_retries)
        != Some(0)
}

const RETRY_WAIT: Duration = Duration::from_millis(250);
/// A longer wait is reported instead, so another key or model can answer sooner.
const LONGEST_RETRY_WAIT_SECS: u64 = 10;

/// How long to wait before sending a refused stream request again: as long as
/// the provider asked, or briefly when it did not say. `None` reports it now.
fn retry_wait(
    config: &AgentConfig,
    retried: bool,
    status: reqwest::StatusCode,
    error: &str,
) -> Option<Duration> {
    if retried || !transport_retries_enabled(config) || !retryable(status) {
        return None;
    }
    match classify_model_error(error).retry_after_s {
        Some(seconds) if seconds > LONGEST_RETRY_WAIT_SECS => None,
        Some(seconds) => Some(Duration::from_secs(seconds).max(RETRY_WAIT)),
        None => Some(RETRY_WAIT),
    }
}

/// A stream request retries a 429 or 5xx answer once. When that one retry also
/// fails, the call returns the second attempt's own error, marked as such.
fn after_retry(retried: bool, error: String) -> String {
    if retried {
        format!("After one retry: {error}")
    } else {
        error
    }
}

async fn response_payload(
    response: reqwest::Response,
    provider: &str,
    api_key: Option<&str>,
    image_request: bool,
) -> Result<serde_json::Value, String> {
    let status = response.status();
    let headers = response.headers().clone();
    // Never read an upstream diagnostic body for an image-bearing request.
    if image_request && !status.is_success() {
        return Err(with_retry_hint(
            format!(
                "{provider} API error ({}): {IMAGE_REQUEST_FAILED}",
                status.as_u16()
            ),
            &headers,
        ));
    }
    let text = response
        .text()
        .await
        .map_err(|error| transport_error(provider, "response read", error))?;
    if !status.is_success() {
        return Err(with_retry_hint(
            format!(
                "{provider} API error ({}): {}",
                status.as_u16(),
                sanitize_upstream_body(&text, api_key)
            ),
            &headers,
        ));
    }
    serde_json::from_str(&text)
        .map_err(|error| format!("{provider} response parse failed: {error}"))
}

pub(crate) fn sanitize_upstream_body(body: &str, api_key: Option<&str>) -> String {
    if crate::attachments::image_payload_error(body) {
        return "[image payload redacted]".into();
    }
    let redacted = api_key
        .filter(|key| !key.is_empty())
        .map_or_else(|| body.to_owned(), |key| body.replace(key, "[REDACTED]"));
    redacted.chars().take(1_024).collect()
}

fn join_base_url(base_url: &str, path: &str) -> String {
    format!("{}{}", base_url.trim_end_matches('/'), path)
}

fn ollama_native_endpoint(base_url: &str) -> String {
    let trimmed = base_url.trim_end_matches('/');
    join_base_url(trimmed.strip_suffix("/v1").unwrap_or(trimmed), "/api/chat")
}
