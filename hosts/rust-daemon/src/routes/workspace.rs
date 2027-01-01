use std::collections::BTreeMap;
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use anima_core::{AgentConfig, AgentRuntimeSnapshot, ToolDescriptor};
use atomicwrites::{AllowOverwrite, AtomicFile};

use super::contracts::WorkspaceImportAccess;
use super::contracts::{
    AgentRuntimeSnapshotResponse, WorkspaceBootstrapRequest, WorkspaceBootstrapResponse,
    WorkspaceConfigRequest, WorkspaceConfigResponse, WorkspaceInspectAgentPreview,
    WorkspaceInspectResponse, WorkspaceResponse, WorkspaceResumeRequest, WorkspaceResumeResponse,
};
use super::workspace_file::{load_workspace_file, WorkspaceFile, WorkspaceFileAgent};
use super::ApiError;
use crate::app::SharedDaemonState;
use crate::approvals::{ApprovalPolicy, PolicyAction, RiskClass};
use crate::control_plane_store::WorkspaceConfig;
use crate::permissions::PermissionMode;
use crate::runtime_model::provider_summaries_with_pool;

#[cfg(test)]
#[path = "workspace_boundary_tests.rs"]
mod workspace_boundary_tests;

pub(super) const MAX_WORKSPACE_AVATAR_BYTES: usize = 5 * 1024 * 1024;
const WORKSPACE_AVATAR_DIRECTORY: &str = "assets";
const WORKSPACE_AVATAR_FILE: &str = "workspace-avatar";

fn workspace_avatar_path(root: &Path) -> PathBuf {
    root.join(WORKSPACE_AVATAR_DIRECTORY)
        .join(WORKSPACE_AVATAR_FILE)
}

pub(super) fn detect_avatar_media_type(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

fn inspect_workspace_avatar(root: &Path) -> Option<&'static str> {
    let path = workspace_avatar_path(root);
    let metadata = path.metadata().ok()?;
    if !metadata.is_file()
        || metadata.len() == 0
        || metadata.len() > MAX_WORKSPACE_AVATAR_BYTES as u64
    {
        return None;
    }

    let mut file = File::open(path).ok()?;
    let mut header = [0_u8; 12];
    let read = file.read(&mut header).ok()?;
    detect_avatar_media_type(&header[..read])
}

pub(crate) struct WorkspaceAvatar {
    pub(crate) bytes: Vec<u8>,
    pub(crate) content_type: &'static str,
}

async fn configured_workspace_root(state: &SharedDaemonState) -> Result<PathBuf, ApiError> {
    state
        .read()
        .await
        .workspace
        .as_ref()
        .map(|workspace| workspace.root_path.clone())
        .ok_or_else(|| ApiError::conflict("workspace is not configured"))
}

pub(crate) async fn handle_put_workspace_avatar(
    body: Vec<u8>,
    declared_content_type: Option<&str>,
    state: &SharedDaemonState,
) -> Result<(), ApiError> {
    if body.is_empty() {
        return Err(ApiError::bad_request_static(
            "workspace avatar must not be empty",
        ));
    }
    if body.len() > MAX_WORKSPACE_AVATAR_BYTES {
        return Err(ApiError::bad_request_static(
            "workspace avatar exceeds 5 MiB",
        ));
    }

    let detected_content_type = detect_avatar_media_type(&body).ok_or_else(|| {
        ApiError::bad_request_static("workspace avatar must be PNG, JPEG, or WebP")
    })?;
    if declared_content_type != Some(detected_content_type) {
        return Err(ApiError::bad_request_static(
            "workspace avatar content type does not match its bytes",
        ));
    }

    let root = configured_workspace_root(state).await?;
    let path = workspace_avatar_path(&root);
    let parent = path
        .parent()
        .expect("workspace avatar path always has an assets parent");
    std::fs::create_dir_all(parent).map_err(|error| {
        ApiError::service_unavailable(format!("workspace avatar could not be stored: {error}"))
    })?;
    AtomicFile::new(&path, AllowOverwrite)
        .write(|file| file.write_all(&body))
        .map_err(|error| {
            ApiError::service_unavailable(format!("workspace avatar could not be stored: {error}"))
        })?;
    Ok(())
}

pub(crate) async fn handle_get_workspace_avatar(
    state: &SharedDaemonState,
) -> Result<WorkspaceAvatar, ApiError> {
    let root = configured_workspace_root(state).await?;
    let path = workspace_avatar_path(&root);
    let metadata = path.metadata().map_err(|_| ApiError::not_found())?;
    if !metadata.is_file()
        || metadata.len() == 0
        || metadata.len() > MAX_WORKSPACE_AVATAR_BYTES as u64
    {
        return Err(ApiError::not_found());
    }

    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    File::open(path)
        .map_err(|_| ApiError::not_found())?
        .take((MAX_WORKSPACE_AVATAR_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| ApiError::not_found())?;
    if bytes.len() > MAX_WORKSPACE_AVATAR_BYTES {
        return Err(ApiError::not_found());
    }
    let content_type = detect_avatar_media_type(&bytes).ok_or_else(ApiError::not_found)?;
    Ok(WorkspaceAvatar {
        bytes,
        content_type,
    })
}

fn reviewed_roster(
    state: &crate::state::DaemonState,
    file: &WorkspaceFile,
) -> Result<BTreeMap<String, String>, ApiError> {
    let local: BTreeMap<_, _> = state
        .agents
        .iter()
        .map(|(id, runtime)| (runtime.config().name.trim().to_lowercase(), id.clone()))
        .collect();
    for agent in &file.agents {
        let name = agent.name.trim();
        if local.contains_key(&name.to_lowercase()) {
            continue;
        }
        let mut seen = std::collections::BTreeSet::new();
        for tool in agent.tools.iter().flatten() {
            if state.tool_registry.lookup(tool).is_none() {
                return Err(ApiError::bad_request(format!(
                    "anima.yaml: agent {name}: unknown tool '{tool}'"
                )));
            }
            if !seen.insert(tool) {
                return Err(ApiError::bad_request(format!(
                    "anima.yaml: agent {name}: duplicate tool '{tool}'"
                )));
            }
        }
    }
    Ok(local)
}

fn review_revision(
    root: &Path,
    file: &WorkspaceFile,
    local: &BTreeMap<String, String>,
) -> Result<String, ApiError> {
    use sha2::{Digest, Sha256};
    let existing: Vec<_> = file
        .agents
        .iter()
        .map(|agent| local.get(&agent.name.trim().to_lowercase()))
        .collect();
    let binding = serde_json::to_vec(&(root, file, existing))
        .map_err(|_| ApiError::bad_request_static("Unable to review this workspace"))?;
    Ok(hex::encode(Sha256::digest(binding)))
}

fn import_permissions(
    agent: &WorkspaceFileAgent,
    access: WorkspaceImportAccess,
) -> (PermissionMode, ApprovalPolicy) {
    let (mode, mut policy) = if access == WorkspaceImportAccess::ReadOnly || agent.read_only() {
        (
            PermissionMode::ReadOnly,
            ApprovalPolicy {
                write: PolicyAction::Deny,
                exec: PolicyAction::Deny,
                network: if access == WorkspaceImportAccess::Ask {
                    PolicyAction::Ask
                } else {
                    PolicyAction::Allow
                },
                delegate: PolicyAction::Deny,
            },
        )
    } else {
        let action = if access == WorkspaceImportAccess::Allow {
            PolicyAction::Allow
        } else {
            PolicyAction::Ask
        };
        (
            PermissionMode::Custom,
            ApprovalPolicy {
                write: action,
                exec: action,
                network: action,
                delegate: action,
            },
        )
    };
    for class in &agent.denied_actions {
        policy = policy.with(*class, PolicyAction::Deny);
    }
    (mode, policy)
}

/// Read-only inspection of a candidate workspace root: reports whether an
/// anima.yaml exists there and, when it does, a preview of the agency it
/// describes. Used by onboarding to offer resuming an existing workspace.
/// A relative rootPath resolves against the daemon's current working
/// directory; the web console always sends absolute paths.
pub(crate) async fn handle_inspect_workspace(
    root_path: &str,
    state: &SharedDaemonState,
) -> Result<WorkspaceInspectResponse, ApiError> {
    let not_found = || WorkspaceInspectResponse {
        found: false,
        review_revision: None,
        company_name: None,
        mission: None,
        values: None,
        agents: None,
        provider_available: None,
    };
    let trimmed = root_path.trim();
    if trimmed.is_empty() {
        return Err(ApiError::bad_request_static("rootPath is required"));
    }
    let candidate = PathBuf::from(trimmed);
    if !candidate.is_dir() {
        return Ok(not_found());
    }
    let yaml_path = candidate.join("anima.yaml");
    if !yaml_path.is_file() {
        return Ok(not_found());
    }
    let file = load_workspace_file(&yaml_path)?;
    // Mirror the resume contract up front: a workspace without a mission or
    // description cannot be adopted, so report it as malformed here instead
    // of showing a resume card that would always fail at resume time.
    let mission = file
        .mission
        .clone()
        .unwrap_or_else(|| file.description.clone());
    if mission.trim().is_empty() {
        return Err(ApiError::bad_request_static(
            "anima.yaml: mission or description is required",
        ));
    }
    // providerAvailable mirrors the providers catalog: unknown or
    // unconfigured providers (and the deterministic adapter) report false.
    // Only new agents use the providers named by the file.
    let (provider_keys, roster) = {
        let guard = state.read().await;
        (guard.provider_keys.clone(), reviewed_roster(&guard, &file)?)
    };
    let root = candidate
        .canonicalize()
        .map_err(|_| ApiError::bad_request_static("Could not resolve this folder"))?;
    let providers = provider_summaries_with_pool(&provider_keys);
    let provider_available = file.agents.iter().all(|agent| {
        if roster.contains_key(&agent.name.trim().to_lowercase()) {
            return true;
        }
        let provider = agent.effective_provider(&file.provider);
        providers.iter().any(|summary| {
            summary.id == provider && summary.configured && summary.id != "deterministic"
        })
    });
    Ok(WorkspaceInspectResponse {
        found: true,
        review_revision: Some(review_revision(&root, &file, &roster)?),
        company_name: Some(file.name.clone()),
        mission: file
            .mission
            .clone()
            .or_else(|| Some(file.description.clone()))
            .filter(|mission| !mission.trim().is_empty()),
        values: file.values.clone(),
        agents: Some(
            file.agents
                .iter()
                .map(|agent| WorkspaceInspectAgentPreview {
                    name: agent.name.trim().to_string(),
                    tools: agent.tools.clone().unwrap_or_default(),
                    read_only: agent.read_only(),
                    denied_actions: agent.denied_actions.clone(),
                    already_local: roster.contains_key(&agent.name.trim().to_lowercase()),
                    bio: Some(agent.bio.clone()).filter(|bio| !bio.trim().is_empty()),
                    provider: agent.effective_provider(&file.provider),
                    model: agent.model.clone().unwrap_or_else(|| file.model.clone()),
                })
                .collect(),
        ),
        provider_available: Some(provider_available),
    })
}

pub(crate) async fn handle_get_workspace(
    state: &SharedDaemonState,
) -> Result<WorkspaceResponse, ApiError> {
    let workspace = {
        let guard = state.read().await;
        guard.workspace.clone()
    };
    Ok(WorkspaceResponse {
        configured: workspace.is_some(),
        workspace: workspace.as_ref().map(config_response),
        default_root: default_root_label(),
        root_path_exists: None,
    })
}

pub(crate) async fn handle_put_workspace(
    body: Vec<u8>,
    state: &SharedDaemonState,
) -> Result<WorkspaceResponse, ApiError> {
    let request: WorkspaceConfigRequest = super::parse_json_body(body)?;
    let root_existed = Path::new(request.root_path.trim()).exists();
    let mut prospective_request = request.clone();
    prospective_request.validate_only = true;
    let prospective = validate_workspace_request(&prospective_request)?;
    {
        let guard = state.read().await;
        validate_document_workspace(&guard, Some(&prospective.root_path))?;
    }
    let config = if request.validate_only {
        prospective
    } else {
        validate_workspace_request(&request)?
    };

    if request.validate_only {
        let currently_configured = {
            let guard = state.read().await;
            guard.workspace.is_some()
        };
        return Ok(WorkspaceResponse {
            configured: currently_configured,
            workspace: Some(config_response(&config)),
            default_root: default_root_label(),
            root_path_exists: Some(root_existed),
        });
    }

    let persist_request = {
        let mut guard = state.write().await;
        validate_document_workspace(&guard, Some(&config.root_path))?;
        guard.set_workspace(Some(config));
        guard.control_plane_persist_request()
    };
    persist_request
        .save()
        .await
        .map_err(|error| ApiError::service_unavailable(error.to_string()))?;

    handle_get_workspace(state).await
}

fn validate_document_workspace(
    state: &crate::state::DaemonState,
    workspace: Option<&Path>,
) -> Result<(), ApiError> {
    crate::private_storage::workspace_boundary::ensure_state_separate(state, workspace).map_err(
        |message| {
            if state.ensure_profile_owned().is_err() {
                ApiError::service_unavailable(message)
            } else {
                ApiError::bad_request(message)
            }
        },
    )
}

fn prepare_bootstrap_agent(
    agent: super::contracts::BootstrapAgentRequest,
) -> Result<(AgentConfig, WorkspaceFileAgent), ApiError> {
    let name = agent.name.trim().to_string();
    if name.is_empty() {
        return Err(ApiError::bad_request_static("agent.name is required"));
    }
    let system = agent.system.trim().to_string();
    if system.is_empty() {
        return Err(ApiError::bad_request_static("agent.system is required"));
    }
    let model = agent.model.trim().to_string();
    if model.is_empty() {
        return Err(ApiError::bad_request_static("agent.model is required"));
    }
    let mode = agent.permission_mode;
    crate::permissions::PermissionMode::validate(
        mode,
        agent.permission_policy,
        agent.tools.is_some(),
        agent.confirm_unrestricted,
    )
    .map_err(ApiError::bad_request_static)?;
    let tool_names = mode
        .and_then(crate::permissions::PermissionMode::tool_names)
        .or(agent.tools)
        .unwrap_or_default()
        .iter()
        .map(|tool| tool.trim().to_string())
        .collect::<Vec<_>>();
    if tool_names.is_empty() && mode.is_none() {
        return Err(ApiError::bad_request_static(
            "agent.tools must not be empty",
        ));
    }

    // Build the AgentConfig with name-only tool descriptors; create_agent
    //    canonicalizes them against the registry before mutating state.
    let non_blank = |value: Option<String>| {
        value
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
    };
    // A blank or omitted bio is rejected rather than saved as an empty field.
    let bio = non_blank(agent.bio)
        .ok_or_else(|| ApiError::bad_request_static("agent.bio is required"))?;
    let style = non_blank(agent.style);
    let provider = non_blank(agent.provider);
    let adjectives = agent
        .adjectives
        .map(|items| {
            items
                .iter()
                .map(|item| item.trim().to_string())
                .filter(|item| !item.is_empty())
                .collect::<Vec<_>>()
        })
        .filter(|items| !items.is_empty());

    let tools = tool_names
        .iter()
        .map(|tool| ToolDescriptor {
            name: tool.clone(),
            description: String::new(),
            parameters_schema: BTreeMap::new(),
            examples: None,
        })
        .collect::<Vec<_>>();

    let mut config = AgentConfig {
        name: name.clone(),
        model: model.clone(),
        bio: Some(bio.clone()),
        lore: None,
        knowledge: None,
        topics: None,
        adjectives: adjectives.clone(),
        style: style.clone(),
        provider: provider.clone(),
        system: Some(system.clone()),
        tools: Some(tools),
        plugins: None,
        settings: None,
        fallbacks: Vec::new(),
    };

    if let Some(mode) = mode {
        mode.store(&mut config);
    }
    let yaml = WorkspaceFileAgent {
        name,
        bio,
        lore: None,
        knowledge: None,
        topics: None,
        adjectives,
        style,
        system,
        model: Some(model),
        provider,
        tools: Some(tool_names),
        denied_actions: [
            RiskClass::Write,
            RiskClass::Exec,
            RiskClass::Network,
            RiskClass::Delegate,
        ]
        .into_iter()
        .filter(|class| {
            agent
                .permission_policy
                .is_some_and(|policy| policy.action(*class) == Some(PolicyAction::Deny))
        })
        .collect(),
    };
    Ok((config, yaml))
}

pub(crate) async fn handle_bootstrap_workspace(
    body: Vec<u8>,
    state: &SharedDaemonState,
) -> Result<WorkspaceBootstrapResponse, ApiError> {
    let request: WorkspaceBootstrapRequest = super::parse_json_body(body)?;

    // Refuse to bootstrap twice: a configured workspace means this daemon was
    // already bootstrapped.
    {
        let guard = state.read().await;
        if guard.workspace.is_some() {
            return Err(ApiError::conflict("workspace is already bootstrapped"));
        }
        // A failed bootstrap restores this unconfigured fallback.
        validate_document_workspace(&guard, None)?;
    }

    let mode = request.agent.permission_mode;
    let policy = request.agent.permission_policy;
    let (config, agent_yaml) = prepare_bootstrap_agent(request.agent)?;
    {
        let guard = state.read().await;
        guard
            .tool_registry
            .validate_tools(config.tools.as_deref())
            .map_err(ApiError::bad_request)?;
    }
    // Validate everything before creating even the workspace directory.
    let mut workspace_request = request.workspace;
    workspace_request.validate_only = true;
    let prospective = validate_workspace_request(&workspace_request)?;
    {
        let guard = state.read().await;
        validate_document_workspace(&guard, Some(&prospective.root_path))?;
    }
    workspace_request.validate_only = false;
    let workspace_config = validate_workspace_request(&workspace_request)?;
    let yaml_path = workspace_config.root_path.join("anima.yaml");
    if yaml_path.is_file() {
        return Err(ApiError::conflict(format!(
            "anima.yaml already exists at {}",
            yaml_path.display()
        )));
    }
    let provider = config.provider.clone();
    let model = config.model.clone();
    let mut snapshots = Vec::with_capacity(2);
    let persist_request = {
        let mut guard = state.write().await;
        // Route callers hold the control-plane transaction for this whole handler.
        // Recheck under the write lock as well, before creating any agent.
        if guard.workspace.is_some() {
            return Err(ApiError::conflict("workspace is already bootstrapped"));
        }
        validate_document_workspace(&guard, Some(&workspace_config.root_path))?;
        validate_document_workspace(&guard, None)?;
        let agent = guard.create_agent(config).map_err(ApiError::bad_request)?;
        if let Some(mode) = mode {
            mode.apply(&mut guard, &agent.state.id, policy, true);
        } else {
            guard.start_free(&agent.state.id);
        }
        guard.start_growing(&agent.state.id);
        snapshots.push(agent);
        // Every workspace gets its steward together with its first agent.
        match crate::steward::ensure_steward(&mut guard, provider.as_deref(), Some(&model)) {
            Ok((steward, _)) => snapshots.push(steward),
            Err(error) => {
                super::agents::discard_new_agent(&mut guard, &snapshots[0].state.id);
                return Err(ApiError::bad_request(error));
            }
        }
        guard.set_workspace(Some(workspace_config.clone()));
        guard.control_plane_persist_request()
    };

    // Write anima.yaml at the workspace root after the agents exist,
    //    atomically (tmp file + rename within the same directory, i.e. the
    //    same filesystem). On IO failure roll back the state write so
    //    bootstrap stays atomic.
    let file = WorkspaceFile {
        name: workspace_config.company_name.clone(),
        description: workspace_config.mission.clone(),
        mission: Some(workspace_config.mission.clone()),
        values: (!workspace_config.values.is_empty()).then(|| workspace_config.values.clone()),
        model,
        provider: provider.unwrap_or_default(),
        agents: vec![agent_yaml],
    };
    let tmp_path = workspace_config.root_path.join("anima.yaml.tmp");
    let write_result = serde_yaml::to_string(&file)
        .map_err(|error| format!("failed to serialize anima.yaml: {error}"))
        .and_then(|yaml| {
            std::fs::write(&tmp_path, yaml)
                .and_then(|()| std::fs::rename(&tmp_path, &yaml_path))
                .map_err(|error| format!("failed to write anima.yaml: {error}"))
        });
    if let Err(message) = write_result {
        rollback_bootstrap(state, &snapshots, &yaml_path, &tmp_path).await;
        return Err(ApiError::service_unavailable(message));
    }

    // Persist the control-plane snapshot last; a failure here rolls back
    //    exactly like a yaml-write failure.
    if let Err(error) = persist_request.save().await {
        rollback_bootstrap(state, &snapshots, &yaml_path, &tmp_path).await;
        return Err(ApiError::service_unavailable(error.to_string()));
    }

    let guard = state.read().await;
    Ok(WorkspaceBootstrapResponse {
        workspace: config_response(&workspace_config),
        agent: AgentRuntimeSnapshotResponse::new(&snapshots[0], &guard),
        steward: AgentRuntimeSnapshotResponse::new(&snapshots[1], &guard),
    })
}

/// Undo a partially applied bootstrap: drop its agents and workspace state,
/// remove any written anima.yaml files, and persist the rolled-back state on
/// a best-effort basis.
async fn rollback_bootstrap(
    state: &SharedDaemonState,
    snapshots: &[AgentRuntimeSnapshot],
    yaml_path: &Path,
    tmp_path: &Path,
) {
    std::fs::remove_file(tmp_path).ok();
    std::fs::remove_file(yaml_path).ok();
    let rollback_request = {
        let mut guard = state.write().await;
        for snapshot in snapshots {
            super::agents::discard_new_agent(&mut guard, &snapshot.state.id);
        }
        // Restore the fallback admitted before any bootstrap mutation.
        guard.set_workspace(None);
        guard.control_plane_persist_request()
    };
    rollback_request.save().await.ok();
}

/// Adopt an existing workspace folder: parse its anima.yaml, create the
/// agents it lists (all equals) and the workspace steward, and mark the
/// workspace configured. Atomic, like bootstrap: all validation happens
/// before any mutation, a mid-batch creation failure rolls back the whole
/// batch, and a persist failure restores the previous state. The anima.yaml
/// file is never modified — resume does not own it.
///
/// Conflict + idempotency policy: a workspace already configured for a
/// DIFFERENT root is a 409. Otherwise (same root, or unconfigured) agents
/// whose names already exist are skipped — the persisted agent is kept — and
/// only the missing agents are created, so re-resuming a root restores what
/// is gone without duplicating what survives. When nothing needed creating at
/// all, resume returns 409 as a "nothing to do" signal.
pub(crate) async fn handle_resume_workspace(
    body: Vec<u8>,
    state: &SharedDaemonState,
) -> Result<WorkspaceResumeResponse, ApiError> {
    let request: WorkspaceResumeRequest = super::parse_json_body(body)?;

    // 1. Validate the folder WITHOUT creating it (validate_only=true): resume
    //    never creates directories; a missing folder or yaml is a 400.
    let root = validate_root_path(&request.root_path, true)?;
    {
        let guard = state.read().await;
        validate_document_workspace(&guard, Some(&root))?;
        validate_document_workspace(
            &guard,
            guard
                .workspace
                .as_ref()
                .map(|workspace| workspace.root_path.as_path()),
        )?;
    }
    let yaml_path = root.join("anima.yaml");
    if !yaml_path.is_file() {
        return Err(ApiError::bad_request(format!(
            "no anima.yaml found at {}",
            root.display()
        )));
    }
    let file = load_workspace_file(&yaml_path)?;

    // 2. Build the workspace config; the yaml owns these fields.
    let workspace_config = WorkspaceConfig {
        root_path: root,
        company_name: file.name.trim().to_string(),
        mission: file
            .mission
            .clone()
            .unwrap_or_else(|| file.description.clone())
            .trim()
            .to_string(),
        values: file.values.clone().unwrap_or_default(),
    };
    if workspace_config.mission.is_empty() {
        return Err(ApiError::bad_request_static(
            "anima.yaml: mission or description is required",
        ));
    }

    // 3. Build every agent's config up front so validation errors surface
    //    before any state mutation. Tool slugs are validated by create_agent
    //    against the registry before it inserts.
    let to_agent_config = |agent: &WorkspaceFileAgent| {
        let name = agent.name.trim().to_string();
        let model = agent
            .model
            .clone()
            .unwrap_or_else(|| file.model.clone())
            .trim()
            .to_string();
        let bio = agent.bio.trim().to_string();
        AgentConfig {
            name,
            model,
            bio: if bio.is_empty() { None } else { Some(bio) },
            lore: agent.lore.clone(),
            knowledge: agent.knowledge.clone(),
            topics: agent.topics.clone(),
            adjectives: agent.adjectives.clone(),
            style: agent.style.clone(),
            provider: Some(agent.effective_provider(&file.provider)),
            system: Some(agent.system.trim().to_string()),
            tools: agent.tools.as_ref().map(|tools| {
                tools
                    .iter()
                    .map(|tool| ToolDescriptor {
                        name: tool.clone(),
                        description: String::new(),
                        parameters_schema: BTreeMap::new(),
                        examples: None,
                    })
                    .collect::<Vec<_>>()
            }),
            plugins: None,
            settings: None,
            fallbacks: Vec::new(),
        }
    };
    let agent_configs = file.agents.iter().map(to_agent_config).collect::<Vec<_>>();
    let names_in_file: Vec<String> = agent_configs.iter().map(|c| c.name.clone()).collect();

    // 4. Conflict + skip rules, resolved inside one read: a workspace
    //    configured for a different root is a 409. Otherwise agents whose
    //    names already exist are skipped (the persisted agent is kept) and
    //    only the missing ones are created.
    let (configs_to_create, skipped) = {
        let guard = state.read().await;
        if let Some(current) = &guard.workspace {
            if current.root_path != workspace_config.root_path {
                return Err(ApiError::conflict(format!(
                    "workspace is already configured for {}",
                    current.root_path.display()
                )));
            }
        }
        let existing_names = reviewed_roster(&guard, &file)?;
        if request.review_revision
            != review_revision(&workspace_config.root_path, &file, &existing_names)?
        {
            return Err(ApiError::conflict(
                "The workspace changed. Check the folder and review permissions again.",
            ));
        }
        let mut skipped = Vec::new();
        let configs_to_create = agent_configs
            .into_iter()
            .zip(&file.agents)
            .filter(|(config, _)| {
                if existing_names.contains_key(&config.name.to_lowercase()) {
                    skipped.push(config.name.clone());
                    false
                } else {
                    true
                }
            })
            .collect::<Vec<_>>();
        (configs_to_create, skipped)
    };

    // Idempotency signal: a re-resume with the full roster already live has
    // nothing to do.
    let Some((first_new, _)) = configs_to_create.first() else {
        return Err(ApiError::conflict(
            "all agents from anima.yaml already exist",
        ));
    };
    let steward_model = (first_new.provider.clone(), first_new.model.clone());

    // 5. One write guard: create the missing agents in file order, then the
    //    steward if this workspace has none, tracking created ids so a
    //    failure mid-batch rolls back the whole batch.
    let mut created: Vec<(String, AgentRuntimeSnapshot)> = Vec::new();
    let (previous_workspace, persist_request, steward) = {
        let mut guard = state.write().await;
        validate_document_workspace(&guard, Some(&workspace_config.root_path))?;
        validate_document_workspace(
            &guard,
            guard
                .workspace
                .as_ref()
                .map(|workspace| workspace.root_path.as_path()),
        )?;
        let mut failure: Option<ApiError> = None;
        for (mut config, entry) in configs_to_create {
            let agent_name = config.name.clone();
            if let Err(message) = guard.tool_registry.validate_tools(config.tools.as_deref()) {
                failure = Some(ApiError::bad_request(format!(
                    "anima.yaml: agent {agent_name}: {message}"
                )));
                break;
            }
            let (mode, policy) = import_permissions(entry, request.access);
            if mode == PermissionMode::ReadOnly {
                if let Some(tools) = config.tools.as_mut() {
                    tools.retain(|tool| PermissionMode::is_inspection_tool(&tool.name));
                }
            }
            mode.store(&mut config);
            match guard.create_agent(config) {
                Ok(snapshot) => {
                    mode.apply_local_policy(&mut guard, &snapshot.state.id, policy);
                    created.push((snapshot.state.id.clone(), snapshot))
                }
                Err(message) => {
                    failure = Some(ApiError::bad_request(format!(
                        "anima.yaml: agent {agent_name}: {message}"
                    )));
                    break;
                }
            }
        }
        if failure.is_none() {
            match crate::steward::ensure_steward(
                &mut guard,
                steward_model.0.as_deref(),
                Some(&steward_model.1),
            ) {
                Ok((steward, true)) => created.push((steward.state.id.clone(), steward)),
                Ok((_, false)) => {}
                Err(message) => failure = Some(ApiError::bad_request(message)),
            }
        }
        if let Some(error) = failure {
            for (id, _) in &created {
                super::agents::discard_new_agent(&mut guard, id);
            }
            return Err(error);
        }
        let steward = guard
            .agent_states()
            .into_iter()
            .find(|agent| crate::steward::is_steward_config(&agent.config))
            .and_then(|agent| guard.get_agent(&agent.id))
            .expect("ensure_steward left a steward");
        let previous_workspace = guard.workspace.clone();
        guard.set_workspace(Some(workspace_config.clone()));
        (
            previous_workspace,
            guard.control_plane_persist_request(),
            steward,
        )
    };

    // 6. Persist; on failure roll back to the previous state (None for a
    //    fresh adopt). The yaml file is never touched.
    if let Err(error) = persist_request.save().await {
        rollback_resume(state, &created, previous_workspace).await;
        return Err(ApiError::service_unavailable(error.to_string()));
    }

    // Every agent the file lists, existing or new, in file order.
    let (agents, steward) = {
        let guard = state.read().await;
        let live = guard.list_agents();
        let agents = names_in_file
            .iter()
            .filter_map(|name| {
                live.iter().find(|snapshot| {
                    snapshot.state.name.trim().to_lowercase() == name.to_lowercase()
                })
            })
            .map(|snapshot| AgentRuntimeSnapshotResponse::new(snapshot, &guard))
            .collect::<Vec<_>>();
        (agents, AgentRuntimeSnapshotResponse::new(&steward, &guard))
    };
    if agents.is_empty() {
        return Err(ApiError::conflict(
            "the resumed agents were deleted concurrently; retry resume",
        ));
    }
    Ok(WorkspaceResumeResponse {
        workspace: config_response(&workspace_config),
        agents,
        steward,
        skipped,
    })
}

/// Undo a partially applied resume: remove only the agents this resume
/// created and restore the previous workspace config (Some when re-resuming
/// an already-configured root, None for a fresh adopt). Never touches the
/// yaml file — resume does not own it.
async fn rollback_resume(
    state: &SharedDaemonState,
    created: &[(String, AgentRuntimeSnapshot)],
    previous_workspace: Option<WorkspaceConfig>,
) {
    let rollback_request = {
        let mut guard = state.write().await;
        for (id, _) in created {
            super::agents::discard_new_agent(&mut guard, id);
        }
        // Restore the previous configuration admitted before creating agents.
        guard.set_workspace(previous_workspace);
        guard.control_plane_persist_request()
    };
    rollback_request.save().await.ok();
}

pub(super) fn validate_workspace_request(
    request: &WorkspaceConfigRequest,
) -> Result<WorkspaceConfig, ApiError> {
    let company = request.company_name.trim();
    if company.is_empty() {
        return Err(ApiError::bad_request_static("companyName is required"));
    }
    let mission = request.mission.trim();
    if mission.is_empty() {
        return Err(ApiError::bad_request_static("mission is required"));
    }
    let root = validate_root_path(&request.root_path, request.validate_only)?;
    let values = request
        .values
        .iter()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .take(5)
        .collect();
    Ok(WorkspaceConfig {
        root_path: root,
        company_name: company.to_string(),
        mission: mission.to_string(),
        values,
    })
}

fn validate_root_path(raw: &str, validate_only: bool) -> Result<PathBuf, ApiError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(ApiError::bad_request_static("rootPath is required"));
    }
    let candidate = PathBuf::from(trimmed);
    if !candidate.is_absolute() {
        return Err(ApiError::bad_request_static(
            "rootPath must be an absolute path",
        ));
    }
    if candidate.exists() {
        if !candidate.is_dir() {
            return Err(ApiError::bad_request_static("rootPath is not a directory"));
        }
    } else {
        let ancestor = candidate
            .ancestors()
            .skip(1)
            .find(|path| path.exists())
            .ok_or_else(|| ApiError::bad_request_static("rootPath has no existing ancestor"))?;
        if !ancestor.is_dir() {
            return Err(ApiError::bad_request_static(
                "rootPath's nearest existing ancestor is not a directory",
            ));
        }
        if !validate_only {
            std::fs::create_dir_all(&candidate).map_err(|error| {
                ApiError::bad_request(format!("rootPath could not be created: {error}"))
            })?;
        }
    }
    if validate_only && !candidate.exists() {
        // Nothing to canonicalize yet; return as-is.
        return Ok(candidate);
    }
    candidate
        .canonicalize()
        .map_err(|error| ApiError::bad_request(format!("rootPath could not be resolved: {error}")))
}

pub(super) fn config_response(config: &WorkspaceConfig) -> WorkspaceConfigResponse {
    WorkspaceConfigResponse {
        root_path: config.root_path.display().to_string(),
        company_name: config.company_name.clone(),
        mission: config.mission.clone(),
        values: config.values.clone(),
        has_avatar: inspect_workspace_avatar(&config.root_path).is_some(),
    }
}

pub(super) fn default_root_label() -> String {
    // Delegates to the same resolution the tools use so the label never
    // diverges. Tools reject a set-but-empty ANIMAOS_WORKSPACE_ROOT; the
    // pre-fill label falls back to the launch directory in that case.
    crate::tools::workspace_root_path("workspace", None)
        .ok()
        .or_else(|| std::env::current_dir().ok())
        .map(|path| path.display().to_string())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::{
        config_response, default_root_label, detect_avatar_media_type, handle_get_workspace_avatar,
        handle_put_workspace_avatar, MAX_WORKSPACE_AVATAR_BYTES,
    };
    use crate::control_plane_store::WorkspaceConfig;
    use crate::state::DaemonState;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};
    use tokio::sync::RwLock;

    static ENV_LOCK: Mutex<()> = Mutex::new(());
    static TEMP_COUNTER: AtomicUsize = AtomicUsize::new(0);

    const PNG_BYTES: &[u8] = b"\x89PNG\r\n\x1a\nworkspace-avatar";
    const JPEG_BYTES: &[u8] = &[0xff, 0xd8, 0xff, 0xe0, b'a', b'v', b'a', b't', b'a', b'r'];
    const WEBP_BYTES: &[u8] = b"RIFF\x04\x00\x00\x00WEBPavatar";

    struct TempWorkspace {
        root: PathBuf,
    }

    impl TempWorkspace {
        fn new(label: &str) -> Self {
            let root = std::env::temp_dir().join(format!(
                "anima-workspace-avatar-{label}-{}-{}",
                std::process::id(),
                TEMP_COUNTER.fetch_add(1, Ordering::SeqCst)
            ));
            std::fs::create_dir_all(&root).expect("temp workspace should be created");
            Self { root }
        }

        fn config(&self) -> WorkspaceConfig {
            WorkspaceConfig {
                root_path: self.root.clone(),
                company_name: "Acme".into(),
                mission: "Ship carefully".into(),
                values: vec!["care".into()],
            }
        }

        fn write_avatar(&self, bytes: &[u8]) {
            let assets = self.root.join("assets");
            std::fs::create_dir_all(&assets).expect("assets should be created");
            std::fs::write(assets.join("workspace-avatar"), bytes)
                .expect("avatar should be written");
        }
    }

    impl Drop for TempWorkspace {
        fn drop(&mut self) {
            if self.root.starts_with(std::env::temp_dir())
                && self
                    .root
                    .file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| name.starts_with("anima-workspace-avatar-"))
            {
                std::fs::remove_dir_all(&self.root).ok();
            }
        }
    }

    fn avatar_path(root: &Path) -> PathBuf {
        root.join("assets").join("workspace-avatar")
    }

    fn configured_state(workspace: &TempWorkspace) -> Arc<RwLock<DaemonState>> {
        let mut daemon = DaemonState::new();
        daemon.workspace = Some(workspace.config());
        Arc::new(RwLock::new(daemon))
    }

    struct EnvGuard {
        name: &'static str,
        previous: Option<std::ffi::OsString>,
    }

    impl EnvGuard {
        fn set(name: &'static str, value: &str) -> Self {
            let previous = std::env::var_os(name);
            std::env::set_var(name, value);
            Self { name, previous }
        }
    }

    impl Drop for EnvGuard {
        fn drop(&mut self) {
            if let Some(previous) = &self.previous {
                std::env::set_var(self.name, previous);
            } else {
                std::env::remove_var(self.name);
            }
        }
    }

    #[test]
    fn default_root_label_falls_back_to_launch_dir_when_env_empty() {
        let _lock = ENV_LOCK.lock().expect("env lock should not poison");
        let _guard = EnvGuard::set("ANIMAOS_WORKSPACE_ROOT", "");
        let expected = std::env::current_dir()
            .expect("current dir resolves")
            .display()
            .to_string();
        assert_eq!(default_root_label(), expected);
    }

    #[test]
    fn default_root_label_uses_env_path_when_set() {
        let _lock = ENV_LOCK.lock().expect("env lock should not poison");
        let _guard = EnvGuard::set("ANIMAOS_WORKSPACE_ROOT", "C:\\anima\\workspace");
        assert_eq!(default_root_label(), "C:\\anima\\workspace");
    }

    #[test]
    fn workspace_avatar_detects_supported_formats() {
        assert_eq!(detect_avatar_media_type(PNG_BYTES), Some("image/png"));
        assert_eq!(detect_avatar_media_type(JPEG_BYTES), Some("image/jpeg"));
        assert_eq!(detect_avatar_media_type(WEBP_BYTES), Some("image/webp"));
        assert_eq!(detect_avatar_media_type(b"not-an-image"), None);
    }

    #[test]
    fn workspace_avatar_config_response_reports_only_valid_asset() {
        let workspace = TempWorkspace::new("discovery");
        let config = workspace.config();
        assert!(!config_response(&config).has_avatar);

        workspace.write_avatar(PNG_BYTES);
        assert!(config_response(&config).has_avatar);

        let restored_config = workspace.config();
        assert!(config_response(&restored_config).has_avatar);

        workspace.write_avatar(b"invalid");
        assert!(!config_response(&config).has_avatar);

        let mut oversized = vec![0_u8; MAX_WORKSPACE_AVATAR_BYTES + 1];
        oversized[..PNG_BYTES.len()].copy_from_slice(PNG_BYTES);
        workspace.write_avatar(&oversized);
        assert!(!config_response(&config).has_avatar);
        assert!(avatar_path(&workspace.root).is_file());
    }

    #[tokio::test]
    async fn workspace_avatar_put_get_round_trips_supported_formats_and_replaces() {
        let workspace = TempWorkspace::new("round-trip");
        let state = configured_state(&workspace);

        for (bytes, content_type) in [
            (PNG_BYTES, "image/png"),
            (JPEG_BYTES, "image/jpeg"),
            (WEBP_BYTES, "image/webp"),
        ] {
            handle_put_workspace_avatar(bytes.to_vec(), Some(content_type), &state)
                .await
                .expect("valid avatar should be stored");
            let avatar = handle_get_workspace_avatar(&state)
                .await
                .expect("stored avatar should be returned");
            assert_eq!(avatar.content_type, content_type);
            assert_eq!(avatar.bytes, bytes);
        }

        assert_eq!(
            std::fs::read(avatar_path(&workspace.root)).expect("avatar should be readable"),
            WEBP_BYTES
        );
    }

    #[tokio::test]
    async fn workspace_avatar_rejects_invalid_upload_without_replacing_previous_asset() {
        let workspace = TempWorkspace::new("invalid-upload");
        let state = configured_state(&workspace);
        handle_put_workspace_avatar(PNG_BYTES.to_vec(), Some("image/png"), &state)
            .await
            .expect("initial avatar should be stored");

        for (bytes, content_type) in [
            (Vec::new(), Some("image/png")),
            (b"invalid".to_vec(), Some("image/png")),
            (JPEG_BYTES.to_vec(), Some("image/png")),
            (PNG_BYTES.to_vec(), Some("text/plain")),
        ] {
            assert!(handle_put_workspace_avatar(bytes, content_type, &state)
                .await
                .is_err());
        }

        let oversized = vec![0_u8; MAX_WORKSPACE_AVATAR_BYTES + 1];
        assert!(
            handle_put_workspace_avatar(oversized, Some("image/png"), &state)
                .await
                .is_err()
        );
        let avatar = handle_get_workspace_avatar(&state)
            .await
            .expect("previous avatar should survive rejected uploads");
        assert_eq!(avatar.bytes, PNG_BYTES);
    }

    #[tokio::test]
    async fn workspace_avatar_get_rejects_missing_invalid_and_oversized_assets() {
        let workspace = TempWorkspace::new("invalid-read");
        let state = configured_state(&workspace);
        assert!(handle_get_workspace_avatar(&state).await.is_err());

        workspace.write_avatar(b"invalid");
        assert!(handle_get_workspace_avatar(&state).await.is_err());

        let mut oversized = vec![0_u8; MAX_WORKSPACE_AVATAR_BYTES + 1];
        oversized[..PNG_BYTES.len()].copy_from_slice(PNG_BYTES);
        workspace.write_avatar(&oversized);
        assert!(handle_get_workspace_avatar(&state).await.is_err());
    }

    #[tokio::test]
    async fn workspace_avatar_put_rejects_unconfigured_workspace() {
        let state = Arc::new(RwLock::new(DaemonState::new()));
        assert!(
            handle_put_workspace_avatar(PNG_BYTES.to_vec(), Some("image/png"), &state)
                .await
                .is_err()
        );
    }
}
