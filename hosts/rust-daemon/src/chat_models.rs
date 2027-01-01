//! Durable conversation preferences. Selection is applied to isolated turn copies.
use anima_core::{AgentConfig, DataValue};
use serde::{Deserialize, Serialize};

use crate::app::SharedDaemonState;
use crate::provider_check::catalog::{CatalogState, Discovery};
use crate::second_opinion::Reviewer;
use crate::{routes::ApiError, runtime_model::canonical_provider, state::DaemonState};

const EFFORT_KEY: &str = "reasoningEffort";

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(tag = "mode", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum ModelPreference {
    #[default]
    Inherit,
    Override {
        provider: String,
        model: String,
        #[serde(
            default,
            rename = "reasoningEffort",
            skip_serializing_if = "Option::is_none"
        )]
        reasoning_effort: Option<String>,
    },
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ModelPreferences {
    #[serde(default)]
    pub(crate) primary: ModelPreference,
    #[serde(default)]
    pub(crate) reviewer: ModelPreference,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ResolvedModel {
    pub(crate) provider: String,
    pub(crate) model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) reasoning_effort: Option<String>,
}

impl ResolvedModel {
    pub(crate) fn of(config: &AgentConfig) -> Self {
        Self {
            provider: canonical_provider(config.provider.as_deref().unwrap_or("openai")),
            model: config.model.clone(),
            reasoning_effort: effort(config).map(str::to_owned),
        }
    }
    pub(crate) fn apply(&self, config: &mut AgentConfig) {
        config.provider = Some(self.provider.clone());
        config.model = self.model.clone();
        let additional = &mut config
            .settings
            .get_or_insert_with(Default::default)
            .additional;
        additional.remove(EFFORT_KEY);
        if let Some(effort) = &self.reasoning_effort {
            additional.insert(EFFORT_KEY.into(), DataValue::String(effort.clone()));
        }
    }
}

pub(crate) fn effort(config: &AgentConfig) -> Option<&str> {
    match config.settings.as_ref()?.additional.get(EFFORT_KEY)? {
        DataValue::String(value) => Some(value),
        _ => None,
    }
}

pub(crate) fn primary_config(
    state: &DaemonState,
    agent_id: &str,
    session_id: &str,
    source: &AgentConfig,
) -> AgentConfig {
    let mut config = source.clone();
    if let Some(ModelPreference::Override {
        provider,
        model,
        reasoning_effort,
    }) = state
        .sessions
        .get(agent_id, session_id)
        .map(|session| &session.model_preferences.primary)
    {
        ResolvedModel {
            provider: provider.clone(),
            model: model.clone(),
            reasoning_effort: reasoning_effort.clone(),
        }
        .apply(&mut config);
        // A session override names the model chosen for this chat. The inherited
        // chain remains available but effort is validated per physical attempt.
    }
    if config
        .provider
        .as_deref()
        .is_some_and(|id| canonical_provider(id) == "vllm")
    {
        if let Some(window) = state
            .provider_checks
            .vllm_window(&state.provider_keys, &config.model)
        {
            let window = anima_model_adapters::context_window_tokens(&config)
                .map_or(window, |limit| limit.min(window));
            config
                .settings
                .get_or_insert_with(Default::default)
                .additional
                .insert(
                    anima_model_adapters::CONTEXT_WINDOW_SETTING.into(),
                    DataValue::Number(f64::from(window)),
                );
        }
    }
    config
}

/// Helpers follow the launching turn's admitted choice, even when preferences
/// change before their launch is processed. Permissions still come from the
/// helper's independently bounded configuration.
pub(crate) fn inherit_helper_model(
    state: &DaemonState,
    parent: Option<&crate::runs::RunLink>,
    config: &mut AgentConfig,
) {
    let Some(parent) = parent else {
        return;
    };
    let Some(run) = state.runs.get(&parent.run_id).filter(|run| {
        run.agent_id == parent.agent_id
            && run.session_id == parent.session_id
            && !run.model.trim().is_empty()
    }) else {
        return;
    };
    config.model = run.model.clone();
    config.provider = run.provider.clone();
    let additional = &mut config
        .settings
        .get_or_insert_with(Default::default)
        .additional;
    additional.remove(EFFORT_KEY);
    if let Some(effort) = &run.reasoning_effort {
        additional.insert(EFFORT_KEY.into(), DataValue::String(effort.clone()));
    }
}

/// Who a review goes to: the model, and the agent it speaks as if any.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ReviewerChoice {
    pub(crate) model: ResolvedModel,
    pub(crate) agent: Option<ReviewerAgent>,
}

/// The owner's agent that gave a review, as it was named then.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReviewerAgent {
    pub(crate) id: String,
    pub(crate) name: String,
}

/// Conservative, documented controls only. An empty list means provider default.
pub(crate) fn reasoning_efforts(provider: &str, model: &str) -> &'static [&'static str] {
    let provider = canonical_provider(provider);
    if provider == "openai"
        && std::env::var("OPENAI_BASE_URL").is_ok_and(|base| {
            !base.trim().is_empty()
                && !base
                    .trim_end_matches('/')
                    .eq_ignore_ascii_case("https://api.openai.com/v1")
        })
    {
        return &[];
    }
    anima_model_adapters::supported_reasoning_efforts(&provider, model)
}

pub(crate) fn validate_preference(
    preference: &ModelPreference,
) -> Result<ModelPreference, ApiError> {
    let ModelPreference::Override {
        provider,
        model,
        reasoning_effort,
    } = preference
    else {
        return Ok(ModelPreference::Inherit);
    };
    let provider = canonical_provider(provider);
    let model = model.trim().to_string();
    if !crate::runtime_model::is_routable_provider(&provider)
        || crate::runtime_model::is_mock_provider(&provider)
    {
        return Err(ApiError::bad_request_static(
            "Choose a supported model provider",
        ));
    }
    if model.is_empty() || model.chars().count() > 200 || model.chars().any(char::is_control) {
        return Err(ApiError::bad_request_static(
            "model must contain 1-200 plain characters",
        ));
    }
    if reasoning_effort
        .as_ref()
        .is_some_and(|effort| !reasoning_efforts(&provider, &model).contains(&effort.as_str()))
    {
        return Err(ApiError::bad_request_static(
            "This reasoning effort is unsupported for the selected model; use provider default",
        ));
    }
    Ok(ModelPreference::Override {
        provider,
        model,
        reasoning_effort: reasoning_effort.clone(),
    })
}

/// This chat's own reviewer when one is set, then the owner's workspace
/// choice, which starts as the model the chat itself uses.
pub(crate) fn resolve_reviewer(
    state: &DaemonState,
    agent_id: &str,
    prefs: &ModelPreferences,
    primary: &ResolvedModel,
) -> Result<ReviewerChoice, &'static str> {
    if let ModelPreference::Override {
        provider,
        model,
        reasoning_effort,
    } = &prefs.reviewer
    {
        return Ok(ReviewerChoice {
            model: ResolvedModel {
                provider: provider.clone(),
                model: model.clone(),
                reasoning_effort: reasoning_effort.clone(),
            },
            agent: None,
        });
    }
    match state.second_opinion().reviewer {
        Reviewer::Model { provider, model } => Ok(ReviewerChoice {
            model: ResolvedModel {
                provider,
                model,
                reasoning_effort: None,
            },
            agent: None,
        }),
        // An agent asked about its own reply reviews it like any fresh reader.
        Reviewer::Agent { agent_id: reviewer } if reviewer != agent_id => {
            let runtime = state.agents.get(&reviewer).ok_or(
                "The agent chosen for second opinions no longer exists; choose another in Settings",
            )?;
            Ok(ReviewerChoice {
                model: ResolvedModel::of(runtime.config()),
                agent: Some(ReviewerAgent {
                    id: reviewer,
                    name: runtime.config().name.clone(),
                }),
            })
        }
        Reviewer::SameModel | Reviewer::Agent { .. } => Ok(ReviewerChoice {
            model: primary.clone(),
            agent: None,
        }),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ModelOption {
    #[serde(flatten)]
    choice: ResolvedModel,
    reasoning_efforts: &'static [&'static str],
    context_window_tokens: Option<u32>,
    source: &'static str,
    expires_at_ms: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PreferencesView {
    pub(crate) preferences: ModelPreferences,
    pub(crate) primary: ResolvedModel,
    pub(crate) reviewer: Option<ResolvedModel>,
    pub(crate) reviewer_unavailable_reason: Option<String>,
    available_models: Vec<ModelOption>,
    primary_connection: Option<CatalogState>,
    primary_connection_expires_at_ms: Option<u64>,
    primary_limits: Vec<crate::runtime_model::UsageLimit>,
    primary_reasoning_efforts: &'static [&'static str],
    applies_to: &'static str,
    clear_generation: u64,
}

pub(crate) async fn provider_available(state: &SharedDaemonState, provider: &str) -> bool {
    let provider = canonical_provider(provider);
    let guard = state.read().await;
    if provider == "chatgpt" {
        let auth = guard.chatgpt_auth.clone();
        drop(guard);
        return auth.status().await.is_ok_and(|status| status.connected);
    }
    let Some(definition) = anima_model_adapters::provider_definitions()
        .iter()
        .find(|def| def.id == provider)
    else {
        return false;
    };
    let keys = guard.provider_keys.clone();
    let checks = guard.provider_checks.clone();
    drop(guard);
    let row = checks
        .provider_catalog(definition, &keys, Discovery::Local)
        .await;
    if definition.requires_key {
        // Some compatible providers allow generation but do not implement listing.
        !matches!(
            row.state,
            CatalogState::NotConfigured | CatalogState::Resting
        )
    } else {
        row.state == CatalogState::Ready
    }
}

/// A reviewer on the chat's own provider can answer whenever the chat can.
pub(crate) async fn reviewer_available(
    state: &SharedDaemonState,
    reviewer: &ResolvedModel,
    primary: &ResolvedModel,
) -> bool {
    canonical_provider(&reviewer.provider) == canonical_provider(&primary.provider)
        || provider_available(state, &reviewer.provider).await
}

pub(crate) async fn view(
    state: &SharedDaemonState,
    agent: &str,
    session: &str,
) -> Result<PreferencesView, ApiError> {
    let (preferences, primary, candidate, checks, keys, auth, clear_generation) = {
        let guard = state.read().await;
        let record = guard
            .sessions
            .get(agent, session)
            .ok_or_else(ApiError::not_found)?;
        let runtime = guard.agents.get(agent).ok_or_else(ApiError::not_found)?;
        let primary = ResolvedModel::of(&primary_config(&guard, agent, session, runtime.config()));
        (
            record.model_preferences.clone(),
            primary.clone(),
            resolve_reviewer(&guard, agent, &record.model_preferences, &primary),
            guard.provider_checks.clone(),
            guard.provider_keys.clone(),
            guard.chatgpt_auth.clone(),
            record.clear_generation,
        )
    };
    let catalog = checks.catalog(&keys, &auth).await;
    let current = catalog
        .providers
        .iter()
        .find(|row| row.id == primary.provider);
    let primary_connection = current.map(|row| row.state);
    let primary_connection_expires_at_ms = current.and_then(|row| row.expires_at_ms);
    let primary_limits = current.map(|row| row.limits.clone()).unwrap_or_default();
    let mut available_models = Vec::new();
    for row in catalog.providers {
        let (source, models) = match row.state {
            CatalogState::Ready => ("discovered", row.models),
            CatalogState::Configured => ("suggested", row.suggestions),
            _ => continue,
        };
        for model in models {
            available_models.push(ModelOption {
                choice: ResolvedModel {
                    provider: row.id.into(),
                    model: model.id,
                    reasoning_effort: None,
                },
                source,
                expires_at_ms: row.expires_at_ms,
                reasoning_efforts: model.reasoning_efforts,
                context_window_tokens: model.context_window_tokens,
            });
        }
    }
    let (reviewer, reviewer_unavailable_reason) = match candidate {
        Ok(ReviewerChoice { model, .. }) if reviewer_available(state, &model, &primary).await => {
            (Some(model), None)
        }
        Ok(_) => (
            None,
            Some("The reviewer provider is unavailable; connect it in Models".into()),
        ),
        Err(reason) => (None, Some(reason.into())),
    };
    Ok(PreferencesView {
        preferences,
        primary_reasoning_efforts: reasoning_efforts(&primary.provider, &primary.model),
        primary,
        reviewer,
        reviewer_unavailable_reason,
        available_models,
        primary_connection,
        primary_connection_expires_at_ms,
        primary_limits,
        applies_to: "next_turn",
        clear_generation,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn helper_inherits_frozen_parent_selection_and_none_clears_stale_effort() {
        use crate::runs::{RunLink, RunRecord, RunSource, RunStart};
        let mut state = DaemonState::new();
        let mut run = RunRecord::running(
            RunStart {
                agent_id: "owner".into(),
                session_id: "chat:one".into(),
                source: RunSource::Api,
                source_ref: None,
                idempotency_key: None,
                text: "task".into(),
                model: "gpt-6-astra".into(),
                provider: Some("chatgpt".into()),
                parent_run_id: None,
            },
            1,
        );
        run.reasoning_effort = Some("high".into());
        let parent = RunLink {
            agent_id: run.agent_id.clone(),
            session_id: run.session_id.clone(),
            run_id: run.id.clone(),
        };
        state.runs.insert(run);
        let mut session = crate::sessions::SessionRecord::new(
            "owner",
            "chat:one",
            crate::sessions::SessionKind::Chat,
            crate::sessions::SessionOrigin::Web,
            "Chat".into(),
            crate::sessions::TitleSource::Owner,
            1,
        );
        session.model_preferences.primary = ModelPreference::Override {
            provider: "anthropic".into(),
            model: "claude-sonnet-5".into(),
            reasoning_effort: None,
        };
        state.sessions.insert(session);
        let mut helper = crate::agent_runs::test_support::companion_config("Helper");
        let original_tools = helper.tools.clone();
        inherit_helper_model(&state, Some(&parent), &mut helper);
        assert_eq!(helper.model, "gpt-6-astra");
        assert_eq!(helper.provider.as_deref(), Some("chatgpt"));
        assert_eq!(effort(&helper), Some("high"));
        assert_eq!(helper.tools, original_tools);
        state.runs.get_mut(&parent.run_id).unwrap().reasoning_effort = None;
        inherit_helper_model(&state, Some(&parent), &mut helper);
        assert_eq!(effort(&helper), None);
        let mut other = parent.clone();
        other.agent_id = "different-owner".into();
        helper.model = "unchanged".into();
        inherit_helper_model(&state, Some(&other), &mut helper);
        assert_eq!(helper.model, "unchanged");
    }

    #[tokio::test]
    async fn model_change_during_reply_applies_only_to_the_following_turn() {
        use crate::agent_runs::test_support::{
            add_chat, chat_request, coordinator_state, coordinator_with, Gate, ScriptedModel, Step,
        };
        let gate = Gate::new();
        let model = ScriptedModel::gated(
            vec![Step::Text(vec!["first"]), Step::Text(vec!["second"])],
            gate.clone(),
        );
        let (coordinator, agent) = coordinator_with(model.clone()).await;
        add_chat(&coordinator, &agent, "chat:model").await;
        let first = {
            let coordinator = coordinator.clone();
            let agent = agent.clone();
            tokio::spawn(async move {
                coordinator
                    .run(chat_request(&agent, "chat:model", "first"))
                    .await
            })
        };
        gate.entered().await;
        let original = model.configs()[0].model.clone();
        let state = coordinator_state(&coordinator);
        state
            .write()
            .await
            .sessions
            .get_mut(&agent, "chat:model")
            .unwrap()
            .model_preferences
            .primary = ModelPreference::Override {
            provider: "openai".into(),
            model: "gpt-5.4-mini".into(),
            reasoning_effort: Some("high".into()),
        };
        gate.release();
        first.await.unwrap().unwrap();
        let second = {
            let coordinator = coordinator.clone();
            let agent = agent.clone();
            tokio::spawn(async move {
                coordinator
                    .run(chat_request(&agent, "chat:model", "second"))
                    .await
            })
        };
        gate.entered().await;
        gate.release();
        second.await.unwrap().unwrap();
        assert_eq!(model.configs()[0].model, original);
        assert_eq!(model.configs()[1].model, "gpt-5.4-mini");
        assert_eq!(effort(&model.configs()[1]), Some("high"));
        assert_eq!(
            state
                .read()
                .await
                .get_agent(&agent)
                .unwrap()
                .state
                .config
                .model,
            original
        );
    }

    #[test]
    fn inheritance_and_provider_default_are_explicit_and_legacy_safe() {
        assert_eq!(
            serde_json::from_str::<ModelPreferences>("{}").unwrap(),
            ModelPreferences::default()
        );
        assert_eq!(
            serde_json::to_value(ModelPreference::Inherit).unwrap(),
            serde_json::json!({"mode":"inherit"})
        );
        assert!(validate_preference(&ModelPreference::Override {
            provider: "openai".into(),
            model: "gpt-6-astra".into(),
            reasoning_effort: Some("none".into())
        })
        .is_err());
        assert!(validate_preference(&ModelPreference::Override {
            provider: "anthropic".into(),
            model: "claude-sonnet-5".into(),
            reasoning_effort: Some("high".into())
        })
        .is_err());
    }

    #[test]
    fn selection_copy_does_not_mutate_agent_and_clear_survives_record_restore() {
        let mut state = DaemonState::new();
        let config = crate::agent_runs::test_support::companion_config("Companion");
        let mut record = crate::sessions::SessionRecord::new(
            "a",
            "chat:one",
            crate::sessions::SessionKind::Chat,
            crate::sessions::SessionOrigin::Web,
            "Chat".into(),
            crate::sessions::TitleSource::System,
            1,
        );
        record.model_preferences.primary = ModelPreference::Override {
            provider: "openai".into(),
            model: "gpt-5.4-mini".into(),
            reasoning_effort: Some("high".into()),
        };
        state.sessions.insert(record.clone());
        let chosen = primary_config(&state, "a", "chat:one", &config);
        assert_eq!(chosen.model, "gpt-5.4-mini");
        assert_eq!(effort(&chosen), Some("high"));
        assert_ne!(config.model, chosen.model);
        assert_eq!(
            serde_json::from_value::<crate::sessions::SessionRecord>(
                serde_json::to_value(record.clone()).unwrap()
            )
            .unwrap()
            .model_preferences,
            record.model_preferences
        );
    }
}
