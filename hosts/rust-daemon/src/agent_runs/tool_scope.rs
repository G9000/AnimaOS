//! One selection contract for execution and owner-visible capability inspection.
use anima_core::{AgentConfig, DataValue, ToolDescriptor};
use serde::Serialize;
use utoipa::ToSchema;

pub(crate) mod readiness;

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChatToolCapability {
    name: String,
    description: String,
    origin: &'static str,
    risk: &'static str,
    approval: &'static str,
    argument_dependent: bool,
    available: bool,
    reason: Option<&'static str>,
}

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChatConnectionCapability {
    id: String,
    label: String,
    state: String,
}

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChatCapabilities {
    agent_id: String,
    session_id: String,
    basis: &'static str,
    run_id: Option<String>,
    preparing: bool,
    tools: Vec<ChatToolCapability>,
    readiness: readiness::ChatReadiness,
    connections: Vec<ChatConnectionCapability>,
    notice: &'static str,
    runtime: crate::routes::capabilities::RuntimeCapabilityObservation,
}

#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Scope {
    pub can_delegate: bool,
    pub helper_completion: bool,
    pub workflow_job: bool,
    pub reminder_verification: bool,
    pub delegated: bool,
    pub peers: bool,
    pub owner_chat: bool,
    pub owner_main: bool,
    pub mcp_available: bool,
    pub automatic_mcp: bool,
    pub grows: bool,
    /// The owner lets agents offer a second opinion on this turn.
    pub second_opinion: bool,
}

pub(crate) fn discovery_configured(config: &AgentConfig) -> bool {
    config
        .settings
        .as_ref()
        .and_then(|s| s.additional.get("toolDiscovery"))
        == Some(&DataValue::Bool(true))
        || (config.allows_tool("search_tools") && config.allows_tool("describe_tool"))
}

pub(crate) fn discovery(config: &AgentConfig, scope: Scope) -> bool {
    !scope.reminder_verification && discovery_configured(config)
}

pub(crate) fn select(
    config: &AgentConfig,
    ready_mcp: &[ToolDescriptor],
    scope: Scope,
) -> Vec<ToolDescriptor> {
    let registry = crate::tools::ToolRegistry::new();
    let mut tools = config.tools.clone().unwrap_or_default();
    // Existing agents may retain older serialized history schemas. Refresh
    // definitions only for names they already hold; this adds no grant.
    for tool in &mut tools {
        if crate::tools::handoff::participates(&tool.name) {
            if let Some(mut current) = registry.descriptor(&tool.name) {
                let mut legacy = current.clone();
                crate::tools::handoff::scope_parameters(&mut legacy, config, false);
                if *tool == legacy || *tool == current {
                    crate::tools::handoff::scope_parameters(&mut current, config, scope.owner_chat);
                    *tool = current;
                }
            }
        }
        if matches!(
            tool.name.as_str(),
            "search_conversations"
                | "read_conversation_window"
                | "create_automation"
                | "desktop_observe"
                | "desktop_act"
        ) {
            if let Some(current) = registry.descriptor(&tool.name) {
                *tool = current;
            }
        }
    }
    if scope.automatic_mcp && !super::is_helper_config(config) && !scope.delegated && !scope.peers {
        for tool in ready_mcp {
            if !tools.contains(tool) {
                tools.retain(|old| old.name != tool.name);
                tools.push(tool.clone());
            }
        }
    }
    // Talking with other agents is an owner grant on both sides; a helper
    // never talks with agents.
    let talks = super::talks_with_agents(config);
    // The steward reads the whole roster without talking with agents.
    let steward = crate::steward::is_steward_config(config);
    tools.retain(|tool| {
        !matches!(tool.name.as_str(), "spawn_helper" | "dissolve_helpers")
            && (talks
                || !super::PEER_TOOLS.contains(&tool.name.as_str())
                || (steward && tool.name == "list_workspace_agents"))
            && (scope.can_delegate
                || !matches!(
                    tool.name.as_str(),
                    "delegate_to_agent"
                        | "spawn_helper_async"
                        | "spawn_helpers"
                        | "wait_helper_runs"
                        | "list_helper_runs"
                        | "steer_helper"
                        | "stop_helper"
                ))
    });
    if scope.workflow_job {
        tools.retain(|tool| {
            !super::is_coordination_tool(&tool.name)
                && !matches!(
                    tool.name.as_str(),
                    "create_workflow" | "save_workflow_template" | "run_workflow_template"
                )
        });
    }
    if scope.helper_completion {
        tools.retain(|tool| {
            !super::is_coordination_tool(&tool.name)
                && !crate::tools::is_automation_tool(&tool.name)
                && tool.name != "bg_start"
        });
    }
    if scope.delegated {
        tools.retain(|tool| !matches!(tool.name.as_str(), "send_message" | "broadcast_message"));
    }
    tools.retain(|tool| !tool.name.starts_with("mcp_") || ready_mcp.contains(tool));
    let mut add = |names: &[&str]| {
        for name in names {
            if !tools.iter().any(|tool| tool.name == *name) {
                tools.push(registry.descriptor(name).expect("registered native tool"));
            }
        }
    };
    if !super::is_helper_config(config)
        && !scope.delegated
        && !scope.peers
        && config.allows_tool("memory_add")
    {
        add(&["core_memory"]);
    }
    if scope.can_delegate {
        add(&["spawn_helper", "dissolve_helpers"]);
    }
    if discovery(config, scope) {
        add(&["search_tools", "describe_tool"]);
    }
    if scope.reminder_verification {
        tools.clear();
    }
    tools.retain(|tool| {
        !matches!(
            tool.name.as_str(),
            "clear_main_chat"
                | "rename_chat"
                | "manage_chat_goal"
                | "compact_chat"
                | "export_chat"
                | "change_look"
                | crate::second_opinion::OFFER_TOOL
                | "set_agent_talk"
                | "change_personality"
                | crate::tools::about_me::NAME
                | "manage_mcp"
                | crate::tools::account_action::NAME
                | "manage_skill_runtime"
                | "inspect_skill_source"
                | "import_skill"
                | "manage_skill_setup"
                | "show_result"
                | "list_results"
        )
    });
    if scope.owner_chat {
        for name in [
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
        ] {
            tools.push(registry.descriptor(name).expect("registered owner control"));
        }
        if !scope.peers
            && !scope.delegated
            && !scope.helper_completion
            && !scope.workflow_job
            && !scope.reminder_verification
            && !super::is_helper_config(config)
            && crate::permissions::PermissionMode::permits(
                config,
                crate::tools::account_action::NAME,
            )
        {
            tools.push(
                registry
                    .descriptor(crate::tools::account_action::NAME)
                    .unwrap(),
            );
        }
        if scope.grows {
            tools.push(registry.descriptor(crate::tools::about_me::NAME).unwrap());
        }
        if scope.mcp_available {
            tools.push(registry.descriptor("manage_mcp").unwrap());
        }
        if scope.second_opinion {
            tools.push(
                registry
                    .descriptor(crate::second_opinion::OFFER_TOOL)
                    .unwrap(),
            );
        }
    }
    if scope.owner_main {
        tools.push(registry.descriptor("clear_main_chat").unwrap());
    }
    tools.retain(|tool| {
        (!crate::tools::desktop::is_tool(&tool.name)
            || (scope.owner_chat
                && !scope.peers
                && !scope.delegated
                && !scope.helper_completion
                && !scope.workflow_job
                && !super::is_helper_config(config)))
            && crate::permissions::PermissionMode::permits(config, &tool.name)
    });
    tools
}

impl super::AgentRunCoordinator {
    pub(crate) async fn chat_capabilities(
        &self,
        agent_id: &str,
        session_id: &str,
    ) -> Result<ChatCapabilities, crate::routes::ApiError> {
        use crate::sessions::{SessionKind, SessionOrigin};
        let connection_views = match &self.mcp {
            Some(manager) => manager.list(agent_id).await.unwrap_or_default(),
            None => vec![],
        };
        let state = self.state.read().await;
        let runtime = state
            .agents
            .get(agent_id)
            .ok_or_else(crate::routes::ApiError::not_found)?;
        let session = state
            .sessions
            .get(agent_id, session_id)
            .ok_or_else(crate::routes::ApiError::not_found)?;
        if session.kind != SessionKind::Chat
            || !matches!(session.origin, SessionOrigin::Web | SessionOrigin::Api)
            || session.parent_run_id.is_some()
            || session.parent_agent_id.is_some()
            || super::is_helper_config(runtime.config())
        {
            return Err(crate::routes::ApiError::conflict(
                "Capabilities require a direct owner web/API chat",
            ));
        }
        let owner_chat = !session.archived
            && session.pending_clear_run_id.is_none()
            && !state.pending_history_deletions.iter().any(|d| {
                d.agent_id == agent_id && d.session_id.as_deref().is_none_or(|id| id == session_id)
            });
        let scope = Scope {
            can_delegate: super::is_standalone(runtime.state_ref()),
            owner_chat,
            owner_main: owner_chat && session.main_chat && session.has_main_chat_identity(),
            mcp_available: self.mcp.is_some(),
            automatic_mcp: crate::mcp::McpToolAccess::for_agent(&state, agent_id)
                == crate::mcp::McpToolAccess::Automatic,
            grows: state.growing(agent_id).is_some(),
            second_opinion: state.second_opinion().enabled,
            ..Scope::default()
        };
        let ready = self
            .mcp
            .as_ref()
            .map(|m| m.ready_descriptors(agent_id))
            .unwrap_or_default();
        let mut current = select(runtime.config(), &ready, scope);
        if !owner_chat {
            current.clear();
        }
        let active = state
            .runs
            .for_session(agent_id, session_id)
            .into_iter()
            .find(|r| r.status.is_in_flight() && r.started_at_ms.is_some());
        let (basis, run_id, preparing, ceiling, catalog) = match active {
            Some(run) => {
                let captured = state.live.runs().tool_scope(&run.id);
                let preparing = captured.is_none();
                let captured = captured.unwrap_or_default();
                (
                    "active_turn",
                    Some(run.id.clone()),
                    preparing,
                    captured.tools,
                    captured.catalog,
                )
            }
            None => ("next_owner_turn", None, false, current.clone(), None),
        };
        let agent = runtime.state_ref();
        let running = active.is_none_or(|r| {
            r.stop.is_none()
                && state
                    .live
                    .runs()
                    .control(&r.id)
                    .is_some_and(|c| !c.cancel.is_cancelled())
        });
        let catalog = catalog.map(|weak| weak.upgrade());
        let unrestricted = crate::permissions::PermissionMode::of(&agent.config)
            == Some(crate::permissions::PermissionMode::Unrestricted);
        let mut tools: Vec<_> = ceiling.iter().map(|tool| {
            let same_grant = current.contains(tool) || (
                crate::tools::handoff::participates(&tool.name)
                && state.tool_registry.matches_native(tool, &agent.config)
                && current.iter().any(|now| now.name == tool.name && state.tool_registry.matches_native(now,&agent.config))
            );
            let available = running && same_grant
                && catalog.as_ref().is_none_or(|catalog| catalog.as_ref()
                    .is_some_and(|captured| captured.still_permitted(&state, &tool.name)));
            let risk = crate::approvals::policy::risk_class(&tool.name);
            let verdict = state.approval_policy_verdict(agent, session_id, &anima_core::ToolCall {
                id: "capabilities".into(), name: tool.name.clone(), args: Default::default(),
            });
            let approval = match verdict {
                crate::approvals::Verdict::Allow if !unrestricted && (crate::tools::desktop::is_tool(&tool.name)
                    || crate::images::is_tool(&tool.name)
                    || matches!(tool.name.as_str(), "manage_skill_runtime" | "manage_skill_setup")) => "ask",
                crate::approvals::Verdict::Allow => "allow",
                crate::approvals::Verdict::Ask => "ask",
                crate::approvals::Verdict::Deny => "deny",
            };
            ChatToolCapability {
                name: tool.name.clone(),
                description: tool.description.chars().take(384).collect(),
                origin: if tool.name.starts_with("mcp_") { "mcp" } else { "native" },
                risk: risk.as_str(), approval,
                argument_dependent: risk != crate::approvals::RiskClass::Read,
                available: available && approval != "deny",
                reason: if !available { Some("Current grants, connection readiness, or chat state no longer permit this tool") }
                    else if approval == "deny" { Some("Current owner policy denies this tool class") } else { None },
            }
        }).collect();
        let runtime = crate::routes::capabilities::runtime_observation(&state);
        let readiness = readiness::inspect(
            &state,
            agent_id,
            &runtime,
            &current,
            &mut tools,
            owner_chat && active.is_none(),
        );
        Ok(ChatCapabilities {
            runtime,
            readiness,
            agent_id: agent_id.into(),
            session_id: session_id.into(),
            basis,
            run_id,
            preparing,
            tools,
            connections: connection_views
                .into_iter()
                .map(|v| ChatConnectionCapability {
                    id: v.record.id,
                    label: v.record.label,
                    state: v.state.as_str().into(),
                })
                .collect(),
            notice: "Scope is rechecked for every call. Approval rules, argument-specific safeguards, provider credentials and service availability can still prevent execution. This view grants no permissions.",
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(tools: &[ToolDescriptor]) -> Vec<&str> {
        tools.iter().map(|tool| tool.name.as_str()).collect()
    }

    #[test]
    fn handoff_parameters_follow_owner_grants_and_never_validate_a_modified_schema() {
        let registry = crate::tools::ToolRegistry::new();
        let mut config = crate::agent_runs::test_support::companion_config("scope");
        config.tools = Some(
            registry
                .resolve_descriptors(["read_file", "connected_search", "calculate", "write_file"])
                .unwrap(),
        );
        let selects = |owner_chat| {
            select(
                &config,
                &[],
                Scope {
                    owner_chat,
                    ..Scope::default()
                },
            )
        };
        for tool in selects(false)
            .iter()
            .filter(|t| crate::tools::handoff::participates(&t.name))
        {
            let schema = serde_json::to_string(&tool.parameters_schema).unwrap();
            assert!(!schema.contains("for_use") && !schema.contains("source_refs"));
            assert!(registry.matches_native(tool, &config));
        }
        let mut file = selects(true)
            .into_iter()
            .find(|t| t.name == "read_file")
            .unwrap();
        let schema = serde_json::to_string(&file.parameters_schema).unwrap();
        assert!(schema.contains("write_file") && !schema.contains("mail_create_draft"));
        assert!(registry.matches_native(&file, &config));
        file.parameters_schema.insert(
            "additionalProperties".into(),
            DataValue::String("modified".into()),
        );
        assert!(!registry.matches_native(&file, &config));
    }

    #[test]
    fn every_standalone_agent_runs_its_own_helpers_and_talks_only_when_granted() {
        let registry = crate::tools::ToolRegistry::new();
        let own_run = Scope {
            can_delegate: true,
            ..Scope::default()
        };
        // No role setting at all: a plain agent still gets its own helpers.
        let mut config = crate::agent_runs::test_support::companion_config("solo");
        config.settings = None;
        let solo = select(&config, &[], own_run);
        assert!(names(&solo).contains(&"spawn_helper"));
        for peer in crate::agent_runs::PEER_TOOLS {
            assert!(
                !names(&solo).contains(&peer),
                "{peer} offered without a grant"
            );
        }

        config.tools = Some(
            registry
                .resolve_descriptors(crate::agent_runs::PEER_TOOLS)
                .unwrap(),
        );
        let talking = select(&config, &[], own_run);
        for peer in crate::agent_runs::PEER_TOOLS {
            assert!(
                names(&talking).contains(&peer),
                "{peer} missing after the grant"
            );
        }
        // Answering a peer or a delegated task never hands the work on again.
        for scope in [
            Scope {
                peers: true,
                ..Scope::default()
            },
            Scope {
                delegated: true,
                ..Scope::default()
            },
        ] {
            let tools = select(&config, &[], scope);
            assert!(!names(&tools).contains(&"delegate_to_agent"));
            assert!(!names(&tools).contains(&"spawn_helper"));
        }

        let mut helper = config.clone();
        helper.settings = Some(anima_core::AgentSettings {
            additional: std::collections::BTreeMap::from([(
                "workspaceRole".into(),
                DataValue::String("helper".into()),
            )]),
            ..Default::default()
        });
        let helper_tools = select(&helper, &[], Scope::default());
        for peer in crate::agent_runs::PEER_TOOLS {
            assert!(!names(&helper_tools).contains(&peer), "helper got {peer}");
        }
    }

    #[test]
    fn unrestricted_account_actions_require_both_a_connected_grant_and_a_direct_owner_chat() {
        use crate::permissions::PermissionMode;
        let registry = crate::tools::ToolRegistry::new();
        let mut config = crate::agent_runs::test_support::companion_config("owner");
        let direct = Scope {
            owner_chat: true,
            ..Scope::default()
        };
        let has_action = |agent: &AgentConfig, scope| {
            names(&select(agent, &[], scope)).contains(&crate::tools::account_action::NAME)
        };
        PermissionMode::Unrestricted.store(&mut config);
        config.tools = Some(
            registry
                .resolve_descriptors(["mail_list_messages"])
                .unwrap(),
        );
        assert!(!has_action(&config, direct));
        for source in crate::tools::account_action::SOURCES {
            config.tools = Some(
                registry
                    .resolve_descriptors([*source, crate::tools::account_action::NAME])
                    .unwrap(),
            );
            for mode in [
                PermissionMode::ReadOnly,
                PermissionMode::Custom,
                PermissionMode::Operate,
                PermissionMode::FullAccess,
            ] {
                mode.store(&mut config);
                assert!(!has_action(&config, direct));
            }
            PermissionMode::Unrestricted.store(&mut config);
            config.tools = Some(registry.resolve_descriptors([*source]).unwrap());
            assert!(has_action(&config, direct));
            for scope in [
                Scope::default(),
                Scope {
                    peers: true,
                    ..direct
                },
                Scope {
                    delegated: true,
                    ..direct
                },
                Scope {
                    workflow_job: true,
                    ..direct
                },
                Scope {
                    helper_completion: true,
                    ..direct
                },
                Scope {
                    reminder_verification: true,
                    ..direct
                },
            ] {
                assert!(!has_action(&config, scope));
            }
        }
    }

    #[test]
    fn general_setup_controls_are_derived_for_owners_and_never_smuggled_through_saved_grants() {
        let registry = crate::tools::ToolRegistry::new();
        let mut config = crate::agent_runs::test_support::companion_config("setup");
        for name in ["inspect_skill_source", "import_skill", "manage_skill_setup"] {
            let descriptor = registry.descriptor(name).unwrap();
            config.tools = Some(vec![descriptor.clone()]);
            assert!(select(
                &config,
                &[],
                Scope {
                    owner_chat: true,
                    ..Scope::default()
                }
            )
            .contains(&descriptor));
            for scope in [
                Scope::default(),
                Scope {
                    delegated: true,
                    ..Scope::default()
                },
                Scope {
                    peers: true,
                    ..Scope::default()
                },
                Scope {
                    workflow_job: true,
                    ..Scope::default()
                },
                Scope {
                    reminder_verification: true,
                    ..Scope::default()
                },
            ] {
                assert!(
                    !select(&config, &[], scope)
                        .iter()
                        .any(|tool| tool.name == name),
                    "{name} escaped its owner control scope"
                );
            }
        }
    }

    #[test]
    fn history_schema_refresh_keeps_the_original_grants_and_updates_existing_agent_definitions() {
        let mut config = crate::agent_runs::test_support::companion_config("Mom");
        let mut stale = crate::tools::ToolRegistry::new()
            .descriptor("search_conversations")
            .unwrap();
        stale.description = "old search definition".into();
        stale.parameters_schema.clear();
        config.tools = Some(vec![stale]);
        let selected = select(
            &config,
            &[],
            Scope {
                owner_chat: true,
                ..Scope::default()
            },
        );
        assert_eq!(
            selected
                .iter()
                .find(|tool| tool.name == "search_conversations")
                .unwrap(),
            &crate::tools::ToolRegistry::new()
                .descriptor("search_conversations")
                .unwrap()
        );
        assert!(
            !selected
                .iter()
                .any(|tool| tool.name == "read_conversation_window"),
            "schema refresh cannot add a grant"
        );
    }

    async fn fixture() -> (super::super::AgentRunCoordinator, String) {
        let (coordinator, agent) = crate::agent_runs::test_support::coordinator_with(
            crate::agent_runs::test_support::ScriptedModel::new(vec![]),
        )
        .await;
        crate::agent_runs::test_support::add_chat(&coordinator, &agent, "chat:capabilities").await;
        (coordinator, agent)
    }

    #[tokio::test]
    async fn idle_capabilities_use_the_execution_selector_for_the_same_direct_owner_chat() {
        let (coordinator, agent) = fixture().await;
        let expected = {
            let state = coordinator.state.read().await;
            let runtime = state.agents.get(&agent).unwrap();
            select(
                runtime.config(),
                &[],
                Scope {
                    can_delegate: super::super::is_standalone(&runtime.state()),
                    owner_chat: true,
                    ..Scope::default()
                },
            )
        };
        let view = coordinator
            .chat_capabilities(&agent, "chat:capabilities")
            .await
            .unwrap();
        assert_eq!(view.basis, "next_owner_turn");
        assert!(view.run_id.is_none());
        assert!(!view.preparing);
        assert_eq!(
            view.tools
                .iter()
                .map(|tool| tool.name.as_str())
                .collect::<Vec<_>>(),
            expected
                .iter()
                .map(|tool| tool.name.as_str())
                .collect::<Vec<_>>()
        );
        assert!(view.tools.iter().all(|tool| tool.available));
    }

    #[tokio::test]
    async fn readiness_separates_granted_and_ungranted_tools_without_exposing_accounts() {
        use crate::connectors::mail::{MailConnector, MailRecord, Provider};
        let (coordinator, agent) = fixture().await;
        {
            let mut state = coordinator.state.write().await;
            let mut config = state.agents[&agent].config().clone();
            config.tools = Some(
                state
                    .tool_registry
                    .resolve_descriptors(["calculate", "mail_list_messages"])
                    .unwrap(),
            );
            state.restore_agent_config(&agent, config);
            let private = "account-private-canary";
            for (id, owner, status) in [
                ("private-1", agent.as_str(), "reauthRequired"),
                ("private-2", "other-agent", "active"),
            ] {
                state.mail_records.insert(
                    id.into(),
                    MailRecord {
                        connector: MailConnector {
                            id: id.into(),
                            agent_id: owner.into(),
                            provider: Provider::Gmail,
                            account_label: Some(private.into()),
                            status: status.into(),
                            created_at_ms: 1,
                            updated_at_ms: 2,
                            last_synced_at_ms: Some(1),
                            error: Some(private.into()),
                            email: None,
                        },
                        deleted: false,
                        messages: vec![],
                        auth_generation: private.into(),
                        email: None,
                    },
                );
            }
        }
        let view = coordinator
            .chat_capabilities(&agent, "chat:capabilities")
            .await
            .unwrap();
        assert!(!view.tools.iter().any(|t| t.name == "mail_create_draft"));
        assert!(
            !view
                .tools
                .iter()
                .find(|t| t.name == "mail_list_messages")
                .unwrap()
                .available
        );
        let snapshot = serde_json::to_value(view.readiness).unwrap();
        assert!(!snapshot.to_string().contains("private"));
        assert!(snapshot["checkedAtMs"].as_u64().unwrap() > 0);
        let row = |name: &str| {
            snapshot["tools"]
                .as_array()
                .unwrap()
                .iter()
                .find(|row| row["name"] == name)
                .unwrap()
        };
        for flag in [
            "installed",
            "configured",
            "permitted",
            "verified",
            "available",
        ] {
            assert_eq!(row("calculate")[flag], true, "{flag}");
        }
        assert_eq!(row("calculate")["stale"], false);
        assert!(row("calculate")["repair"].is_null());
        assert_eq!(row("mail_create_draft")["permitted"], false);
        let mail = row("mail_list_messages");
        assert_eq!(mail["permitted"], true);
        assert_eq!(mail["configured"], false);
        assert_eq!(mail["stale"], true);
        assert_eq!(mail["verified"], false);
        assert_eq!(mail["available"], false);
        assert_eq!(mail["repair"], "connections");
        assert!(mail.get("connectionId").is_none());
        assert!(mail["reason"].is_string());
        let ungranted = row("read_file");
        assert_eq!(ungranted["installed"], true);
        assert_eq!(ungranted["permitted"], false);
        assert_eq!(ungranted["repair"], "permissions");
        assert!(ungranted["approval"].is_null());
    }

    #[tokio::test]
    async fn active_capability_ceiling_cannot_gain_grants_and_rechecks_revocation_policy_and_cancel(
    ) {
        let (coordinator, agent) = fixture().await;
        let registry = crate::tools::ToolRegistry::new();
        let run_id = {
            let mut state = coordinator.state.write().await;
            let mut config = state.agents.get(&agent).unwrap().config().clone();
            config.tools = Some(
                registry
                    .resolve_descriptors(["calculate", "write_file"])
                    .unwrap(),
            );
            state.restore_agent_config(&agent, config.clone());
            let record = crate::runs::RunRecord::running(
                crate::runs::RunStart {
                    agent_id: agent.clone(),
                    session_id: "chat:capabilities".into(),
                    source: crate::runs::RunSource::Api,
                    source_ref: None,
                    idempotency_key: None,
                    text: "Held owner turn".into(),
                    model: config.model.clone(),
                    provider: config.provider.clone(),
                    parent_run_id: None,
                },
                10,
            );
            let id = record.id.clone();
            state.runs.insert(record);
            state.live.runs().register(&id);
            state.live.runs().set_tool_scope(
                &id,
                registry
                    .resolve_descriptors(["calculate", "write_file"])
                    .unwrap(),
                None,
            );
            // Even a later caller cannot widen this live run's captured ceiling.
            state.live.runs().set_tool_scope(
                &id,
                registry
                    .resolve_descriptors(["calculate", "write_file", "read_file"])
                    .unwrap(),
                None,
            );
            id
        };
        let first = coordinator
            .chat_capabilities(&agent, "chat:capabilities")
            .await
            .unwrap();
        assert_eq!(first.basis, "active_turn");
        assert_eq!(first.run_id.as_deref(), Some(run_id.as_str()));
        assert!(!first.preparing);
        assert!(first.tools.iter().all(|tool| tool.available));
        {
            let mut state = coordinator.state.write().await;
            let mut config = state.agents.get(&agent).unwrap().config().clone();
            config.tools = Some(
                registry
                    .resolve_descriptors(["read_file", "write_file"])
                    .unwrap(),
            );
            state.restore_agent_config(&agent, config);
            state.approvals.set_policy(
                &agent,
                crate::approvals::ApprovalPolicy::default().with(
                    crate::approvals::RiskClass::Write,
                    crate::approvals::PolicyAction::Deny,
                ),
            );
        }
        let changed = coordinator
            .chat_capabilities(&agent, "chat:capabilities")
            .await
            .unwrap();
        assert!(!changed.tools.iter().any(|tool| tool.name == "read_file"));
        let revoked = changed
            .tools
            .iter()
            .find(|tool| tool.name == "calculate")
            .unwrap();
        assert!(!revoked.available);
        assert!(revoked.reason.is_some());
        let denied = changed
            .tools
            .iter()
            .find(|tool| tool.name == "write_file")
            .unwrap();
        assert!(!denied.available);
        assert_eq!(denied.approval, "deny");
        {
            let state = coordinator.state.read().await;
            state.live.runs().control(&run_id).unwrap().cancel.cancel();
        }
        let cancelled = coordinator
            .chat_capabilities(&agent, "chat:capabilities")
            .await
            .unwrap();
        assert_eq!(cancelled.basis, "active_turn");
        assert!(cancelled.tools.iter().all(|tool| !tool.available));
    }

    #[tokio::test]
    async fn owner_capability_http_is_uncached_and_does_not_start_a_run_or_change_grants() {
        use axum::{
            body::{to_bytes, Body},
            http::{Request, StatusCode},
        };
        use tower::ServiceExt;
        let (coordinator, agent) = fixture().await;
        let app = crate::routes::router(
            coordinator.state.clone(),
            crate::app::DaemonConfig::default(),
        );
        let before =
            serde_json::to_value(coordinator.state.read().await.control_plane_snapshot()).unwrap();
        let response = app
            .oneshot(
                crate::routes::owner_test_support::authenticate(
                    Request::builder()
                        .uri(format!(
                            "/api/agents/{agent}/sessions/chat%3Acapabilities/capabilities"
                        ))
                        .header("host", "127.0.0.1:8080")
                        .header("origin", "http://localhost:4200"),
                )
                .body(Body::empty())
                .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["cache-control"], "no-store");
        let body = to_bytes(response.into_body(), 256 * 1024).await.unwrap();
        let view: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(view["sessionId"], "chat:capabilities");
        let tools = view["readiness"]["tools"].as_array().unwrap();
        assert!(tools
            .iter()
            .any(|t| t["name"] == "calculate" && t["available"] == true));
        assert!(tools
            .iter()
            .any(|t| t["name"] == "read_file" && t["permitted"] == false));
        assert!(!view["tools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["name"] == "read_file"));
        let state = coordinator.state.read().await;
        assert!(state
            .runs
            .for_session(&agent, "chat:capabilities")
            .is_empty());
        assert_eq!(
            before,
            serde_json::to_value(state.control_plane_snapshot()).unwrap()
        );
    }

    #[tokio::test]
    async fn capability_http_authorizes_before_looking_up_a_missing_conversation() {
        use axum::{
            body::Body,
            http::{Request, StatusCode},
        };
        use tower::ServiceExt;
        let (coordinator, _) = fixture().await;
        let app = crate::routes::router(
            coordinator.state.clone(),
            crate::app::DaemonConfig::default(),
        );
        for (host, origin) in [
            ("127.0.0.1:8080", "https://untrusted.example"),
            ("192.0.2.10:8080", "http://localhost:4200"),
        ] {
            let response = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/agents/missing/sessions/chat:missing/capabilities")
                        .header("host", host)
                        .header("origin", origin)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::FORBIDDEN);
            assert_eq!(response.headers()["cache-control"], "no-store");
        }
    }

    #[test]
    fn selection_drops_disconnected_mcp_and_cannot_smuggle_owner_controls() {
        let registry = crate::tools::ToolRegistry::new();
        let mut config = crate::agent_runs::test_support::companion_config("scope");
        let mut external = registry.descriptor("read_file").unwrap();
        external.name = "mcp_disconnected".into();
        config.tools = Some(vec![
            external.clone(),
            registry.descriptor("clear_main_chat").unwrap(),
            registry.descriptor("rename_chat").unwrap(),
        ]);
        let scope = Scope::default();
        assert!(!select(&config, &[], scope)
            .iter()
            .any(|t| t.name.starts_with("mcp_")
                || t.name == "clear_main_chat"
                || t.name == "rename_chat"));
        assert!(select(&config, &[external], scope)
            .iter()
            .any(|t| t.name == "mcp_disconnected"));
        assert!(select(
            &config,
            &[],
            Scope {
                owner_chat: true,
                ..scope
            }
        )
        .iter()
        .any(|t| t.name == "rename_chat"));
    }

    #[test]
    fn reminders_have_no_tools_even_when_owner_controls_are_configured() {
        let config = crate::agent_runs::test_support::companion_config("scope");
        assert!(select(
            &config,
            &[],
            Scope {
                reminder_verification: true,
                ..Scope::default()
            }
        )
        .is_empty());
    }
}
