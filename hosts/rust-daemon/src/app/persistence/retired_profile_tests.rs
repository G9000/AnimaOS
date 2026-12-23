use super::*;
use crate::agent_runs::test_support::calculate_call;
use crate::connected_search::{source_authority, SourceIndex};
use crate::control_plane_store::{pre_upgrade_backup_path, ControlPlaneSnapshot};
use crate::history::{conformance::history_message, HistoryMessage};
use crate::sessions::test_support::{agent_config, seed_messages};
use crate::sessions::views::{session_messages, MessagePageRequest};
use crate::state::DaemonState;
use anima_core::{MessageRole, TaskStatus, ToolDescriptor};
use serde_json::json;
use std::fs;
use tokio::sync::RwLock;

const CHAT: &str = "chat:kept";
const GRANTS: [&str; 3] = ["read_file", "calculate", "connected_search"];

fn legacy_profile(version: u32) -> (ControlPlaneSnapshot, Vec<HistoryMessage>) {
    let mut state = DaemonState::new();
    state.apply_pending_tool_grants(crate::sessions::migration::TOOL_GRANTS);
    let mut config = agent_config("upgrader");
    config.tools = Some(state.tool_registry.resolve_descriptors(GRANTS).unwrap());
    let id = state.create_agent(config).unwrap().state.id;
    let history = vec![
        history_message("q", &id, CHAT, MessageRole::User, "Earlier question", 10),
        history_message("a", &id, CHAT, MessageRole::Assistant, "Saved reply", 20),
    ];
    // Only the reply remains in the runtime. The history store has both rows.
    seed_messages(&mut state, &id, vec![history[1].message.clone()]);

    for connector in ["selected", "unselected"] {
        let record = serde_json::from_value(json!({
            "id": connector, "agentId": id, "authorizationGeneration": connector,
            "calendarIds": ["team@example.test", "planning@example.test"],
            "createdAtMs": 1, "updatedAtMs": 2
        }))
        .unwrap();
        state.calendar_connectors.insert(connector.into(), record);
    }
    let selected = source_authority(&state, &id, "selected").unwrap();
    state
        .connected_search
        .sources
        .insert("selected".into(), SourceIndex::new(&selected));
    for (receipt, status, resolved) in [("first", "Applied", Some(3)), ("second", "Pending", None)]
    {
        let record = serde_json::from_value(json!({
            "id": receipt, "connectorId": "selected", "agentId": id, "operation": "Create",
            "summary": "Saved event", "state": status, "createdAtMs": 2, "resolvedAtMs": resolved,
            "draft": {"calendarId": "team@example.test", "title": "Saved event",
                      "start": "2026-09-02T12:00:00Z", "end": "2026-09-02T13:00:00Z"}
        }))
        .unwrap();
        state.calendar_writes.insert(receipt.into(), record);
    }
    let mut snapshot = state.control_plane_snapshot();
    snapshot.version = version;
    let tools = snapshot.agents[0].state.config.tools.as_mut().unwrap();
    for name in [
        "calendar_create_event",
        "calendar_list_events",
        "read_document",
        "exa_search",
    ] {
        tools.push(ToolDescriptor {
            name: name.into(),
            description: "Legacy grant".into(),
            parameters_schema: Default::default(),
            examples: None,
        });
    }
    (snapshot, history)
}

#[tokio::test]
async fn grant_retirement_preserves_conversations_sources_and_receipts_after_restart() {
    for version in [34, 35] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("control-plane.json");
        let store = ControlPlaneStoreConfig::Json(path.clone());
        let (before, history) = legacy_profile(version);
        let original = serde_json::to_vec_pretty(&before).unwrap();
        fs::write(&path, &original).unwrap();
        history_store_for(Some(&store), None)
            .await
            .unwrap()
            .upsert_messages(&history)
            .await
            .unwrap();

        for _ in 0..2 {
            check_reloaded_profile(&store, &before, &history).await;
        }
        let backup = pre_upgrade_backup_path(&path, version);
        if version < CONTROL_PLANE_STORE_VERSION {
            assert_eq!(fs::read(&backup).unwrap(), original);
            fs::copy(&backup, &path).unwrap();
            check_reloaded_profile(&store, &before, &history).await;
        } else {
            assert!(!backup.exists());
        }
    }
}

async fn check_reloaded_profile(
    store: &ControlPlaneStoreConfig,
    before: &ControlPlaneSnapshot,
    history: &[HistoryMessage],
) {
    let id = &before.agents[0].state.id;
    let state = Arc::new(RwLock::new(DaemonState::new()));
    configure_control_plane_and_history(&state, Some(store.clone()), None)
        .await
        .unwrap();
    let saved = load_control_plane_snapshot(store).await.unwrap().unwrap();
    assert_eq!(saved.version, CONTROL_PLANE_STORE_VERSION);
    assert_eq!(saved.calendar_connectors, before.calendar_connectors);
    assert_eq!(saved.calendar_writes, before.calendar_writes);
    assert_eq!(saved.connected_search, before.connected_search);
    let (context, agent) = {
        let guard = state.read().await;
        let expected = guard.tool_registry.resolve_descriptors(GRANTS).unwrap();
        assert_eq!(saved.agents[0].state.config.tools.as_ref(), Some(&expected));
        assert!(source_authority(&guard, id, "selected").unwrap().enabled);
        assert!(!source_authority(&guard, id, "unselected").unwrap().enabled);
        (
            guard.tool_execution_context(),
            guard.get_agent(id).unwrap().state,
        )
    };
    let result = Box::pin(context.execute_tool(
        agent,
        history[0].message.clone(),
        calculate_call("offline", "6*7"),
    ))
    .await;
    assert_eq!(result.status, TaskStatus::Success);
    assert_eq!(result.data.unwrap().text, "42");
    let page = session_messages(
        &state,
        id,
        CHAT,
        &MessagePageRequest {
            before: None,
            limit: 10,
            include_hidden: false,
        },
    )
    .await
    .unwrap();
    assert_eq!(page.next_before, None);
    assert_eq!(page.messages.len(), 2);
    assert_eq!(page.messages[0].message, history[0].message);
    assert_eq!(page.messages[1].message, history[1].message);
}

#[tokio::test]
async fn grant_retirement_rejects_invalid_receipts_without_rewriting_the_profile() {
    for reason in ["duplicate", "another agent", "without a resolution time"] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("control-plane.json");
        let (mut before, _) = legacy_profile(34);
        let receipts = &mut before.calendar_writes;
        match reason {
            "duplicate" => receipts.push(receipts[0].clone()),
            "another agent" => receipts[0].agent_id = "someone-else".into(),
            _ => receipts[0].resolved_at_ms = None,
        }
        let original = serde_json::to_vec_pretty(&before).unwrap();
        fs::write(&path, &original).unwrap();
        let state = Arc::new(RwLock::new(DaemonState::new()));
        let error = configure_control_plane_and_history(
            &state,
            Some(ControlPlaneStoreConfig::Json(path.clone())),
            None,
        )
        .await
        .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert!(error.to_string().contains(reason), "{error}");
        assert_eq!(state.read().await.agent_count(), 0);
        assert_eq!(fs::read(&path).unwrap(), original);
        assert_eq!(
            fs::read(pre_upgrade_backup_path(&path, 34)).unwrap(),
            original
        );
    }
}
