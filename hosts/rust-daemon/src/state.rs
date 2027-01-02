pub(crate) mod agent_lifecycle;
mod approval_state;
mod automation_state;
mod live_state;
pub(crate) mod personality_growth;
mod project_persistence;
pub(crate) mod retired_tools;
mod run_commit;
pub(crate) mod run_stop;
mod runtime_events;
mod session_branch;
mod session_state;
mod side_posts;
pub(crate) use side_posts::SidePost;
mod skill_state;
mod swarm_relationships;
mod swarm_runtime;
mod swarm_tools;
mod workspace_authority;
pub(crate) use self::approval_state::{
    ApprovalAsk, ApprovalUndo, OwnerDecision, SettleRefusal, Settlement,
};
pub(crate) use self::automation_state::OutcomeUndo;
pub(crate) use self::run_commit::RunBuild;
pub(crate) use self::run_commit::RunContextReport;
pub(crate) use self::session_state::RunSessionRequest;

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Arc, Mutex as StdMutex};

use anima_core::{
    AgentConfig, AgentConfigUpdate, AgentRuntime, AgentRuntimeSnapshot, AgentState, AgentStatus,
    DatabaseAdapter, MessageRole, ModelAdapter, ToolDescriptor,
};
use anima_memory::{locomo_query_expander, MemoryManager, QueryExpander, TextAnalyzer};
use anima_swarm::coordinator::CoordinatorMessageEventFn;
use anima_swarm::strategies::resolve_strategy;
use anima_swarm::{SwarmConfig, SwarmCoordinator, SwarmState};
#[cfg(test)]
use tokio::sync::Semaphore;
use tokio::sync::{Mutex as AsyncMutex, RwLock as AsyncRwLock};
use tracing::{info, warn};

use crate::components::default_providers_in_zone;
use crate::connectors::gcalendar::{
    CalendarManager, CalendarPendingWriteRecord, GoogleCalendarConnectorRecord,
};
use crate::connectors::{
    TelegramConnectorRecord, TelegramCredentialCleanupIntent, TelegramInboundRecord,
    TelegramOutboundRecord,
};
use crate::control_plane_store::{
    save_control_plane_snapshot, ControlPlaneSnapshot, ControlPlaneStoreConfig,
    StoredSwarmSnapshot, WorkspaceConfig,
};
use crate::events::{EventFanout, EventSubscriber, DEFAULT_EVENT_BUFFER};
use crate::memory_embeddings::{MemoryEmbeddingRuntime, SharedMemoryEmbeddings};
use crate::memory_store::MemoryStoreConfig;
use crate::model::DeterministicModelAdapter;
use crate::schedules::{ScheduleTarget, ScheduledPromptRecord};
use crate::tools::{
    background_process_count, new_shared_process_manager_with_limit, SharedProcessManager,
    ToolRegistry, DEFAULT_MAX_BACKGROUND_PROCESSES,
};

use self::swarm_relationships::{persist_swarm_message_relationship, swarm_agent_names};

pub(crate) type SharedMemoryStore = Arc<AsyncRwLock<MemoryManager>>;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum UpdateAgentError {
    InvalidTools(String),
    NotFound,
}

#[cfg(test)]
mod tests {
    use super::DaemonState;
    use crate::connectors::{
        InboundProcessingState, OutboundDeliveryState, TelegramBotIdentity, TelegramChatKind,
        TelegramChatMetadata, TelegramConnectorRecord, TelegramCredentialCleanupIntent,
        TelegramInboundRecord, TelegramOutboundRecord, TelegramPendingPairing,
        TelegramSenderMetadata,
    };
    use crate::control_plane_store::{
        load_control_plane_snapshot, ControlPlaneSnapshot, ControlPlaneStoreConfig, WorkspaceConfig,
    };
    use crate::schedules::{
        ScheduleLastFired, ScheduleOutcomeStatus, ScheduleSafeOutcome, ScheduleTarget,
        ScheduleTrigger, ScheduledPromptRecord,
    };
    use anima_core::{
        AgentConfig, AgentRuntime, AgentSettings, Content, Message, MessageRole, ToolDescriptor,
    };

    #[tokio::test]
    async fn stale_delayed_persist_request_cannot_overwrite_newer_snapshot() {
        let store_path = std::env::temp_dir().join(format!(
            "anima-persist-order-{}-{}.json",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("clock should be after epoch")
                .as_nanos()
        ));
        let store_config = ControlPlaneStoreConfig::Json(store_path.clone());
        let mut state = DaemonState::new();
        state.set_control_plane_store(Some(store_config.clone()));
        state
            .create_agent(test_config("older"))
            .expect("first agent should be created");
        let older_request = state.control_plane_persist_request();
        state
            .create_agent(test_config("newer"))
            .expect("second agent should be created");
        let newer_request = state.control_plane_persist_request();

        let (release_older, wait_for_release) = tokio::sync::oneshot::channel();
        let older_save = tokio::spawn(async move {
            wait_for_release.await.expect("old save should be released");
            older_request.save().await
        });
        newer_request
            .save()
            .await
            .expect("newer snapshot should save first");
        release_older
            .send(())
            .expect("old save task should still be waiting");
        older_save
            .await
            .expect("old save task should join")
            .expect("stale save should be a successful no-op");

        let persisted = load_control_plane_snapshot(&store_config)
            .await
            .expect("snapshot should load")
            .expect("snapshot should exist");
        let mut restored = DaemonState::new();
        restored
            .restore_control_plane_snapshot(persisted)
            .expect("newest snapshot should restore");
        assert_eq!(restored.agent_count(), 2);
        let mut restored_names = restored
            .list_agents()
            .into_iter()
            .map(|snapshot| snapshot.state.config.name)
            .collect::<Vec<_>>();
        restored_names.sort();
        assert_eq!(
            restored_names,
            ["newer", "older"],
            "the newest persisted snapshot should retain both agents"
        );

        let _ = std::fs::remove_file(store_path);
    }

    #[tokio::test]
    async fn failed_newer_persist_request_does_not_suppress_older_snapshot() {
        let unique = format!(
            "{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("clock should be after epoch")
                .as_nanos()
        );
        let valid_path = std::env::temp_dir().join(format!("anima-persist-fallback-{unique}.json"));
        let invalid_path = std::env::temp_dir().join(format!("anima-persist-failure-{unique}"));
        std::fs::create_dir(&invalid_path)
            .expect("invalid file target directory should be created");

        let valid_store = ControlPlaneStoreConfig::Json(valid_path.clone());
        let mut state = DaemonState::new();
        state.set_control_plane_store(Some(valid_store.clone()));
        state
            .create_agent(test_config("durable-older"))
            .expect("first agent should be created");
        let older_request = state.control_plane_persist_request();

        state.set_control_plane_store(Some(ControlPlaneStoreConfig::Json(invalid_path.clone())));
        state
            .create_agent(test_config("failed-newer"))
            .expect("second agent should be created");
        let newer_request = state.control_plane_persist_request();
        assert!(
            newer_request.save().await.is_err(),
            "writing a snapshot to a directory should fail"
        );
        older_request
            .save()
            .await
            .expect("an older pending snapshot should remain eligible after a newer save fails");

        let persisted = load_control_plane_snapshot(&valid_store)
            .await
            .expect("fallback snapshot should load")
            .expect("fallback snapshot should exist");
        assert_eq!(persisted.agents.len(), 1);
        assert_eq!(persisted.agents[0].state.config.name, "durable-older");

        let _ = std::fs::remove_file(valid_path);
        let _ = std::fs::remove_dir(invalid_path);
    }

    #[tokio::test]
    async fn restore_strips_removed_tools_from_managers_and_workers_without_replacing_empty_grants()
    {
        let mut source = DaemonState::new();
        let mut manager = test_config("manager");
        manager.tools = Some(
            source
                .tool_registry
                .resolve_descriptors(["read_file"])
                .unwrap(),
        );
        let mut worker = test_config("worker");
        worker.tools = Some(vec![]);
        let (coordinator, events) = source
            .build_swarm(anima_swarm::SwarmConfig {
                strategy: anima_swarm::SwarmStrategy::RoundRobin,
                manager,
                workers: vec![worker],
                max_concurrent_agents: None,
                max_parallel_delegations: None,
                max_turns: Some(1),
                token_budget: None,
            })
            .unwrap();
        source.register_swarm(coordinator, events);
        let mut saved = source.control_plane_snapshot();
        let legacy = &mut saved.swarms[0].config;
        legacy
            .manager
            .tools
            .as_mut()
            .unwrap()
            .push(forged_tool("drive_search", "saved"));
        legacy.workers[0]
            .tools
            .as_mut()
            .unwrap()
            .push(forged_tool("write_document", "saved"));
        let mut restored = DaemonState::new();
        assert!(restored.validate_swarm_tools(legacy).is_err());
        restored.restore_control_plane_snapshot(saved).unwrap();
        let saved = restored.control_plane_snapshot();
        let config = &saved.swarms[0].config;
        assert_eq!(config.manager.tools.as_ref().unwrap().len(), 1);
        assert!(config.manager.allows_tool("read_file"));
        assert_eq!(config.workers[0].tools.as_ref().unwrap().len(), 0);
    }

    #[test]
    fn restore_removes_only_retired_grants_and_never_substitutes_another_tool() {
        for (old, expected) in [
            (
                vec!["drive_read", "read_document", "read_discord_thread"],
                vec![],
            ),
            (
                vec!["read_file", "calendar_create_event", "exa_search"],
                vec!["read_file", "calendar_create_event"],
            ),
        ] {
            let source = DaemonState::new();
            let mut config = test_config("legacy");
            config.tools = Some(
                old.into_iter()
                    .map(|name| forged_tool(name, "saved"))
                    .collect(),
            );
            let agent =
                AgentRuntime::new(config.clone(), source.profile_model_adapter()).snapshot();
            let mut restored = DaemonState::new();
            assert!(restored.resolve_agent_tools(None, config.tools).is_err());
            restored
                .restore_control_plane_snapshot(ControlPlaneSnapshot::new(vec![agent], vec![]))
                .unwrap();
            let config = restored.list_agents().pop().unwrap().state.config;
            let tools = config.tools.unwrap();
            assert_eq!(
                tools.iter().map(|t| t.name.as_str()).collect::<Vec<_>>(),
                expected
            );
        }
    }

    #[test]
    fn restore_deduplicates_and_canonicalizes_legacy_agent_tools() {
        let source = DaemonState::new();
        let mut config = test_config("legacy");
        config.tools = Some(vec![
            forged_tool("read_file", "forged first"),
            forged_tool("read_file", "forged duplicate"),
            forged_tool("bash", "forged bash"),
        ]);
        let legacy_snapshot = AgentRuntime::new(config, source.profile_model_adapter()).snapshot();
        let mut restored = DaemonState::new();

        restored
            .restore_control_plane_snapshot(ControlPlaneSnapshot::new(
                vec![legacy_snapshot],
                vec![],
            ))
            .expect("legacy duplicate descriptors should not abort daemon startup");

        let snapshot = restored
            .list_agents()
            .pop()
            .expect("legacy agent should restore");
        let tools = snapshot
            .state
            .config
            .tools
            .expect("restored tools should exist");
        assert_eq!(
            tools
                .iter()
                .map(|tool| tool.name.as_str())
                .collect::<Vec<_>>(),
            ["read_file", "bash"]
        );
        assert_eq!(
            tools[0],
            restored
                .tool_registry
                .descriptor("read_file")
                .expect("read_file should be registered")
        );
        assert_eq!(
            tools[1],
            restored
                .tool_registry
                .descriptor("bash")
                .expect("bash should be registered")
        );
    }

    #[test]
    fn restore_rejects_unknown_connector_without_mutating_existing_agents() {
        let mut state = DaemonState::new();
        state
            .create_agent(test_config("existing"))
            .expect("existing agent should be created");
        let invalid_snapshot: ControlPlaneSnapshot = serde_json::from_value(serde_json::json!({
            "version": 1,
            "agents": [],
            "swarms": [],
            "connectors": [{
                "id": "telegram-1",
                "agentId": "missing-agent",
                "roomId": "room-1",
                "bot": { "id": "bot-1", "username": "test-bot" },
                "approvedChat": null,
                "pendingPairing": null,
                "nextUpdateId": 0,
                "enabled": true,
                "createdAtMs": 1,
                "updatedAtMs": 1
            }]
        }))
        .expect("invalid connector snapshot should deserialize");

        assert!(
            state
                .restore_control_plane_snapshot(invalid_snapshot)
                .is_err(),
            "an unknown connector agent must reject the full restore"
        );
        assert_eq!(
            state.agent_count(),
            1,
            "failed restores must not mutate state"
        );
    }

    #[test]
    fn connector_and_schedule_records_round_trip_without_serializing_secrets() {
        const SENTINEL_TOKEN: &str = "never-persist-a-telegram-token";

        let mut source = DaemonState::new();
        let agent_id = source
            .create_agent(test_config("connector-owner"))
            .expect("agent should be created")
            .state
            .id;
        let connector = test_connector("telegram-a", &agent_id);
        let inbound = test_inbound(&agent_id);
        let outbound = test_outbound(&agent_id);
        let schedule = test_schedule(&agent_id);
        add_persisted_room_assistant_message(
            &mut source,
            &agent_id,
            "room-1",
            &outbound.assistant_message_id,
        );
        source
            .connectors
            .insert(connector.id.clone(), connector.clone());
        source.inbound.insert(
            (inbound.connector_id.clone(), inbound.update_id),
            inbound.clone(),
        );
        source
            .outbound
            .insert(outbound.id.clone(), outbound.clone());
        source
            .schedules
            .insert(schedule.id.clone(), schedule.clone());

        let snapshot = source.control_plane_snapshot();
        let serialized = serde_json::to_string(&snapshot).expect("snapshot should serialize");
        assert!(
            !serialized.contains(SENTINEL_TOKEN),
            "credentials held outside non-secret records must never serialize"
        );
        let snapshot: ControlPlaneSnapshot =
            serde_json::from_str(&serialized).expect("snapshot should deserialize");

        let mut restored = DaemonState::new();
        restored
            .restore_control_plane_snapshot(snapshot)
            .expect("connector state should restore");
        assert_eq!(restored.connectors.get("telegram-a"), Some(&connector));
        assert_eq!(
            restored.inbound.get(&(String::from("telegram-a"), 42)),
            Some(&inbound)
        );
        assert_eq!(restored.outbound.get("outbound-1"), Some(&outbound));
        assert_eq!(restored.schedules.get("schedule-1"), Some(&schedule));
    }

    #[test]
    fn snapshot_sorts_connector_records_deterministically() {
        let mut state = DaemonState::new();
        let agent_id = state
            .create_agent(test_config("connector-owner"))
            .expect("agent should be created")
            .state
            .id;
        state
            .connectors
            .insert("telegram-z".into(), test_connector("telegram-z", &agent_id));
        state
            .connectors
            .insert("telegram-a".into(), test_connector("telegram-a", &agent_id));

        let snapshot = state.control_plane_snapshot();
        assert_eq!(
            snapshot
                .connectors
                .iter()
                .map(|connector| connector.id.as_str())
                .collect::<Vec<_>>(),
            ["telegram-a", "telegram-z"]
        );
    }

    #[test]
    fn cleanup_intents_round_trip_and_sort_without_connector_metadata() {
        let mut source = DaemonState::new();
        for connector_id in ["telegram-z", "telegram-a"] {
            source.credential_cleanup.insert(
                connector_id.into(),
                TelegramCredentialCleanupIntent {
                    connector_id: connector_id.into(),
                    created_at_ms: 1,
                },
            );
        }

        let snapshot = source.control_plane_snapshot();
        assert_eq!(
            snapshot
                .credential_cleanup
                .iter()
                .map(|intent| intent.connector_id.as_str())
                .collect::<Vec<_>>(),
            ["telegram-a", "telegram-z"]
        );
        assert!(snapshot.connectors.is_empty());

        let mut restored = DaemonState::new();
        restored
            .restore_control_plane_snapshot(snapshot)
            .expect("non-secret credential cleanup intents should restore");
        assert_eq!(restored.credential_cleanup.len(), 2);
    }

    #[test]
    fn workspace_config_round_trips_through_persist_and_restore() {
        let workspace = WorkspaceConfig {
            root_path: std::path::PathBuf::from("C:\\workspaces\\northwind"),
            company_name: "Northwind Research".into(),
            mission: "Continuous equity research".into(),
            values: vec!["cite sources".into(), "show your work".into()],
        };
        let mut source = DaemonState::new();
        source.workspace = Some(workspace.clone());

        // Same snapshot assembly that control_plane_persist_request persists,
        // round-tripped through serde exactly like the durable store does.
        let snapshot = source.control_plane_snapshot();
        let serialized = serde_json::to_string(&snapshot).expect("snapshot should serialize");
        let snapshot: ControlPlaneSnapshot =
            serde_json::from_str(&serialized).expect("snapshot should deserialize");

        let mut restored = DaemonState::new();
        restored
            .restore_control_plane_snapshot(snapshot)
            .expect("workspace config should restore");
        assert_eq!(restored.workspace, Some(workspace));
    }

    #[test]
    fn snapshot_sorts_inbound_outbound_and_schedules_deterministically() {
        let mut state = DaemonState::new();
        let agent_id = state
            .create_agent(test_config("connector-owner"))
            .expect("agent should be created")
            .state
            .id;
        state
            .connectors
            .insert("telegram-z".into(), test_connector("telegram-z", &agent_id));
        state
            .connectors
            .insert("telegram-a".into(), test_connector("telegram-a", &agent_id));

        let mut inbound_z = test_inbound(&agent_id);
        inbound_z.connector_id = "telegram-z".into();
        inbound_z.update_id = 9;
        let mut inbound_a_later = test_inbound(&agent_id);
        inbound_a_later.update_id = 7;
        let inbound_a_earlier = test_inbound(&agent_id);
        state.inbound.insert(
            (inbound_z.connector_id.clone(), inbound_z.update_id),
            inbound_z,
        );
        state.inbound.insert(
            (
                inbound_a_later.connector_id.clone(),
                inbound_a_later.update_id,
            ),
            inbound_a_later,
        );
        state.inbound.insert(
            (
                inbound_a_earlier.connector_id.clone(),
                inbound_a_earlier.update_id,
            ),
            inbound_a_earlier,
        );

        let mut outbound_z = test_outbound(&agent_id);
        outbound_z.id = "outbound-z".into();
        outbound_z.connector_id = "telegram-z".into();
        let outbound_a = test_outbound(&agent_id);
        state.outbound.insert(outbound_z.id.clone(), outbound_z);
        state.outbound.insert(outbound_a.id.clone(), outbound_a);

        let mut schedule_z = test_schedule(&agent_id);
        schedule_z.id = "schedule-z".into();
        schedule_z.target = ScheduleTarget::Workspace;
        let schedule_a = test_schedule(&agent_id);
        state.schedules.insert(schedule_z.id.clone(), schedule_z);
        state.schedules.insert(schedule_a.id.clone(), schedule_a);

        let snapshot = state.control_plane_snapshot();
        assert_eq!(
            snapshot
                .inbound
                .iter()
                .map(|record| (record.connector_id.as_str(), record.update_id))
                .collect::<Vec<_>>(),
            [("telegram-a", 7), ("telegram-a", 42), ("telegram-z", 9)]
        );
        assert_eq!(
            snapshot
                .outbound
                .iter()
                .map(|record| record.id.as_str())
                .collect::<Vec<_>>(),
            ["outbound-1", "outbound-z"]
        );
        assert_eq!(
            snapshot
                .schedules
                .iter()
                .map(|record| record.id.as_str())
                .collect::<Vec<_>>(),
            ["schedule-1", "schedule-z"]
        );
    }

    #[test]
    fn persisted_connector_and_schedule_contract_uses_required_json_names() {
        let connector = test_connector("telegram-a", "agent-a");
        let inbound = test_inbound("agent-a");
        let outbound = test_outbound("agent-a");
        let schedule = test_schedule("agent-a");
        assert_u64(connector.created_at_ms);
        assert_u64(connector.updated_at_ms);
        assert_u64(
            connector
                .pending_pairing
                .as_ref()
                .expect("test connector has a pairing")
                .requested_at_ms,
        );
        assert_u64(inbound.received_at_ms);
        assert_u64(outbound.created_at_ms);
        assert_u64(schedule.next_due_at_ms);
        assert_u64(schedule.created_at_ms);
        assert_u64(schedule.updated_at_ms);
        assert_u64(
            schedule
                .last_fired
                .as_ref()
                .expect("test schedule has a last-fired record")
                .fired_at_ms,
        );
        assert_u64(
            schedule
                .last_safe_outcome
                .as_ref()
                .expect("test schedule has an outcome")
                .occurred_at_ms,
        );
        let connector_json = serde_json::to_value(&connector).expect("connector should serialize");
        assert!(connector_json.get("bot").is_some());
        assert!(connector_json.get("pendingPairing").is_some());
        assert!(connector_json.get("botIdentity").is_none());
        assert!(connector_json.get("latestPendingPairing").is_none());

        let interval_trigger = ScheduleTrigger::Interval {
            interval_ms: 60_000,
        };
        let ScheduleTrigger::Interval { interval_ms } = &interval_trigger else {
            unreachable!("test trigger must be interval");
        };
        assert_u64(*interval_ms);
        assert_eq!(
            serde_json::to_value(interval_trigger).expect("interval trigger should serialize"),
            serde_json::json!({"interval": {"intervalMs": 60_000}})
        );
        assert_eq!(
            serde_json::to_value(ScheduleTrigger::Daily {
                hour: 9,
                minute: 30,
                time_zone: "Asia/Kuala_Lumpur".into(),
            })
            .expect("daily trigger should serialize"),
            serde_json::json!({
                "daily": {
                    "hour": 9,
                    "minute": 30,
                    "timeZone": "Asia/Kuala_Lumpur"
                }
            })
        );
        assert_eq!(
            serde_json::to_value(ScheduleTarget::Connector {
                connector_id: "telegram-a".into(),
                recipient: None,
            })
            .expect("connector target should serialize"),
            serde_json::json!({"connector": {"connectorId": "telegram-a"}})
        );
    }

    fn override_for_tests(model: &str, input: u64) -> crate::usage::PricingOverride {
        crate::usage::PricingOverride {
            provider: "openai".into(),
            model: model.into(),
            input_micros_per_mtok: input,
            output_micros_per_mtok: 2 * input,
            cached_input_micros_per_mtok: Some(input / 2),
        }
    }

    #[test]
    fn pricing_overrides_round_trip_through_a_snapshot() {
        let mut source = DaemonState::new();
        let previous = source.set_pricing_overrides(vec![override_for_tests("gpt-x", 100)]);
        assert!(previous.is_empty());
        let snapshot = source.control_plane_snapshot();
        let payload = serde_json::to_value(&snapshot).unwrap();
        assert_eq!(payload["pricingOverrides"][0]["model"], "gpt-x");
        assert_eq!(payload["pricingOverrides"][0]["inputMicrosPerMtok"], 100);

        let mut restored = DaemonState::new();
        restored
            .restore_control_plane_snapshot(serde_json::from_value(payload).unwrap())
            .expect("a snapshot with overrides restores");
        assert_eq!(
            restored.pricing_overrides,
            vec![override_for_tests("gpt-x", 100)]
        );
        let swapped = restored.set_pricing_overrides(vec![]);
        assert_eq!(swapped, vec![override_for_tests("gpt-x", 100)]);
    }

    #[test]
    fn the_owner_time_zone_round_trips_and_an_unknown_one_is_dropped() {
        let source = DaemonState::new();
        source
            .owner_time_zone
            .set(Some(chrono_tz::Tz::America__New_York));
        let payload = serde_json::to_value(source.control_plane_snapshot()).unwrap();
        assert_eq!(payload["ownerTimeZone"], "America/New_York");

        let mut restored = DaemonState::new();
        restored
            .restore_control_plane_snapshot(serde_json::from_value(payload.clone()).unwrap())
            .expect("a snapshot with an owner zone restores");
        assert_eq!(
            restored.owner_time_zone.get(),
            Some(chrono_tz::Tz::America__New_York)
        );

        let mut unknown = payload;
        unknown["ownerTimeZone"] = "Mars/Olympus_Mons".into();
        restored
            .restore_control_plane_snapshot(serde_json::from_value(unknown).unwrap())
            .expect("a restore never fails on the owner zone");
        assert_eq!(restored.owner_time_zone.get(), None);
    }

    #[test]
    fn invalid_saved_overrides_are_dropped_with_a_warning_not_fatal() {
        let mut snapshot = DaemonState::new().control_plane_snapshot();
        snapshot.pricing_overrides = vec![
            override_for_tests("gpt-x", 100),
            override_for_tests(
                "gpt-y",
                crate::usage::pricing::MAX_PRICE_MICROS_PER_MTOK + 1,
            ),
        ];
        let mut state = DaemonState::new();

        state
            .restore_control_plane_snapshot(snapshot)
            .expect("a restore never fails on the overrides");

        assert!(state.pricing_overrides.is_empty());
    }

    #[test]
    fn version_one_snapshot_restores_with_empty_connector_state() {
        let snapshot: ControlPlaneSnapshot = serde_json::from_value(serde_json::json!({
            "version": 1,
            "agents": [],
            "swarms": []
        }))
        .expect("version-one snapshot should deserialize");
        let mut state = DaemonState::new();

        state
            .restore_control_plane_snapshot(snapshot)
            .expect("version-one snapshot should restore");
        assert!(state.connectors.is_empty());
        assert!(state.inbound.is_empty());
        assert!(state.outbound.is_empty());
        assert!(state.schedules.is_empty());
    }

    #[test]
    fn restore_rejects_duplicate_and_inconsistent_connector_records_without_mutation() {
        let (snapshot, other_agent_id) = valid_connector_snapshot();
        let mut duplicate_connector = snapshot.clone();
        duplicate_connector
            .connectors
            .push(duplicate_connector.connectors[0].clone());

        let mut connector_missing_agent = snapshot.clone();
        connector_missing_agent.connectors[0].agent_id = "missing-agent".into();

        let mut inbound_missing_connector = snapshot.clone();
        inbound_missing_connector.inbound[0].connector_id = "missing-connector".into();

        let mut outbound_missing_agent = snapshot.clone();
        outbound_missing_agent.outbound[0].agent_id = "missing-agent".into();

        let mut outbound_wrong_owner = snapshot.clone();
        outbound_wrong_owner.outbound[0].agent_id = other_agent_id;

        let mut schedule_blank_connector = snapshot.clone();
        schedule_blank_connector.schedules[0].target = ScheduleTarget::Connector {
            connector_id: " ".into(),
            recipient: None,
        };

        let mut blank_cleanup_intent = snapshot.clone();
        blank_cleanup_intent
            .credential_cleanup
            .push(TelegramCredentialCleanupIntent {
                connector_id: " ".into(),
                created_at_ms: 1,
            });

        let mut zero_time_cleanup_intent = snapshot.clone();
        zero_time_cleanup_intent
            .credential_cleanup
            .push(TelegramCredentialCleanupIntent {
                connector_id: "orphan-zero".into(),
                created_at_ms: 0,
            });

        let mut duplicate_cleanup_intent = snapshot.clone();
        let duplicate = TelegramCredentialCleanupIntent {
            connector_id: "orphan-duplicate".into(),
            created_at_ms: 1,
        };
        duplicate_cleanup_intent
            .credential_cleanup
            .extend([duplicate.clone(), duplicate]);

        let mut conflicting_cleanup_intent = snapshot;
        conflicting_cleanup_intent
            .credential_cleanup
            .push(TelegramCredentialCleanupIntent {
                connector_id: conflicting_cleanup_intent.connectors[0].id.clone(),
                created_at_ms: 1,
            });

        for invalid_snapshot in [
            duplicate_connector,
            connector_missing_agent,
            inbound_missing_connector,
            outbound_missing_agent,
            outbound_wrong_owner,
            schedule_blank_connector,
            blank_cleanup_intent,
            zero_time_cleanup_intent,
            duplicate_cleanup_intent,
            conflicting_cleanup_intent,
        ] {
            let mut state = DaemonState::new();
            assert!(
                state
                    .restore_control_plane_snapshot(invalid_snapshot)
                    .is_err(),
                "invalid connector records must reject the full restore"
            );
            assert_eq!(state.agent_count(), 0, "invalid restores cannot add agents");
            assert!(state.connectors.is_empty());
            assert!(state.credential_cleanup.is_empty());
            assert!(state.inbound.is_empty());
            assert!(state.outbound.is_empty());
            assert!(state.schedules.is_empty());
        }
    }

    #[test]
    fn restore_rejects_invalid_durable_identities_and_schedule_invariants_without_mutation() {
        let (snapshot, _) = valid_connector_snapshot();

        let mut empty_inbound_idempotency = snapshot.clone();
        empty_inbound_idempotency.inbound[0].run_idempotency_key = " ".into();

        let mut duplicate_inbound_idempotency = snapshot.clone();
        let mut duplicate_inbound = duplicate_inbound_idempotency.inbound[0].clone();
        duplicate_inbound.update_id = 43;
        duplicate_inbound_idempotency
            .inbound
            .push(duplicate_inbound);

        let mut blank_import_idempotency = snapshot.clone();
        blank_import_idempotency.schedules[0].import_idempotency_key = Some(" ".into());

        let mut duplicate_import_idempotency = snapshot.clone();
        let mut duplicate_schedule = duplicate_import_idempotency.schedules[0].clone();
        duplicate_schedule.id = "schedule-2".into();
        duplicate_import_idempotency
            .schedules
            .push(duplicate_schedule);

        let mut dangling_assistant = snapshot.clone();
        dangling_assistant.outbound[0].assistant_message_id = "missing-message".into();

        let mut wrong_role_assistant = snapshot.clone();
        assistant_message_for_outbound(&mut wrong_role_assistant).role = MessageRole::User;

        let mut wrong_room_assistant = snapshot.clone();
        assistant_message_for_outbound(&mut wrong_room_assistant).room_id = "other-room".into();

        let mut duplicate_delivery_identity = snapshot.clone();
        let mut duplicate_delivery = duplicate_delivery_identity.outbound[0].clone();
        duplicate_delivery.id = "outbound-2".into();
        duplicate_delivery_identity
            .outbound
            .push(duplicate_delivery);

        let mut blank_prompt = snapshot.clone();
        blank_prompt.schedules[0].prompt = " \t".into();

        let mut zero_interval = snapshot.clone();
        zero_interval.schedules[0].trigger = ScheduleTrigger::Interval { interval_ms: 0 };

        let mut invalid_daily_hour = snapshot.clone();
        invalid_daily_hour.schedules[0].trigger = ScheduleTrigger::Daily {
            hour: 24,
            minute: 0,
            time_zone: "UTC".into(),
        };

        let mut invalid_daily_minute = snapshot.clone();
        invalid_daily_minute.schedules[0].trigger = ScheduleTrigger::Daily {
            hour: 0,
            minute: 60,
            time_zone: "UTC".into(),
        };

        let mut blank_daily_time_zone = snapshot.clone();
        blank_daily_time_zone.schedules[0].trigger = ScheduleTrigger::Daily {
            hour: 0,
            minute: 0,
            time_zone: " ".into(),
        };

        let mut invalid_schedule_timing = snapshot.clone();
        invalid_schedule_timing.schedules[0].updated_at_ms = 9;

        let mut zero_next_due = snapshot.clone();
        zero_next_due.schedules[0].next_due_at_ms = 0;

        let mut zero_last_fired_time = snapshot.clone();
        zero_last_fired_time.schedules[0]
            .last_fired
            .as_mut()
            .expect("fixture has a last-fired record")
            .fired_at_ms = 0;

        let mut zero_outcome_time = snapshot.clone();
        zero_outcome_time.schedules[0]
            .last_safe_outcome
            .as_mut()
            .expect("fixture has an outcome")
            .occurred_at_ms = 0;

        let mut empty_last_fired_key = snapshot;
        empty_last_fired_key.schedules[0]
            .last_fired
            .as_mut()
            .expect("fixture has a last-fired record")
            .run_idempotency_key = " ".into();

        for invalid_snapshot in [
            empty_inbound_idempotency,
            duplicate_inbound_idempotency,
            blank_import_idempotency,
            duplicate_import_idempotency,
            dangling_assistant,
            wrong_role_assistant,
            wrong_room_assistant,
            duplicate_delivery_identity,
            blank_prompt,
            zero_interval,
            invalid_daily_hour,
            invalid_daily_minute,
            blank_daily_time_zone,
            invalid_schedule_timing,
            zero_next_due,
            zero_last_fired_time,
            zero_outcome_time,
            empty_last_fired_key,
        ] {
            let mut state = DaemonState::new();
            assert!(
                state
                    .restore_control_plane_snapshot(invalid_snapshot)
                    .is_err(),
                "invalid durable identity or schedule state must reject the full restore"
            );
            assert_eq!(state.agent_count(), 0, "invalid restores cannot add agents");
            assert!(state.connectors.is_empty());
            assert!(state.inbound.is_empty());
            assert!(state.outbound.is_empty());
            assert!(state.schedules.is_empty());
        }
    }

    #[test]
    fn restore_allows_an_overdue_schedule_next_due_time() {
        let (mut snapshot, _) = valid_connector_snapshot();
        snapshot.schedules[0].next_due_at_ms = 1;

        let mut state = DaemonState::new();
        state
            .restore_control_plane_snapshot(snapshot)
            .expect("an overdue next due time remains a valid schedule");
        assert_eq!(state.schedules.len(), 1);
    }

    #[test]
    fn restore_validates_every_trigger_variant() {
        // `ScheduleTrigger` is already imported by this test module.
        for (trigger, valid) in [
            (
                ScheduleTrigger::Cron {
                    expression: "0 9 * * 1-5".into(),
                    time_zone: "Europe/London".into(),
                },
                true,
            ),
            (ScheduleTrigger::Once { at_ms: 5 }, true),
            (
                ScheduleTrigger::Cron {
                    expression: "0 9 * *".into(),
                    time_zone: "Europe/London".into(),
                },
                false,
            ),
            (
                ScheduleTrigger::Cron {
                    expression: "0 9 * * *".into(),
                    time_zone: "".into(),
                },
                false,
            ),
            (ScheduleTrigger::Once { at_ms: 0 }, false),
        ] {
            let (mut snapshot, _) = valid_connector_snapshot();
            snapshot.schedules[0].trigger = trigger.clone();
            let mut state = DaemonState::new();
            assert_eq!(
                state.restore_control_plane_snapshot(snapshot).is_ok(),
                valid,
                "{trigger:?}"
            );
        }
    }

    #[test]
    fn restore_does_not_validate_inbound_against_a_connector_absent_from_snapshot() {
        let mut state = DaemonState::new();
        let agent_id = state
            .create_agent(test_config("connector-owner"))
            .expect("agent should be created")
            .state
            .id;
        let existing_connector = test_connector("telegram-a", &agent_id);
        state
            .connectors
            .insert(existing_connector.id.clone(), existing_connector);
        let inbound = test_inbound(&agent_id);
        let snapshot = ControlPlaneSnapshot::with_connector_state(
            vec![],
            vec![],
            vec![],
            vec![inbound],
            vec![],
            vec![],
        );

        assert!(state.restore_control_plane_snapshot(snapshot).is_err());
        assert_eq!(
            state.agent_count(),
            1,
            "failed restores cannot add or remove agents"
        );
        assert!(
            state.connectors.contains_key("telegram-a"),
            "failed restores cannot clear existing connector state"
        );
        assert!(state.inbound.is_empty());
    }

    #[test]
    fn tombstoned_connector_history_restores_after_its_agent_is_deleted() {
        let (mut snapshot, _) = valid_connector_snapshot();
        snapshot.connectors[0].enabled = false;
        snapshot.connectors[0].deleted_at_ms = Some(20);
        snapshot.connectors[0].updated_at_ms = 20;
        snapshot.connectors[0].pending_pairing = None;
        snapshot.inbound[0].processing_state = InboundProcessingState::Processed;
        snapshot.outbound[0].delivery_state = OutboundDeliveryState::Delivered;
        snapshot.outbound[0].delivered_at_ms = Some(19);
        snapshot.schedules[0].enabled = false;
        snapshot.schedules[0].updated_at_ms = 20;
        snapshot.agents.clear();

        let mut restored = DaemonState::new();
        restored
            .restore_control_plane_snapshot(snapshot)
            .expect("archived Telegram history should not keep a deleted agent alive");
        assert_eq!(restored.connectors.len(), 1);
        assert_eq!(restored.inbound.len(), 1);
        assert_eq!(restored.outbound.len(), 1);
        assert_eq!(restored.schedules.len(), 1);
    }

    #[test]
    fn a_removed_connector_does_not_stop_startup_or_lose_a_reminder() {
        let (mut snapshot, _) = valid_connector_snapshot();
        snapshot.connectors[0].enabled = false;
        snapshot.connectors[0].deleted_at_ms = Some(20);
        snapshot.connectors[0].updated_at_ms = 20;
        snapshot.connectors[0].pending_pairing = None;
        snapshot.inbound.clear();
        snapshot.outbound.clear();
        let mut reminder = snapshot.schedules[0].clone();
        reminder.id = "reminder".into();
        reminder.import_idempotency_key = None;
        reminder.active_hours = None;
        reminder.trigger = ScheduleTrigger::Once { at_ms: 99 };
        let original = reminder.clone();
        snapshot.schedules.push(reminder);

        let mut restored = DaemonState::new();
        restored.restore_control_plane_snapshot(snapshot).unwrap();
        let repeating = &restored.schedules["schedule-1"];
        assert!(!repeating.enabled);
        assert_eq!(
            repeating
                .last_safe_outcome
                .as_ref()
                .and_then(|outcome| outcome.error_code.as_deref()),
            Some("schedule_recipient_changed")
        );
        let reminder = &restored.schedules["reminder"];
        assert!(!reminder.enabled);
        assert!(reminder.needs_recipient_review());
        assert_eq!(reminder.target, original.target);
        assert_eq!(reminder.next_due_at_ms, original.next_due_at_ms);
        DaemonState::new()
            .restore_control_plane_snapshot(restored.control_plane_snapshot())
            .expect("the repaired state restores");
    }

    #[test]
    fn tombstoned_connector_rejects_live_pairing_inbox_and_outbox_state() {
        let (mut snapshot, _) = valid_connector_snapshot();
        snapshot.connectors[0].enabled = false;
        snapshot.connectors[0].deleted_at_ms = Some(20);
        snapshot.connectors[0].updated_at_ms = 20;
        snapshot.connectors[0].pending_pairing = None;
        snapshot.inbound[0].processing_state = InboundProcessingState::Processed;
        snapshot.outbound[0].delivery_state = OutboundDeliveryState::Delivered;
        snapshot.outbound[0].delivered_at_ms = Some(19);
        snapshot.schedules[0].enabled = false;
        snapshot.schedules[0].updated_at_ms = 20;

        let mut pending_pairing = snapshot.clone();
        pending_pairing.connectors[0].pending_pairing = Some(TelegramPendingPairing {
            chat: test_chat(),
            requested_at_ms: 19,
        });
        assert!(DaemonState::new()
            .restore_control_plane_snapshot(pending_pairing)
            .is_err());

        let mut processing_inbound = snapshot.clone();
        processing_inbound.inbound[0].processing_state = InboundProcessingState::Processing;
        assert!(DaemonState::new()
            .restore_control_plane_snapshot(processing_inbound)
            .is_err());

        let mut pending_outbound = snapshot;
        pending_outbound.outbound[0].delivery_state = OutboundDeliveryState::Pending;
        pending_outbound.outbound[0].delivered_at_ms = None;
        assert!(DaemonState::new()
            .restore_control_plane_snapshot(pending_outbound)
            .is_err());
    }

    fn valid_connector_snapshot() -> (ControlPlaneSnapshot, String) {
        let mut source = DaemonState::new();
        let agent_id = source
            .create_agent(test_config("connector-owner"))
            .expect("agent should be created")
            .state
            .id;
        let other_agent_id = source
            .create_agent(test_config("other-agent"))
            .expect("other agent should be created")
            .state
            .id;
        let connector = test_connector("telegram-a", &agent_id);
        let inbound = test_inbound(&agent_id);
        let outbound = test_outbound(&agent_id);
        let schedule = test_schedule(&agent_id);
        add_persisted_room_assistant_message(
            &mut source,
            &agent_id,
            "room-1",
            &outbound.assistant_message_id,
        );
        source.connectors.insert(connector.id.clone(), connector);
        source
            .inbound
            .insert((inbound.connector_id.clone(), inbound.update_id), inbound);
        source.outbound.insert(outbound.id.clone(), outbound);
        source.schedules.insert(schedule.id.clone(), schedule);

        (source.control_plane_snapshot(), other_agent_id)
    }

    fn add_persisted_room_assistant_message(
        state: &mut DaemonState,
        agent_id: &str,
        room_id: &str,
        message_id: &str,
    ) {
        let mut snapshot = state
            .get_agent(agent_id)
            .expect("fixture agent snapshot should exist");
        snapshot.messages.push(Message {
            id: message_id.into(),
            agent_id: agent_id.into(),
            room_id: room_id.into(),
            content: Content {
                text: "persisted assistant response".into(),
                ..Content::default()
            },
            role: MessageRole::Assistant,
            created_at_ms: 13,
        });
        snapshot.message_count = snapshot.messages.len();
        state
            .restore_agent_snapshot(snapshot)
            .expect("fixture agent snapshot should restore");
    }

    fn assistant_message_for_outbound(snapshot: &mut ControlPlaneSnapshot) -> &mut Message {
        let (agent_id, assistant_message_id) = snapshot
            .outbound
            .first()
            .map(|outbound| {
                (
                    outbound.agent_id.clone(),
                    outbound.assistant_message_id.clone(),
                )
            })
            .expect("fixture has an outbound delivery");
        snapshot
            .agents
            .iter_mut()
            .find(|agent| agent.state.id == agent_id)
            .and_then(|agent| {
                agent
                    .messages
                    .iter_mut()
                    .find(|message| message.id == assistant_message_id)
            })
            .expect("fixture has the referenced assistant message")
    }

    fn test_connector(id: &str, agent_id: &str) -> TelegramConnectorRecord {
        TelegramConnectorRecord {
            id: id.into(),
            agent_id: agent_id.into(),
            room_id: "room-1".into(),
            bot: TelegramBotIdentity {
                id: "bot-1".into(),
                username: Some("test_bot".into()),
                display_name: Some("Test Bot".into()),
            },
            approved_chat: Some(test_chat()),
            pending_pairing: Some(TelegramPendingPairing {
                chat: test_chat(),
                requested_at_ms: 9,
            }),
            next_update_id: 43,
            enabled: true,
            deleted_at_ms: None,
            created_at_ms: 10,
            updated_at_ms: 11,
        }
    }

    fn test_chat() -> TelegramChatMetadata {
        TelegramChatMetadata {
            id: "chat-1".into(),
            kind: TelegramChatKind::Private,
            title: None,
            username: Some("safe_chat".into()),
        }
    }

    fn test_inbound(agent_id: &str) -> TelegramInboundRecord {
        TelegramInboundRecord {
            connector_id: "telegram-a".into(),
            update_id: 42,
            message_id: None,
            attachment_ids: vec![],
            agent_id: agent_id.into(),
            room_id: "room-1".into(),
            normalized_text: "hello daemon".into(),
            sender: TelegramSenderMetadata {
                id: "sender-1".into(),
                username: Some("safe_sender".into()),
                display_name: Some("Safe Sender".into()),
            },
            chat: test_chat(),
            received_at_ms: 12,
            processing_state: InboundProcessingState::Processing,
            run_idempotency_key: "telegram-a:update:42".into(),
        }
    }

    fn test_outbound(agent_id: &str) -> TelegramOutboundRecord {
        TelegramOutboundRecord {
            id: "outbound-1".into(),
            connector_id: "telegram-a".into(),
            agent_id: agent_id.into(),
            room_id: "room-1".into(),
            assistant_message_id: "assistant-message-1".into(),
            text: "hello user".into(),
            created_at_ms: 13,
            attempted_at_ms: None,
            delivered_at_ms: None,
            attempts: 1,
            delivery_state: OutboundDeliveryState::Pending,
            message_pruned: false,
        }
    }

    fn test_schedule(agent_id: &str) -> ScheduledPromptRecord {
        ScheduledPromptRecord {
            id: "schedule-1".into(),
            import_idempotency_key: Some("import-1".into()),
            agent_id: agent_id.into(),
            prompt: "Review the workspace".into(),
            trigger: ScheduleTrigger::Daily {
                hour: 9,
                minute: 30,
                time_zone: "Asia/Kuala_Lumpur".into(),
            },
            enabled: true,
            target: ScheduleTarget::Connector {
                connector_id: "telegram-a".into(),
                recipient: crate::schedules::ScheduleRecipient::telegram(&test_connector(
                    "telegram-a",
                    agent_id,
                )),
            },
            next_due_at_ms: 14,
            last_fired: Some(ScheduleLastFired {
                fired_at_ms: 13,
                scheduled_at_ms: None,
                run_idempotency_key: "schedule-1:13".into(),
                manual: false,
            }),
            last_safe_outcome: Some(ScheduleSafeOutcome {
                status: ScheduleOutcomeStatus::Spoke,
                occurred_at_ms: 13,
                error_code: None,
            }),
            created_at_ms: 10,
            updated_at_ms: 14,
            name: "Review the workspace".into(),
            active_hours: None,
            delivery_hours: None,
            pending_reports: Vec::new(),
            created_by: crate::schedules::AutomationCreator::Owner,
            preset: None,
            counters: crate::schedules::AutomationCounters {
                runs: 1,
                failures: 0,
                consecutive_failures: 0,
            },
            delivery_events: Vec::new(),
            verification: None,
            verification_for: None,
            asked_by_guest: false,
            goal_check: None,
            done_at_ms: None,
        }
    }

    fn assert_u64(_: u64) {}

    fn forged_tool(name: &str, description: &str) -> ToolDescriptor {
        ToolDescriptor {
            name: name.into(),
            description: description.into(),
            parameters_schema: Default::default(),
            examples: None,
        }
    }

    fn microsoft_file_fixture(
        agent_id: &str,
    ) -> crate::connectors::microsoft_files::model::MicrosoftFileRecord {
        use crate::connectors::microsoft_files::model::{
            MicrosoftFileMode, MicrosoftFileRecord, MicrosoftFileStatus, MicrosoftSelectedFile,
        };

        MicrosoftFileRecord {
            id: "microsoft-files-one".into(),
            agent_id: agent_id.into(),
            mode: MicrosoftFileMode::OneDrive,
            status: MicrosoftFileStatus::Active,
            generation: "generation-one".into(),
            selection_revision: 2,
            oauth_config_revision: 1,
            account_id: Some("fixture-account".into()),
            account_label: Some("Fixture account".into()),
            approved_site_id: None,
            approved_site_url: None,
            selected_files: vec![MicrosoftSelectedFile {
                key: "selected-one".into(),
                drive_id: "drive-one".into(),
                item_id: "item-one".into(),
                name: "Fixture.txt".into(),
                site_id: None,
            }],
            created_at_ms: 10,
            updated_at_ms: 20,
            cleanup_generations: vec!["retired-generation".into()],
        }
    }

    #[test]
    fn microsoft_file_metadata_round_trips_without_adding_grants() {
        let mut source = DaemonState::new();
        let agent_id = source
            .create_agent(test_config("file-owner"))
            .unwrap()
            .state
            .id;
        let record = microsoft_file_fixture(&agent_id);
        source
            .microsoft_file_records
            .insert(record.id.clone(), record.clone());
        let payload = serde_json::to_value(source.control_plane_snapshot()).unwrap();
        assert_eq!(
            payload["microsoftFileRecords"][0]["cleanupGenerations"][0],
            "retired-generation"
        );

        let mut restored = DaemonState::new();
        restored
            .restore_control_plane_snapshot(serde_json::from_value(payload).unwrap())
            .unwrap();
        assert_eq!(
            restored.microsoft_file_records.get(&record.id),
            Some(&record)
        );
        assert!(restored.tool_grants_applied.is_empty());
        let config = restored.agents.get(&agent_id).unwrap().config();
        assert!(
            !config.allows_tool("microsoft_files_read"),
            "restoring metadata must not grant file access"
        );
    }

    #[test]
    fn invalid_microsoft_file_records_reject_restore_before_publication() {
        let mut source = DaemonState::new();
        let agent_id = source
            .create_agent(test_config("file-owner"))
            .unwrap()
            .state
            .id;
        let record = microsoft_file_fixture(&agent_id);
        let mut snapshot = source.control_plane_snapshot();
        snapshot.microsoft_file_records = vec![record.clone()];
        let mut duplicate = snapshot.clone();
        duplicate.microsoft_file_records.push(record);
        let mut missing_owner = snapshot.clone();
        missing_owner.microsoft_file_records[0].agent_id = "missing-agent".into();
        let mut duplicate_cleanup = snapshot;
        duplicate_cleanup.microsoft_file_records[0].cleanup_generations =
            vec!["retired".into(), "retired".into()];

        for candidate in [duplicate, missing_owner, duplicate_cleanup] {
            let mut restored = DaemonState::new();
            assert!(restored.restore_control_plane_snapshot(candidate).is_err());
            assert_eq!(restored.agent_count(), 0);
            assert!(restored.microsoft_file_records.is_empty());
        }
    }

    #[test]
    fn search_restore_fences_only_deep_legacy_sources_without_resetting_identity() {
        use crate::connected_search::{HistoryDepth, SourceAuthority, SourceIndex};

        let mut source = DaemonState::new();
        let agent_id = source
            .create_agent(test_config("search-owner"))
            .unwrap()
            .state
            .id;
        let mut recent = SourceIndex::new(&SourceAuthority {
            agent_id,
            connector_id: "mail-fixture".into(),
            provider: "gmail".into(),
            generation: "source-generation".into(),
            enabled: true,
            read_granted: true,
            sync_started_at_ms: 10,
        });
        recent.baseline_at_ms = Some(10);
        recent.stream_epoch = Some("stream-one".into());
        recent.seen.insert("a".repeat(64), "b".repeat(64));
        let mut deep = recent.clone();
        deep.settings.history_depth = HistoryDepth::Days90;
        deep.settings_revision = 3;
        deep.imported.insert("c".repeat(64), "d".repeat(64));
        let mut fenced = deep.clone();
        fenced.live_event_fence_at_ms = Some(123);
        let mut snapshot = source.control_plane_snapshot();
        snapshot.version = 32;
        snapshot.connected_search.sources = [
            ("recent".into(), recent.clone()),
            ("deep".into(), deep.clone()),
            ("fenced".into(), fenced.clone()),
        ]
        .into_iter()
        .collect();

        let mut restored = DaemonState::new();
        restored.restore_control_plane_snapshot(snapshot).unwrap();
        assert_eq!(restored.connected_search.sources["recent"], recent);
        assert_eq!(restored.connected_search.sources["fenced"], fenced);
        let admitted = &restored.connected_search.sources["deep"];
        assert!(admitted.live_event_fence_at_ms.is_some());
        deep.live_event_fence_at_ms = admitted.live_event_fence_at_ms;
        assert_eq!(admitted, &deep);

        let mut restarted = DaemonState::new();
        restarted
            .restore_control_plane_snapshot(restored.control_plane_snapshot())
            .unwrap();
        assert_eq!(restarted.connected_search, restored.connected_search);
    }

    fn test_config(name: &str) -> AgentConfig {
        AgentConfig {
            name: name.into(),
            model: "deterministic".into(),
            bio: None,
            lore: None,
            knowledge: None,
            topics: None,
            adjectives: None,
            style: None,
            provider: None,
            system: None,
            tools: None,
            plugins: None,
            settings: Some(AgentSettings::default()),
            fallbacks: Vec::new(),
        }
    }

    #[test]
    fn run_ledger_is_saved_in_the_snapshot_and_restart_interrupts_unfinished_runs() {
        use crate::runs::{RunRecord, RunSource, RunStart, RunStatus};

        let now = anima_core::primitives::now_millis();
        let start = |agent_id: &str, session_id: &str| RunStart {
            agent_id: agent_id.into(),
            session_id: session_id.into(),
            source: RunSource::Telegram,
            source_ref: Some("telegram-a:42".into()),
            idempotency_key: Some("telegram-a:update:42".into()),
            text: "hello".into(),
            model: "deterministic".into(),
            provider: None,
            parent_run_id: None,
        };
        let mut source = DaemonState::new();
        let agent_id = source
            .create_agent(test_config("ledger-owner"))
            .expect("agent should be created")
            .state
            .id;
        let running = RunRecord::running(start(&agent_id, "telegram:telegram-a"), now);
        let mut completed = RunRecord::running(start(&agent_id, "direct:ledger"), now);
        completed.finish(RunStatus::Completed, None, now);
        let mut queued = RunRecord::running(start(&agent_id, "chat:queued"), now);
        queued.status = RunStatus::Queued;
        queued.started_at_ms = None;
        let orphan = RunRecord::running(start("agent-deleted", "direct:gone"), now);
        for record in [running.clone(), completed.clone(), queued.clone(), orphan] {
            source.runs.insert(record);
        }

        let snapshot = source.control_plane_snapshot();
        assert_eq!(
            snapshot.version,
            crate::control_plane_store::CONTROL_PLANE_STORE_VERSION
        );
        assert_eq!(
            snapshot.runs.len(),
            3,
            "runs of deleted agents are not saved"
        );
        assert!(snapshot.runs.iter().all(|run| run.agent_id == agent_id));
        let snapshot: ControlPlaneSnapshot =
            serde_json::from_str(&serde_json::to_string(&snapshot).unwrap()).unwrap();

        let mut restored = DaemonState::new();
        restored
            .restore_control_plane_snapshot(snapshot)
            .expect("snapshot with a run ledger should restore");

        let interrupted = restored.runs.get(&running.id).unwrap();
        assert_eq!(interrupted.status, RunStatus::Interrupted);
        assert_eq!(
            interrupted.error.as_ref().map(|error| error.code.as_str()),
            Some("restart_during_run")
        );
        let never_started = restored.runs.get(&queued.id).unwrap();
        assert_eq!(never_started.status, RunStatus::Interrupted);
        assert_eq!(
            never_started
                .error
                .as_ref()
                .map(|error| error.code.as_str()),
            Some("restart_before_start")
        );
        assert_eq!(restored.runs.get(&completed.id), Some(&completed));
        assert_eq!(restored.in_flight_runs(&agent_id), 0);
    }

    #[test]
    fn session_records_are_saved_for_live_agents_and_restored() {
        use crate::sessions::{SessionKind, SessionOrigin, SessionRecord, TitleSource};

        let mut source = DaemonState::new();
        let agent_id = source
            .create_agent(test_config("session-owner"))
            .expect("agent should be created")
            .state
            .id;
        let chat = SessionRecord::new(
            &agent_id,
            "chat:one",
            SessionKind::Chat,
            SessionOrigin::Web,
            "Plans".into(),
            TitleSource::Owner,
            10,
        );
        let orphan = SessionRecord::new(
            "agent-deleted",
            "chat:two",
            SessionKind::Chat,
            SessionOrigin::Web,
            "Gone".into(),
            TitleSource::Owner,
            11,
        );
        source.sessions.insert(chat.clone());
        source.sessions.insert(orphan);

        let snapshot = source.control_plane_snapshot();
        assert_eq!(
            snapshot.sessions,
            vec![chat.clone()],
            "sessions of deleted agents are not saved"
        );
        let snapshot: ControlPlaneSnapshot =
            serde_json::from_str(&serde_json::to_string(&snapshot).unwrap()).unwrap();

        let mut restored = DaemonState::new();
        restored
            .restore_control_plane_snapshot(snapshot)
            .expect("sessions should restore");
        assert_eq!(restored.sessions.get(&agent_id, "chat:one"), Some(&chat));
        assert_eq!(restored.sessions.len(), 1);
    }

    #[test]
    fn restore_rejects_an_invalid_session_record_without_mutation() {
        use crate::sessions::{SessionKind, SessionOrigin, SessionRecord, TitleSource};

        let mut source = DaemonState::new();
        let agent_id = source
            .create_agent(test_config("session-owner"))
            .expect("agent should be created")
            .state
            .id;
        let mut snapshot = source.control_plane_snapshot();
        let mut record = SessionRecord::new(
            &agent_id,
            "chat:one",
            SessionKind::Chat,
            SessionOrigin::Web,
            "Plans".into(),
            TitleSource::Owner,
            10,
        );
        record.id = "bad id".into();
        snapshot.sessions.push(record);

        let mut state = DaemonState::new();
        assert!(state.restore_control_plane_snapshot(snapshot).is_err());
        assert_eq!(state.agent_count(), 0, "invalid restores cannot add agents");
        assert_eq!(state.sessions.len(), 0);
    }

    #[test]
    fn a_pruned_assistant_message_is_accepted_only_for_delivered_records() {
        let (snapshot, _) = valid_connector_snapshot();

        let mut delivered = snapshot.clone();
        delivered.outbound[0].delivery_state = OutboundDeliveryState::Delivered;
        delivered.outbound[0].delivered_at_ms = Some(14);
        delivered.outbound[0].assistant_message_id = "pruned-message".into();
        delivered.outbound[0].message_pruned = true;
        DaemonState::new()
            .restore_control_plane_snapshot(delivered)
            .expect("a delivered record may outlive its pruned message");

        for delivery_state in [
            OutboundDeliveryState::Pending,
            OutboundDeliveryState::Failed,
        ] {
            let mut undelivered = snapshot.clone();
            undelivered.outbound[0].delivery_state = delivery_state;
            undelivered.outbound[0].message_pruned = true;
            assert_eq!(
                DaemonState::new()
                    .restore_control_plane_snapshot(undelivered)
                    .unwrap_err(),
                "outbound delivery 'outbound-1' is marked messagePruned but was not delivered"
            );
        }
    }

    #[tokio::test]
    async fn a_v6_snapshot_holding_stopped_and_suppressed_values_round_trips() {
        use crate::jobs::{AgentJobAttempt, AgentJobRecord, AgentJobStatus, JOB_STOPPED_ERROR};

        let (mut snapshot, _) = valid_connector_snapshot();
        snapshot.inbound[0].processing_state = InboundProcessingState::Stopped;
        snapshot.outbound[0].delivery_state = OutboundDeliveryState::Suppressed;
        snapshot.jobs.push(AgentJobRecord {
            id: "job-stop".into(),
            agent_id: snapshot.inbound[0].agent_id.clone(),
            title: "Stopped job".into(),
            prompt: "do it".into(),
            request_key: "key".into(),
            status: AgentJobStatus::NeedsReview,
            revision: 2,
            attempt: 1,
            created_at_ms: 10,
            updated_at_ms: 20,
            started_at_ms: Some(15),
            finished_at_ms: Some(20),
            result: None,
            error: Some(JOB_STOPPED_ERROR.into()),
            max_attempts: 3,
            requires_approval: false,
            approved_at_ms: None,
            attempts: vec![AgentJobAttempt {
                attempt: 1,
                status: AgentJobStatus::Stopped,
                started_at_ms: 15,
                finished_at_ms: 20,
                result: None,
                error: Some(JOB_STOPPED_ERROR.into()),
                result_truncated: false,
                review: None,
                final_output: None,
                delegation_evidence: None,
                artifacts: Vec::new(),
            }],
            goal_id: None,
            stop_requested_at_ms: Some(20),
            pending_delegations: None,
            final_output: None,
            delegation_evidence: None,
            workflow: None,
        });
        assert_eq!(
            snapshot.version,
            crate::control_plane_store::CONTROL_PLANE_STORE_VERSION
        );

        let payload = serde_json::to_value(&snapshot).unwrap();
        assert_eq!(payload["inbound"][0]["processingState"], "stopped");
        assert_eq!(payload["outbound"][0]["deliveryState"], "suppressed");
        assert_eq!(payload["jobs"][0]["stopRequestedAtMs"], 20);
        assert_eq!(payload["jobs"][0]["attempts"][0]["status"], "stopped");

        let path = std::env::temp_dir().join(format!(
            "anima-stop-roundtrip-{}.json",
            uuid::Uuid::new_v4()
        ));
        crate::control_plane_store::save_control_plane_snapshot(
            Some(&ControlPlaneStoreConfig::Json(path.clone())),
            &snapshot,
        )
        .await
        .unwrap();
        let loaded = load_control_plane_snapshot(&ControlPlaneStoreConfig::Json(path.clone()))
            .await
            .unwrap()
            .expect("the saved snapshot should load");
        assert_eq!(
            loaded.version,
            crate::control_plane_store::CONTROL_PLANE_STORE_VERSION
        );
        assert_eq!(
            loaded.inbound[0].processing_state,
            InboundProcessingState::Stopped
        );
        assert_eq!(
            loaded.outbound[0].delivery_state,
            OutboundDeliveryState::Suppressed
        );
        assert_eq!(loaded.jobs[0].stop_requested_at_ms, Some(20));
        assert_eq!(loaded.jobs[0].attempts[0].status, AgentJobStatus::Stopped);

        DaemonState::new()
            .restore_control_plane_snapshot(loaded)
            .expect("a v10 snapshot holding stopped/suppressed values restores");
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn pending_history_deletions_are_saved_and_restored() {
        use crate::history::HistoryDeletion;

        let mut source = DaemonState::new();
        source.record_history_deletion(HistoryDeletion::session("agent-1", "chat:one"));
        source.record_history_deletion(HistoryDeletion::agent("agent-gone"));

        let payload = serde_json::to_value(source.control_plane_snapshot()).unwrap();
        assert_eq!(
            payload["pendingHistoryDeletions"],
            serde_json::json!([
                {"agentId": "agent-1", "sessionId": "chat:one"},
                {"agentId": "agent-gone"}
            ]),
            "kept even for agents that no longer exist"
        );
        let mut restored = DaemonState::new();
        restored
            .restore_control_plane_snapshot(serde_json::from_value(payload).unwrap())
            .expect("pending deletions restore");
        assert_eq!(
            restored.pending_history_deletions,
            [
                HistoryDeletion::session("agent-1", "chat:one"),
                HistoryDeletion::agent("agent-gone")
            ]
        );
        assert!(restored.clear_history_deletion(&HistoryDeletion::agent("agent-gone")));
        assert!(
            !restored.clear_history_deletion(&HistoryDeletion::agent("agent-gone")),
            "each recorded deletion clears once"
        );
    }
}

const MEMORY_QUERY_EXPANDER_ENV: &str = "ANIMAOS_RS_MEMORY_QUERY_EXPANDER";
const MEMORY_TEXT_ANALYZER_ENV: &str = "ANIMAOS_RS_MEMORY_TEXT_ANALYZER";

pub(crate) fn memory_manager_from_env() -> MemoryManager {
    let text_analyzer = memory_text_analyzer_from_env();
    match memory_query_expander_from_env() {
        Some(query_expander) => {
            MemoryManager::with_text_analyzer_and_query_expander(text_analyzer, query_expander)
        }
        None => MemoryManager::with_text_analyzer(text_analyzer),
    }
}

pub(crate) fn memory_text_analyzer_from_env() -> TextAnalyzer {
    let Ok(value) = std::env::var(MEMORY_TEXT_ANALYZER_ENV) else {
        return TextAnalyzer::default();
    };
    match value.trim().to_ascii_lowercase().as_str() {
        "" | "default" | "multilingual" | "unicode" => TextAnalyzer::multilingual(),
        unknown => {
            warn!(
                env = MEMORY_TEXT_ANALYZER_ENV,
                value = unknown,
                "unknown memory text analyzer profile; using multilingual search"
            );
            TextAnalyzer::default()
        }
    }
}

pub(crate) fn memory_query_expander_from_env() -> Option<QueryExpander> {
    let Ok(value) = std::env::var(MEMORY_QUERY_EXPANDER_ENV) else {
        return None;
    };
    match value.trim().to_ascii_lowercase().as_str() {
        "" | "none" | "off" | "disabled" => None,
        "locomo" | "locomo-benchmark" => Some(locomo_query_expander()),
        unknown => {
            warn!(
                env = MEMORY_QUERY_EXPANDER_ENV,
                value = unknown,
                "unknown memory query expander profile; using default BM25 search"
            );
            None
        }
    }
}

pub(crate) struct DaemonState {
    pub(crate) published_files: crate::published_files::PublishedFiles,
    pub(crate) publication_store: Option<crate::private_storage::PrivateDirectory>,
    pub(crate) projects: crate::projects::ProjectRegistry,
    pub(crate) project_knowledge: crate::projects::knowledge::KnowledgeService,
    pub(crate) project_access: crate::projects::ProjectAccessRegistry,
    pub(crate) engine_bridge: Option<Arc<crate::engine_bridge::DaemonEngineBridge>>,
    pub(crate) memory: SharedMemoryStore,
    pub(crate) memory_embeddings: SharedMemoryEmbeddings,
    pub(crate) memory_store: Option<MemoryStoreConfig>,
    pub(crate) mcp_registry: crate::mcp::McpRegistry,
    pub(crate) mcp_publication: crate::mcp::SharedMcpPublication,
    pub(crate) mcp_manager: Option<crate::mcp::McpManager>,
    pub(crate) memory_publications:
        Option<Arc<crate::memory_provider::publication::PublicationService>>,
    pub(crate) memory_publications_unavailable: Option<String>,
    pub(crate) community_bundles: Vec<crate::community_bundles::BundleRecord>,
    pub(crate) community_generation: u64,
    pub(crate) community_reviews: HashMap<String, crate::community_bundles::ReviewReceipt>,
    /// Shared ephemeral browser service; neither scopes nor workers restore.
    pub(crate) browser_service: Option<crate::browser::BrowserService>,
    /// One ephemeral shared local interpreter service; no kernels restore.
    pub(crate) tool_rpc_service: Arc<crate::tool_rpc::ToolRpcService>,
    pub(crate) checkpoint_root: Option<std::path::PathBuf>,
    /// Repositories where helper worktrees were created (bounded), swept on start.
    pub(crate) helper_worktree_repos: Vec<String>,
    pub(crate) browser_setup: Option<crate::browser::config::VerifiedBrowserSetup>,
    /// Why a recorded browser setup was refused at startup.
    pub(crate) browser_setup_problem: Option<&'static str>,
    /// Ephemeral acknowledged browser grant epochs. Scopes are never restored.
    pub(crate) browser_permission_epochs: HashMap<String, u64>,
    pub(crate) control_plane_store: Option<ControlPlaneStoreConfig>,
    pub(crate) profile_owner: Option<crate::profile_owner::ProfileOwner>,
    control_plane_revision: u64,
    control_plane_persist_order: Arc<ControlPlanePersistOrder>,
    pub(crate) agents: HashMap<String, AgentRuntime>,
    pub(crate) agent_lifecycle: Box<agent_lifecycle::AgentLifecycle>,
    pub(crate) personality_growth: personality_growth::GrowthByAgent,
    pub(crate) agent_usage: BTreeMap<String, crate::usage::UsageCoverage>,
    pub(crate) swarms: HashMap<String, SwarmCoordinator>,
    pub(crate) swarm_configs: HashMap<String, SwarmConfig>,
    pub(crate) swarm_events: HashMap<String, EventFanout>,
    pub(crate) swarm_snapshots: HashMap<String, SwarmState>,
    pub(crate) swarm_run_locks: HashMap<String, Arc<AsyncMutex<()>>>,
    pub(crate) connectors: HashMap<String, TelegramConnectorRecord>,
    pub(crate) credential_cleanup: HashMap<String, TelegramCredentialCleanupIntent>,
    pub(crate) inbound: HashMap<(String, i64), TelegramInboundRecord>,
    pub(crate) outbound: HashMap<String, TelegramOutboundRecord>,
    pub(crate) discord_connectors:
        HashMap<String, crate::connectors::discord::DiscordConnectorRecord>,
    pub(crate) discord_credential_intents:
        HashMap<(String, u64), crate::connectors::discord::DiscordCredentialIntent>,
    pub(crate) discord_inbound:
        HashMap<(String, String), crate::connectors::discord::DiscordInboundRecord>,
    pub(crate) discord_outbound: HashMap<String, crate::connectors::discord::DiscordOutboundRecord>,
    pub(crate) schedules: HashMap<String, ScheduledPromptRecord>,
    pub(crate) jobs: HashMap<String, crate::jobs::AgentJobRecord>,
    pub(crate) goals: HashMap<String, crate::jobs::GoalRecord>,
    pub(crate) workflows: HashMap<String, anima_core::workflows::WorkflowRun>,
    pub(crate) workflow_templates:
        HashMap<String, anima_core::workflow_templates::WorkflowTemplate>,
    pub(crate) runs: crate::runs::RunLedger,
    pub(crate) execution_budgets: crate::execution_budgets::HostExecutionBudgets,
    /// Persistence-only provisional accounting. Runtime ports never read this
    /// field as authority before the admission acknowledgement is published.
    pub(crate) execution_budget_candidate_snapshot:
        Option<crate::execution_budgets::HostExecutionBudgets>,
    pub(crate) execution_budget_failures: HashMap<String, Arc<StdMutex<Option<String>>>>,
    pub(crate) swarm_execution_contexts:
        Arc<StdMutex<HashMap<String, anima_core::execution_limits::ExecutionContext>>>,
    pub(crate) learning: crate::learning::LearningRegistry,
    pub(crate) memory_maintenance: crate::memory_maintenance::MaintenanceRegistry,
    pub(crate) doctor: crate::doctor::DoctorRegistry,
    pub(crate) standing_intents: crate::standing_intents::StandingIntentRegistry,
    pub(crate) paired_devices: crate::paired_devices::PairedDevicesSnapshot,
    pub(crate) standing_intent_slots: Arc<tokio::sync::Semaphore>,
    pub(crate) doctor_slots: Arc<tokio::sync::Semaphore>,
    pub(crate) execution: Arc<crate::execution_backends::ExecutionService>,
    pub(crate) clarifications: crate::clarifications::ClarificationRegistry,
    pub(crate) automation_events: crate::schedules::event::EventRegistry,
    /// One actual learning transport worker, shared across coordinators.
    pub(crate) learning_slots: Arc<tokio::sync::Semaphore>,
    pub(crate) sessions: crate::sessions::SessionRegistry,
    /// Pending and not-yet-mirrored approvals, policies, and rules (spec §7).
    pub(crate) approvals: crate::approvals::ApprovalRegistry,
    /// How much each agent asks: Free, Strict or Custom.
    pub(crate) autonomy: crate::approvals::autonomy::AutonomyRegistry,
    /// Skills agents in Free saved themselves, newest last (at most 200).
    pub(crate) skill_ledger: Vec<crate::skills::ledger::SkillLedgerEntry>,
    pub(crate) skill_evaluations: crate::skills::evaluation::EvaluationRegistry,
    pub(crate) skill_evaluation_slots: Arc<tokio::sync::Semaphore>,
    pub(crate) task_regressions: crate::task_regressions::RegressionRegistry,
    pub(crate) task_regression_slots: Arc<tokio::sync::Semaphore>,
    pub(crate) task_regression_cancels: std::collections::HashMap<String, anima_core::CancelSignal>,
    /// Skill records, drafts, and the last scan (spec §8).
    pub(crate) skills: crate::skills::SkillRegistry,
    /// Automation fires the history store does not hold yet (spec §9.1).
    pub(crate) schedule_fires: crate::schedules::FireLog,
    /// The owner's price overrides (spec §11.1); saved in the control plane.
    pub(crate) pricing_overrides: Vec<crate::usage::PricingOverride>,
    /// Optional monthly spend cap; new model runs pause at 90% of this amount.
    pub(crate) monthly_spend_limit_micros: Option<u64>,
    /// The owner's time zone as their web console last reported it; saved in
    /// the control plane so Telegram and scheduled runs use it too.
    pub(crate) owner_time_zone: crate::clock::OwnerTimeZone,
    /// Evaluators a test injects into every wired runtime. Production wires
    /// none; this lets tests hold a run past its model answer.
    #[cfg(test)]
    pub(crate) test_evaluators: Vec<Arc<dyn anima_core::Evaluator>>,
    /// The model side tasks use before the agent's own (spec: side-task model).
    pub(crate) side_model: Option<anima_core::ModelChoice>,
    /// How the owner's console looks, kept here so chat can change it.
    /// Boxed: this state is moved by value, and debug-build stacks are tight.
    pub(crate) owner_look: Option<Box<crate::owner_look::OwnerLook>>,
    /// The owner's second-opinion choices; boxed for the same reason.
    pub(crate) second_opinion: Option<Box<crate::second_opinion::SecondOpinionSettings>>,
    pub(crate) history: crate::history::SharedHistory,
    /// Session creations per agent per minute (spec §14); not persisted.
    pub(crate) session_limiter: crate::sessions::SessionCreateLimiter,
    /// Messages the running commit's hook added to other sessions; drained by
    /// that commit (`state/side_posts.rs`). Never persisted on its own.
    pub(crate) side_posts: Vec<side_posts::SidePost>,
    legacy_process_grants: Vec<crate::control_plane_store::LegacyProcessGrant>,
    pub(crate) tool_grants_applied: std::collections::BTreeSet<String>,
    /// Saved history deletions the store has not applied yet (spec §3.3).
    pub(crate) pending_history_deletions: Vec<crate::history::HistoryDeletion>,
    pub(crate) calendar_connectors: HashMap<String, GoogleCalendarConnectorRecord>,
    pub(crate) calendar_writes: HashMap<String, CalendarPendingWriteRecord>,
    calendar_manager: Option<crate::connectors::gcalendar::WeakCalendarManager>,
    pub(crate) mail_manager: Option<crate::connectors::mail::WeakMailManager>,
    pub(crate) chat_apps: Option<crate::connectors::chat_apps::ChatApps>,
    pub(crate) drive_records: HashMap<String, crate::connectors::drive::DriveRecord>,
    pub(crate) microsoft_file_records:
        HashMap<String, crate::connectors::microsoft_files::model::MicrosoftFileRecord>,
    pub(crate) drive_manager: Option<crate::connectors::drive::WeakDriveManager>,
    pub(crate) microsoft_files_manager:
        Option<crate::connectors::microsoft_files::WeakMicrosoftFileManager>,
    pub(crate) mail_records: HashMap<String, crate::connectors::mail::MailRecord>,
    pub(crate) mail_drafts: HashMap<String, crate::connectors::mail::MailDraft>,
    pub(crate) connected_search: crate::connected_search::SearchRegistry,
    pub(crate) connected_search_service: Option<crate::connected_search::WeakSearchService>,
    pub(crate) account_workflows: crate::account_workflows::AccountWorkflowState,
    pub(crate) workspace: Option<WorkspaceConfig>,
    pub(crate) workspace_authority: workspace_authority::WorkspaceAuthority,
    pub(crate) handoff_grants: HashMap<String, uuid::Uuid>,
    /// An explicit fixture-owned pool keeps HTTP download tests independent.
    #[cfg(test)]
    pub(crate) workspace_download_read_slots: Option<Arc<tokio::sync::Semaphore>>,
    pub(crate) model_adapter: Arc<dyn ModelAdapter>,
    pub(crate) chatgpt_auth: crate::chatgpt_auth::ChatGptAuth,
    /// The provider API key pool the model adapters draw from (spec: key pools).
    pub(crate) provider_keys: crate::provider_keys::KeyPool,
    pub(crate) provider_checks: crate::provider_check::ProviderChecks,
    pub(crate) tool_registry: ToolRegistry,
    pub(crate) process_manager: SharedProcessManager,
    pub(crate) event_fanout: EventFanout,
    /// Live runs and per-agent event streams (spec §6).
    pub(crate) live: crate::live::LiveHub,
    /// AI titles for new chats (spec §12.3). Only `app::serve` turns them on;
    /// test and embedding states leave them off, so no test model is ever
    /// asked for a title it did not script.
    pub(crate) generated_titles: bool,
    pub(crate) db: Option<Arc<dyn DatabaseAdapter>>,
}

pub(crate) struct ControlPlanePersistRequest {
    profile_owner: Option<crate::profile_owner::ProfileOwner>,
    config: Option<ControlPlaneStoreConfig>,
    snapshot: ControlPlaneSnapshot,
    revision: u64,
    order: Arc<ControlPlanePersistOrder>,
    action_candidate: Option<String>,
    turn_candidate: Option<String>,
    outcome_candidate: Option<String>,
    mcp_candidate: bool,
    mcp_removed_grants: Option<(String, Vec<String>)>,
    bundle_candidate: bool,
    project_candidate: Option<project_persistence::ProjectCandidateBase>,
    execution_expected_generation: Option<u64>,
}

struct ControlPlanePersistOrder {
    acknowledged: AsyncMutex<ControlPlaneAcknowledged>,
    #[cfg(test)]
    test_save_gate: StdMutex<Option<TestControlPlaneSaveGate>>,
}

#[derive(Default)]
struct ControlPlaneAcknowledged {
    revision: u64,
    /// Complete acknowledged accounting survives ordinary snapshots prepared
    /// before a budget candidate acquired its state publication lock.
    execution_budgets: Option<crate::execution_budgets::HostExecutionBudgets>,
    /// Action-only patches from the last acknowledged snapshot, bounded by
    /// its retained ledger. Never restore a row a later snapshot removed.
    run_actions: HashMap<String, AcknowledgedRunActions>,
    /// Acknowledged progress patches are merged only into an existing matching
    /// attempt. They never resurrect removed runs or restore execution authority.
    run_turns: HashMap<String, crate::runs::turn::RunTurn>,
    run_outcomes: HashMap<String, anima_core::outcomes::RunOutcome>,
    mcp_connections: Option<Vec<crate::mcp::McpConnectionRecord>>,
    mcp_removed_grants: Option<(String, Vec<String>)>,
    mcp_grants: HashMap<String, AcknowledgedMcpGrants>,
    bundles: Option<AcknowledgedBundles>,
    projects: Option<project_persistence::AcknowledgedProjects>,
}

struct AcknowledgedBundles {
    generation: u64,
    records: Vec<crate::community_bundles::BundleRecord>,
    skills: Vec<crate::skills::SkillRecord>,
    drafts: Vec<crate::skills::SkillDraft>,
}

/// Only current own reviewed aliases are retained; four connections and 128
/// reviewed tools bound this in-memory publication witness, not a second ledger.
struct AcknowledgedMcpGrants {
    connection_versions: HashMap<String, u64>,
    tools: Vec<ToolDescriptor>,
}

struct AcknowledgedRunActions {
    receipts: Vec<crate::runs::ActionReceipt>,
    tools_started: Vec<String>,
}

/// Rejected before storage was attempted, so an unpublished candidate may be
/// rebuilt from authoritative state. No I/O failure has this classification.
#[derive(Debug)]
struct SupersededControlPlaneSave;

impl std::fmt::Display for SupersededControlPlaneSave {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("action receipt snapshot was superseded")
    }
}

impl std::error::Error for SupersededControlPlaneSave {}

pub(crate) fn is_superseded_control_plane_save(error: &std::io::Error) -> bool {
    error
        .get_ref()
        .is_some_and(|inner| inner.is::<SupersededControlPlaneSave>())
}

#[cfg(test)]
#[derive(Clone)]
pub(crate) struct TestControlPlaneSaveGate {
    pub(crate) entered: Arc<Semaphore>,
    pub(crate) release: Arc<Semaphore>,
    fail: bool,
    uncertain_after_save: bool,
    skip_turn_checkpoints: bool,
    skip_execution_accounting: bool,
}

impl ControlPlanePersistRequest {
    pub(crate) fn with_run_outcome(
        mut self,
        run_id: &str,
        outcome: anima_core::outcomes::RunOutcome,
    ) -> Option<Self> {
        let record = self.snapshot.runs.iter_mut().find(|run| run.id == run_id)?;
        record.outcome = Some(outcome);
        record.mirrored = false;
        self.outcome_candidate = Some(run_id.to_string());
        Some(self)
    }
    pub(crate) fn store_config(&self) -> Option<ControlPlaneStoreConfig> {
        self.config.clone()
    }

    pub(crate) async fn save(self) -> std::io::Result<()> {
        self.save_ordered(false).await
    }

    pub(crate) fn with_execution_budgets(
        mut self,
        expected_generation: u64,
        registry: crate::execution_budgets::HostExecutionBudgets,
    ) -> Self {
        self.snapshot.execution_budgets = registry;
        self.execution_expected_generation = Some(expected_generation);
        self
    }

    pub(crate) async fn save_execution_candidate(self) -> std::io::Result<()> {
        self.save_ordered(true).await
    }

    /// Prepare an unpublished run-action patch. An ordered save that was
    /// superseded cannot acknowledge this patch: newer ordinary snapshots
    /// cannot contain an action that has not been published yet.
    pub(crate) fn with_run_actions(
        mut self,
        run_id: &str,
        receipts: Vec<crate::runs::ActionReceipt>,
        tools_started: Vec<String>,
    ) -> Option<Self> {
        let record = self.snapshot.runs.iter_mut().find(|run| run.id == run_id)?;
        record.action_receipts = receipts;
        for name in tools_started {
            record.note_tool_started(&name);
        }
        record.mirrored = false;
        self.action_candidate = Some(run_id.to_string());
        Some(self)
    }

    pub(crate) async fn save_action_candidate(self) -> std::io::Result<()> {
        self.save_ordered(true).await
    }

    pub(crate) fn with_run_turn(
        mut self,
        run_id: &str,
        turn: crate::runs::turn::RunTurn,
    ) -> Option<Self> {
        let record = self.snapshot.runs.iter_mut().find(|run| run.id == run_id)?;
        record.turn = Some(turn);
        record.mirrored = false;
        self.turn_candidate = Some(run_id.to_string());
        Some(self)
    }

    pub(crate) fn with_mcp_candidate(
        mut self,
        rows: Vec<crate::mcp::McpConnectionRecord>,
        remove_grants: Option<(String, Vec<String>)>,
    ) -> Option<Self> {
        self.snapshot.paired_devices.reconcile_mcp(&rows);
        self.snapshot.mcp_connections = rows;
        if let Some((agent_id, aliases)) = &remove_grants {
            let agent = self
                .snapshot
                .agents
                .iter_mut()
                .find(|agent| agent.state.id == *agent_id)?;
            if let Some(tools) = &mut agent.state.config.tools {
                tools.retain(|tool| !aliases.contains(&tool.name));
            }
        }
        self.mcp_candidate = true;
        self.mcp_removed_grants = remove_grants;
        Some(self)
    }

    pub(crate) async fn save_mcp_candidate(self) -> std::io::Result<()> {
        self.save_ordered(true).await
    }

    pub(crate) fn with_bundle_candidate(
        self,
        bundles: Vec<crate::community_bundles::BundleRecord>,
        generation: u64,
        rows: Vec<crate::mcp::McpConnectionRecord>,
        skills: crate::skills::SkillSnapshot,
        remove_grants: Option<(String, Vec<String>)>,
    ) -> Option<Self> {
        let mut request = self.with_mcp_candidate(rows, remove_grants)?;
        request.snapshot.community_bundles = bundles;
        request.snapshot.community_generation = generation;
        request.snapshot.skills = skills.skills;
        request.snapshot.skill_drafts = skills.drafts;
        request.bundle_candidate = true;
        Some(request)
    }

    pub(crate) fn with_mcp_grant_candidate(
        self,
        rows: Vec<crate::mcp::McpConnectionRecord>,
        agent_id: &str,
        tools: Option<Vec<ToolDescriptor>>,
    ) -> Option<Self> {
        let mut request = self.with_mcp_candidate(rows, None)?;
        request
            .snapshot
            .agents
            .iter_mut()
            .find(|agent| agent.state.id == agent_id)?
            .state
            .config
            .tools = tools;
        Some(request)
    }

    async fn save_ordered(mut self, require_current: bool) -> std::io::Result<()> {
        if let Some(owner) = &self.profile_owner {
            owner.verify_owned().await?;
        }
        let order = Arc::clone(&self.order);
        let mut acknowledged = order.acknowledged.lock().await;
        self.snapshot
            .execution_budgets
            .validate()
            .map_err(std::io::Error::other)?;
        if let Some(expected) = self.execution_expected_generation {
            let next = expected.checked_add(1);
            let generation = self.snapshot.execution_budgets.generation;
            if generation != expected && Some(generation) != next {
                return Err(std::io::Error::other(
                    "Execution budget candidate generation is invalid",
                ));
            }
            if let Some(saved) = &acknowledged.execution_budgets {
                if saved.generation > expected
                    || (generation == saved.generation && saved != &self.snapshot.execution_budgets)
                {
                    return Err(std::io::Error::other("Execution budget candidate was superseded or conflicts with acknowledged accounting"));
                }
                self.snapshot
                    .execution_budgets
                    .retains(saved)
                    .map_err(std::io::Error::other)?;
            }
        } else if let Some(saved) = &acknowledged.execution_budgets {
            if self.snapshot.execution_budgets.generation < saved.generation {
                self.snapshot.execution_budgets = saved.clone();
            } else if self.snapshot.execution_budgets.generation == saved.generation
                && &self.snapshot.execution_budgets != saved
            {
                return Err(std::io::Error::other(
                    "Execution budget snapshot conflicts with acknowledged accounting",
                ));
            } else {
                self.snapshot
                    .execution_budgets
                    .retains(saved)
                    .map_err(std::io::Error::other)?;
            }
        }
        if self.revision <= acknowledged.revision {
            if require_current {
                return Err(std::io::Error::other(SupersededControlPlaneSave));
            }
            return Ok(());
        }
        self.merge_acknowledged_projects(&acknowledged)?;
        // Ordinary writers may prepare newer snapshots while the candidate
        // saves and before its public patch acquires the state write lock.
        // Merge acknowledged actions under the same persistence ordering,
        // preserving all unrelated run fields and never inserting rows.
        for record in &mut self.snapshot.runs {
            if self.outcome_candidate.as_deref() != Some(record.id.as_str()) {
                if let Some(outcome) = acknowledged.run_outcomes.get(&record.id) {
                    if record
                        .outcome
                        .as_ref()
                        .is_some_and(|current| current.revision < outcome.revision)
                    {
                        record.outcome = Some(outcome.clone());
                        record.mirrored = false;
                    }
                }
            }
            if self.turn_candidate.as_deref() != Some(record.id.as_str()) {
                if let Some(turn) = acknowledged.run_turns.get(&record.id) {
                    record.merge_acknowledged_turn(turn);
                }
            }
            if self.action_candidate.as_deref() == Some(record.id.as_str()) {
                continue;
            }
            if let Some(actions) = acknowledged.run_actions.get(&record.id) {
                if record.action_receipts != actions.receipts {
                    record.action_receipts = actions.receipts.clone();
                    record.mirrored = false;
                }
                let prior_names = record.tools_started.clone();
                for name in &actions.tools_started {
                    record.note_tool_started(name);
                }
                if record.tools_started != prior_names {
                    record.mirrored = false;
                }
            }
        }
        // A newer ordinary snapshot may have been prepared before an
        // acknowledged MCP candidate reached the state publication lock.
        // Preserve the settled catalog and exact revoked aliases, while never
        // restoring records for an agent absent from the newer snapshot.
        let original_mcp_versions: HashMap<_, _> = self
            .snapshot
            .mcp_connections
            .iter()
            .map(|row| ((row.agent_id.clone(), row.id.clone()), row.version))
            .collect();
        if !self.mcp_candidate {
            if let Some(rows) = &acknowledged.mcp_connections {
                self.snapshot.mcp_connections = rows
                    .iter()
                    .filter(|row| {
                        self.snapshot.agents.iter().any(|agent| {
                            agent.state.id == row.agent_id
                                && !crate::agent_runs::is_helper_config(&agent.state.config)
                        })
                    })
                    .cloned()
                    .collect();
                self.snapshot
                    .paired_devices
                    .reconcile_mcp(&self.snapshot.mcp_connections);
                // A later candidate can supersede the last deletion patch.
                // Derive revocations from the complete settled catalog so an
                // older prepared configuration cannot resurrect any alias.
                let settled_rows = &self.snapshot.mcp_connections;
                for agent in &mut self.snapshot.agents {
                    if let Some(tools) = &mut agent.state.config.tools {
                        tools.retain(|tool| {
                            !tool.name.starts_with("mcp_")
                                || settled_rows.iter().any(|row| {
                                    row.agent_id == agent.state.id
                                        && row
                                            .reviewed_tools
                                            .iter()
                                            .any(|reviewed| reviewed.alias == tool.name)
                                })
                        });
                    }
                }
            }
            if let Some((agent_id, aliases)) = &acknowledged.mcp_removed_grants {
                if let Some(agent) = self
                    .snapshot
                    .agents
                    .iter_mut()
                    .find(|agent| agent.state.id == *agent_id)
                {
                    if let Some(tools) = &mut agent.state.config.tools {
                        tools.retain(|tool| !aliases.contains(&tool.name));
                    }
                }
            }
            for agent in &mut self.snapshot.agents {
                let Some(projection) = acknowledged.mcp_grants.get(&agent.state.id) else {
                    continue;
                };
                let stale: HashSet<_> = projection
                    .connection_versions
                    .iter()
                    .filter_map(|(id, version)| {
                        (original_mcp_versions
                            .get(&(agent.state.id.clone(), id.clone()))
                            .copied()
                            .unwrap_or(0)
                            < *version)
                            .then_some(id.as_str())
                    })
                    .collect();
                if stale.is_empty() {
                    continue;
                }
                let aliases: HashSet<_> = self
                    .snapshot
                    .mcp_connections
                    .iter()
                    .filter(|row| row.agent_id == agent.state.id && stale.contains(row.id.as_str()))
                    .flat_map(|row| row.reviewed_tools.iter().map(|tool| tool.alias.as_str()))
                    .collect();
                let desired: Vec<_> = projection
                    .tools
                    .iter()
                    .filter(|tool| aliases.contains(tool.name.as_str()))
                    .cloned()
                    .collect();
                if let Some(tools) = &mut agent.state.config.tools {
                    tools.retain(|tool| {
                        !aliases.contains(tool.name.as_str())
                            || desired.iter().any(|wanted| wanted.name == tool.name)
                    });
                    for tool in &desired {
                        if let Some(existing) =
                            tools.iter_mut().find(|existing| existing.name == tool.name)
                        {
                            *existing = tool.clone();
                        } else {
                            tools.push(tool.clone());
                        }
                    }
                } else if !desired.is_empty() {
                    agent.state.config.tools = Some(desired);
                }
            }
        }
        // Bundle candidates and ordinary managed skill approvals share this
        // publication generation. Merge only managed metadata, preserving
        // unrelated skills and newer owner changes in the prepared snapshot.
        if !self.bundle_candidate {
            if let Some(bundles) = &acknowledged.bundles {
                if self.snapshot.community_generation < bundles.generation {
                    let slugs: HashSet<_> = self
                        .snapshot
                        .community_bundles
                        .iter()
                        .chain(bundles.records.iter())
                        .flat_map(|bundle| bundle.skills().map(|part| part.slug.clone()))
                        .collect();
                    self.snapshot
                        .skills
                        .retain(|skill| !slugs.contains(&skill.slug));
                    self.snapshot.skills.extend(bundles.skills.clone());
                    self.snapshot
                        .skill_drafts
                        .retain(|draft| draft.bundle_source.is_none());
                    self.snapshot.skill_drafts.extend(bundles.drafts.clone());
                    self.snapshot.community_bundles = bundles.records.clone();
                    self.snapshot.community_generation = bundles.generation;
                }
            }
        }
        #[cfg(test)]
        let test_save_gate = {
            let mut pending = self
                .order
                .test_save_gate
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if pending.as_ref().is_some_and(|gate| {
                (self.turn_candidate.is_some() && gate.skip_turn_checkpoints)
                    || (self.execution_expected_generation.is_some()
                        && gate.skip_execution_accounting)
            }) {
                None
            } else {
                pending.take()
            }
        };
        #[cfg(test)]
        let uncertain_after_save = test_save_gate
            .as_ref()
            .is_some_and(|gate| gate.uncertain_after_save);
        #[cfg(test)]
        if let Some(gate) = test_save_gate {
            gate.entered.add_permits(1);
            gate.release
                .acquire()
                .await
                .map_err(|_| std::io::Error::other("test save gate closed"))?
                .forget();
            if gate.fail {
                return Err(std::io::Error::other("injected control-plane save failure"));
            }
        }
        if let Some(owner) = &self.profile_owner {
            owner.verify_owned().await?;
        }
        let save_result = save_control_plane_snapshot(self.config.as_ref(), &self.snapshot).await;
        #[cfg(test)]
        let save_result = if save_result.is_ok() && uncertain_after_save {
            Err(crate::control_plane_store::durability_uncertain_error())
        } else {
            save_result
        };
        if let Err(error) = save_result {
            if self.outcome_candidate.is_some()
                && crate::control_plane_store::is_durability_uncertain(&error)
            {
                acknowledged.revision = self.revision;
                acknowledged.run_outcomes = self
                    .snapshot
                    .runs
                    .iter()
                    .filter_map(|record| {
                        record
                            .outcome
                            .clone()
                            .map(|outcome| (record.id.clone(), outcome))
                    })
                    .collect();
            }
            if self.project_candidate.is_some()
                && crate::control_plane_store::is_durability_uncertain(&error)
            {
                acknowledged.revision = self.revision;
                acknowledged.projects =
                    Some(project_persistence::acknowledged_projects(&self.snapshot));
            }
            if self.execution_expected_generation.is_some()
                && crate::control_plane_store::is_durability_uncertain(&error)
            {
                acknowledged.revision = self.revision;
                acknowledged.execution_budgets = Some(self.snapshot.execution_budgets.clone());
            }
            if self.mcp_candidate && crate::control_plane_store::is_durability_uncertain(&error) {
                // Retain the complete candidate as observed settlement data;
                // the service publishes it fail-closed, never as a ready RPC.
                acknowledged.revision = self.revision;
                acknowledged.mcp_connections = Some(self.snapshot.mcp_connections.clone());
                acknowledged.mcp_removed_grants = self.mcp_removed_grants;
                acknowledged.mcp_grants = acknowledged_mcp_grants(&self.snapshot);
                acknowledged.bundles = Some(acknowledged_bundles(&self.snapshot));
            }
            return Err(error);
        }
        acknowledged.revision = self.revision;
        acknowledged.projects = Some(project_persistence::acknowledged_projects(&self.snapshot));
        acknowledged.execution_budgets = Some(self.snapshot.execution_budgets.clone());
        acknowledged.bundles = Some(acknowledged_bundles(&self.snapshot));
        if self.mcp_candidate || acknowledged.mcp_connections.is_some() {
            acknowledged.mcp_connections = Some(self.snapshot.mcp_connections.clone());
        }
        if self.mcp_candidate {
            acknowledged.mcp_removed_grants = self.mcp_removed_grants;
        }
        if self.mcp_candidate || !acknowledged.mcp_grants.is_empty() {
            acknowledged.mcp_grants = acknowledged_mcp_grants(&self.snapshot);
        }
        acknowledged.run_actions = self
            .snapshot
            .runs
            .iter()
            .filter(|record| !record.action_receipts.is_empty())
            .map(|record| {
                (
                    record.id.clone(),
                    AcknowledgedRunActions {
                        receipts: record.action_receipts.clone(),
                        tools_started: record.tools_started.clone(),
                    },
                )
            })
            .collect();
        acknowledged.run_turns = self
            .snapshot
            .runs
            .iter()
            .filter_map(|record| record.turn.clone().map(|turn| (record.id.clone(), turn)))
            .collect();
        acknowledged.run_outcomes = self
            .snapshot
            .runs
            .iter()
            .filter_map(|record| {
                record
                    .outcome
                    .clone()
                    .map(|outcome| (record.id.clone(), outcome))
            })
            .collect();
        Ok(())
    }
}

fn acknowledged_bundles(snapshot: &ControlPlaneSnapshot) -> AcknowledgedBundles {
    let slugs: HashSet<_> = snapshot
        .community_bundles
        .iter()
        .flat_map(|bundle| bundle.skills().map(|part| part.slug.as_str()))
        .collect();
    AcknowledgedBundles {
        generation: snapshot.community_generation,
        records: snapshot.community_bundles.clone(),
        skills: snapshot
            .skills
            .iter()
            .filter(|skill| slugs.contains(skill.slug.as_str()))
            .cloned()
            .collect(),
        drafts: snapshot
            .skill_drafts
            .iter()
            .filter(|draft| draft.bundle_source.is_some())
            .cloned()
            .collect(),
    }
}

fn acknowledged_mcp_grants(
    snapshot: &ControlPlaneSnapshot,
) -> HashMap<String, AcknowledgedMcpGrants> {
    snapshot
        .agents
        .iter()
        .filter(|agent| !crate::agent_runs::is_helper_config(&agent.state.config))
        .filter_map(|agent| {
            let rows: Vec<_> = snapshot
                .mcp_connections
                .iter()
                .filter(|row| row.agent_id == agent.state.id)
                .collect();
            if rows.is_empty() {
                return None;
            }
            let connection_versions = rows
                .iter()
                .map(|row| (row.id.clone(), row.version))
                .collect();
            let mut seen = HashSet::new();
            let tools = agent
                .state
                .config
                .tools
                .iter()
                .flatten()
                .filter(|tool| {
                    seen.insert(tool.name.clone())
                        && rows.iter().any(|row| {
                            row.reviewed_tools.iter().any(|reviewed| {
                                reviewed.alias == tool.name && reviewed.tool_descriptor() == **tool
                            })
                        })
                })
                .cloned()
                .collect();
            Some((
                agent.state.id.clone(),
                AcknowledgedMcpGrants {
                    connection_versions,
                    tools,
                },
            ))
        })
        .collect()
}

impl DaemonState {
    #[allow(dead_code)]
    pub(crate) fn new() -> Self {
        Self::with_model_adapter_and_events_and_limits(
            Arc::new(DeterministicModelAdapter),
            EventFanout::new(DEFAULT_EVENT_BUFFER),
            DEFAULT_MAX_BACKGROUND_PROCESSES,
        )
    }

    #[allow(dead_code)]
    pub(crate) fn with_events(event_fanout: EventFanout) -> Self {
        Self::with_events_and_limits(event_fanout, DEFAULT_MAX_BACKGROUND_PROCESSES)
    }

    pub(crate) fn with_events_and_limits(
        event_fanout: EventFanout,
        max_background_processes: usize,
    ) -> Self {
        Self::with_model_adapter_and_events_and_limits(
            Arc::new(DeterministicModelAdapter),
            event_fanout,
            max_background_processes,
        )
    }

    #[allow(dead_code)]
    pub(crate) fn with_model_adapter(model_adapter: Arc<dyn ModelAdapter>) -> Self {
        Self::with_model_adapter_and_events_and_limits(
            model_adapter,
            EventFanout::new(DEFAULT_EVENT_BUFFER),
            DEFAULT_MAX_BACKGROUND_PROCESSES,
        )
    }

    pub(crate) fn with_model_adapter_and_events_and_limits(
        model_adapter: Arc<dyn ModelAdapter>,
        event_fanout: EventFanout,
        max_background_processes: usize,
    ) -> Self {
        let memory = Arc::new(AsyncRwLock::new(memory_manager_from_env()));
        let memory_embeddings = Arc::new(AsyncRwLock::new(MemoryEmbeddingRuntime::local_default()));
        Self {
            memory,
            published_files: crate::published_files::PublishedFiles::default(),
            publication_store: None,
            engine_bridge: None,
            projects: crate::projects::ProjectRegistry::default(),
            project_knowledge: crate::projects::knowledge::KnowledgeService::disabled(),
            project_access: crate::projects::ProjectAccessRegistry::default(),
            memory_embeddings,
            chatgpt_auth: crate::chatgpt_auth::ChatGptAuth::in_memory(),
            provider_keys: crate::provider_keys::KeyPool::open(None, &Default::default())
                .expect("an in-memory key pool opens without I/O"),
            provider_checks: crate::provider_check::ProviderChecks::from_env(),
            memory_store: None,
            mcp_registry: crate::mcp::McpRegistry::default(),
            community_bundles: Vec::new(),
            community_generation: 0,
            community_reviews: HashMap::new(),
            browser_service: None,
            tool_rpc_service: crate::tool_rpc::ToolRpcService::disabled(),
            checkpoint_root: None,
            helper_worktree_repos: Vec::new(),
            browser_setup: None,
            browser_setup_problem: None,
            browser_permission_epochs: HashMap::new(),
            mcp_publication: crate::mcp::McpRegistry::default().published(),
            mcp_manager: None,
            memory_publications: None,
            memory_publications_unavailable: None,
            control_plane_store: None,
            profile_owner: None,
            control_plane_revision: 0,
            control_plane_persist_order: Arc::new(ControlPlanePersistOrder {
                acknowledged: AsyncMutex::new(ControlPlaneAcknowledged::default()),
                #[cfg(test)]
                test_save_gate: StdMutex::new(None),
            }),
            agents: HashMap::new(),
            agent_lifecycle: Box::default(),
            personality_growth: BTreeMap::new(),
            agent_usage: BTreeMap::new(),
            swarms: HashMap::new(),
            swarm_configs: HashMap::new(),
            swarm_events: HashMap::new(),
            swarm_snapshots: HashMap::new(),
            swarm_run_locks: HashMap::new(),
            connectors: HashMap::new(),
            credential_cleanup: HashMap::new(),
            inbound: HashMap::new(),
            outbound: HashMap::new(),
            discord_connectors: HashMap::new(),
            discord_credential_intents: HashMap::new(),
            discord_inbound: HashMap::new(),
            discord_outbound: HashMap::new(),
            schedules: HashMap::new(),
            jobs: HashMap::new(),
            workflows: HashMap::new(),
            workflow_templates: HashMap::new(),
            goals: HashMap::new(),
            runs: crate::runs::RunLedger::default(),
            execution_budgets: crate::execution_budgets::HostExecutionBudgets::default(),
            execution_budget_candidate_snapshot: None,
            execution_budget_failures: HashMap::new(),
            swarm_execution_contexts: Arc::new(StdMutex::new(HashMap::new())),
            learning: crate::learning::LearningRegistry::default(),
            memory_maintenance: crate::memory_maintenance::MaintenanceRegistry::default(),
            doctor: crate::doctor::DoctorRegistry::default(),
            standing_intents: crate::standing_intents::StandingIntentRegistry::default(),
            paired_devices: crate::paired_devices::PairedDevicesSnapshot::default(),
            standing_intent_slots: Arc::new(tokio::sync::Semaphore::new(1)),
            doctor_slots: Arc::new(tokio::sync::Semaphore::new(1)),
            execution: Arc::new(crate::execution_backends::ExecutionService::default()),
            clarifications: crate::clarifications::ClarificationRegistry::default(),
            automation_events: crate::schedules::event::EventRegistry::default(),
            learning_slots: Arc::new(tokio::sync::Semaphore::new(1)),
            sessions: crate::sessions::SessionRegistry::default(),
            approvals: crate::approvals::ApprovalRegistry::default(),
            autonomy: crate::approvals::autonomy::AutonomyRegistry::default(),
            skill_ledger: Vec::new(),
            skill_evaluations: crate::skills::evaluation::EvaluationRegistry::default(),
            skill_evaluation_slots: Arc::new(tokio::sync::Semaphore::new(1)),
            task_regressions: crate::task_regressions::RegressionRegistry::default(),
            task_regression_slots: Arc::new(tokio::sync::Semaphore::new(1)),
            task_regression_cancels: std::collections::HashMap::new(),
            skills: crate::skills::SkillRegistry::default(),
            schedule_fires: crate::schedules::FireLog::default(),
            pricing_overrides: Vec::new(),
            monthly_spend_limit_micros: None,
            owner_time_zone: crate::clock::OwnerTimeZone::default(),
            #[cfg(test)]
            test_evaluators: Vec::new(),
            side_model: None,
            owner_look: None,
            second_opinion: None,
            history: crate::history::HistoryService::ephemeral(),
            session_limiter: crate::sessions::SessionCreateLimiter::default(),
            side_posts: Vec::new(),
            legacy_process_grants: Vec::new(),
            tool_grants_applied: std::collections::BTreeSet::new(),
            pending_history_deletions: Vec::new(),
            calendar_connectors: HashMap::new(),
            calendar_writes: HashMap::new(),
            calendar_manager: None,
            chat_apps: None,
            mail_manager: None,
            connected_search: Default::default(),
            connected_search_service: None,
            account_workflows: Default::default(),
            drive_records: HashMap::new(),
            microsoft_file_records: HashMap::new(),
            drive_manager: None,
            microsoft_files_manager: None,
            mail_records: HashMap::new(),
            mail_drafts: HashMap::new(),
            workspace: None,
            workspace_authority: Default::default(),
            handoff_grants: HashMap::new(),
            #[cfg(test)]
            workspace_download_read_slots: None,
            model_adapter,
            tool_registry: ToolRegistry::new(),
            process_manager: new_shared_process_manager_with_limit(max_background_processes),
            event_fanout,
            live: crate::live::LiveHub::new(crate::live::DEFAULT_SESSION_EVENT_BUFFER),
            generated_titles: false,
            db: None,
        }
    }

    #[allow(dead_code)]
    pub(crate) fn event_fanout(&self) -> EventFanout {
        self.event_fanout.clone()
    }

    pub(crate) fn memory_handle(&self) -> SharedMemoryStore {
        Arc::clone(&self.memory)
    }

    pub(crate) fn memory_embeddings_handle(&self) -> SharedMemoryEmbeddings {
        Arc::clone(&self.memory_embeddings)
    }

    pub(crate) fn memory_store_config(&self) -> Option<MemoryStoreConfig> {
        self.memory_store.clone()
    }

    pub(crate) fn replace_memory(&mut self, memory: MemoryManager) {
        self.memory = Arc::new(AsyncRwLock::new(memory));
    }

    pub(crate) fn set_memory_store(&mut self, memory_store: Option<MemoryStoreConfig>) {
        self.memory_store = memory_store;
    }

    /// Installs a history service; it first replays the saved deletions the
    /// store may not have applied (the restart rule).
    pub(crate) fn set_history(&mut self, history: crate::history::SharedHistory) {
        history.replay_deletions(&self.pending_history_deletions);
        let pending = self.history.pending_usage();
        if !pending.is_empty() {
            history
                .restore_usage(pending)
                .expect("validated pending usage fits the replacement history service");
        }
        self.history = history;
    }

    /// Records a history deletion for the next control-plane save: call it in
    /// the same save as the session or agent removal, clear it again if that
    /// save fails, and queue it on `history` once the save succeeded.
    pub(crate) fn record_history_deletion(&mut self, deletion: crate::history::HistoryDeletion) {
        self.pending_history_deletions.push(deletion);
    }

    /// Drops one saved entry for `deletion`, once the store applied it or when
    /// the deletion's own save failed. False when none was saved.
    pub(crate) fn clear_history_deletion(
        &mut self,
        deletion: &crate::history::HistoryDeletion,
    ) -> bool {
        let Some(index) = self
            .pending_history_deletions
            .iter()
            .position(|pending| pending == deletion)
        else {
            return false;
        };
        self.pending_history_deletions.remove(index);
        true
    }

    pub(crate) fn profile_owner(&self) -> Option<crate::profile_owner::ProfileOwner> {
        self.profile_owner.clone()
    }

    pub(crate) fn ensure_profile_owned(&self) -> std::io::Result<()> {
        self.profile_owner
            .as_ref()
            .map_or(Ok(()), crate::profile_owner::ProfileOwner::ensure_owned)
    }

    pub(crate) fn set_control_plane_store(
        &mut self,
        control_plane_store: Option<ControlPlaneStoreConfig>,
    ) {
        self.control_plane_store = control_plane_store;
    }

    pub(crate) fn has_calendar_manager(&self) -> bool {
        self.calendar_manager
            .as_ref()
            .and_then(|m| m.upgrade())
            .is_some()
    }

    pub(crate) fn set_calendar_manager(&mut self, calendar_manager: Option<CalendarManager>) {
        self.calendar_manager = calendar_manager.map(|manager| manager.weak());
    }

    pub(crate) fn control_plane_persist_request(&mut self) -> ControlPlanePersistRequest {
        crate::connected_search::reconcile_all(self);
        self.control_plane_revision = self
            .control_plane_revision
            .checked_add(1)
            .expect("control-plane persistence revision overflowed");
        ControlPlanePersistRequest {
            profile_owner: self.profile_owner.clone(),
            config: self.control_plane_store.clone(),
            snapshot: self.control_plane_snapshot(),
            revision: self.control_plane_revision,
            order: Arc::clone(&self.control_plane_persist_order),
            action_candidate: None,
            turn_candidate: None,
            outcome_candidate: None,
            mcp_candidate: false,
            mcp_removed_grants: None,
            bundle_candidate: false,
            project_candidate: None,
            execution_expected_generation: None,
        }
    }

    #[cfg(test)]
    pub(crate) fn install_test_control_plane_save_gate(
        &mut self,
        fail: bool,
    ) -> TestControlPlaneSaveGate {
        let gate = TestControlPlaneSaveGate {
            entered: Arc::new(Semaphore::new(0)),
            release: Arc::new(Semaphore::new(0)),
            fail,
            uncertain_after_save: false,
            skip_turn_checkpoints: false,
            skip_execution_accounting: false,
        };
        *self
            .control_plane_persist_order
            .test_save_gate
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(gate.clone());
        gate
    }

    /// Target an existing action/approval/commit save while allowing the new
    /// awaited progress and execution accounting to retain their normal custody.
    #[cfg(test)]
    pub(crate) fn install_test_control_plane_non_turn_save_gate(
        &mut self,
        fail: bool,
    ) -> TestControlPlaneSaveGate {
        let mut gate = self.install_test_control_plane_save_gate(fail);
        gate.skip_turn_checkpoints = true;
        gate.skip_execution_accounting = true;
        *self
            .control_plane_persist_order
            .test_save_gate
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(gate.clone());
        gate
    }

    #[cfg(test)]
    pub(crate) fn install_test_control_plane_uncertain_save_gate(
        &mut self,
    ) -> TestControlPlaneSaveGate {
        let mut gate = self.install_test_control_plane_save_gate(false);
        gate.uncertain_after_save = true;
        *self
            .control_plane_persist_order
            .test_save_gate
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(gate.clone());
        gate
    }

    /// Lets a test make the next persist request overflow the revision counter,
    /// which panics at a precise point in a caller's critical section.
    #[cfg(test)]
    pub(crate) fn set_control_plane_revision_for_test(&mut self, revision: u64) {
        self.control_plane_revision = revision;
    }

    pub(crate) fn control_plane_snapshot(&self) -> ControlPlaneSnapshot {
        let agents = self.list_agents();
        let mut swarms = self
            .swarm_configs
            .iter()
            .filter_map(|(swarm_id, config)| {
                // Only transactionally published snapshots belong on disk.
                // Live coordinator state may be ahead of its durable commit.
                self.swarm_snapshots
                    .get(swarm_id)
                    .cloned()
                    .map(|state| StoredSwarmSnapshot {
                        config: config.clone(),
                        state,
                    })
            })
            .collect::<Vec<_>>();
        swarms.sort_by(|left, right| left.state.id.cmp(&right.state.id));
        let mut connectors = self.connectors.values().cloned().collect::<Vec<_>>();
        connectors.sort_by(|left, right| left.id.cmp(&right.id));
        let mut credential_cleanup = self
            .credential_cleanup
            .values()
            .cloned()
            .collect::<Vec<_>>();
        credential_cleanup.sort_by(|left, right| left.connector_id.cmp(&right.connector_id));
        let mut inbound = self.inbound.values().cloned().collect::<Vec<_>>();
        inbound.sort_by(|left, right| {
            left.connector_id
                .cmp(&right.connector_id)
                .then_with(|| left.update_id.cmp(&right.update_id))
        });
        let mut outbound = self.outbound.values().cloned().collect::<Vec<_>>();
        outbound.sort_by(|left, right| left.id.cmp(&right.id));
        let mut schedules = self.schedules.values().cloned().collect::<Vec<_>>();
        schedules.sort_by(|left, right| left.id.cmp(&right.id));
        let mut calendar_connectors = self
            .calendar_connectors
            .values()
            .cloned()
            .collect::<Vec<_>>();
        calendar_connectors.sort_by(|left, right| left.id.cmp(&right.id));
        let mut calendar_writes = self.calendar_writes.values().cloned().collect::<Vec<_>>();
        calendar_writes.sort_by(|left, right| left.id.cmp(&right.id));

        let mut snapshot = ControlPlaneSnapshot::with_connector_state_and_cleanup(
            agents,
            swarms,
            connectors,
            credential_cleanup,
            inbound,
            outbound,
            schedules,
        );
        snapshot.calendar_connectors = calendar_connectors;
        snapshot.calendar_writes = calendar_writes;
        snapshot.mail_records = self.mail_records.values().cloned().collect();
        snapshot.mail_drafts = self.mail_drafts.values().cloned().collect();
        snapshot.workspace = self.workspace.clone();
        snapshot.agent_lifecycle = self.agent_lifecycle.clone();
        snapshot.personality_growth = self.personality_growth.clone();
        snapshot.community_bundles = self.community_bundles.clone();
        snapshot.community_generation = self.community_generation;
        snapshot.drive_records = self.drive_records.values().cloned().collect();
        snapshot.drive_records.sort_by(|a, b| a.id.cmp(&b.id));
        snapshot.microsoft_file_records = self.microsoft_file_records.values().cloned().collect();
        snapshot.projects = self.projects.snapshot();
        snapshot.published_files = self.published_files.clone();
        snapshot.project_creation_receipts = self.projects.creation_receipts_snapshot();
        snapshot
            .microsoft_file_records
            .sort_by(|a, b| a.id.cmp(&b.id));
        snapshot.discord_connectors = self.discord_connectors.values().cloned().collect();
        snapshot.discord_connectors.sort_by(|a, b| a.id.cmp(&b.id));
        snapshot.discord_credential_intents =
            self.discord_credential_intents.values().cloned().collect();
        snapshot.mcp_connections = self
            .mcp_registry
            .snapshot()
            .into_iter()
            .filter(|row| {
                self.agents
                    .get(&row.agent_id)
                    .is_some_and(|agent| !crate::agent_runs::is_helper_config(agent.config()))
            })
            .collect();
        snapshot
            .discord_credential_intents
            .sort_by(|a, b| (&a.connector_id, a.generation).cmp(&(&b.connector_id, b.generation)));
        snapshot.discord_inbound = self.discord_inbound.values().cloned().collect();
        snapshot.discord_inbound.sort_by(|a, b| {
            (&a.connector_id, &a.message_id).cmp(&(&b.connector_id, &b.message_id))
        });
        snapshot.discord_outbound = self.discord_outbound.values().cloned().collect();
        snapshot.discord_outbound.sort_by(|a, b| a.id.cmp(&b.id));
        snapshot.jobs = self.jobs.values().cloned().collect();
        snapshot.jobs.sort_by(|left, right| left.id.cmp(&right.id));
        snapshot.goals = self.goals.values().cloned().collect();
        snapshot.goals.sort_by(|left, right| left.id.cmp(&right.id));
        snapshot.workflows = self.workflows.values().cloned().collect();
        snapshot
            .workflows
            .sort_by(|left, right| left.id.cmp(&right.id));
        snapshot.workflow_templates = self.workflow_templates.values().cloned().collect();
        snapshot.connected_search = self.connected_search.clone();
        snapshot.account_workflows = self.account_workflows.clone();
        snapshot
            .workflow_templates
            .sort_by(|a, b| (&a.agent_id, &a.slug).cmp(&(&b.agent_id, &b.slug)));
        snapshot.runs = self
            .runs
            .snapshot_records(&self.live_agent_ids())
            .into_iter()
            .map(|record| self.with_live_tools(record))
            .collect();
        snapshot.execution_budgets = self
            .execution_budget_candidate_snapshot
            .as_ref()
            .unwrap_or(&self.execution_budgets)
            .clone();
        snapshot.sessions = self.sessions.snapshot_records(&self.live_agent_ids());
        snapshot.tool_grants_applied = self.tool_grants_applied.iter().cloned().collect();
        snapshot.pending_history_deletions = self.pending_history_deletions.clone();
        // A decided approval of a deleted session is never saved again:
        // its history went with the session (Task 4).
        let approvals = self.approvals.snapshot(&self.live_agent_ids(), |approval| {
            self.sessions
                .contains(&approval.agent_id, &approval.session_id)
        });
        snapshot.approvals = approvals.approvals;
        snapshot.approval_policies = approvals.policies;
        snapshot.approval_rules = approvals.rules;
        snapshot.legacy_process_grants = self
            .legacy_process_grants
            .iter()
            .filter(|grant| self.agents.contains_key(&grant.agent_id))
            .cloned()
            .collect();
        snapshot.agent_autonomy = self.autonomy.snapshot(&self.live_agent_ids());
        snapshot.skill_ledger = self.skill_ledger.clone();
        snapshot.skill_evaluations = self.skill_evaluations.clone();
        snapshot.task_regressions = self.task_regressions.clone();
        snapshot.pending_usage = self.history.pending_usage();
        snapshot.agent_usage = self
            .agent_usage
            .iter()
            .filter(|(id, _)| self.agents.contains_key(*id))
            .map(|(id, coverage)| (id.clone(), *coverage))
            .collect();
        snapshot.helper_worktree_repos = self.helper_worktree_repos.clone();
        let skills = self.skills.snapshot();
        snapshot.skills = skills.skills;
        snapshot.skill_drafts = skills.drafts;
        snapshot.schedule_fires = self.schedule_fires.snapshot();
        snapshot.clarifications = self.clarifications.snapshot();
        snapshot.automation_events = self.automation_events.snapshot();
        snapshot.pricing_overrides = self.pricing_overrides.clone();
        snapshot.monthly_spend_limit_micros = self.monthly_spend_limit_micros;
        snapshot.owner_time_zone = self
            .owner_time_zone
            .get()
            .map(|zone| zone.name().to_string());
        snapshot.side_model = self.side_model.clone();
        snapshot.owner_look = self.owner_look.clone();
        snapshot.second_opinion = self.second_opinion.clone();
        let learning = self.learning.snapshot();
        snapshot.learning_reviews = learning.reviews;
        snapshot.learning_policies = learning.policies;
        snapshot.memory_maintenance = self.memory_maintenance.clone();
        snapshot.doctor = self.doctor.clone();
        snapshot.standing_intents = self.standing_intents.clone();
        snapshot.paired_devices = self.paired_devices.clone();
        snapshot
            .paired_devices
            .records
            .retain(|r| self.agents.contains_key(&r.agent_id));
        snapshot.conversation_counts = learning.conversation_counts;
        snapshot.conversation_turns = learning.conversation_turns;
        snapshot
    }

    /// Replaces the pricing overrides and returns the previous list (for a
    /// rollback after a failed save).
    pub(crate) fn set_pricing_overrides(
        &mut self,
        overrides: Vec<crate::usage::PricingOverride>,
    ) -> Vec<crate::usage::PricingOverride> {
        std::mem::replace(&mut self.pricing_overrides, overrides)
    }

    /// Sets the side-task model and returns the previous one (for a rollback
    /// after a failed save).
    pub(crate) fn set_side_model(
        &mut self,
        choice: Option<anima_core::ModelChoice>,
    ) -> Option<anima_core::ModelChoice> {
        std::mem::replace(&mut self.side_model, choice)
    }

    /// Sets the owner's look and returns the previous one (for a rollback
    /// after a failed save).
    pub(crate) fn set_owner_look(
        &mut self,
        look: Option<crate::owner_look::OwnerLook>,
    ) -> Option<crate::owner_look::OwnerLook> {
        std::mem::replace(&mut self.owner_look, look.map(Box::new)).map(|look| *look)
    }

    /// The owner's second-opinion choices, or the defaults until first saved.
    pub(crate) fn second_opinion(&self) -> crate::second_opinion::SecondOpinionSettings {
        self.second_opinion.as_deref().cloned().unwrap_or_default()
    }

    /// Sets the second-opinion choices and returns the previous ones (for a
    /// rollback after a failed save).
    pub(crate) fn set_second_opinion(
        &mut self,
        settings: Option<crate::second_opinion::SecondOpinionSettings>,
    ) -> Option<crate::second_opinion::SecondOpinionSettings> {
        std::mem::replace(&mut self.second_opinion, settings.map(Box::new))
            .map(|settings| *settings)
    }

    pub(crate) fn restore_control_plane_snapshot(
        &mut self,
        mut snapshot: ControlPlaneSnapshot,
    ) -> Result<(usize, usize), String> {
        crate::connected_search::migrate_legacy_event_fences(
            &mut snapshot.connected_search,
            anima_core::primitives::now_millis(),
        );
        retired_tools::migrate(&mut snapshot);
        crate::schedules::failure::repair_lost_targets(&mut snapshot);
        crate::schedules::delivery::recover_deliveries(&mut snapshot);
        self.validate_control_plane_snapshot(&snapshot)?;
        let persist_order = Arc::clone(&self.control_plane_persist_order);
        let mut acknowledged = persist_order
            .acknowledged
            .try_lock()
            .map_err(|_| "Control plane cannot be restored during a pending save")?;
        self.workspace_authority.revoke_all();
        self.handoff_grants.clear();
        self.execution_budgets = snapshot.execution_budgets.clone();
        self.execution_budget_candidate_snapshot = None;
        self.execution_budget_failures.clear();
        acknowledged.execution_budgets = Some(self.execution_budgets.clone());
        let origin_pins = crate::sessions::goals::tracking::retention_pins(&snapshot);
        crate::connectors::discord::validate_snapshot(&snapshot)?;
        crate::connectors::drive::validate_snapshot(&snapshot)?;
        let mcp_owners: HashSet<_> = self
            .agents
            .keys()
            .cloned()
            .chain(snapshot.agents.iter().map(|agent| agent.state.id.clone()))
            .collect();
        let restored_mcp =
            crate::mcp::McpRegistry::restored(snapshot.mcp_connections.clone(), &mcp_owners)?;
        let catalog = crate::mcp::McpPublishedCatalog::from_registry(&restored_mcp);
        let mut publication = self
            .mcp_publication
            .write()
            .map_err(|_| "MCP publication is unavailable")?;
        self.mcp_registry = restored_mcp;
        *publication = catalog;
        drop(publication);
        // Spec §13.3 step 2: legacy per-tick check-in rooms become their
        // automation's session. Only a snapshot older than the sessions
        // version can still hold a pre-M2 room-* check-in; relabeling a room a
        // live run created would strand its already-mirrored history under
        // the old id, so an M2 or later snapshot is left alone.
        let (relabelled_messages, relabelled_runs) =
            if snapshot.version < crate::control_plane_store::SESSIONS_STORE_VERSION {
                crate::sessions::migration::relabel_legacy_checkin_rooms(
                    &mut snapshot.agents,
                    &mut snapshot.runs,
                )
            } else {
                (0, 0)
            };
        // Ledger session ids follow the room mapping; always idempotent.
        let mapped_runs = crate::sessions::migration::map_ledger_session_ids(&mut snapshot.runs);
        crate::connectors::gcalendar::restore_followup_origins(&mut snapshot.runs);
        self.workspace = snapshot.workspace.clone();
        self.agent_lifecycle = snapshot.agent_lifecycle;
        self.personality_growth = snapshot.personality_growth;
        self.community_bundles = snapshot.community_bundles.clone();
        self.community_generation = snapshot.community_generation;
        self.community_reviews.clear();
        let mut restored_agents = 0;
        let mut restored_swarms = 0;

        for agent_snapshot in snapshot.agents {
            self.restore_agent_snapshot(agent_snapshot)?;
            restored_agents += 1;
        }
        self.agent_usage = snapshot
            .agent_usage
            .into_iter()
            .filter(|(id, _)| self.agents.contains_key(id))
            .collect();

        for stored_swarm in snapshot.swarms {
            let (coordinator, event_stream) =
                self.build_recovered_swarm(stored_swarm.config, stored_swarm.state)?;
            self.register_recovered_swarm(coordinator, event_stream);
            restored_swarms += 1;
        }

        self.connectors = snapshot
            .connectors
            .into_iter()
            .map(|connector| (connector.id.clone(), connector))
            .collect();
        self.credential_cleanup = snapshot
            .credential_cleanup
            .into_iter()
            .map(|intent| (intent.connector_id.clone(), intent))
            .collect();
        self.inbound = snapshot
            .inbound
            .into_iter()
            .map(|record| ((record.connector_id.clone(), record.update_id), record))
            .collect();
        self.outbound = snapshot
            .outbound
            .into_iter()
            .map(|record| (record.id.clone(), record))
            .collect();
        self.drive_records = snapshot
            .drive_records
            .into_iter()
            .map(|mut r| {
                if r.status == crate::connectors::drive::DriveStatus::Pairing {
                    r.status = crate::connectors::drive::DriveStatus::ReauthRequired;
                }
                (r.id.clone(), r)
            })
            .collect();
        self.microsoft_file_records = snapshot
            .microsoft_file_records
            .into_iter()
            .map(|record| (record.id.clone(), record))
            .collect();
        self.discord_connectors = snapshot
            .discord_connectors
            .into_iter()
            .map(|r| (r.id.clone(), r))
            .collect();
        self.discord_credential_intents = snapshot
            .discord_credential_intents
            .into_iter()
            .map(|r| ((r.connector_id.clone(), r.generation), r))
            .collect();
        self.discord_inbound = snapshot
            .discord_inbound
            .into_iter()
            .map(|mut r| {
                // An interrupted tool-bearing turn requires review; never execute it again.
                if r.processing_state
                    == crate::connectors::discord::DiscordProcessingState::Processing
                {
                    r.processing_state =
                        crate::connectors::discord::DiscordProcessingState::Stopped;
                }
                ((r.connector_id.clone(), r.message_id.clone()), r)
            })
            .collect();
        self.discord_outbound = snapshot
            .discord_outbound
            .into_iter()
            .map(|mut r| {
                crate::connectors::discord::recover_outbound(&mut r);
                (r.id.clone(), r)
            })
            .collect();
        self.schedules = snapshot
            .schedules
            .into_iter()
            .map(|schedule| (schedule.id.clone(), schedule))
            .collect();
        self.goals = snapshot
            .goals
            .into_iter()
            .map(|goal| (goal.id.clone(), goal))
            .collect();
        self.jobs = snapshot
            .jobs
            .into_iter()
            .map(|mut job| {
                job.preserve_legacy_attempt();
                (job.id.clone(), job)
            })
            .collect();
        self.workflows = snapshot
            .workflows
            .into_iter()
            .map(|run| (run.id.clone(), run))
            .collect();
        self.connected_search = snapshot.connected_search.clone();
        self.account_workflows = snapshot.account_workflows.clone();
        self.workflow_templates = snapshot
            .workflow_templates
            .into_iter()
            .map(|template| {
                (
                    crate::jobs::workflow_templates::template_key(
                        &template.agent_id,
                        &template.slug,
                    ),
                    template,
                )
            })
            .collect();
        self.mail_records = snapshot
            .mail_records
            .into_iter()
            .map(|r| (r.connector.id.clone(), r))
            .collect();
        self.mail_drafts = snapshot
            .mail_drafts
            .into_iter()
            .map(|mut d| {
                if d.state == crate::connectors::mail::DraftState::Sending {
                    d.state = crate::connectors::mail::DraftState::Unknown;
                    d.error = Some(
                        "Send outcome is unknown; verify Sent mail before creating another draft"
                            .into(),
                    );
                    d.resolved_at_ms = Some(crate::connectors::gcalendar::now_ms());
                }
                (d.id.clone(), d)
            })
            .collect();
        for r in self.mail_records.values_mut() {
            if r.connector.status == "pairing" {
                r.connector.status = "reauthRequired".into();
            }
        }
        self.calendar_connectors = snapshot
            .calendar_connectors
            .into_iter()
            .map(|connector| (connector.id.clone(), connector))
            .collect();
        self.calendar_writes = snapshot
            .calendar_writes
            .into_iter()
            .map(|write| (write.id.clone(), write.restored()))
            .collect();

        self.sessions =
            crate::sessions::SessionRegistry::restored(snapshot.sessions, &self.live_agent_ids());
        let projects = crate::projects::restore_projects(
            snapshot.projects,
            snapshot.project_creation_receipts,
            self,
        )
        .map_err(|error| error.to_string())?;
        // Retire all leases from the replaced state, even when its durable
        // epochs happen to match. Restored access has a fresh publication root.
        self.project_access
            .publish_records(&crate::projects::ProjectRegistry::default())
            .map_err(|error| error.to_string())?;
        self.projects = projects.registry;
        self.project_access = projects.access;
        self.published_files = snapshot.published_files;
        let derived_sessions = self.derive_legacy_sessions();
        let derived_session_count = derived_sessions.len();
        for record in derived_sessions {
            self.sessions.insert(record);
        }
        self.tool_grants_applied = snapshot.tool_grants_applied.into_iter().collect();
        self.pending_history_deletions = snapshot.pending_history_deletions;
        self.history.restore_usage(snapshot.pending_usage)?;
        crate::runs::recovery::capture_pending_approvals(&mut snapshot.runs, &snapshot.approvals);
        self.runs = crate::runs::RunLedger::restored_with_pins(
            snapshot.runs,
            &self.live_agent_ids(),
            anima_core::primitives::now_millis(),
            &origin_pins,
        );
        self.clarifications = crate::clarifications::ClarificationRegistry::restored(
            snapshot.clarifications,
            &self.live_agent_ids(),
        );
        let sessions = &self.sessions;
        let runs = &self.runs;
        self.clarifications.retain(|r| {
            sessions.contains(&r.agent_id, &r.session_id)
                && runs
                    .get(&r.run_id)
                    .is_some_and(|run| run.agent_id == r.agent_id && run.session_id == r.session_id)
        });
        self.automation_events = crate::schedules::event::EventRegistry::restore(
            snapshot.automation_events,
            &self.schedules,
        )?;
        self.learning = crate::learning::LearningRegistry::restored(
            crate::learning::LearningSnapshot {
                reviews: snapshot.learning_reviews,
                policies: snapshot.learning_policies,
                conversation_counts: snapshot.conversation_counts,
                conversation_turns: snapshot.conversation_turns,
            },
            &self.live_agent_ids(),
            anima_core::primitives::now_millis(),
        );
        self.memory_maintenance = snapshot.memory_maintenance;
        self.doctor = snapshot.doctor;
        self.standing_intents = snapshot.standing_intents;
        self.paired_devices = snapshot.paired_devices;
        // Spec §4.8: the runs that waited are interrupted above; the
        // approvals they waited on expire next to them.
        self.approvals = crate::approvals::ApprovalRegistry::restored(
            crate::approvals::ApprovalSnapshot {
                approvals: snapshot.approvals,
                policies: snapshot.approval_policies,
                rules: snapshot.approval_rules,
            },
            &self.live_agent_ids(),
            anima_core::primitives::now_millis(),
        );
        self.legacy_process_grants = snapshot.legacy_process_grants;
        self.autonomy =
            crate::approvals::autonomy::AutonomyRegistry::restored(snapshot.agent_autonomy.clone());
        self.skill_ledger = crate::skills::ledger::restored(snapshot.skill_ledger.clone());
        self.skill_evaluations = snapshot.skill_evaluations.clone();
        self.skill_evaluations
            .interrupt_active(anima_core::primitives::now_millis());
        self.task_regressions = snapshot.task_regressions.clone();
        self.task_regressions
            .interrupt_active(anima_core::primitives::now_millis());
        for cancel in self.task_regression_cancels.values() {
            cancel.cancel();
        }
        self.task_regression_cancels.clear();
        self.helper_worktree_repos = snapshot.helper_worktree_repos.clone();
        // A deleted session's approvals never reach the history store.
        let sessions = &self.sessions;
        self.approvals
            .retain_decided(|approval| sessions.contains(&approval.agent_id, &approval.session_id));
        // Spec §8.1: statuses as saved until the first scan.
        let mut records = snapshot.skills;
        for record in &mut records {
            // Older records can still prove their origin from an intact creation entry.
            record.agent_created |= self.skill_ledger.iter().any(|entry| {
                entry.skill_slug == record.slug
                    && entry.action == crate::skills::ledger::SkillLedgerAction::Created
                    && entry.content_hash == record.approved_hash
                    && entry.reverted_at.is_none()
                    && entry.superseded_at.is_none()
            });
        }
        self.skills = crate::skills::SkillRegistry::restored(
            crate::skills::SkillSnapshot {
                skills: records,
                drafts: snapshot.skill_drafts,
            },
            anima_core::primitives::now_millis(),
        );
        // Earlier versions left the lesson behind a decided draft waiting.
        self.learning.settle_decided_drafts(&self.skills);
        crate::community_bundles::restore_records(self);
        crate::skills::experience::reconcile_restored(&mut self.skills, &self.runs);
        self.schedule_fires = crate::schedules::FireLog::restored(snapshot.schedule_fires);
        // A saved list that no longer validates is dropped whole: pricing is
        // advisory, so a restore never fails on it.
        self.pricing_overrides =
            match crate::usage::pricing::validate_overrides(snapshot.pricing_overrides) {
                Ok(overrides) => overrides,
                Err(problem) => {
                    warn!(problem, "dropped the saved pricing overrides");
                    Vec::new()
                }
            };
        // Likewise an unknown saved zone: the host's zone stands in.
        let owner_zone = snapshot.owner_time_zone.as_deref().and_then(|name| {
            crate::schedules::timing::parse_time_zone(name)
                .inspect_err(|problem| warn!(problem, "dropped the saved owner time zone"))
                .ok()
        });
        self.owner_time_zone.set(owner_zone);
        self.monthly_spend_limit_micros = snapshot.monthly_spend_limit_micros;
        self.side_model = snapshot.side_model.clone();
        self.owner_look = snapshot.owner_look.clone();
        self.second_opinion = snapshot.second_opinion.clone();
        self.resume_removed_agent_records();

        if relabelled_messages > 0 || relabelled_runs > 0 || mapped_runs > 0 {
            info!(
                relabelled_messages,
                relabelled_runs,
                mapped_runs,
                "upgraded legacy check-in rooms and ledger session ids"
            );
        }
        if derived_session_count > 0 {
            info!(
                derived_session_count,
                "derived sessions for legacy rooms without one"
            );
        }

        acknowledged.projects = Some(project_persistence::acknowledged_projects(
            &self.control_plane_snapshot(),
        ));
        Ok((restored_agents, restored_swarms))
    }

    fn validate_control_plane_snapshot(
        &self,
        snapshot: &ControlPlaneSnapshot,
    ) -> Result<(), String> {
        crate::private_storage::workspace_boundary::ensure_state_separate(
            self,
            snapshot
                .workspace
                .as_ref()
                .map(|workspace| workspace.root_path.as_path()),
        )?;
        snapshot.execution_budgets.validate()?;
        snapshot.published_files.validate()?;
        let mut persisted_agents = self
            .list_agents()
            .into_iter()
            .map(|agent| (agent.state.id.clone(), agent))
            .collect::<HashMap<_, _>>();
        for agent in &snapshot.agents {
            if let Some(limits) = agent
                .state
                .config
                .settings
                .as_ref()
                .and_then(|settings| settings.execution_limits.as_ref())
            {
                limits.validate()?;
            }
            persisted_agents.insert(agent.state.id.clone(), agent.clone());
        }
        let mcp_owners: HashSet<_> = persisted_agents
            .iter()
            .filter(|(_, agent)| !crate::agent_runs::is_helper_config(&agent.state.config))
            .map(|(id, _)| id.clone())
            .collect();
        if snapshot
            .mcp_connections
            .iter()
            .any(|row| !mcp_owners.contains(&row.agent_id))
        {
            return Err("MCP connection owner is missing or is a helper".into());
        }
        let mcp_catalog =
            crate::mcp::McpRegistry::restored(snapshot.mcp_connections.clone(), &mcp_owners)?;
        drop(
            self.mcp_publication
                .read()
                .map_err(|_| "MCP publication is unavailable")?,
        );
        let mut agent_ids = self.agents.keys().cloned().collect::<HashSet<_>>();
        let mut snapshot_agent_ids = HashSet::new();
        for agent in &snapshot.agents {
            let agent_id = &agent.state.id;
            if agent_id.is_empty() || !snapshot_agent_ids.insert(agent_id.clone()) {
                return Err(format!(
                    "duplicate or empty agent id in snapshot: {agent_id}"
                ));
            }
            self.resolve_tools_with_mcp_catalog(
                Some(agent_id),
                agent.state.config.tools.clone(),
                true,
                &mcp_catalog,
            )?;
            agent_ids.insert(agent_id.clone());
        }

        crate::jobs::validate_goals(&snapshot.goals, &snapshot.jobs)?;
        crate::connectors::microsoft_files::model::validate_records(
            &snapshot.microsoft_file_records,
            snapshot.agents.iter().map(|agent| agent.state.id.as_str()),
        )?;
        crate::connected_search::validate_snapshot(&snapshot.connected_search)?;
        crate::account_workflows::validate_snapshot(
            &snapshot.account_workflows,
            &snapshot.workflows,
        )?;
        crate::jobs::workflows::validate_snapshot(&snapshot.workflows, &snapshot.jobs)?;
        crate::jobs::workflow_templates::validate_snapshot(
            &snapshot.workflow_templates,
            &snapshot.workflows,
        )?;
        crate::clarifications::ClarificationRegistry::validate(&snapshot.clarifications)?;
        crate::schedules::event::EventRegistry::restore(
            snapshot.automation_events.clone(),
            &snapshot
                .schedules
                .iter()
                .cloned()
                .map(|s| (s.id.clone(), s))
                .collect(),
        )?;
        crate::learning::LearningRegistry::validate(&crate::learning::LearningSnapshot {
            reviews: snapshot.learning_reviews.clone(),
            policies: snapshot.learning_policies.clone(),
            ..crate::learning::LearningSnapshot::default()
        })?;
        snapshot.memory_maintenance.validate()?;
        snapshot.doctor.validate()?;
        snapshot.standing_intents.validate()?;
        snapshot
            .paired_devices
            .validate(&snapshot.mcp_connections, &mcp_owners)?;
        if snapshot.jobs.len() > 200 {
            return Err("job snapshot exceeds the record limit".into());
        }
        if snapshot
            .jobs
            .iter()
            .filter(|job| {
                matches!(
                    job.status,
                    crate::jobs::AgentJobStatus::Queued
                        | crate::jobs::AgentJobStatus::Running
                        | crate::jobs::AgentJobStatus::PendingDelegations
                )
            })
            .count()
            > 8
        {
            return Err("job snapshot exceeds the active job limit".into());
        }
        let mut job_ids = HashSet::new();
        let mut job_keys = HashSet::new();
        for job in &snapshot.jobs {
            job.validate()?;
            if !job_ids.insert(&job.id) || !job_keys.insert((&job.agent_id, &job.request_key)) {
                return Err("duplicate job identity or request key in snapshot".into());
            }
        }
        crate::runs::RunLedger::validate(&snapshot.runs)?;
        for run in &snapshot.runs {
            crate::projects::validate_run_project_fields(run).map_err(|error| error.to_string())?;
        }
        let projects = crate::projects::ProjectRegistry::from_snapshot(
            snapshot.projects.clone(),
            snapshot.project_creation_receipts.clone(),
        )
        .map_err(|error| error.to_string())?;
        for project in projects.records() {
            for member in &project.members {
                if !persisted_agents
                    .get(&member.agent_id)
                    .is_some_and(|agent| !crate::agent_runs::is_helper_config(&agent.state.config))
                {
                    return Err("Saved project member is not an existing independent agent".into());
                }
            }
        }
        crate::runs::validate_origin_snapshot(snapshot)?;
        crate::sessions::SessionRegistry::validate(&snapshot.sessions)?;
        for session in &snapshot.sessions {
            crate::projects::validate_session_project_fields(session)
                .map_err(|error| error.to_string())?;
        }
        crate::runs::validate_helper_snapshot_links(
            &snapshot.runs,
            &persisted_agents,
            &snapshot.sessions,
        )?;
        if snapshot
            .sessions
            .iter()
            .any(|record| record.main_chat && !mcp_owners.contains(&record.agent_id))
        {
            return Err("main chat owner is missing or is a helper".into());
        }
        crate::approvals::ApprovalRegistry::validate(
            &snapshot.approvals,
            &snapshot.approval_policies,
            &snapshot.approval_rules,
        )?;
        crate::skills::SkillRegistry::validate(&snapshot.skills, &snapshot.skill_drafts)?;
        snapshot.skill_evaluations.validate()?;
        snapshot.task_regressions.validate()?;
        crate::history::HistoryService::validate_pending_usage(&snapshot.pending_usage)?;
        crate::community_bundles::validate_snapshot(snapshot)?;
        for draft in &snapshot.skill_drafts {
            if let Some(source) = &draft.learning_source {
                let matches = snapshot.learning_reviews.iter().any(|review| {
                    review.id == source.review_id
                        && review.agent_id == source.agent_id
                        && review.source_run_id == source.source_run_id
                        && review.session_id == source.session_id
                        && review.evidence_digest == source.evidence_digest
                        && review.proposals.iter().any(|proposal| {
                            proposal.id == source.proposal_id
                                && proposal.skill_draft_id.as_deref() == Some(draft.id.as_str())
                                && proposal.decision_version >= source.decision_version
                        })
                });
                if !matches {
                    return Err(
                        "learning skill draft lineage does not match its saved lesson".into(),
                    );
                }
            }
        }
        crate::schedules::FireLog::validate(&snapshot.schedule_fires)?;
        let mut swarm_ids = HashSet::new();
        for swarm in &snapshot.swarms {
            let swarm_id = &swarm.state.id;
            if swarm_id.is_empty() || !swarm_ids.insert(swarm_id.clone()) {
                return Err(format!(
                    "duplicate or empty swarm id in snapshot: {swarm_id}"
                ));
            }
            self.validate_swarm_tools(&swarm.config)?;
        }

        let mut connectors = HashMap::new();
        let mut connector_ids = HashSet::new();
        for connector in &snapshot.connectors {
            if connector.id.is_empty() || !connector_ids.insert(connector.id.clone()) {
                return Err(format!(
                    "duplicate or empty connector id in snapshot: {}",
                    connector.id
                ));
            }
            let tombstoned = connector.deleted_at_ms.is_some() && !connector.enabled;
            if connector.deleted_at_ms.is_some_and(|deleted_at_ms| {
                deleted_at_ms < connector.created_at_ms || deleted_at_ms < connector.updated_at_ms
            }) {
                return Err(format!(
                    "connector '{}' has invalid deletion timing",
                    connector.id
                ));
            }
            if connector.deleted_at_ms.is_some() && connector.enabled {
                return Err(format!(
                    "connector '{}' cannot be enabled after deletion",
                    connector.id
                ));
            }
            if tombstoned && connector.pending_pairing.is_some() {
                return Err(format!(
                    "connector '{}' cannot retain pending pairing after deletion",
                    connector.id
                ));
            }
            if !agent_ids.contains(&connector.agent_id) && !tombstoned {
                return Err(format!(
                    "connector '{}' references missing agent '{}'",
                    connector.id, connector.agent_id
                ));
            }
            connectors.insert(connector.id.clone(), connector.clone());
        }

        let mut cleanup_ids = HashSet::new();
        for intent in &snapshot.credential_cleanup {
            if intent.connector_id.trim().is_empty()
                || intent.created_at_ms == 0
                || !cleanup_ids.insert(intent.connector_id.clone())
                || connector_ids.contains(&intent.connector_id)
            {
                return Err(format!(
                    "invalid or conflicting credential cleanup intent: {}",
                    intent.connector_id
                ));
            }
        }

        let mut inbound_keys = HashSet::new();
        let mut inbound_idempotency_keys = HashSet::new();
        for record in &snapshot.inbound {
            let key = (record.connector_id.clone(), record.update_id);
            if record.connector_id.is_empty() || !inbound_keys.insert(key) {
                return Err(format!(
                    "duplicate or empty inbound connector/update key: {}:{}",
                    record.connector_id, record.update_id
                ));
            }
            let connector = connectors.get(&record.connector_id).ok_or_else(|| {
                format!(
                    "inbound update references missing connector '{}'",
                    record.connector_id
                )
            })?;
            if connector.deleted_at_ms.is_some() && !record.processing_state.is_terminal() {
                return Err(format!(
                    "inbound update {}:{} cannot remain unprocessed after connector deletion",
                    record.connector_id, record.update_id
                ));
            }
            let archived = !connector.is_active() && record.processing_state.is_terminal();
            if !agent_ids.contains(&record.agent_id) && !archived {
                return Err(format!(
                    "inbound update references missing agent '{}'",
                    record.agent_id
                ));
            }
            if connector.agent_id != record.agent_id || connector.room_id != record.room_id {
                return Err(format!(
                    "inbound update {}:{} conflicts with connector room or agent ownership",
                    record.connector_id, record.update_id
                ));
            }
            let idempotency_key = record.run_idempotency_key.trim();
            if idempotency_key.is_empty()
                || !inbound_idempotency_keys.insert(idempotency_key.to_string())
            {
                return Err(format!(
                    "inbound update {}:{} has a duplicate or empty run idempotency key",
                    record.connector_id, record.update_id
                ));
            }
        }

        let mut outbound_ids = HashSet::new();
        let mut outbound_delivery_identities = HashSet::new();
        for record in &snapshot.outbound {
            if record.id.is_empty() || !outbound_ids.insert(record.id.clone()) {
                return Err(format!(
                    "duplicate or empty outbound id in snapshot: {}",
                    record.id
                ));
            }
            let connector = connectors.get(&record.connector_id).ok_or_else(|| {
                format!(
                    "outbound delivery references missing connector '{}'",
                    record.connector_id
                )
            })?;
            if connector.deleted_at_ms.is_some() && !record.delivery_state.is_settled() {
                return Err(format!(
                    "outbound delivery '{}' cannot remain undelivered after connector deletion",
                    record.id
                ));
            }
            let archived = !connector.is_active() && record.delivery_state.is_settled();
            if !agent_ids.contains(&record.agent_id) && !archived {
                return Err(format!(
                    "outbound delivery references missing agent '{}'",
                    record.agent_id
                ));
            }
            // Scheduled Telegram copies can reference the owner's main-chat card
            // or a watch-room reply. Match the generated delivery identity to
            // that exact source before accepting a room outside this connector.
            let scheduled = record
                .id
                .strip_prefix(&format!("telegram:{}:schedule:", connector.id));
            let scheduled_source = scheduled.is_some_and(|key| {
                if let Some(schedule) = crate::sessions::schedule_id_of_room(&record.room_id) {
                    key == format!("{schedule}:{}", record.assistant_message_id)
                } else {
                    record.assistant_message_id.strip_prefix("automation:") == Some(key)
                        && snapshot.sessions.iter().any(|s| {
                            s.agent_id == record.agent_id
                                && s.room_id() == record.room_id
                                && s.has_main_chat_identity()
                        })
                }
            });
            if connector.agent_id != record.agent_id
                || (connector.room_id != record.room_id && !scheduled_source)
            {
                return Err(format!(
                    "outbound delivery '{}' conflicts with connector room or agent ownership",
                    record.id
                ));
            }
            if record.assistant_message_id.trim().is_empty()
                || !outbound_delivery_identities.insert((
                    record.connector_id.clone(),
                    record.assistant_message_id.clone(),
                ))
            {
                return Err(format!(
                    "outbound delivery '{}' has a duplicate or empty connector/assistant-message identity",
                    record.id
                ));
            }
            if record.message_pruned && !record.delivery_state.is_settled() {
                return Err(format!(
                    "outbound delivery '{}' is marked messagePruned but was not delivered",
                    record.id
                ));
            }
            if let Some(agent) = persisted_agents.get(&record.agent_id) {
                let assistant_message_exists = agent.messages.iter().any(|message| {
                    message.id == record.assistant_message_id
                        && message.agent_id == record.agent_id
                        && message.room_id == record.room_id
                        && message.role == MessageRole::Assistant
                });
                if !assistant_message_exists && !record.message_pruned {
                    return Err(format!(
                        "outbound delivery '{}' references a missing, non-assistant, or wrong-room assistant message '{}'",
                        record.id, record.assistant_message_id
                    ));
                }
            } else if !archived {
                return Err(format!(
                    "outbound delivery '{}' has no persisted snapshot for agent '{}'",
                    record.id, record.agent_id
                ));
            }
        }

        let mut schedule_ids = HashSet::new();
        let mut import_idempotency_keys = HashSet::new();
        for schedule in &snapshot.schedules {
            if schedule.id.is_empty() || !schedule_ids.insert(schedule.id.clone()) {
                return Err(format!(
                    "duplicate or empty schedule id in snapshot: {}",
                    schedule.id
                ));
            }
            let archived_connector = match &schedule.target {
                ScheduleTarget::Connector { connector_id, .. } => connectors
                    .get(connector_id)
                    .map(|connector| !connector.is_active())
                    .or_else(|| {
                        snapshot
                            .discord_connectors
                            .iter()
                            .find(|connector| &connector.id == connector_id)
                            .map(|connector| !connector.is_active())
                    })
                    .unwrap_or(false),
                ScheduleTarget::Workspace => false,
            };
            if !agent_ids.contains(&schedule.agent_id) && (schedule.enabled || !archived_connector)
            {
                return Err(format!(
                    "schedule '{}' references missing agent '{}'",
                    schedule.id, schedule.agent_id
                ));
            }
            if schedule.prompt.trim().is_empty() {
                return Err(format!("schedule '{}' has a blank prompt", schedule.id));
            }
            if schedule.next_due_at_ms == 0
                || schedule.created_at_ms == 0
                || schedule.updated_at_ms == 0
                || schedule.updated_at_ms < schedule.created_at_ms
            {
                return Err(format!(
                    "schedule '{}' has invalid next-due or created/updated timing",
                    schedule.id
                ));
            }
            if let Some(import_idempotency_key) = &schedule.import_idempotency_key {
                let import_idempotency_key = import_idempotency_key.trim();
                if import_idempotency_key.is_empty()
                    || !import_idempotency_keys.insert((
                        schedule.agent_id.clone(),
                        import_idempotency_key.to_string(),
                    ))
                {
                    return Err(format!(
                        "schedule '{}' has a duplicate or empty import idempotency key",
                        schedule.id
                    ));
                }
            }
            // Spec §9.1: every variant by name, no catch-all arm.
            crate::schedules::timing::validate_stored_trigger(&schedule.trigger).map_err(
                |problem| {
                    format!(
                        "schedule '{}' has an invalid trigger: {problem}",
                        schedule.id
                    )
                },
            )?;
            crate::schedules::validate_stored_automation(schedule)
                .map_err(|problem| format!("schedule '{}' {problem}", schedule.id))?;
            if let Some(last_fired) = &schedule.last_fired {
                if last_fired.fired_at_ms == 0
                    || last_fired.fired_at_ms > schedule.updated_at_ms
                    || last_fired.run_idempotency_key.trim().is_empty()
                {
                    return Err(format!(
                        "schedule '{}' has invalid last-fired state",
                        schedule.id
                    ));
                }
            }
            if let Some(last_safe_outcome) = &schedule.last_safe_outcome {
                if last_safe_outcome.occurred_at_ms == 0
                    || last_safe_outcome.occurred_at_ms > schedule.updated_at_ms
                {
                    return Err(format!(
                        "schedule '{}' has invalid last safe outcome timing",
                        schedule.id
                    ));
                }
            }
            if let ScheduleTarget::Connector { connector_id, .. } = &schedule.target {
                let target = crate::schedules::failure::stored_target(snapshot, connector_id);
                if target.is_none() && !schedule.enabled && !connector_id.trim().is_empty() {
                    continue;
                }
                let (target_agent, target_available) = target.ok_or_else(|| {
                    format!(
                        "schedule '{}' references missing connector '{connector_id}'",
                        schedule.id
                    )
                })?;
                if target_agent != schedule.agent_id {
                    return Err(format!(
                        "schedule '{}' conflicts with connector agent ownership",
                        schedule.id
                    ));
                }
                if schedule.enabled && !target_available {
                    return Err(format!(
                        "schedule '{}' is enabled for archived connector '{connector_id}'",
                        schedule.id
                    ));
                }
            }
        }

        let mut calendar_connector_ids = HashSet::new();
        for connector in &snapshot.calendar_connectors {
            if connector.id.is_empty() || !calendar_connector_ids.insert(connector.id.clone()) {
                return Err(format!(
                    "duplicate or empty calendar connector id in snapshot: {}",
                    connector.id
                ));
            }
            if connector.deleted_at_ms.is_some_and(|deleted_at_ms| {
                deleted_at_ms < connector.created_at_ms || deleted_at_ms < connector.updated_at_ms
            }) {
                return Err(format!(
                    "calendar connector '{}' has invalid deletion timing",
                    connector.id
                ));
            }
            if connector.deleted_at_ms.is_some() && connector.enabled {
                return Err(format!(
                    "calendar connector '{}' cannot be enabled after deletion",
                    connector.id
                ));
            }
            if connector.deleted_at_ms.is_some() && connector.pending_auth.is_some() {
                return Err(format!(
                    "calendar connector '{}' cannot retain pending auth after deletion",
                    connector.id
                ));
            }
            if connector.calendar_ids.is_empty() {
                return Err(format!(
                    "calendar connector '{}' must watch at least one calendar",
                    connector.id
                ));
            }
            if !agent_ids.contains(&connector.agent_id) && connector.deleted_at_ms.is_none() {
                return Err(format!(
                    "calendar connector '{}' references missing agent '{}'",
                    connector.id, connector.agent_id
                ));
            }
        }

        let mut calendar_write_ids = HashSet::new();
        for write in &snapshot.calendar_writes {
            if write.id.is_empty() || !calendar_write_ids.insert(write.id.clone()) {
                return Err(format!(
                    "duplicate or empty calendar write id in snapshot: {}",
                    write.id
                ));
            }
            let connector = snapshot
                .calendar_connectors
                .iter()
                .find(|connector| connector.id == write.connector_id)
                .ok_or_else(|| {
                    format!(
                        "calendar write '{}' references missing connector '{}'",
                        write.id, write.connector_id
                    )
                })?;
            if connector.agent_id != write.agent_id {
                return Err(format!(
                    "calendar write '{}' belongs to another agent",
                    write.id
                ));
            }
            if write.state.is_terminal() && write.resolved_at_ms.is_none() {
                return Err(format!(
                    "calendar write '{}' is terminal without a resolution time",
                    write.id
                ));
            }
        }

        Ok(())
    }

    pub(crate) fn replace_memory_embeddings(&mut self, embeddings: MemoryEmbeddingRuntime) {
        self.memory_embeddings = Arc::new(AsyncRwLock::new(embeddings));
    }

    pub(crate) fn agent_count(&self) -> usize {
        self.agents.len()
    }

    /// Runs of this agent that are running or awaiting approval (spec §4.4 item 5).
    pub(crate) fn in_flight_runs(&self, agent_id: &str) -> usize {
        self.runs.in_flight_count(agent_id)
    }

    /// Terminal runs the snapshot holds that the history store does not yet,
    /// oldest finished first; runs of deleted agents are left out.
    pub(crate) fn unmirrored_terminal_runs(&self, limit: usize) -> Vec<crate::runs::RunRecord> {
        self.runs.unmirrored_terminal(&self.live_agent_ids(), limit)
    }

    fn live_agent_ids(&self) -> HashSet<String> {
        self.agents.keys().cloned().collect()
    }

    pub(crate) fn swarm_count(&self) -> usize {
        self.swarms.len()
    }

    pub(crate) fn swarm_snapshot_count(&self) -> usize {
        self.swarm_snapshots.len()
    }

    pub(crate) fn database_configured(&self) -> bool {
        self.db.is_some()
    }

    pub(crate) fn tool_result_store(&self) -> Option<crate::tool_results::ToolResultStore> {
        let config = self.control_plane_store.as_ref()?;
        let root = if let Some(root) = std::env::var_os("ANIMAOS_RS_TOOL_RESULTS_DIR") {
            let root = std::path::PathBuf::from(root);
            if !root.is_absolute() {
                return None;
            }
            root
        } else {
            let file = config.file_path()?;
            let mut name = file.file_name()?.to_os_string();
            name.push(".tool-results");
            file.with_file_name(name)
        };
        Some(
            crate::tool_results::ToolResultStore::new(root)
                .with_profile_owner(self.profile_owner()),
        )
    }

    pub(crate) fn control_plane_durability(&self) -> String {
        self.control_plane_store
            .as_ref()
            .map(|config| config.storage_label().to_string())
            .unwrap_or_else(|| "ephemeral".to_string())
    }

    pub(crate) fn background_process_count(&self) -> Result<usize, String> {
        background_process_count(&self.process_manager)
    }

    pub(crate) fn set_database(&mut self, db: Arc<dyn DatabaseAdapter>) {
        for runtime in self.agents.values_mut() {
            runtime.set_database(Arc::clone(&db));
        }
        self.db = Some(db);
    }

    pub(crate) fn build_swarm(
        &self,
        config: SwarmConfig,
    ) -> Result<(SwarmCoordinator, EventFanout), String> {
        self.validate_swarm_tools(&config)?;

        let event_stream = EventFanout::new(self.event_fanout.capacity());
        let swarm_message_events = event_stream.clone();
        let global_message_events = self.event_fanout();
        let memory = Arc::clone(&self.memory);
        let memory_embeddings = Arc::clone(&self.memory_embeddings);
        let memory_store = self.memory_store.clone();
        let agent_names = Arc::new(swarm_agent_names(&config));
        let message_events: Arc<CoordinatorMessageEventFn> = Arc::new(move |swarm_id, message| {
            let global_message_events = global_message_events.clone();
            let swarm_message_events = swarm_message_events.clone();
            let memory = Arc::clone(&memory);
            let memory_embeddings = Arc::clone(&memory_embeddings);
            let memory_store = memory_store.clone();
            let agent_names = Arc::clone(&agent_names);
            Box::pin(async move {
                runtime_events::publish_swarm_message_event(
                    &global_message_events,
                    &swarm_message_events,
                    &swarm_id,
                    &message,
                );
                persist_swarm_message_relationship(
                    memory,
                    memory_embeddings,
                    memory_store,
                    agent_names,
                    swarm_id,
                    message,
                )
                .await;
            })
        });
        let strategy = resolve_strategy(config.strategy);
        let factory = self.swarm_agent_factory(event_stream.clone());

        Ok((
            SwarmCoordinator::with_hooks_and_message_events(
                config,
                strategy,
                factory,
                Some(message_events),
            ),
            event_stream,
        ))
    }

    pub(crate) fn build_recovered_swarm(
        &self,
        config: SwarmConfig,
        mut snapshot: SwarmState,
    ) -> Result<(SwarmCoordinator, EventFanout), String> {
        self.validate_swarm_tools(&config)?;
        snapshot.agent_ids.clear();
        if snapshot.status == anima_swarm::SwarmStatus::Running {
            snapshot.status = anima_swarm::SwarmStatus::Failed;
            snapshot
                .completed_at
                .get_or_insert_with(anima_core::primitives::now_millis);
        }

        let event_stream = EventFanout::new(self.event_fanout.capacity());
        let swarm_message_events = event_stream.clone();
        let global_message_events = self.event_fanout();
        let memory = Arc::clone(&self.memory);
        let memory_embeddings = Arc::clone(&self.memory_embeddings);
        let memory_store = self.memory_store.clone();
        let agent_names = Arc::new(swarm_agent_names(&config));
        let message_events: Arc<CoordinatorMessageEventFn> = Arc::new(move |swarm_id, message| {
            let global_message_events = global_message_events.clone();
            let swarm_message_events = swarm_message_events.clone();
            let memory = Arc::clone(&memory);
            let memory_embeddings = Arc::clone(&memory_embeddings);
            let memory_store = memory_store.clone();
            let agent_names = Arc::clone(&agent_names);
            Box::pin(async move {
                runtime_events::publish_swarm_message_event(
                    &global_message_events,
                    &swarm_message_events,
                    &swarm_id,
                    &message,
                );
                persist_swarm_message_relationship(
                    memory,
                    memory_embeddings,
                    memory_store,
                    agent_names,
                    swarm_id,
                    message,
                )
                .await;
            })
        });
        let strategy = resolve_strategy(config.strategy);
        let factory = self.swarm_agent_factory(event_stream.clone());

        Ok((
            SwarmCoordinator::with_recovered_state_and_hooks(
                config,
                snapshot,
                strategy,
                factory,
                Some(message_events),
            ),
            event_stream,
        ))
    }

    pub(crate) fn register_swarm(
        &mut self,
        coordinator: SwarmCoordinator,
        event_stream: EventFanout,
    ) -> SwarmState {
        let snapshot = coordinator.get_state();
        let swarm_id = snapshot.id.clone();
        self.swarm_configs
            .insert(swarm_id.clone(), coordinator.config());
        self.swarms.insert(swarm_id.clone(), coordinator);
        self.swarm_events.insert(swarm_id.clone(), event_stream);
        self.swarm_run_locks
            .insert(swarm_id.clone(), Arc::new(AsyncMutex::new(())));
        self.swarm_snapshots.insert(swarm_id, snapshot.clone());
        snapshot
    }

    pub(crate) fn register_recovered_swarm(
        &mut self,
        coordinator: SwarmCoordinator,
        event_stream: EventFanout,
    ) -> SwarmState {
        self.register_swarm(coordinator, event_stream)
    }

    pub(crate) fn get_swarm(&self, swarm_id: &str) -> Option<SwarmState> {
        self.swarms
            .get(swarm_id)
            .map(SwarmCoordinator::get_state)
            .or_else(|| self.swarm_snapshots.get(swarm_id).cloned())
    }

    pub(crate) fn list_swarms(&self) -> Vec<SwarmState> {
        let mut snapshots = self.swarm_snapshots.clone();
        for (swarm_id, coordinator) in &self.swarms {
            snapshots.insert(swarm_id.clone(), coordinator.get_state());
        }

        let mut snapshots: Vec<_> = snapshots.into_values().collect();
        snapshots.sort_by(|left, right| left.id.cmp(&right.id));
        snapshots
    }

    pub(crate) fn get_swarm_coordinator(&self, swarm_id: &str) -> Option<SwarmCoordinator> {
        self.swarms.get(swarm_id).cloned()
    }

    pub(crate) fn subscribe_to_swarm_events(&self, swarm_id: &str) -> Option<EventSubscriber> {
        self.swarm_events.get(swarm_id).map(EventFanout::subscribe)
    }

    pub(crate) fn swarm_event_fanout(&self, swarm_id: &str) -> Option<EventFanout> {
        self.swarm_events.get(swarm_id).cloned()
    }

    pub(crate) fn store_swarm_snapshot(&mut self, snapshot: SwarmState) {
        self.swarm_snapshots.insert(snapshot.id.clone(), snapshot);
    }

    pub(crate) fn create_agent(
        &mut self,
        mut config: AgentConfig,
    ) -> Result<AgentRuntimeSnapshot, String> {
        config.tools = self.resolve_agent_tools(None, config.tools)?;
        let mut runtime = AgentRuntime::new(config, self.profile_model_adapter());
        runtime.set_providers(default_providers_in_zone(
            Arc::clone(&self.memory),
            Arc::clone(&self.memory_embeddings),
            self.owner_time_zone.clone(),
        ));
        if let Some(db) = &self.db {
            runtime.set_database(Arc::clone(db));
        }
        runtime.init();
        let agent_id = runtime.id().to_string();
        let snapshot = runtime.snapshot();
        self.agents.insert(agent_id, runtime);
        Ok(snapshot)
    }

    pub(crate) fn restore_agent_config(&mut self, agent_id: &str, config: AgentConfig) {
        if let Some(runtime) = self.agents.get_mut(agent_id) {
            let before = mcp_permissions(runtime.config());
            let after = mcp_permissions(&config);
            let lost_execution = self.execution.allows_host_execution_for(runtime.config())
                && !self.execution.allows_host_execution_for(&config);
            if lost_execution
                || (runtime.config().allows_tool("bash") && !config.allows_tool("bash"))
            {
                self.approvals.revoke_run_approvals(agent_id);
            }
            if lost_execution {
                crate::tools::process::revoke_all(&self.process_manager, agent_id);
            } else {
                crate::tools::process::revoke_removed_grants(
                    &self.process_manager,
                    agent_id,
                    runtime.config(),
                    config.tools.as_deref().unwrap_or_default(),
                );
            }
            if crate::tools::handoff::tools_changed(
                runtime.config(),
                config.tools.as_deref().unwrap_or_default(),
            ) {
                self.handoff_grants
                    .insert(agent_id.to_owned(), uuid::Uuid::new_v4());
            }
            runtime.replace_config(config);
            if before != after {
                if let Some(manager) = &self.mcp_manager {
                    manager.note_agent_permissions_changed(agent_id);
                }
            }
        }
    }

    /// Apply a fully validated partial config update to an existing agent and
    /// refresh its snapshot. Runs in flight keep the config they started with;
    /// the patch applies to later runs.
    pub(crate) fn update_agent(
        &mut self,
        agent_id: &str,
        mut patch: AgentConfigUpdate,
    ) -> Result<AgentRuntimeSnapshot, UpdateAgentError> {
        if !self.agents.contains_key(agent_id) {
            return Err(UpdateAgentError::NotFound);
        }
        patch.tools = self
            .resolve_agent_tools(Some(agent_id), patch.tools)
            .map_err(UpdateAgentError::InvalidTools)?;
        let runtime = self
            .agents
            .get_mut(agent_id)
            .expect("agent existence was checked before validation");
        let before = mcp_permissions(runtime.config());
        if let Some(tools) = &patch.tools {
            self.approvals.revoke_run_approvals(agent_id);
            crate::tools::process::revoke_removed_grants(
                &self.process_manager,
                agent_id,
                runtime.config(),
                tools,
            );
            if crate::tools::handoff::tools_changed(runtime.config(), tools) {
                self.handoff_grants
                    .insert(agent_id.to_owned(), uuid::Uuid::new_v4());
            }
        }
        runtime.update_config(patch);
        let snapshot = runtime.snapshot();
        if before != mcp_permissions(&snapshot.state.config) {
            if let Some(manager) = &self.mcp_manager {
                manager.note_agent_permissions_changed(agent_id);
            }
        }
        Ok(self.with_derived_status(snapshot))
    }

    fn wire_runtime(&self, runtime: &mut AgentRuntime) {
        runtime.set_providers(default_providers_in_zone(
            Arc::clone(&self.memory),
            Arc::clone(&self.memory_embeddings),
            self.owner_time_zone.clone(),
        ));
        #[cfg(test)]
        if !self.test_evaluators.is_empty() {
            runtime.set_evaluators(self.test_evaluators.clone());
        }
        if let Some(db) = &self.db {
            runtime.set_database(Arc::clone(db));
        }
    }

    /// The run copy owns this session/workspace binding and its fallback
    /// position; secondary calls keep the base adapter.
    fn session_model_adapter(
        &self,
        agent_id: &str,
        room_id: &str,
        lease: Option<crate::projects::ProjectAccessLease>,
        tools: &mut crate::tools::ToolExecutionContext,
    ) -> Arc<dyn ModelAdapter> {
        let attachments = crate::attachments::model::AttachmentModelAdapter::new(
            self.profile_model_adapter(),
            self.history.store(),
            self.workspace
                .as_ref()
                .map(|workspace| workspace.root_path.clone()),
            agent_id.to_string(),
            crate::sessions::session_id_for_room(room_id),
        )
        .with_workspace_scope_lease(self.workspace_authority.scope_lease());
        tools.text_attachments = Some(attachments.text_reads());
        Arc::new(crate::fallback_model::FallbackModelAdapter::new(
            crate::projects::bind_model_adapter(Arc::new(attachments), lease),
        ))
    }

    fn restore_agent_snapshot(&mut self, mut snapshot: AgentRuntimeSnapshot) -> Result<(), String> {
        snapshot.state.config.tools =
            self.resolve_restored_agent_tools(&snapshot.state.id, snapshot.state.config.tools)?;
        let agent_id = snapshot.state.id.clone();
        self.handoff_grants
            .insert(agent_id.clone(), uuid::Uuid::new_v4());
        let mut runtime = AgentRuntime::from_snapshot(snapshot, self.profile_model_adapter());
        self.wire_runtime(&mut runtime);
        if runtime.state_ref().status == AgentStatus::Running {
            runtime.mark_failed("daemon restarted before task completed", 0);
        }
        self.agents.insert(agent_id, runtime);
        Ok(())
    }

    /// Keep the public ordering even when callers only borrow a few fields.
    pub(crate) fn ordered_runtimes(&self) -> Vec<&AgentRuntime> {
        self.all_runtimes()
            .into_iter()
            .filter(|runtime| !self.is_agent_archived(runtime.id()))
            .collect()
    }

    fn all_runtimes(&self) -> Vec<&AgentRuntime> {
        let mut runtimes: Vec<_> = self.agents.values().collect();
        runtimes.sort_unstable_by_key(|runtime| (runtime.state_ref().created_at_ms, runtime.id()));
        runtimes
    }

    /// Every agent's snapshot, read from its canonical runtime (Controller
    /// ruling 2, M2 pre-flight audit: no second copy of any transcript is
    /// kept, so pruning and session deletion free what they remove).
    pub(crate) fn list_agents(&self) -> Vec<AgentRuntimeSnapshot> {
        self.all_runtimes()
            .into_iter()
            .map(|runtime| self.with_derived_status(runtime.snapshot()))
            .collect()
    }

    /// Every agent's state, ordered like `list_agents`, without cloning any
    /// transcript or events: the team roster and peer lookups read this on
    /// every run.
    pub(crate) fn agent_states(&self) -> Vec<AgentState> {
        self.ordered_runtimes()
            .into_iter()
            .map(|runtime| self.with_derived_state(runtime.state()))
            .collect()
    }

    pub(crate) fn get_agent(&self, agent_id: &str) -> Option<AgentRuntimeSnapshot> {
        self.agents
            .get(agent_id)
            .map(|runtime| self.with_derived_status(runtime.snapshot()))
    }

    pub(crate) fn remove_agent(&mut self, agent_id: &str) {
        self.agent_lifecycle.personality_undo.remove(agent_id);
        self.personality_growth.remove(agent_id);
        crate::tools::process::revoke_all(&self.process_manager, agent_id);
        self.handoff_grants.remove(agent_id);
        self.browser_permission_epochs.remove(agent_id);
        if let Some(manager) = &self.mcp_manager {
            manager.retire_agent(agent_id);
        }
        if let Some(mut runtime) = self.agents.remove(agent_id) {
            runtime.stop();
        }
    }

    /// Called only after the deletion snapshot was acknowledged. A failed
    /// deletion can restore the agent and its reviewed descriptors, but its
    /// retired connection remains disconnected until an explicit reconnect.
    pub(crate) fn finalize_removed_agent_mcp(&mut self, agent_id: &str) {
        if self.agents.contains_key(agent_id) {
            return;
        }
        self.agent_usage.remove(agent_id);
        self.paired_devices
            .records
            .retain(|r| r.agent_id != agent_id);
        self.mcp_registry
            .connections
            .retain(|_, row| row.agent_id != agent_id);
        if let Ok(mut publication) = self.mcp_publication.write() {
            publication.known.retain(|(owner, _), _| owner != agent_id);
            publication.live.retain(|(owner, _), _| owner != agent_id);
            publication.access.remove(agent_id);
        }
    }

    pub(crate) fn restore_removed_agent(
        &mut self,
        snapshot: AgentRuntimeSnapshot,
    ) -> Result<(), String> {
        self.restore_agent_snapshot(snapshot)
    }

    pub(crate) fn agent_runtime_id(&self, agent_id: &str) -> Option<String> {
        self.agents
            .get(agent_id)
            .map(|runtime| runtime.id().to_string())
    }

    fn validate_swarm_tools(&self, config: &SwarmConfig) -> Result<(), String> {
        self.tool_registry
            .validate_tools(config.manager.tools.as_deref())?;

        for worker in &config.workers {
            self.tool_registry.validate_tools(worker.tools.as_deref())?;
        }

        Ok(())
    }

    fn resolve_agent_tools(
        &self,
        owner: Option<&str>,
        tools: Option<Vec<ToolDescriptor>>,
    ) -> Result<Option<Vec<ToolDescriptor>>, String> {
        self.resolve_tools_with_mcp_catalog(owner, tools, false, &self.mcp_registry)
    }

    fn resolve_tools_with_mcp_catalog(
        &self,
        owner: Option<&str>,
        tools: Option<Vec<ToolDescriptor>>,
        deduplicate: bool,
        catalog: &crate::mcp::McpRegistry,
    ) -> Result<Option<Vec<ToolDescriptor>>, String> {
        let Some(tools) = tools else {
            return Ok(None);
        };
        let mut canonical = Vec::with_capacity(tools.len());
        let mut seen = HashSet::with_capacity(tools.len());
        for tool in tools {
            if !seen.insert(tool.name.clone()) {
                if deduplicate {
                    continue;
                }
                return Err(format!("duplicate tool '{}'", tool.name));
            }
            let descriptor = self
                .tool_registry
                .descriptor(&tool.name)
                .or_else(|| owner.and_then(|agent| catalog.known_descriptor(agent, &tool.name)))
                .ok_or_else(|| format!("unknown tool: {}", tool.name))?;
            canonical.push(descriptor);
        }
        Ok(Some(canonical))
    }

    fn resolve_restored_agent_tools(
        &self,
        owner: &str,
        tools: Option<Vec<ToolDescriptor>>,
    ) -> Result<Option<Vec<ToolDescriptor>>, String> {
        self.resolve_tools_with_mcp_catalog(Some(owner), tools, true, &self.mcp_registry)
    }
}

fn mcp_permissions(config: &AgentConfig) -> (bool, Vec<String>) {
    let mut names: Vec<_> = config
        .tools
        .iter()
        .flatten()
        .filter(|tool| tool.name.starts_with("mcp_"))
        .map(|tool| tool.name.clone())
        .collect();
    names.sort();
    (crate::agent_runs::is_helper_config(config), names)
}
