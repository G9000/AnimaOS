//! Ephemeral, owner-only model listings. A saved key, an answered list and a
//! successful completion are separate observations.
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anima_core::primitives::now_millis;
use anima_model_adapters::{provider_definitions, ProviderDefinition};
use serde::Serialize;
use utoipa::ToSchema;

use super::{ChatGptAuth, KeyPool, LocalServer, ProviderChecks};
use crate::runtime_model::UsageLimit;

const LOCAL_TTL: Duration = Duration::from_secs(30);
const HOSTED_TTL: Duration = Duration::from_secs(300);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub(crate) enum CatalogState {
    NotConfigured,
    Configured,
    Ready,
    Empty,
    Stale,
    Resting,
    Auth,
    Limited,
    Timeout,
    Unreachable,
    Unavailable,
}

#[derive(Clone, Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CatalogModel {
    pub id: String,
    pub context_window_tokens: Option<u32>,
    pub reasoning_efforts: &'static [&'static str],
}

impl CatalogModel {
    pub(super) fn new(provider: &str, id: &str, window: Option<u32>) -> Self {
        Self {
            id: id.into(),
            context_window_tokens: window.or_else(|| {
                anima_model_adapters::model_info(provider, id).and_then(|info| info.context_window)
            }),
            reasoning_efforts: crate::chat_models::reasoning_efforts(provider, id),
        }
    }
}

#[derive(Clone, Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProviderCatalog {
    pub id: &'static str,
    pub state: CatalogState,
    pub models: Vec<CatalogModel>,
    pub suggestions: Vec<CatalogModel>,
    pub truncated: bool,
    pub checked_at_ms: Option<u64>,
    pub expires_at_ms: Option<u64>,
    pub retry_at_ms: Option<u64>,
    pub limits: Vec<UsageLimit>,
}

impl ProviderCatalog {
    fn new(id: &'static str, state: CatalogState) -> Self {
        Self {
            id,
            state,
            models: Vec::new(),
            suggestions: Vec::new(),
            truncated: false,
            checked_at_ms: None,
            expires_at_ms: None,
            retry_at_ms: None,
            limits: Vec::new(),
        }
    }

    async fn chatgpt(auth: &ChatGptAuth) -> Self {
        let mut row = Self::new("chatgpt", CatalogState::Unavailable);
        if let Ok((snapshot, limits)) = auth.models_with_limits().await {
            row.state = match snapshot.state {
                "disconnected" => CatalogState::NotConfigured,
                "unrequested" => CatalogState::Configured,
                "ready" => CatalogState::Ready,
                "empty" => CatalogState::Empty,
                "stale" => CatalogState::Stale,
                _ => CatalogState::Unavailable,
            };
            row.checked_at_ms = snapshot.fetched_at_ms;
            row.expires_at_ms = snapshot.expires_at_ms;
            row.models = snapshot
                .models
                .iter()
                .map(|model| CatalogModel::new("chatgpt", &model.id, None))
                .collect();
            row.limits = limits;
        }
        row
    }
}

#[derive(Serialize, ToSchema)]
pub(crate) struct ModelCatalog {
    pub providers: Vec<ProviderCatalog>,
}

struct Cached {
    key_id: Option<String>,
    listing: Arc<ProviderCatalog>,
}

#[derive(Default)]
struct Slot {
    refresh: tokio::sync::Mutex<()>,
    current: Mutex<Option<Cached>>,
}

impl Slot {
    fn read(&self, key_id: Option<&str>) -> Option<Arc<ProviderCatalog>> {
        let current = self.current.lock().unwrap_or_else(|held| held.into_inner());
        current
            .as_ref()
            .filter(|entry| entry.key_id.as_deref() == key_id)
            .map(|entry| entry.listing.clone())
    }

    fn publish(&self, value: Option<Cached>) {
        *self.current.lock().unwrap_or_else(|held| held.into_inner()) = value;
    }
}

#[derive(Clone, Default)]
pub(super) struct CatalogCache {
    slots: Arc<Mutex<BTreeMap<&'static str, Arc<Slot>>>>,
}

impl CatalogCache {
    fn slot(&self, provider: &'static str) -> Arc<Slot> {
        self.slots
            .lock()
            .unwrap_or_else(|held| held.into_inner())
            .entry(provider)
            .or_default()
            .clone()
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Discovery {
    Local,
    Refresh,
}

impl ProviderChecks {
    pub(crate) async fn catalog(&self, keys: &KeyPool, auth: &ChatGptAuth) -> ModelCatalog {
        let definitions = provider_definitions();
        let local = definitions
            .iter()
            .filter(|definition| !definition.requires_key)
            .map(|definition| self.provider_catalog(definition, keys, Discovery::Local));
        // Read saved accounts after local I/O so a disconnected account cannot linger during a probe.
        let mut providers = futures::future::join_all(local).await;
        let subscription = ProviderCatalog::chatgpt(auth).await;
        for definition in definitions
            .iter()
            .filter(|definition| definition.requires_key)
        {
            providers.push(
                self.provider_catalog(definition, keys, Discovery::Local)
                    .await,
            );
        }
        providers.push(subscription);
        ModelCatalog { providers }
    }

    pub(crate) async fn provider_catalog(
        &self,
        definition: &'static ProviderDefinition,
        keys: &KeyPool,
        mode: Discovery,
    ) -> ProviderCatalog {
        let id = definition.id;
        let slot = self.catalog_cache.slot(id);
        let _refresh = if mode == Discovery::Refresh || !definition.requires_key {
            Some(slot.refresh.lock().await)
        } else {
            None
        };
        let now = now_millis();
        if let Some((_, retry)) = keys.resting_state(id, now) {
            let mut row = ProviderCatalog::new(id, CatalogState::Resting);
            row.retry_at_ms = Some(retry);
            row.expires_at_ms = Some(retry);
            row.limits = keys.usage_limits(id);
            return row;
        }
        let picked = keys.discovery_key(id, now);
        let key = picked
            .as_ref()
            .map(|p| p.key.as_str())
            .or_else(|| self.config.providers.get(id)?.api_key.as_deref());
        let key_id = picked.as_ref().map(|p| p.id.as_str());
        if definition.requires_key && key.is_none() {
            return ProviderCatalog::new(id, CatalogState::NotConfigured);
        }
        let cached = slot.read(key_id);
        let fresh = cached
            .as_ref()
            .and_then(|entry| entry.expires_at_ms)
            .is_some_and(|expiry| now < expiry);
        let mut row = ProviderCatalog::new(id, CatalogState::Configured);
        if mode == Discovery::Refresh || (!definition.requires_key && !fresh) {
            let result = self.discover(definition, key).await;
            if keys
                .discovery_key(id, now_millis())
                .as_ref()
                .map(|p| p.id.as_str())
                != key_id
            {
                slot.publish(None);
                return ProviderCatalog::new(id, CatalogState::Unavailable);
            }
            match result {
                Ok(listing) => {
                    row.state = if listing.models.is_empty() {
                        CatalogState::Empty
                    } else {
                        CatalogState::Ready
                    };
                    row.models = listing.models;
                    row.truncated = listing.truncated;
                }
                Err(error) => row.state = error,
            }
            let ttl = if definition.requires_key {
                HOSTED_TTL
            } else {
                LOCAL_TTL
            };
            let checked = now_millis();
            row.checked_at_ms = Some(checked);
            row.expires_at_ms = Some(checked.saturating_add(ttl.as_millis() as u64));
            slot.publish(Some(Cached {
                key_id: key_id.map(str::to_owned),
                listing: Arc::new(row.clone()),
            }));
        } else if let Some(listing) = cached {
            row = (*listing).clone();
            if !fresh {
                row.state = CatalogState::Stale;
            }
        }
        if definition.requires_key
            && row.state == CatalogState::Configured
            && self.base_url(definition).trim_end_matches('/')
                == definition.default_base_url.trim_end_matches('/')
        {
            row.suggestions = anima_model_adapters::model_table()
                .iter()
                .filter(|model| model.provider == id)
                .map(|model| CatalogModel::new(id, model.model_prefix, model.context_window))
                .collect();
        }
        row.limits = keys.usage_limits(id);
        row
    }

    /// The last successful listing supplies a per-model upper bound, never a reason
    /// to wait for the network while admitting a turn or inspecting its history.
    pub(crate) fn vllm_window(&self, keys: &KeyPool, model: &str) -> Option<u32> {
        let picked = keys.discovery_key("vllm", now_millis());
        let listing = self
            .catalog_cache
            .slot("vllm")
            .read(picked.as_ref().map(|key| key.id.as_str()))?;
        listing
            .models
            .iter()
            .find(|item| item.id == model)?
            .context_window_tokens
    }

    pub(crate) async fn local_servers(&self, keys: &KeyPool) -> Vec<LocalServer> {
        let probes = provider_definitions()
            .iter()
            .filter(|definition| !definition.requires_key)
            .map(|definition| async move {
                let row = self
                    .provider_catalog(definition, keys, Discovery::Refresh)
                    .await;
                LocalServer {
                    id: definition.id.to_owned(),
                    label: definition.label.to_owned(),
                    running: matches!(row.state, CatalogState::Ready | CatalogState::Empty),
                    needs_key: (row.state == CatalogState::Auth).then_some(true),
                    models: row.models.into_iter().map(|model| model.id).collect(),
                }
            });
        futures::future::join_all(probes).await
    }
}
