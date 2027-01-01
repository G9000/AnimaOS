use anima_memory::RecentMemoryOptions;

use super::contracts::{
    AgentConfigRequest, AgentEnvelope, AgentRecentMemoriesQuery, AgentRunEnvelope,
    AgentRuntimeSnapshotResponse, AgentSummariesEnvelope, AgentSummaryResponse, AgentUpdateRequest,
    AgentsEnvelope, DeleteResponse, MemoriesEnvelope, MemoryResponse, TaskRequest,
};
use super::ApiError;
use crate::agent_runs::{AgentRunCoordinator, AgentRunRequest, RunRoom, RUN_ADMISSION_SATURATED};
use crate::app::SharedDaemonState;
use crate::permissions::PermissionMode;
use crate::runs::RunSource;
use crate::state::UpdateAgentError;

pub(crate) const AGENT_BUSY_MESSAGE: &str =
    "Agent has a run in progress; wait for it to finish before deleting it";

#[cfg(test)]
#[path = "agent_permission_tests.rs"]
mod permission_modes;

#[cfg(test)]
mod execution_limit_persistence_tests {
    use super::*;
    use crate::{
        control_plane_store::{load_control_plane_snapshot, ControlPlaneStoreConfig},
        state::DaemonState,
    };
    use anima_core::execution_limits::ExecutionLimits;
    use std::sync::Arc;

    #[tokio::test]
    async fn owner_execution_limits_uncertain_patch_keeps_fieldwise_min_while_known_failure_rolls_back(
    ) {
        for old_attempts in [1, 3] {
            for uncertain in [false, true] {
                let directory = tempfile::tempdir().unwrap();
                let store = ControlPlaneStoreConfig::Json(directory.path().join("control.json"));
                let mut daemon = DaemonState::new();
                daemon.set_control_plane_store(Some(store.clone()));
                let mut original = ExecutionLimits::default();
                original.max_model_attempts = old_attempts;
                original.max_retries = 0;
                original.budget.max_wall_time_ms = Some(2000);
                original.budget.max_input_tokens = Some(300);
                original.budget.max_output_tokens = Some(200);
                original.budget.max_total_tokens = Some(500);
                let settings = anima_core::AgentSettings {
                    execution_limits: Some(original.clone()),
                    ..Default::default()
                };
                let created = daemon
                    .create_agent(
                        serde_json::from_value(serde_json::json!({
                            "name": "before", "model": "test", "settings": settings
                        }))
                        .unwrap(),
                    )
                    .unwrap();
                let state = Arc::new(tokio::sync::RwLock::new(daemon));
                state
                    .write()
                    .await
                    .control_plane_persist_request()
                    .save()
                    .await
                    .unwrap();
                let gate = if uncertain {
                    state
                        .write()
                        .await
                        .install_test_control_plane_uncertain_save_gate()
                } else {
                    state
                        .write()
                        .await
                        .install_test_control_plane_save_gate(true)
                };
                gate.release.add_permits(1);
                let response = handle_update_agent(&created.state.id, serde_json::to_vec(&serde_json::json!({
                    "name": "candidate", "settings": { "executionLimits": {
                        "maxModelAttempts": 2, "maxRetries": 0, "maxToolCalls": 2, "maxInflightOperations": 2,
                        "maxWallTimeMs": 3000, "maxInputTokens": 200, "maxOutputTokens": 300, "maxTotalTokens": 600
                    }}
                })).unwrap(), &state).await;
                assert!(response.is_err());
                let current = state.read().await.get_agent(&created.state.id).unwrap();
                assert_eq!(current.state.config.name, "before");
                let live = current
                    .state
                    .config
                    .settings
                    .as_ref()
                    .unwrap()
                    .execution_limits
                    .as_ref()
                    .unwrap();
                if uncertain {
                    assert_eq!(live.max_model_attempts, old_attempts.min(2));
                    assert_eq!(live.budget.max_wall_time_ms, Some(2000));
                    assert_eq!(live.budget.max_input_tokens, Some(200));
                    assert_eq!(live.budget.max_output_tokens, Some(200));
                } else {
                    assert_eq!(live, &original);
                }
                let saved = load_control_plane_snapshot(&store).await.unwrap().unwrap();
                let mut restarted = DaemonState::new();
                restarted.restore_control_plane_snapshot(saved).unwrap();
                let restored = restarted.get_agent(&created.state.id).unwrap();
                let restored_limits = restored
                    .state
                    .config
                    .settings
                    .as_ref()
                    .unwrap()
                    .execution_limits
                    .as_ref()
                    .unwrap();
                assert_eq!(
                    restored_limits.max_model_attempts,
                    if uncertain { 2 } else { old_attempts }
                );
            }
        }
    }
}

/// Rooms owned by connectors, automations, jobs, agent-to-agent requests, and
/// mapped legacy sessions; the generic run route may not write into them, so
/// a client `roomId` can never alias a mapped `legacy-room:<hash>` session id
/// (spec §3.1).
const RESERVED_ROOM_PREFIXES: [&str; 6] = [
    "discord:",
    "telegram:",
    "schedule:",
    "job:",
    "peer:",
    crate::sessions::LEGACY_ROOM_SESSION_PREFIX,
];

/// `RESERVED_ROOM_PREFIXES` spelled out for the rejection message below, so
/// the wording can't drift out of sync with the list it describes.
fn reserved_room_prefix_list() -> String {
    let (last, rest) = RESERVED_ROOM_PREFIXES
        .split_last()
        .expect("RESERVED_ROOM_PREFIXES is non-empty");
    format!("{}, and {last}", rest.join(", "))
}

/// How many fallback models an agent may list.
const MAX_FALLBACKS: usize = 3;

/// Checks the agent's fallback chain against its own model.
fn check_fallbacks(config: &anima_core::AgentConfig) -> Result<(), ApiError> {
    if config.fallbacks.len() > MAX_FALLBACKS {
        return Err(ApiError::bad_request_static(
            "an agent may list at most 3 fallback models",
        ));
    }
    let primary_provider = crate::runtime_model::canonical_provider(
        config
            .provider
            .as_deref()
            .map(str::trim)
            .filter(|provider| !provider.is_empty())
            .unwrap_or("deterministic"),
    );
    let mut listed = Vec::new();
    for choice in &config.fallbacks {
        if choice.provider.is_empty() || choice.model.is_empty() {
            return Err(ApiError::bad_request_static(
                "fallback provider and model must not be empty",
            ));
        }
        if crate::runtime_model::is_mock_provider(&choice.provider) {
            return Err(ApiError::bad_request_static(
                "the test providers (deterministic, test) cannot be fallbacks",
            ));
        }
        if !crate::runtime_model::is_routable_provider(&choice.provider) {
            return Err(ApiError::bad_request(format!(
                "fallback provider '{}' is not a known provider",
                choice.provider
            )));
        }
        let provider = crate::runtime_model::canonical_provider(&choice.provider);
        if provider == primary_provider && choice.model == config.model.trim() {
            return Err(ApiError::bad_request_static(
                "a fallback model must differ from the agent's own model",
            ));
        }
        if listed.contains(&(provider.clone(), choice.model.as_str())) {
            return Err(ApiError::bad_request_static(
                "each fallback model may be listed only once",
            ));
        }
        listed.push((provider, choice.model.as_str()));
    }
    Ok(())
}

pub(super) fn discard_new_agent(state: &mut crate::state::DaemonState, id: &str) {
    state.remove_agent(id);
    state.approvals.restore_policy(id, None);
    state.autonomy.restore(id, None);
}

pub(crate) async fn handle_create_agent(
    body: Vec<u8>,
    state: &SharedDaemonState,
) -> Result<AgentEnvelope, ApiError> {
    let request: AgentConfigRequest = super::parse_json_body(body)?;
    let mode = request.permission_mode;
    let policy = request.permission_policy;
    let config = request
        .into_owner_config()
        .map_err(ApiError::bad_request_static)?;
    check_fallbacks(&config)?;

    let mut guard = state.write().await;
    let snapshot = guard.create_agent(config).map_err(ApiError::bad_request)?;
    let id = &snapshot.state.id;
    if let Some(mode) = mode {
        mode.apply(&mut guard, id, policy, true);
    } else {
        guard.start_free(id);
    }
    guard.start_growing(id);
    if let Err(error) = guard.control_plane_persist_request().save().await {
        discard_new_agent(&mut guard, id);
        return Err(ApiError::service_unavailable(error.to_string()));
    }

    Ok(AgentEnvelope {
        agent: AgentRuntimeSnapshotResponse::new(&snapshot, &guard),
    })
}

pub(crate) async fn handle_list_agents(
    state: &SharedDaemonState,
) -> Result<AgentsEnvelope, ApiError> {
    let guard = state.read().await;
    Ok(AgentsEnvelope {
        agents: guard
            .ordered_runtimes()
            .into_iter()
            .map(|runtime| AgentRuntimeSnapshotResponse::from_runtime(runtime, &guard))
            .collect(),
    })
}

pub(crate) async fn handle_list_agent_summaries(
    state: &SharedDaemonState,
) -> AgentSummariesEnvelope {
    let guard = state.read().await;
    AgentSummariesEnvelope {
        agents: guard
            .ordered_runtimes()
            .into_iter()
            .map(|runtime| AgentSummaryResponse::from_runtime(runtime, &guard))
            .collect(),
    }
}

pub(crate) async fn handle_get_agent(
    agent_id: &str,
    state: &SharedDaemonState,
) -> Result<AgentEnvelope, ApiError> {
    let guard = state.read().await;
    match guard.agents.get(agent_id) {
        Some(runtime) => Ok(AgentEnvelope {
            agent: AgentRuntimeSnapshotResponse::from_runtime(runtime, &guard),
        }),
        None => Err(ApiError::not_found()),
    }
}

#[allow(dead_code)] // HTTP deletion is coordinated by ConnectorManager; retained for unit coverage.
pub(crate) async fn handle_delete_agent(
    agent_id: &str,
    state: &SharedDaemonState,
) -> Result<DeleteResponse, ApiError> {
    let persist_request = {
        let mut guard = state.write().await;
        if guard.in_flight_runs(agent_id) > 0 {
            return Err(ApiError::conflict(AGENT_BUSY_MESSAGE));
        }
        if guard
            .community_bundles
            .iter()
            .any(|bundle| bundle.agent_id == agent_id)
        {
            return Err(ApiError::conflict(
                "Remove owned community bundles before deleting this agent",
            ));
        }
        guard.remove_agent(agent_id);
        guard.control_plane_persist_request()
    };
    persist_request
        .save()
        .await
        .map_err(|error| ApiError::service_unavailable(error.to_string()))?;
    state.read().await.live.close_agent(agent_id);

    Ok(DeleteResponse { deleted: true })
}

pub(crate) async fn handle_update_agent(
    agent_id: &str,
    body: Vec<u8>,
    state: &SharedDaemonState,
) -> Result<AgentEnvelope, ApiError> {
    let request: AgentUpdateRequest = super::parse_json_body(body)?;
    let mode = request.permission_mode;
    let policy = request.permission_policy;
    let mut patch = request
        .into_domain()
        .map_err(ApiError::bad_request_static)?;

    // The route owns the control-plane transaction. Keep runtime readers and
    // publishers out until both durable representations agree. Saving a prepared
    // persistence request does not acquire the daemon state lock.
    let mut guard = state.write().await;
    let previous = guard.get_agent(agent_id).ok_or_else(ApiError::not_found)?;
    let current_mode = PermissionMode::of(&previous.state.config);
    let mode = mode.or_else(|| {
        (patch.tools.is_some() && current_mode.is_some()).then_some(PermissionMode::Custom)
    });
    if mode.is_some() {
        if crate::agent_runs::is_helper_config(&previous.state.config) {
            return Err(ApiError::conflict(
                "Helpers use their companion's permissions",
            ));
        }
        if guard.in_flight_runs(agent_id) > 0 {
            return Err(ApiError::conflict(
                "Finish the current run before changing permissions",
            ));
        }
        if let (Some(mode), Some(tools)) = (mode, &mut patch.tools) {
            if mode != PermissionMode::Custom {
                let names = crate::connectors::account_tools::for_mode(&guard, agent_id, mode);
                tools.extend(
                    guard
                        .tool_registry
                        .resolve_descriptors(names)
                        .map_err(ApiError::service_unavailable)?,
                );
            }
        }
        if matches!(
            mode,
            Some(
                PermissionMode::Operate | PermissionMode::FullAccess | PermissionMode::Unrestricted
            )
        ) {
            if let Some(tools) = &mut patch.tools {
                tools.extend(
                    previous
                        .state
                        .config
                        .tools
                        .iter()
                        .flatten()
                        .filter(|tool| tool.name.starts_with("mcp_"))
                        .cloned(),
                );
            }
        }
    }
    let yaml_update = guard
        .workspace
        .as_ref()
        .map(|workspace| {
            super::workspace_agent_yaml::WorkspaceAgentYamlUpdate::prepare(
                &workspace.root_path,
                &previous.state.name,
                &mut patch,
            )
        })
        .transpose()?
        .flatten();
    if patch.provider.is_some() || patch.model.is_some() || patch.fallbacks.is_some() {
        let mut patched = previous.state.config.clone();
        if let Some(model) = &patch.model {
            patched.model = model.clone();
        }
        if let Some(provider) = &patch.provider {
            patched.provider = (!provider.is_empty()).then(|| provider.clone());
        }
        if let Some(fallbacks) = &patch.fallbacks {
            patched.fallbacks = fallbacks.clone();
        }
        check_fallbacks(&patched)?;
    }
    let uncertain_execution_limits = patch
        .execution_limits
        .as_ref()
        .map(|proposed| {
            let previous_limits = previous
                .state
                .config
                .settings
                .as_ref()
                .and_then(|settings| settings.execution_limits.as_ref())
                .cloned()
                .unwrap_or_default();
            crate::execution_budgets::intersect_limits(&previous_limits, proposed)
        })
        .transpose()
        .map_err(ApiError::service_unavailable)?;
    let mut snapshot = match guard.update_agent(agent_id, patch) {
        Ok(snapshot) => snapshot,
        Err(UpdateAgentError::InvalidTools(message)) => return Err(ApiError::bad_request(message)),
        Err(UpdateAgentError::NotFound) => return Err(ApiError::not_found()),
    };
    let undo = if let Some(mode) = mode {
        mode.store(&mut snapshot.state.config);
        guard.restore_agent_config(agent_id, snapshot.state.config.clone());
        let undo = mode.apply(&mut guard, agent_id, policy, false);
        if let Err(error) = guard.refresh_mcp_permissions(agent_id) {
            undo.restore(&mut guard, agent_id);
            guard.restore_agent_config(agent_id, previous.state.config);
            let _ = guard.refresh_mcp_permissions(agent_id);
            return Err(ApiError::service_unavailable(error));
        }
        Some(undo)
    } else {
        None
    };
    if let Some(update) = &yaml_update {
        if let Err(error) = update.apply() {
            guard.restore_agent_config(agent_id, previous.state.config);
            if let Some(undo) = undo {
                undo.restore(&mut guard, agent_id);
                let _ = guard.refresh_mcp_permissions(agent_id);
            }
            return Err(error);
        }
    }
    let mut saved = Err(std::io::Error::other(
        "Agent permission change was superseded",
    ));
    for _ in 0..3 {
        let request = guard.control_plane_persist_request();
        saved = request.save().await;
        if !saved
            .as_ref()
            .is_err_and(crate::state::is_superseded_control_plane_save)
        {
            break;
        }
    }
    if let Err(error) = saved {
        let mut restored = previous.state.config;
        if crate::control_plane_store::is_durability_uncertain(&error) {
            if let Some(limits) = uncertain_execution_limits {
                // Atomic replacement may already contain the proposed limit.
                // Keep the stricter live ceiling while other fields roll back.
                restored
                    .settings
                    .get_or_insert_with(Default::default)
                    .execution_limits = Some(limits);
            }
        }
        guard.restore_agent_config(agent_id, restored);
        if let Some(undo) = undo {
            undo.restore(&mut guard, agent_id);
            let _ = guard.refresh_mcp_permissions(agent_id);
        }
        if let Some(update) = &yaml_update {
            update.rollback().map_err(|rollback| {
                ApiError::service_unavailable(format!(
                    "Agent persistence failed ({error}); anima.yaml rollback also failed: {}",
                    rollback.message
                ))
            })?;
        }
        return Err(ApiError::service_unavailable(error.to_string()));
    }
    let browser_access = |config: &anima_core::AgentConfig| {
        [
            "browser_navigate",
            "browser_observe",
            "browser_act",
            "browser_transfer",
        ]
        .map(|name| config.allows_tool(name))
    };
    if browser_access(&previous.state.config) != browser_access(&snapshot.state.config) {
        let epoch = guard
            .browser_permission_epochs
            .entry(agent_id.into())
            .or_default();
        *epoch = epoch.saturating_add(1);
        if let Some(browser) = &guard.browser_service {
            browser.note_permissions_acknowledged(agent_id);
        }
    }

    Ok(AgentEnvelope {
        agent: AgentRuntimeSnapshotResponse::new(&snapshot, &guard),
    })
}

pub(crate) async fn handle_recent_agent_memories(
    agent_id: &str,
    query: AgentRecentMemoriesQuery,
    state: &SharedDaemonState,
) -> Result<MemoriesEnvelope, ApiError> {
    let (memory, runtime_agent_id) = {
        let guard = state.read().await;
        let Some(runtime_agent_id) = guard.agent_runtime_id(agent_id) else {
            return Err(ApiError::not_found());
        };
        (guard.memory_handle(), runtime_agent_id)
    };
    let memories = memory.read().await.get_recent(RecentMemoryOptions {
        agent_id: Some(runtime_agent_id),
        agent_name: None,
        scope: None,
        room_id: None,
        world_id: None,
        session_id: None,
        limit: query.limit,
    });

    Ok(MemoriesEnvelope {
        memories: memories.iter().map(MemoryResponse::from).collect(),
    })
}

pub(crate) async fn handle_run_agent(
    agent_id: &str,
    body: Vec<u8>,
    coordinator: &AgentRunCoordinator,
) -> Result<AgentRunEnvelope, ApiError> {
    let request: TaskRequest = super::parse_json_body(body)?;
    let room = match request.room_id.as_deref() {
        Some(id)
            if id.trim().is_empty()
                || id.len() > 256
                || RESERVED_ROOM_PREFIXES
                    .iter()
                    .any(|prefix| id.starts_with(prefix)) =>
        {
            return Err(ApiError::bad_request(format!(
                "roomId must be non-empty, at most 256 bytes, and outside the reserved {} namespaces",
                reserved_room_prefix_list()
            )));
        }
        Some(id) => RunRoom::Stable(id.to_string()),
        None => RunRoom::Generated,
    };
    let content = request
        .into_domain()
        .map_err(ApiError::bad_request_static)?;
    // Waiting for a busy room or agent slot is bounded per agent (spec §16);
    // beyond that the route keeps its fail-fast saturation (spec §4.9).
    let waiting = coordinator
        .try_take_waiting_unit(agent_id)
        .ok_or_else(|| ApiError::service_unavailable(RUN_ADMISSION_SATURATED))?;

    coordinator
        .run_budgeted(
            AgentRunRequest {
                agent_id: agent_id.to_string(),
                content,
                room,
                idempotency_key: None,
                source: RunSource::Api,
                source_ref: None,
                parent: None,
            },
            waiting,
        )
        .await
}

#[cfg(test)]
mod tests {
    use super::{
        handle_create_agent, handle_delete_agent,
        handle_run_agent as handle_run_agent_with_coordinator, handle_update_agent,
    };
    use crate::agent_runs::{AgentRunCoordinator, AgentRunRequest, RunRoom};
    use crate::app::SharedDaemonState;
    use crate::control_plane_store::{load_control_plane_snapshot, ControlPlaneStoreConfig};
    use crate::runs::RunSource;
    use crate::state::DaemonState;
    use anima_core::{
        AgentConfig, AgentSettings, AgentStatus, Content, DataValue, ModelAdapter,
        ModelGenerateRequest, ModelGenerateResponse, ModelStopReason, TokenUsage,
    };
    use async_trait::async_trait;
    use axum::http::StatusCode;
    use std::collections::BTreeMap;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;
    use tokio::sync::{RwLock, Semaphore};

    async fn handle_run_agent(
        agent_id: &str,
        body: Vec<u8>,
        state: &SharedDaemonState,
    ) -> Result<crate::routes::AgentRunEnvelope, crate::routes::ApiError> {
        let coordinator = AgentRunCoordinator::new(Arc::clone(state), Arc::new(Semaphore::new(8)));
        handle_run_agent_with_coordinator(agent_id, body, &coordinator).await
    }

    struct PendingModelAdapter {
        entered: Arc<Semaphore>,
        release: Arc<Semaphore>,
    }

    struct CapturingModelAdapter {
        configs: Arc<Mutex<Vec<AgentConfig>>>,
    }

    struct RequestCapturingModelAdapter {
        requests: Arc<Mutex<Vec<ModelGenerateRequest>>>,
    }

    #[async_trait]
    impl ModelAdapter for RequestCapturingModelAdapter {
        fn single_attempt_contract(&self) -> bool {
            true
        }
        fn generated_usage_is_complete(&self, _: &anima_core::ModelGenerateResponse) -> bool {
            true
        }
        fn provider(&self) -> &str {
            "request-capturing"
        }

        async fn generate(
            &self,
            _config: &AgentConfig,
            request: &ModelGenerateRequest,
        ) -> Result<ModelGenerateResponse, String> {
            self.requests
                .lock()
                .expect("capture lock should not be poisoned")
                .push(request.clone());
            Ok(ModelGenerateResponse {
                content: Content {
                    text: "captured".into(),
                    attachments: None,
                    metadata: None,
                },
                tool_calls: None,
                usage: TokenUsage::default(),
                stop_reason: ModelStopReason::End,
            })
        }
    }

    #[async_trait]
    impl ModelAdapter for PendingModelAdapter {
        fn single_attempt_contract(&self) -> bool {
            true
        }
        fn generated_usage_is_complete(&self, _: &anima_core::ModelGenerateResponse) -> bool {
            true
        }
        fn provider(&self) -> &str {
            "pending"
        }

        async fn generate(
            &self,
            config: &AgentConfig,
            _request: &ModelGenerateRequest,
        ) -> Result<ModelGenerateResponse, String> {
            self.entered.add_permits(1);
            self.release
                .acquire()
                .await
                .expect("release semaphore should remain open")
                .forget();
            Ok(ModelGenerateResponse {
                content: Content {
                    text: format!("{} handled task: pending", config.name),
                    attachments: None,
                    metadata: None,
                },
                tool_calls: None,
                usage: TokenUsage {
                    prompt_tokens: 1,
                    completion_tokens: 1,
                    total_tokens: 2,
                    ..TokenUsage::default()
                },
                stop_reason: ModelStopReason::End,
            })
        }
    }

    #[async_trait]
    impl ModelAdapter for CapturingModelAdapter {
        fn single_attempt_contract(&self) -> bool {
            true
        }
        fn generated_usage_is_complete(&self, _: &anima_core::ModelGenerateResponse) -> bool {
            true
        }
        fn provider(&self) -> &str {
            "capturing"
        }

        async fn generate(
            &self,
            config: &AgentConfig,
            _request: &ModelGenerateRequest,
        ) -> Result<ModelGenerateResponse, String> {
            self.configs
                .lock()
                .expect("capture lock should not be poisoned")
                .push(config.clone());
            Ok(ModelGenerateResponse {
                content: Content {
                    text: "captured".into(),
                    attachments: None,
                    metadata: None,
                },
                tool_calls: None,
                usage: TokenUsage::default(),
                stop_reason: ModelStopReason::End,
            })
        }
    }

    #[tokio::test]
    async fn handle_run_agent_releases_state_lock_before_runtime_future_completes() {
        let (adapter, entered, release) = pending_adapter();
        let state = Arc::new(RwLock::new(DaemonState::with_model_adapter(adapter)));
        let agent_id = {
            let mut guard = state.write().await;
            guard
                .create_agent(test_config("operator"))
                .expect("agent should be created")
                .state
                .id
        };
        let run_state = Arc::clone(&state);
        let run_agent_id = agent_id.clone();
        let run = tokio::spawn(async move {
            handle_run_agent(
                &run_agent_id,
                br#"{"text":"run pending task"}"#.to_vec(),
                &run_state,
            )
            .await
        });
        entered
            .acquire()
            .await
            .expect("run should enter model")
            .forget();
        assert!(
            state.try_write().is_ok(),
            "daemon state lock should be released while the runtime future is pending"
        );

        release.add_permits(1);
        let response = run.await.expect("run task should join");
        assert!(response.is_ok());
    }

    #[tokio::test]
    async fn create_then_run_passes_canonical_tool_schemas_to_model_adapter() {
        assert_create_then_run_tool_schemas(true).await;
    }

    #[tokio::test]
    async fn create_then_run_omits_shell_when_host_execution_is_disabled() {
        assert_create_then_run_tool_schemas(false).await;
    }

    async fn assert_create_then_run_tool_schemas(host_execution: bool) {
        let configs = Arc::new(Mutex::new(Vec::new()));
        let mut daemon = DaemonState::with_model_adapter(Arc::new(CapturingModelAdapter {
            configs: Arc::clone(&configs),
        }));
        if host_execution {
            daemon.execution = Arc::new(
                crate::execution_backends::ExecutionService::default()
                    .with_host_execution_for_test(),
            );
        }
        let state = Arc::new(RwLock::new(daemon));
        let created = handle_create_agent(
            br#"{"name":"Anima","model":"deterministic","tools":["read_file","write_file","bash"]}"#
                .to_vec(),
            &state,
        )
        .await
        .expect("agent should be created through the request path");
        let agent_id = created.agent.state.id;

        handle_run_agent(
            &agent_id,
            br#"{"text":"exercise canonical tools"}"#.to_vec(),
            &state,
        )
        .await
        .expect("agent should run through the runtime path");

        let configs = configs.lock().expect("capture lock should not be poisoned");
        assert_eq!(configs.len(), 1);
        let tools = configs[0]
            .tools
            .as_ref()
            .expect("model adapter should receive tools");
        let shell_available = host_execution && anima_process::Custody::supports_strong();
        assert_eq!(
            tools
                .iter()
                .map(|tool| tool.name.as_str())
                .collect::<Vec<_>>(),
            [
                "read_file",
                "write_file",
                "bash",
                "spawn_helper",
                "dissolve_helpers",
                "rename_chat",
                "manage_chat_goal",
                "manage_skill_runtime",
                "inspect_skill_source",
                "import_skill",
                "manage_skill_setup",
                "compact_chat",
                "export_chat",
                "change_look",
                "set_agent_talk",
                "change_personality",
                "show_result",
                "list_results",
                "about_me",
            ]
            .into_iter()
            .filter(|name| shell_available || *name != "bash")
            .collect::<Vec<_>>()
        );
        for tool in tools {
            assert!(!tool.description.is_empty());
            assert!(tool.parameters_schema.contains_key("type"));
            assert!(tool.parameters_schema.contains_key("properties"));
            assert!(tool.parameters_schema.contains_key("required"));
        }
    }

    #[tokio::test]
    async fn handle_run_agent_keeps_agent_visible_while_runtime_future_is_pending() {
        let (adapter, entered, release) = pending_adapter();
        let state = Arc::new(RwLock::new(DaemonState::with_model_adapter(adapter)));
        let agent_id = {
            let mut guard = state.write().await;
            guard
                .create_agent(test_config("operator"))
                .expect("agent should be created")
                .state
                .id
        };
        let run_state = Arc::clone(&state);
        let run_agent_id = agent_id.clone();
        let run = tokio::spawn(async move {
            handle_run_agent(
                &run_agent_id,
                br#"{"text":"run pending task"}"#.to_vec(),
                &run_state,
            )
            .await
        });
        entered
            .acquire()
            .await
            .expect("run should enter model")
            .forget();

        {
            let guard = state.read().await;
            let agents = guard.list_agents();
            assert_eq!(agents.len(), 1, "pending runs should remain listable");
            let snapshot = guard
                .get_agent(&agent_id)
                .expect("pending runs should remain readable");
            assert_eq!(snapshot.state.status, AgentStatus::Running);
            assert_eq!(
                guard.agent_runtime_id(&agent_id).as_deref(),
                Some(agent_id.as_str())
            );
        }

        release.add_permits(1);
        let response = run.await.expect("run task should join");
        assert!(response.is_ok());
    }

    #[tokio::test]
    async fn update_agent_patch_survives_in_flight_runtime_restoration() {
        let (adapter, entered, release) = pending_adapter();
        let state = Arc::new(RwLock::new(DaemonState::with_model_adapter(adapter)));
        let agent_id = {
            let mut guard = state.write().await;
            guard
                .create_agent(test_config("operator"))
                .expect("agent should be created")
                .state
                .id
        };
        let run_state = Arc::clone(&state);
        let run_agent_id = agent_id.clone();
        let run = tokio::spawn(async move {
            handle_run_agent(
                &run_agent_id,
                br#"{"text":"run pending task"}"#.to_vec(),
                &run_state,
            )
            .await
        });
        entered
            .acquire()
            .await
            .expect("run should enter model")
            .forget();

        handle_update_agent(
            &agent_id,
            br#"{"name":"updated-operator","tools":["read_file"]}"#.to_vec(),
            &state,
        )
        .await
        .expect("patch should succeed while the run is pending");
        release.add_permits(1);
        run.await
            .expect("run task should join")
            .expect("pending run should complete");

        {
            let guard = state.read().await;
            let snapshot = guard
                .get_agent(&agent_id)
                .expect("agent should be restored");
            assert_eq!(snapshot.state.config.name, "updated-operator");
            let tools = snapshot
                .state
                .config
                .tools
                .expect("patched tools should survive restoration");
            assert_eq!(tools.len(), 1);
            assert_eq!(tools[0].name, "read_file");
            assert!(!tools[0].description.is_empty());
            assert!(tools[0].parameters_schema.contains_key("required"));
        }
    }

    #[tokio::test]
    async fn commit_for_an_agent_deleted_mid_run_is_discarded() {
        let store_path = std::env::temp_dir().join(format!(
            "anima-delete-race-{}-{}.json",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("clock should be after epoch")
                .as_nanos()
        ));
        let store_config = ControlPlaneStoreConfig::Json(store_path.clone());
        let (adapter, entered, release) = pending_adapter();
        let state = Arc::new(RwLock::new(DaemonState::with_model_adapter(adapter)));
        let agent_id = {
            let mut guard = state.write().await;
            guard.set_control_plane_store(Some(store_config.clone()));
            guard
                .create_agent(test_config("operator"))
                .expect("agent should be created")
                .state
                .id
        };
        let run_state = Arc::clone(&state);
        let run_agent_id = agent_id.clone();
        let run = tokio::spawn(async move {
            handle_run_agent(
                &run_agent_id,
                br#"{"text":"run pending task"}"#.to_vec(),
                &run_state,
            )
            .await
        });
        entered
            .acquire()
            .await
            .expect("run should enter model")
            .forget();

        // Bypasses the route's in-flight guard, like an internal removal path.
        let persist_request = {
            let mut guard = state.write().await;
            guard.remove_agent(&agent_id);
            guard.control_plane_persist_request()
        };
        persist_request
            .save()
            .await
            .expect("deletion should persist");
        release.add_permits(1);
        let error = run
            .await
            .expect("run task should join")
            .expect_err("a commit for a deleted agent is discarded");

        assert_eq!(error.status(), StatusCode::NOT_FOUND);
        {
            let guard = state.read().await;
            assert!(guard.get_agent(&agent_id).is_none());
            assert_eq!(guard.agent_count(), 0);
        }
        let persisted = load_control_plane_snapshot(&store_config)
            .await
            .expect("control-plane snapshot should load")
            .expect("control-plane snapshot should exist");
        assert!(persisted.agents.is_empty());
        assert!(
            persisted.runs.is_empty(),
            "the discarded run belonged to a deleted agent"
        );

        let _ = std::fs::remove_file(store_path);
    }

    #[tokio::test]
    async fn deleting_an_agent_with_a_run_in_flight_is_rejected_until_the_run_finishes() {
        let store_path = std::env::temp_dir().join(format!(
            "anima-delete-busy-{}-{}.json",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("clock should be after epoch")
                .as_nanos()
        ));
        let store_config = ControlPlaneStoreConfig::Json(store_path.clone());
        let (adapter, entered, release) = pending_adapter();
        let state = Arc::new(RwLock::new(DaemonState::with_model_adapter(adapter)));
        let agent_id = {
            let mut guard = state.write().await;
            guard.set_control_plane_store(Some(store_config.clone()));
            guard
                .create_agent(test_config("operator"))
                .expect("agent should be created")
                .state
                .id
        };
        let run_state = Arc::clone(&state);
        let run_agent_id = agent_id.clone();
        let run = tokio::spawn(async move {
            handle_run_agent(
                &run_agent_id,
                br#"{"text":"run pending task"}"#.to_vec(),
                &run_state,
            )
            .await
        });
        entered
            .acquire()
            .await
            .expect("run should enter model")
            .forget();

        let error = handle_delete_agent(&agent_id, &state)
            .await
            .expect_err("an in-flight run blocks deletion");
        assert_eq!(error.status(), StatusCode::CONFLICT);
        assert_eq!(
            error.message(),
            "Agent has a run in progress; wait for it to finish before deleting it"
        );
        assert!(state.read().await.get_agent(&agent_id).is_some());

        release.add_permits(1);
        run.await
            .expect("run task should join")
            .expect("the run commits normally");
        handle_delete_agent(&agent_id, &state)
            .await
            .expect("deletion succeeds once the run finished");
        assert!(state.read().await.get_agent(&agent_id).is_none());
        let persisted = load_control_plane_snapshot(&store_config)
            .await
            .expect("control-plane snapshot should load")
            .expect("control-plane snapshot should exist");
        assert!(persisted.agents.is_empty());

        let _ = std::fs::remove_file(store_path);
    }

    #[tokio::test]
    async fn run_body_metadata_cannot_choose_the_runtime_retry_key() {
        let requests = Arc::new(Mutex::new(Vec::new()));
        let state = Arc::new(RwLock::new(DaemonState::with_model_adapter(Arc::new(
            RequestCapturingModelAdapter {
                requests: Arc::clone(&requests),
            },
        ))));
        let agent_id = state
            .write()
            .await
            .create_agent(test_config("operator"))
            .expect("agent should be created")
            .state
            .id;

        handle_run_agent(
            &agent_id,
            br#"{"text":"keyed by the client","metadata":{"idempotencyKey":"telegram-a:update:42","idempotency_key":"client-key","retryKey":"client-key","retry_key":"client-key","source":"client"}}"#
                .to_vec(),
            &state,
        )
        .await
        .expect("run should succeed");

        let requests = requests
            .lock()
            .expect("capture lock should not be poisoned");
        let input = requests[0]
            .messages
            .last()
            .expect("the model receives the run input");
        let metadata = input
            .content
            .metadata
            .as_ref()
            .expect("other client metadata is kept");
        for key in ["retryKey", "retry_key", "idempotencyKey", "idempotency_key"] {
            assert!(
                !metadata.contains_key(key),
                "client metadata `{key}` reached the runtime input"
            );
        }
        assert_eq!(
            metadata.get("source"),
            Some(&DataValue::String("client".into()))
        );
        assert_eq!(
            state.read().await.runs.for_agent(&agent_id)[0].idempotency_key,
            None,
            "the run records no client-chosen retry key"
        );
    }

    #[tokio::test]
    async fn direct_run_for_a_helper_fails_fast_while_its_slot_is_held() {
        let (adapter, entered, release) = pending_adapter();
        let state = Arc::new(RwLock::new(DaemonState::with_model_adapter(adapter)));
        let (companion_id, helper_id) = {
            let mut guard = state.write().await;
            let mut companion = test_config("companion");
            companion
                .settings
                .as_mut()
                .expect("test config has settings")
                .additional
                .insert("workspaceRole".into(), DataValue::String("lead".into()));
            let companion_id = guard
                .create_agent(companion)
                .expect("companion should be created")
                .state
                .id;
            let mut helper = test_config("helper");
            helper
                .settings
                .as_mut()
                .expect("test config has settings")
                .additional = BTreeMap::from([
                ("workspaceRole".into(), DataValue::String("helper".into())),
                (
                    "parentAgentId".into(),
                    DataValue::String(companion_id.clone()),
                ),
            ]);
            let helper_id = guard
                .create_agent(helper)
                .expect("helper should be created")
                .state
                .id;
            (companion_id, helper_id)
        };
        let coordinator = AgentRunCoordinator::new(Arc::clone(&state), Arc::new(Semaphore::new(4)));
        // The companion's delegated run holds the helper's slot while it waits
        // in the model.
        let delegated = {
            let coordinator = coordinator.clone();
            let request = AgentRunRequest {
                agent_id: helper_id.clone(),
                content: Content {
                    text: "delegated task".into(),
                    ..Content::default()
                },
                room: RunRoom::Delegated {
                    parent_id: companion_id,
                },
                idempotency_key: None,
                source: RunSource::Delegation,
                source_ref: None,
                parent: None,
            };
            tokio::spawn(async move { coordinator.run(request).await })
        };
        entered
            .acquire()
            .await
            .expect("the delegated run should enter the model")
            .forget();

        let error = tokio::time::timeout(
            Duration::from_secs(1),
            handle_run_agent_with_coordinator(
                &helper_id,
                br#"{"text":"bypass the companion"}"#.to_vec(),
                &coordinator,
            ),
        )
        .await
        .expect("an invalid run fails before waiting for the helper's slot")
        .expect_err("helpers run only through their companion");
        assert_eq!(error.status(), StatusCode::BAD_REQUEST);
        assert_eq!(
            error.message(),
            "Helpers must run through their owning companion"
        );

        release.add_permits(1);
        delegated
            .await
            .expect("delegated run should join")
            .expect("delegated run should finish");
    }

    fn pending_adapter() -> (Arc<dyn ModelAdapter>, Arc<Semaphore>, Arc<Semaphore>) {
        let entered = Arc::new(Semaphore::new(0));
        let release = Arc::new(Semaphore::new(0));
        (
            Arc::new(PendingModelAdapter {
                entered: Arc::clone(&entered),
                release: Arc::clone(&release),
            }),
            entered,
            release,
        )
    }

    fn test_config(name: &str) -> AgentConfig {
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
            tools: None,
            plugins: None,
            settings: Some(AgentSettings::default()),
            fallbacks: Vec::new(),
        }
    }

    #[tokio::test]
    async fn fallbacks_are_validated() {
        let state = Arc::new(RwLock::new(DaemonState::new()));
        let agent_id = state
            .write()
            .await
            .create_agent(test_config("operator"))
            .expect("agent should be created")
            .state
            .id;
        let patch = |fallbacks: serde_json::Value| {
            serde_json::json!({ "fallbacks": fallbacks })
                .to_string()
                .into_bytes()
        };
        let choice = |provider: &str, model: &str| serde_json::json!({ "provider": provider, "model": model });

        for (fallbacks, message) in [
            (
                serde_json::json!([
                    choice("anthropic", "a"),
                    choice("anthropic", "b"),
                    choice("anthropic", "c"),
                    choice("anthropic", "d"),
                ]),
                "an agent may list at most 3 fallback models",
            ),
            (
                serde_json::json!([choice("openai", "gpt-5.4")]),
                "a fallback model must differ from the agent's own model",
            ),
            (
                serde_json::json!([choice("nope", "x")]),
                "fallback provider 'nope' is not a known provider",
            ),
            (
                serde_json::json!([choice("anthropic", " ")]),
                "fallback provider and model must not be empty",
            ),
            (
                serde_json::json!([choice("deterministic", "x")]),
                "the test providers (deterministic, test) cannot be fallbacks",
            ),
            (
                serde_json::json!([choice("Test", "x")]),
                "the test providers (deterministic, test) cannot be fallbacks",
            ),
            (
                serde_json::json!([choice("OpenAI", "gpt-5.4")]),
                "a fallback model must differ from the agent's own model",
            ),
            (
                serde_json::json!([
                    choice("anthropic", "claude-x"),
                    choice("anthropic", "claude-x")
                ]),
                "each fallback model may be listed only once",
            ),
            (
                serde_json::json!([choice("google", "gemini-x"), choice("Gemini", "gemini-x")]),
                "each fallback model may be listed only once",
            ),
        ] {
            let error = handle_update_agent(&agent_id, patch(fallbacks.clone()), &state)
                .await
                .expect_err(&fallbacks.to_string());
            assert_eq!(error.status(), StatusCode::BAD_REQUEST, "{fallbacks}");
            assert_eq!(error.message(), message, "{fallbacks}");
        }

        let saved = handle_update_agent(
            &agent_id,
            patch(serde_json::json!([choice("anthropic", "claude-x")])),
            &state,
        )
        .await
        .expect("a valid chain saves");
        assert_eq!(
            serde_json::to_value(&saved.agent.state.config).unwrap()["fallbacks"],
            serde_json::json!([choice("anthropic", "claude-x")])
        );

        // The primary may not move onto a listed fallback either.
        let error = handle_update_agent(
            &agent_id,
            br#"{"provider":"anthropic","model":"claude-x"}"#.to_vec(),
            &state,
        )
        .await
        .expect_err("the primary would repeat a fallback");
        assert_eq!(error.status(), StatusCode::BAD_REQUEST);

        // An alias names the same provider as its id.
        let error = handle_update_agent(
            &agent_id,
            br#"{"provider":"gemini","model":"gemini-x","fallbacks":[{"provider":"google","model":"gemini-x"}]}"#.to_vec(),
            &state,
        )
        .await
        .expect_err("gemini is google");
        assert_eq!(
            error.message(),
            "a fallback model must differ from the agent's own model"
        );

        let cleared = handle_update_agent(&agent_id, patch(serde_json::json!([])), &state)
            .await
            .expect("an empty list clears the chain");
        assert_eq!(
            serde_json::to_value(&cleared.agent.state.config).unwrap()["fallbacks"],
            serde_json::json!([])
        );
        assert!(state
            .read()
            .await
            .get_agent(&agent_id)
            .unwrap()
            .state
            .config
            .fallbacks
            .is_empty());

        let error = handle_create_agent(
            serde_json::json!({
                "name": "twin",
                "provider": "openai",
                "model": "gpt-5.4",
                "fallbacks": [choice("openai", "gpt-5.4")],
            })
            .to_string()
            .into_bytes(),
            &state,
        )
        .await
        .expect_err("a new agent's chain is validated too");
        assert_eq!(error.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn run_route_rejects_reserved_room_prefixes() {
        let state = Arc::new(RwLock::new(DaemonState::new()));
        let agent_id = state
            .write()
            .await
            .create_agent(test_config("operator"))
            .expect("agent should be created")
            .state
            .id;

        for room in [
            "telegram:connector-1",
            "schedule:schedule-1",
            "job:job-1",
            "peer:alice:bob",
            "legacy-room:abc",
        ] {
            let body = serde_json::json!({"text": "hello", "roomId": room})
                .to_string()
                .into_bytes();
            let error = handle_run_agent(&agent_id, body, &state)
                .await
                .expect_err(room);
            assert_eq!(error.status(), StatusCode::BAD_REQUEST, "{room}");
            assert_eq!(
                error.message(),
                "roomId must be non-empty, at most 256 bytes, and outside the reserved discord:, telegram:, schedule:, job:, peer:, and legacy-room: namespaces"
            );
        }
        let accepted = handle_run_agent(
            &agent_id,
            br#"{"text":"hello","roomId":"direct:operator"}"#.to_vec(),
            &state,
        )
        .await
        .expect("ordinary rooms stay available");
        assert_eq!(accepted.result.status, "success");
        assert!(state
            .read()
            .await
            .get_agent(&agent_id)
            .unwrap()
            .messages
            .iter()
            .all(|message| message.room_id == "direct:operator"));
    }
}
