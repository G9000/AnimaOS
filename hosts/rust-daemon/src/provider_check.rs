//! Proves a provider answers: one tiny completion through the adapter real runs
//! use, and a look at which local model servers are up.
//!
//! A check leaves nothing behind. It creates no agent, session or usage record,
//! and it draws keys from a detached copy of the pool, so a rejected key is not
//! put to rest (or written to the key file) because the owner tried it.
//! Upstream error text is only read to pick a reason; it never reaches the
//! caller, because it can hold provider response bodies.
#[cfg(test)]
mod tests;

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anima_core::{
    classify_model_error, AgentConfig, Content, Message, MessageRole, ModelAdapter,
    ModelFailureKind, ModelGenerateRequest, ModelGenerateResponse, ModelStopReason,
    ModelStreamFrame, ModelStreamSink,
};
use anima_model_adapters::{provider_definitions, ProviderAdapterConfig, ProviderDefinition};
use async_trait::async_trait;
use serde::Serialize;
use tokio_util::sync::CancellationToken;

use crate::chatgpt_auth::ChatGptAuth;
use crate::profile_owner::ProfileOwner;
use crate::provider_keys::KeyPool;
use crate::runtime_model::{canonical_provider, is_mock_provider, RuntimeModelAdapter};

/// Long enough for a local server to load a model it has not used yet.
const CHECK_TIMEOUT: Duration = Duration::from_secs(60);
const PROBE_TIMEOUT: Duration = Duration::from_millis(1_500);
const MAX_PROBE_BYTES: usize = 1_048_576;
/// The longest model name a check takes or a local server may list.
pub(crate) const MAX_MODEL_CHARS: usize = 200;
/// Room for a hosted reasoning model to think before its first word.
const HOSTED_OUTPUT_TOKENS: u32 = 1_024;
/// Smaller, so a slow computer reaches the cap before the timeout. Reaching it
/// while still thinking counts as an answer.
const LOCAL_OUTPUT_TOKENS: u32 = 256;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, utoipa::ToSchema)]
#[serde(rename_all = "lowercase")]
pub(crate) enum CheckReason {
    Auth,
    Unreachable,
    Model,
    Quota,
    Timeout,
    Other,
}

#[derive(Debug)]
pub(crate) struct CheckFailure {
    pub reason: CheckReason,
    /// One plain sentence for the owner.
    pub message: String,
}

#[derive(Debug)]
pub(crate) struct CheckOutcome {
    pub latency: Duration,
    pub result: Result<(), CheckFailure>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, utoipa::ToSchema)]
pub(crate) struct LocalServer {
    pub id: String,
    pub label: String,
    /// Whether a model server answered with its model list.
    pub running: bool,
    /// Models that can chat, as the server names them.
    pub models: Vec<String>,
}

/// What a check borrows from the daemon.
pub(crate) struct CheckContext {
    pub keys: KeyPool,
    pub chatgpt: ChatGptAuth,
    pub owner: Option<ProfileOwner>,
}

/// The shared checker: provider settings and one turn per provider.
#[derive(Clone)]
pub(crate) struct ProviderChecks {
    config: Arc<ProviderAdapterConfig>,
    timeout: Duration,
    turns: Arc<Mutex<BTreeMap<String, Arc<tokio::sync::Mutex<()>>>>>,
}

impl ProviderChecks {
    pub(crate) fn from_env() -> Self {
        Self::new(
            crate::runtime_model::provider_config_from_env(),
            CHECK_TIMEOUT,
        )
    }

    fn new(config: ProviderAdapterConfig, timeout: Duration) -> Self {
        Self {
            config: Arc::new(config),
            timeout,
            turns: Arc::default(),
        }
    }

    #[cfg(test)]
    pub(crate) fn for_test(config: ProviderAdapterConfig, timeout: Duration) -> Self {
        Self::new(config, timeout)
    }

    /// The id a check of `provider` (an id or alias) runs as, or `None` for a
    /// provider the owner cannot choose.
    pub(crate) fn known(provider: &str) -> Option<String> {
        let provider = canonical_provider(provider);
        (provider == "chatgpt" || is_mock_provider(&provider) || definition(&provider).is_some())
            .then_some(provider)
    }

    /// Asks `model` for one word. `provider` comes from `known`. A second check
    /// of the same provider waits for the first.
    pub(crate) async fn check(
        &self,
        provider: &str,
        model: &str,
        context: CheckContext,
    ) -> CheckOutcome {
        let turn = {
            let mut turns = self.turns.lock().unwrap_or_else(|held| held.into_inner());
            Arc::clone(turns.entry(provider.to_owned()).or_default())
        };
        let _turn = turn.lock().await;

        // Keys rest after a failed run. The copy's keys are all awake, so a
        // check always asks the provider and a fix is seen at once.
        let trial = context.keys.detached(provider);
        let mut config = self.config.as_ref().clone();
        config.key_source = Some(Arc::new(trial.clone()));
        let started = Instant::now();
        let result = match RuntimeModelAdapter::try_from_config(config, context.chatgpt) {
            Ok(adapter) => {
                let adapter = crate::owned_model::bind(Arc::new(adapter), context.owner);
                self.ask(adapter.as_ref(), provider, model).await
            }
            Err(error) => Err(Problem::Failed(error)),
        };
        let latency = started.elapsed();
        if result.is_ok() {
            wake_proven_key(&context.keys, &trial, provider);
        }
        CheckOutcome {
            latency,
            result: result.map_err(|problem| self.explain(provider, &problem)),
        }
    }

    async fn ask(
        &self,
        adapter: &dyn ModelAdapter,
        provider: &str,
        model: &str,
    ) -> Result<(), Problem> {
        let local = definition(provider).is_some_and(|definition| !definition.requires_key);
        let (config, request) = question(provider, model, local);
        let reply = ReplySink::default();
        // The first word is the proof, so the call ends there.
        let finished = tokio::select! {
            biased;
            () = reply.spoke.cancelled() => return Ok(()),
            result = adapter.stream(&config, &request, &reply) => result,
            () = tokio::time::sleep(self.timeout) => return Err(Problem::TimedOut),
        };
        if reply.spoke.is_cancelled() {
            return Ok(());
        }
        finished
            .map_err(|error| {
                if error.to_ascii_lowercase().contains(OUT_OF_ROOM) {
                    Problem::OutOfRoom
                } else {
                    Problem::Failed(error)
                }
            })
            .and_then(|()| reply.verdict())
            .or_else(|problem| match problem {
                // It ran until the cap without a word: still thinking, not broken.
                Problem::OutOfRoom => Ok(()),
                problem => Err(problem),
            })
    }

    fn explain(&self, provider: &str, problem: &Problem) -> CheckFailure {
        let place = match definition(provider) {
            _ if provider == "chatgpt" => Place::ChatGpt,
            Some(definition) if !definition.requires_key => Place::Local {
                this_computer: is_loopback_url(&self.base_url(definition)),
            },
            _ => Place::Hosted,
        };
        let (reason, message) = describe(&short_name(provider), place, problem);
        CheckFailure { reason, message }
    }

    fn base_url(&self, definition: &ProviderDefinition) -> String {
        self.config
            .providers
            .get(definition.id)
            .map_or(definition.default_base_url, |credential| {
                credential.base_url.as_str()
            })
            .to_owned()
    }

    /// Every provider that needs no key, with whether its server is up. The
    /// addresses are the daemon's own settings, never a caller's.
    pub(crate) async fn local_servers(&self, keys: &KeyPool) -> Vec<LocalServer> {
        let probes = provider_definitions()
            .iter()
            .filter(|definition| !definition.requires_key)
            .map(|definition| async move {
                let models = self.probe(definition, keys).await;
                LocalServer {
                    id: definition.id.to_owned(),
                    label: definition.label.to_owned(),
                    running: models.is_some(),
                    models: models.unwrap_or_default(),
                }
            });
        futures::future::join_all(probes).await
    }

    /// The server's models, or `None` when nothing there answers with a model
    /// list: another program on the same port is not a model server.
    async fn probe(&self, definition: &ProviderDefinition, keys: &KeyPool) -> Option<Vec<String>> {
        let base = self.base_url(definition);
        let base = base.trim_end_matches('/');
        // Ollama lists what is downloaded at its own endpoint, beside `/v1`.
        let ollama = definition.id == "ollama";
        let url = if ollama {
            format!("{}/api/tags", base.strip_suffix("/v1").unwrap_or(base))
        } else {
            format!("{base}/models")
        };
        let mut request = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(PROBE_TIMEOUT)
            .build()
            .ok()?
            .get(url);
        let key = keys
            .detached(definition.id)
            .pick(definition.id, anima_core::primitives::now_millis())
            .map(|picked| picked.key)
            .or_else(|| self.config.providers.get(definition.id)?.api_key.clone());
        if let Some(key) = key {
            request = request.bearer_auth(key);
        }
        let mut response = request.send().await.ok()?;
        if !response.status().is_success() {
            return None;
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.ok()? {
            if bytes.len() + chunk.len() > MAX_PROBE_BYTES {
                return None;
            }
            bytes.extend_from_slice(&chunk);
        }
        let body: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
        let (list, name) = if ollama {
            ("models", "name")
        } else {
            ("data", "id")
        };
        Some(
            body.get(list)?
                .as_array()?
                .iter()
                .filter(|model| !only_embeds(model, name))
                .filter_map(|model| model.get(name)?.as_str())
                .filter(|id| !id.trim().is_empty() && id.chars().count() <= MAX_MODEL_CHARS)
                .map(str::to_owned)
                .collect(),
        )
    }
}

/// Embedding models are listed beside chat models but cannot answer.
fn only_embeds(model: &serde_json::Value, name: &str) -> bool {
    let text = |value: Option<&serde_json::Value>| {
        value
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default()
            .to_ascii_lowercase()
    };
    text(model.get(name)).contains("embed")
        || text(model.pointer("/details/family")).contains("bert")
}

/// When every real key rests, runs are refused without asking the provider.
/// The key that just answered is good, so runs may use it again.
fn wake_proven_key(keys: &KeyPool, trial: &KeyPool, provider: &str) {
    let now = anima_core::primitives::now_millis();
    if keys.resting_state(provider, now).is_none() {
        return;
    }
    if let Some(key_id) = trial.last_picked(provider) {
        // The owner may have removed the key meanwhile; then there is none to wake.
        let _ = keys.wake(provider, &key_id, now);
    }
}

fn definition(provider: &str) -> Option<&'static ProviderDefinition> {
    provider_definitions()
        .iter()
        .find(|definition| definition.id == provider)
}

/// The catalog label without its note: `Ollama (local)` reads as `Ollama`.
fn short_name(provider: &str) -> String {
    match definition(provider) {
        Some(definition) => definition
            .label
            .split(" (")
            .next()
            .unwrap_or(definition.label)
            .to_owned(),
        None if provider == "chatgpt" => "ChatGPT".to_owned(),
        None => "The test model".to_owned(),
    }
}

fn is_loopback_url(url: &str) -> bool {
    reqwest::Url::parse(url).is_ok_and(|url| {
        url.host_str().is_some_and(|host| {
            host.eq_ignore_ascii_case("localhost")
                || host
                    .trim_matches(['[', ']'])
                    .parse::<std::net::IpAddr>()
                    .is_ok_and(|ip| ip.is_loopback())
        })
    })
}

fn question(provider: &str, model: &str, local: bool) -> (AgentConfig, ModelGenerateRequest) {
    let system = "Reply with one short word.".to_owned();
    let config = AgentConfig {
        name: "provider check".into(),
        model: model.to_owned(),
        bio: None,
        lore: None,
        knowledge: None,
        topics: None,
        adjectives: None,
        style: None,
        provider: Some(provider.to_owned()),
        system: Some(system.clone()),
        tools: None,
        plugins: None,
        settings: None,
        fallbacks: Vec::new(),
    };
    let request = ModelGenerateRequest {
        system,
        messages: vec![Message {
            id: String::new(),
            agent_id: String::new(),
            room_id: String::new(),
            content: Content {
                text: "Say OK.".into(),
                attachments: None,
                metadata: None,
            },
            role: MessageRole::User,
            created_at_ms: 0,
        }],
        temperature: None,
        max_tokens: Some(if local {
            LOCAL_OUTPUT_TOKENS
        } else {
            HOSTED_OUTPUT_TOKENS
        }),
    };
    (config, request)
}

/// Notes the first visible word and keeps the final reply.
#[derive(Default)]
struct ReplySink {
    spoke: CancellationToken,
    last: Mutex<Option<ModelGenerateResponse>>,
}

impl ReplySink {
    fn verdict(&self) -> Result<(), Problem> {
        let last = self.last.lock().unwrap_or_else(|held| held.into_inner());
        match last.as_ref() {
            Some(reply) if !reply.content.text.trim().is_empty() => Ok(()),
            Some(reply) if reply.stop_reason == ModelStopReason::MaxTokens => {
                Err(Problem::OutOfRoom)
            }
            _ => Err(Problem::Empty),
        }
    }
}

#[async_trait]
impl ModelStreamSink for ReplySink {
    async fn emit(&self, frame: ModelStreamFrame) -> Result<(), String> {
        match frame {
            ModelStreamFrame::TextDelta(text) if !text.trim().is_empty() => self.spoke.cancel(),
            ModelStreamFrame::Final(reply) => {
                *self.last.lock().unwrap_or_else(|held| held.into_inner()) = Some(reply);
            }
            _ => {}
        }
        Ok(())
    }
}

enum Problem {
    TimedOut,
    Empty,
    /// The output cap was spent before any text.
    OutOfRoom,
    /// The adapter's error. Never shown: it may quote the provider.
    Failed(String),
}

#[derive(Clone, Copy)]
enum Place {
    Hosted,
    ChatGpt,
    Local { this_computer: bool },
}

/// OpenAI's 400 when reasoning alone used up the output cap.
const OUT_OF_ROOM: &str = "could not finish the message because max_tokens";
/// Rejected keys that arrive as a plain 400 (Google, xAI) or without a status.
const KEY_SIGNS: &[&str] = &[
    "api key not valid",
    "api_key_invalid",
    "incorrect api key",
    "invalid api key",
    "invalid_api_key",
    "authorization failed",
    "connect your chatgpt",
    "chatgpt is disconnected",
];
/// Unknown or unsuitable models that arrive as a plain 400 or without a status.
const MODEL_SIGNS: &[&str] = &[
    "invalid model",
    "not a valid model",
    "model not exist",
    "model does not exist",
    "unknown model",
    "unsupported_model",
    "does not support chat",
    "not a chat model",
    "selected model",
    "request or model",
];

fn describe(name: &str, place: Place, problem: &Problem) -> (CheckReason, String) {
    use CheckReason::*;
    let local = matches!(place, Place::Local { .. });
    let error = match problem {
        Problem::Failed(error) => error.as_str(),
        Problem::TimedOut => return (Timeout, timed_out(name, local)),
        Problem::Empty | Problem::OutOfRoom => {
            return (
                Other,
                format!("{name} sent back an empty reply. Try again, or choose another model."),
            )
        }
    };
    let failure = classify_model_error(error);
    let text = error.to_ascii_lowercase();
    let has = |signs: &[&str]| signs.iter().any(|sign| text.contains(sign));
    let kind = match failure.kind {
        ModelFailureKind::BadRequest | ModelFailureKind::Other if has(KEY_SIGNS) => {
            ModelFailureKind::AuthFailed
        }
        ModelFailureKind::BadRequest | ModelFailureKind::Other if has(MODEL_SIGNS) => {
            ModelFailureKind::ModelNotFound
        }
        kind => kind,
    };
    match kind {
        ModelFailureKind::AuthFailed => (
            Auth,
            match place {
                Place::ChatGpt => "Sign in to ChatGPT again, then try once more.".to_owned(),
                Place::Local { .. } => {
                    format!("{name} needs an API key, or did not accept the one it was given.")
                }
                Place::Hosted => format!("{name} did not accept this key."),
            },
        ),
        ModelFailureKind::Billing => (
            Quota,
            format!("{name} says this account has no credit left. Check your plan with {name}, then try again."),
        ),
        ModelFailureKind::RateLimited => (
            Quota,
            match place {
                Place::ChatGpt => {
                    "Your ChatGPT plan has reached its usage limit. Try again later.".to_owned()
                }
                _ => format!("{name} is limiting requests right now. Wait a minute, then try again."),
            },
        ),
        ModelFailureKind::ModelNotFound => (
            Model,
            if local {
                format!("{name} can't chat with this model. Download it in {name} first, or choose another.")
            } else {
                format!("{name} can't use this model with your account. Choose another model.")
            },
        ),
        ModelFailureKind::Transport => (
            Unreachable,
            match place {
                Place::Local { this_computer: true } => {
                    format!("{name} isn't running on this computer.")
                }
                Place::Local { .. } => {
                    format!("Anima could not reach {name}. Check that it is running.")
                }
                _ => format!(
                    "Anima could not reach {name}. Check your internet connection, then try again."
                ),
            },
        ),
        ModelFailureKind::Timeout => (Timeout, timed_out(name, local)),
        ModelFailureKind::Overloaded if local => (
            Other,
            format!("{name} could not run this model. Try a smaller model, or restart {name}."),
        ),
        ModelFailureKind::Overloaded => (
            Other,
            format!("{name} is having trouble right now. Try again in a minute."),
        ),
        // `with_key_rotation` found no key at all, so nothing was sent.
        ModelFailureKind::Other
            if failure.status.is_none() && text.contains("is not configured for host-supplied") =>
        {
            (Auth, format!("Add an API key for {name} first."))
        }
        _ => (
            Other,
            format!("{name} could not answer with this model. Try again, or choose another model."),
        ),
    }
}

fn timed_out(name: &str, local: bool) -> String {
    if local {
        format!("{name} took too long to answer. The model may still be loading, so try again or pick a smaller one.")
    } else {
        format!("{name} did not answer in time. Check your internet connection, then try again.")
    }
}
