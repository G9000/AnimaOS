use super::{handle_create_agent, handle_update_agent};
use crate::approvals::PolicyAction::{Allow, Ask, Deny};
use crate::state::DaemonState;
use serde_json::{json, Value};
use std::sync::Arc;
use tokio::sync::RwLock;

fn request(value: Value) -> Vec<u8> {
    serde_json::to_vec(&value).unwrap()
}

#[tokio::test]
async fn named_modes_set_grants_and_approvals_together() {
    let state = Arc::new(RwLock::new(DaemonState::new()));
    let created = handle_create_agent(
        request(json!({"name":"Local","model":"test","permissionMode":"operate"})),
        &state,
    )
    .await
    .unwrap();
    let id = &created.agent.state.id;
    assert_eq!(
        serde_json::to_value(&created.agent.state.config).unwrap()["permissionMode"],
        "operate"
    );
    {
        let daemon = state.read().await;
        let config = daemon.get_agent(id).unwrap().state.config;
        assert!(config.allows_tool("bash") && config.allows_tool("write_file"));
        assert!(config.allows_tool("browser_observe"));
        let policy = daemon.approvals.policy(id);
        assert_eq!(
            (policy.write, policy.exec, policy.delegate),
            (Allow, Ask, Ask)
        );
    }
    for (mode, exec) in [("full_access", Allow), ("read_only", Deny)] {
        let changed = handle_update_agent(id, request(json!({"permissionMode":mode})), &state)
            .await
            .unwrap();
        assert_eq!(
            serde_json::to_value(&changed.agent.state.config).unwrap()["permissionMode"],
            mode
        );
        let daemon = state.read().await;
        let config = daemon.get_agent(id).unwrap().state.config;
        assert!(config.allows_tool("read_file") && config.allows_tool("web_search"));
        for name in [
            "write_file",
            "bash",
            "browser_act",
            "execute_code",
            "acp_start",
        ] {
            assert_eq!(
                config.allows_tool(name),
                mode == "full_access",
                "{mode}: {name}"
            );
        }
        assert_eq!(daemon.approvals.policy(id).exec, exec);
    }
}

#[tokio::test]
async fn ambiguous_or_forged_permission_settings_never_create_an_agent() {
    let state = Arc::new(RwLock::new(DaemonState::new()));
    for mut value in [
        json!({"permissionMode":"read_only","tools":["bash"]}),
        json!({"permissionMode":"typo"}),
        json!({"permissionMode":"operate","permissionPolicy":{"write":"allow","exec":"allow","network":"allow","delegate":"allow"}}),
        json!({"permissionMode":"custom"}),
        json!({"settings":{"permissionMode":"full_access"},"tools":["bash"]}),
        json!({"settings":{"_animaOwnerPermissionModeV1":"full_access"},"tools":["bash"]}),
        json!({"settings":{"workspaceRole":"helper"},"permissionMode":"full_access"}),
    ] {
        value["name"] = json!("Local");
        value["model"] = json!("test");
        assert!(
            handle_create_agent(request(value.clone()), &state)
                .await
                .is_err(),
            "{value}"
        );
    }
    assert!(state.read().await.list_agents().is_empty());
}

#[tokio::test]
async fn read_only_filters_owner_controls_and_cannot_delegate_or_dispatch_changes() {
    use crate::agent_runs::tool_scope::{select, Scope};
    use crate::approvals::Verdict;
    let state = Arc::new(RwLock::new(DaemonState::new()));
    let created = handle_create_agent(
        request(json!({"name":"Local","model":"test","permissionMode":"read_only"})),
        &state,
    )
    .await
    .unwrap();
    let guard = state.read().await;
    let agent = guard.get_agent(&created.agent.state.id).unwrap().state;
    let tools = select(
        &agent.config,
        &[],
        Scope {
            owner_chat: true,
            owner_main: true,
            can_delegate: true,
            mcp_available: true,
            automatic_mcp: true,
            ..Scope::default()
        },
    );
    let call = |name: &str| anima_core::ToolCall {
        id: "test".into(),
        name: name.into(),
        args: Default::default(),
    };
    for name in [
        "bash",
        "spawn_helper",
        "write_file",
        "browser_act",
        "manage_mcp",
        "clear_main_chat",
        "memory_add",
    ] {
        assert!(!tools.iter().any(|tool| tool.name == name), "{name}");
        assert_eq!(
            guard.approval_verdict(&agent, "s", &call(name)),
            Verdict::Deny,
            "{name}"
        );
    }
    for name in [
        "read_file",
        "web_search",
        "browser_observe",
        "browser_navigate",
        "search_tools",
    ] {
        assert!(tools.iter().any(|tool| tool.name == name), "{name}");
        assert_eq!(
            guard.approval_verdict(&agent, "s", &call(name)),
            Verdict::Allow,
            "{name}"
        );
    }
}

#[tokio::test]
async fn custom_changes_retain_deny_patterns_and_legacy_agents_do_not_silently_upgrade() {
    let state = Arc::new(RwLock::new(DaemonState::new()));
    let created = handle_create_agent(
        request(json!({"name":"Old","model":"test","tools":["bash"]})),
        &state,
    )
    .await
    .unwrap();
    let id = &created.agent.state.id;
    let legacy = handle_update_agent(id, request(json!({"bio":"Updated"})), &state)
        .await
        .unwrap();
    assert!(serde_json::to_value(&legacy.agent.state.config)
        .unwrap()
        .get("permissionMode")
        .is_none());
    {
        let mut guard = state.write().await;
        let mut record = guard.autonomy_of(id);
        record.deny_patterns = vec!["private *".into()];
        record.smart_check = true;
        guard.autonomy.set(record);
    }
    handle_update_agent(
        id,
        request(json!({
            "permissionMode":"custom","tools":["read_file","bash"],
            "permissionPolicy":{"exec":"deny","write":"ask","network":"deny","delegate":"deny"}
        })),
        &state,
    )
    .await
    .unwrap();
    handle_update_agent(
        id,
        request(json!({"permissionMode":"custom","tools":["read_file"]})),
        &state,
    )
    .await
    .unwrap();
    assert_eq!(state.read().await.approvals.policy(id).exec, Deny);
    handle_update_agent(id, request(json!({"permissionMode":"full_access"})), &state)
        .await
        .unwrap();
    let guard = state.read().await;
    assert_eq!(guard.autonomy_of(id).deny_patterns, ["private *"]);
    assert!(guard.autonomy_of(id).smart_check);
    assert!(guard.autonomy_of(id).is_free());
    let mut call = anima_core::ToolCall {
        id: "c".into(),
        name: "bash".into(),
        args: Default::default(),
    };
    call.args.insert(
        "command".into(),
        anima_core::DataValue::String("private secret".into()),
    );
    assert_eq!(
        guard.approval_verdict(&guard.get_agent(id).unwrap().state, "s", &call),
        crate::approvals::Verdict::Deny
    );
}

#[tokio::test]
async fn failed_persistence_restores_mode_grants_and_approvals() {
    use crate::control_plane_store::ControlPlaneStoreConfig;
    let temp = tempfile::tempdir().unwrap();
    let mut daemon = DaemonState::new();
    daemon.set_control_plane_store(Some(ControlPlaneStoreConfig::Json(
        temp.path().join("control.json"),
    )));
    let state = Arc::new(RwLock::new(daemon));
    let created = handle_create_agent(
        request(json!({"name":"Local","model":"test","permissionMode":"read_only"})),
        &state,
    )
    .await
    .unwrap();
    let id = &created.agent.state.id;
    let gate = state
        .write()
        .await
        .install_test_control_plane_save_gate(true);
    gate.release.add_permits(1);
    assert!(
        handle_update_agent(id, request(json!({"permissionMode":"full_access"})), &state)
            .await
            .is_err()
    );
    let guard = state.read().await;
    let config = guard.get_agent(id).unwrap().state.config;
    assert_eq!(
        crate::permissions::PermissionMode::of(&config),
        Some(crate::permissions::PermissionMode::ReadOnly)
    );
    assert!(!config.allows_tool("bash"));
    assert!(!guard.autonomy_of(id).is_free());
    assert_eq!(guard.approvals.policy(id).exec, Deny);
}
