use super::test_support::{chat_request, coordinator_with, Gate, ScriptedModel, Step};
use super::*;
use anima_core::ToolCall;
use std::collections::BTreeMap;

mod prompt_reuse_live;
mod recall;
mod routing;
fn call(id: &str, name: &str, key: &str, value: &str) -> ToolCall {
    ToolCall {
        id: id.into(),
        name: name.into(),
        args: BTreeMap::from([(key.into(), DataValue::String(value.into()))]),
    }
}
async fn configure(coordinator: &AgentRunCoordinator, id: &str, enabled: bool) -> AgentConfig {
    let mut config = coordinator
        .state
        .read()
        .await
        .get_agent(id)
        .unwrap()
        .state
        .config;
    let registry = crate::tools::ToolRegistry::new();
    config.tools = Some(registry.resolve_descriptors(registry.tool_names()).unwrap());
    if !enabled {
        config
            .tools
            .as_mut()
            .unwrap()
            .retain(|tool| !matches!(tool.name.as_str(), "search_tools" | "describe_tool"));
    }
    config
        .settings
        .as_mut()
        .unwrap()
        .additional
        .insert("toolDiscovery".into(), DataValue::Bool(enabled));
    coordinator
        .state
        .write()
        .await
        .restore_agent_config(id, config.clone());
    config
}
fn bytes(config: &AgentConfig) -> usize {
    serde_json::to_vec(&config.tools).unwrap().len()
}

#[tokio::test]
async fn repeated_scoped_reads_advise_once_and_preserve_every_receipt() {
    let mut steps = vec![Step::Tools(vec![call(
        "find",
        "search_tools",
        "query",
        "glob",
    )])];
    for id in ["list-1", "list-2", "list-3", "list-4"] {
        steps.push(Step::Tools(vec![call(id, "glob", "pattern", "*.txt")]));
    }
    steps.push(Step::Text(vec!["No change."]));
    let model = ScriptedModel::new(steps);
    let (coordinator, id) = coordinator_with(model.clone()).await;
    configure(&coordinator, &id, true).await;
    let workspace = tempfile::tempdir().unwrap();
    std::fs::write(workspace.path().join("note.txt"), "unchanged").unwrap();
    coordinator.state.write().await.workspace = Some(crate::control_plane_store::WorkspaceConfig {
        root_path: workspace.path().into(),
        company_name: "test".into(),
        mission: String::new(),
        values: Vec::new(),
    });
    let result = coordinator
        .run(chat_request(
            &id,
            "chat:repeat",
            "Check which notes are available.",
        ))
        .await
        .unwrap();
    assert_eq!(result.result.status, "success");
    let requests = model.requests();
    assert_eq!(requests.len(), 6);
    let reads = requests[5].messages.iter().filter(|message| {
        message.role == anima_core::MessageRole::Tool
            && message
                .content
                .metadata
                .as_ref()
                .is_some_and(|m| m.contains_key("toolOutputScope"))
    });
    assert_eq!(reads.count(), 4);
    for (index, request) in requests.iter().enumerate() {
        assert_eq!(
            request
                .system
                .contains("This same tool call has returned the same result three times"),
            index == 4,
            "request {index}"
        );
    }
}

#[tokio::test]
async fn command_search_shows_both_lifetimes_when_available() {
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![call(
            "find",
            "search_tools",
            "query",
            "run local script or command",
        )]),
        Step::Text(vec!["Ready."]),
    ]);
    let (coordinator, id) = coordinator_with(model.clone()).await;
    let mut config = configure(&coordinator, &id, true).await;
    config.tools = Some(
        crate::tools::ToolRegistry::new()
            .resolve_descriptors(
                crate::permissions::PermissionMode::Operate
                    .tool_names()
                    .unwrap(),
            )
            .unwrap(),
    );
    coordinator
        .state
        .write()
        .await
        .restore_agent_config(&id, config);
    coordinator
        .run(chat_request(
            &id,
            "chat:commands",
            "Find a way to run a program.",
        ))
        .await
        .unwrap();
    let configs = model.configs();
    assert_eq!(configs.len(), 2);
    assert!(!configs[0].allows_tool("bash"));
    assert!(!configs[0].allows_tool("app_start"));
    let available = anima_process::Custody::supports_strong();
    assert_eq!(configs[1].allows_tool("bash"), available);
    assert_eq!(configs[1].allows_tool("app_start"), available);
}

#[tokio::test]
async fn helper_policy_arrives_with_the_discovered_helper_schema() {
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![call("find", "describe_tool", "name", "spawn_helper")]),
        Step::Text(vec!["A helper can take a bounded assignment."]),
    ]);
    let (coordinator, id) = coordinator_with(model.clone()).await;
    configure(&coordinator, &id, true).await;
    coordinator
        .run(chat_request(&id, "chat:helpers", "What can a helper do?"))
        .await
        .unwrap();
    let requests = model.requests();
    let configs = model.configs();
    assert_eq!(requests.len(), 2);
    assert!(!configs[0].allows_tool("spawn_helper"));
    assert!(configs[1].allows_tool("spawn_helper"));
    for (index, request) in requests.iter().enumerate() {
        for hint in [
            "Use spawn_helper",
            "Live workspace roster",
            "Owner-configured delegation policy",
        ] {
            assert_eq!(request.system.contains(hint), index == 1, "{hint}");
        }
    }
}

#[tokio::test]
async fn file_output_guidance_only_accompanies_the_visible_writer() {
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![call("writer", "describe_tool", "name", "write_file")]),
        Step::Tools(vec![call("reader", "describe_tool", "name", "read_file")]),
        Step::Text(vec!["The file tools are available."]),
    ]);
    let (coordinator, id) = coordinator_with(model.clone()).await;
    let mut config = configure(&coordinator, &id, true).await;
    config.settings.as_mut().unwrap().max_tool_iterations = Some(2);
    coordinator
        .state
        .write()
        .await
        .restore_agent_config(&id, config);
    coordinator
        .run(chat_request(&id, "chat:files", "Find the file tools."))
        .await
        .unwrap();
    let requests = model.requests();
    let configs = model.configs();
    assert_eq!(requests.len(), 3);
    for (index, request) in requests.iter().enumerate() {
        assert_eq!(configs[index].allows_tool("write_file"), index == 1);
        assert_eq!(
            request.system.contains("Match the requested output format"),
            index == 1
        );
        assert_eq!(request.system.contains("extracting values"), index == 1);
        assert!(!request.system.contains("write a small script"));
    }
}

#[tokio::test]
async fn final_answer_after_discovery_omits_unavailable_actions() {
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![call("find", "search_tools", "query", "memory_add")]),
        Step::Text(vec!["The tool exists. Nothing was saved."]),
    ]);
    let (coordinator, id) = coordinator_with(model.clone()).await;
    let mut config = configure(&coordinator, &id, true).await;
    config.settings.as_mut().unwrap().max_tool_iterations = Some(1);
    coordinator
        .state
        .write()
        .await
        .restore_agent_config(&id, config);
    coordinator
        .run(chat_request(&id, "chat:discovery", "Can you save a note?"))
        .await
        .unwrap();
    let requests = model.requests();
    let configs = model.configs();
    assert_eq!(requests.len(), 2);
    assert!(configs[0].allows_tool("search_tools"));
    assert!(requests[0].system.contains("Use search_tools"));
    assert!(!configs[0].allows_tool("inspect_skill_source"));
    assert!(!requests[0].system.contains("Use inspect_skill_source"));
    assert!(configs[1].tools.as_ref().unwrap().is_empty());
    let wrapup = &requests[1].system;
    assert!(wrapup.contains("Tool-round budget exhausted"));
    assert!(!wrapup.contains("Use search_tools"));
    assert!(!wrapup.contains("## Tool use"));
    assert!(!wrapup.contains("Use spawn_helper"));
    assert!(!wrapup.contains("[integration_setup]"));
    assert!(!wrapup.contains("manage_chat_goal"));
}

/// Measure the actual model boundary, including host controls, using only synthetic facts.
#[tokio::test]
async fn chat_request_budget_preserves_evidence_and_discovers_an_exact_tool() {
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![call("find", "search_tools", "query", "memory_add")]),
        Step::Text(vec!["Found the relevant notes."]),
    ]);
    let (coordinator, id) = coordinator_with(model.clone()).await;
    let original = configure(&coordinator, &id, true).await;
    let memory = coordinator.state.read().await.memory_handle();
    for index in 0..6 {
        memory
            .write()
            .await
            .add(anima_memory::NewMemory {
                agent_id: id.clone(),
                agent_name: "companion".into(),
                memory_type: anima_memory::MemoryType::Fact,
                content: format!(
                    "{} Cinnabar itinerary uses waypoint-{index}.",
                    "Old unrelated detail. ".repeat(55)
                ),
                importance: 0.5,
                tags: None,
                scope: Some(anima_memory::MemoryScope::Private),
                room_id: None,
                world_id: None,
                session_id: None,
            })
            .unwrap();
    }
    coordinator
        .run(chat_request(
            &id,
            "chat:budget",
            "Which waypoints are in the Cinnabar itinerary?",
        ))
        .await
        .unwrap();
    let configs = model.configs();
    let requests = model.requests();
    assert_eq!(configs.len(), 2);
    use anima_core::ContextTokenEstimator;
    let meter = anima_model_adapters::ModelTokenEstimator::for_config(&configs[0]);
    // Compare the same provider's wire schemas with and without the six
    // formerly eager owner controls. Keep the old estimate for reproducibility.
    let visible = configs[0].tools.as_ref().unwrap();
    let mut eager = visible.clone();
    eager.extend(
        crate::tools::ToolRegistry::new()
            .resolve_descriptors([
                "manage_skill_runtime",
                "inspect_skill_source",
                "import_skill",
                "manage_skill_setup",
                "show_result",
                "list_results",
            ])
            .unwrap(),
    );
    let eager_tokens = meter.tool_tokens(&eager);
    let selected_tokens = meter.tool_tokens(visible);
    eprintln!("chat-budget wire_tool_tokens eager={eager_tokens} selected={selected_tokens}");
    assert!(selected_tokens * 2 < eager_tokens);
    let estimator = anima_core::TokenEstimator::default();
    for (config, request) in configs.iter().zip(&requests) {
        assert!(!config.allows_tool("memory_update"));
        assert!(
            !request.system.contains("memory_update"),
            "recalled facts must not suggest an unavailable editor"
        );
        assert!(request.system.contains("full current content"));
        let tools = config.tools.as_ref().unwrap();
        let input_tokens = meter.text_tokens(&request.system)
            + meter.tool_tokens(tools)
            + request
                .messages
                .iter()
                .map(|m| meter.message_tokens(m))
                .sum::<u64>();
        eprintln!("chat-budget model_estimate={input_tokens}");
        let tokens = estimator.text_tokens(&request.system)
            + estimator.text_tokens(&serde_json::to_string(tools).unwrap())
            + request
                .messages
                .iter()
                .map(|m| estimator.message_tokens(m))
                .sum::<u64>();
        eprintln!(
            "chat-budget schemas={} schema_bytes={} system_bytes={} estimated_input={} evidence={}",
            tools.len(),
            bytes(config),
            request.system.len(),
            tokens,
            request.system.matches("waypoint-").count()
        );
        assert!(
            tokens < 10_000,
            "ordinary recall should not carry every owner-control schema"
        );
        assert!(bytes(config) <= 20_000);
        assert!(!config.allows_tool("show_result"));
        assert!(!config.allows_tool("manage_skill_setup"));
    }
    for index in 0..6 {
        assert!(requests[0].system.contains(&format!("waypoint-{index}")));
    }
    assert!(!configs[0].allows_tool("memory_add"));
    assert!(configs[1].allows_tool("memory_add"));
    assert_eq!(
        configs[1].tools.as_ref().unwrap().len(),
        configs[0].tools.as_ref().unwrap().len() + 1
    );
    assert!(bytes(&configs[0]) < bytes(&original) / 4);
    assert_eq!(
        coordinator.state.read().await.agents[&id].config(),
        &original
    );
}

#[tokio::test]
async fn deferred_owner_tools_are_discoverable_and_exact_after_an_unrelated_start() {
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![call("find", "describe_tool", "name", "show_result")]),
        Step::Text(vec!["ready"]),
    ]);
    let (coordinator, id) = coordinator_with(model.clone()).await;
    configure(&coordinator, &id, true).await;
    coordinator
        .run(chat_request(
            &id,
            "chat:delayed",
            "Summarize sales by region.",
        ))
        .await
        .unwrap();
    let configs = model.configs();
    assert!(!configs[0].allows_tool("show_result"));
    assert!(model.requests()[0].system.contains("show_result"));
    assert!(!configs[1].allows_tool("list_results"));
    let exact = crate::tools::ToolRegistry::new()
        .descriptor("show_result")
        .unwrap();
    assert!(configs[1].tools.as_ref().unwrap().contains(&exact));
}

#[tokio::test]
async fn only_named_tools_are_preloaded_for_a_dashboard_request() {
    let model = ScriptedModel::new(vec![Step::Text(vec!["ready"])]);
    let (coordinator, id) = coordinator_with(model.clone()).await;
    configure(&coordinator, &id, true).await;
    coordinator
        .run(chat_request(
            &id,
            "chat:direct",
            "Create a Dashboard from read_file.",
        ))
        .await
        .unwrap();
    let config = &model.configs()[0];
    assert!(config.allows_tool("read_file"));
    assert!(!config.allows_tool("show_result"));
    assert!(!config.allows_tool("list_results"));
    assert!(!config.allows_tool("manage_skill_setup"));
}

#[tokio::test]
async fn owner_import_controls_are_discovered_without_a_service_specific_alias() {
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![call(
            "search",
            "search_tools",
            "query",
            "inspect_skill_source",
        )]),
        Step::Text(vec!["setup contract inspected"]),
    ]);
    let (coordinator, id) = coordinator_with(model.clone()).await;
    let mut config = configure(&coordinator, &id, true).await;
    config
        .tools
        .as_mut()
        .unwrap()
        .retain(|tool| matches!(tool.name.as_str(), "search_tools" | "describe_tool"));
    coordinator
        .state
        .write()
        .await
        .restore_agent_config(&id, config);
    coordinator
        .run(chat_request(
            &id,
            "chat:setup-discovery",
            "Review the source before installing this skill",
        ))
        .await
        .unwrap();
    let configs = model.configs();
    assert_eq!(configs.len(), 2);
    assert!(!configs[0].allows_tool("inspect_skill_source"));
    let descriptor = crate::tools::ToolRegistry::new()
        .descriptor("inspect_skill_source")
        .unwrap();
    assert!(configs[1].tools.as_ref().unwrap().contains(&descriptor));
    for config in configs {
        assert!(!config.allows_tool("web_fetch"));
        assert!(!config.allows_tool("import_github_skill"));
    }
}

#[tokio::test]
async fn explicit_discovery_tool_grants_enable_catalog() {
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![call("search", "search_tools", "query", "memory_add")]),
        Step::Tools(vec![call(
            "save",
            "memory_add",
            "content",
            "discovered through grants",
        )]),
        Step::Text(vec!["saved"]),
    ]);
    let (coordinator, id) = coordinator_with(model.clone()).await;
    let mut config = configure(&coordinator, &id, true).await;
    config
        .settings
        .as_mut()
        .unwrap()
        .additional
        .remove("toolDiscovery");
    coordinator
        .state
        .write()
        .await
        .restore_agent_config(&id, config);
    let result = coordinator
        .run(chat_request(&id, "chat:explicit-discovery", "save"))
        .await
        .unwrap();
    assert_eq!(result.result.status, "success");
    assert!(model.configs()[0].allows_tool("search_tools"));
    assert!(!model.configs()[0].allows_tool("memory_add"));
    assert!(model.configs()[1].allows_tool("memory_add"));
}

#[tokio::test]
async fn tool_discovery_continues_owner_task_in_the_same_run_without_changing_grants() {
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![call("find", "search_tools", "query", "memory_add")]),
        Step::Tools(vec![call(
            "save",
            "memory_add",
            "content",
            "synthetic discovery continuation",
        )]),
        Step::Text(vec!["Saved the requested synthetic memory"]),
    ]);
    let (coordinator, id) = coordinator_with(model.clone()).await;
    let original = configure(&coordinator, &id, true).await;
    coordinator
        .run(chat_request(
            &id,
            "chat:discovery-continuation",
            "Save this synthetic memory",
        ))
        .await
        .unwrap();

    let requests = model.requests();
    let configs = model.configs();
    assert_eq!(requests.len(), 3);
    assert!(!configs[0].allows_tool("memory_add"));
    assert!(configs[1].allows_tool("memory_add"));
    assert!(
        requests[1].system.contains("Tool discovery is preparation"),
        "the next model request must distinguish discovery from completing the task"
    );
    assert!(requests[1].system.contains("same run"));
    assert!(
        requests[1]
            .system
            .contains("only asked to find or list tools"),
        "discovery alone must not authorize execution"
    );
    let result = requests[1]
        .messages
        .iter()
        .find(|m| {
            m.role == anima_core::MessageRole::Tool && m.content.text.contains("schemaVisibility")
        })
        .unwrap();
    let result: serde_json::Value = serde_json::from_str(&result.content.text).unwrap();
    assert!(result["schemaVisibility"]
        .as_str()
        .unwrap()
        .contains("same run"));
    assert!(result["schemaVisibility"]
        .as_str()
        .unwrap()
        .contains("does not execute"));
    let state = coordinator.state.read().await;
    assert_eq!(state.agents[&id].config(), &original);
    let record = state
        .runs
        .for_agent(&id)
        .into_iter()
        .find(|r| r.session_id == "chat:discovery-continuation")
        .unwrap();
    assert_eq!(
        record
            .action_receipts
            .iter()
            .map(|r| r.name.as_str())
            .collect::<Vec<_>>(),
        ["search_tools", "memory_add"]
    );
}

#[tokio::test]
async fn tool_discovery_provider_request_is_compact_then_exact_native_schema_and_receipts() {
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![call("search", "search_tools", "query", "memory_add")]),
        Step::Tools(vec![call(
            "save",
            "memory_add",
            "content",
            "The owner prefers compact discovery catalogs.",
        )]),
        Step::Text(vec!["saved"]),
    ]);
    let (coordinator, id) = coordinator_with(model.clone()).await;
    let original = configure(&coordinator, &id, true).await;
    let result = coordinator
        .run(chat_request(&id, "chat:discovery", "save preference"))
        .await
        .unwrap();
    assert_eq!(result.result.status, "success");
    let configs = model.configs();
    assert!(configs[0].allows_tool("search_tools"));
    assert!(!configs[0].allows_tool("memory_add"));
    assert!(bytes(&configs[0]) * 3 < bytes(&original));
    let exact = original
        .tools
        .as_ref()
        .unwrap()
        .iter()
        .find(|t| t.name == "memory_add")
        .unwrap();
    assert!(configs[1].tools.as_ref().unwrap().contains(exact));
    let state = coordinator.state.read().await;
    assert_eq!(state.get_agent(&id).unwrap().state.config, original);
    let run = state
        .runs
        .for_agent(&id)
        .into_iter()
        .find(|r| r.session_id == "chat:discovery")
        .unwrap();
    assert_eq!(run.action_receipts.len(), 2);
    assert!(run
        .action_receipts
        .iter()
        .all(|r| r.status == crate::runs::ActionStatus::Succeeded));
    assert!(state
        .memory
        .read()
        .await
        .snapshot()
        .memories
        .iter()
        .any(|m| m.content == "The owner prefers compact discovery catalogs."));
    eprintln!(
        "tool_discovery schema bytes: full={}, first={}, hydrated={}",
        bytes(&original),
        bytes(&configs[0]),
        bytes(&configs[1])
    );
}

#[tokio::test]
async fn tool_discovery_find_only_request_finishes_without_executing_the_target() {
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![call("find", "search_tools", "query", "memory_add")]),
        Step::Text(vec!["Found the memory tool; nothing saved"]),
    ]);
    let (coordinator, id) = coordinator_with(model.clone()).await;
    configure(&coordinator, &id, true).await;
    let result = coordinator
        .run(chat_request(
            &id,
            "chat:find-only",
            "Only find the memory tool; do not use it",
        ))
        .await
        .unwrap();
    assert_eq!(result.result.status, "success");
    assert_eq!(
        model.requests().len(),
        2,
        "discovery must not force another model turn"
    );
    let state = coordinator.state.read().await;
    let record = state
        .runs
        .for_agent(&id)
        .into_iter()
        .find(|r| r.session_id == "chat:find-only")
        .unwrap();
    assert_eq!(record.action_receipts.len(), 1);
    assert_eq!(record.action_receipts[0].name, "search_tools");
}
#[tokio::test]
async fn tool_discovery_default_keeps_full_provider_catalog_and_no_discovery_tools() {
    let model = ScriptedModel::new(vec![Step::Text(vec!["done"])]);
    let (coordinator, id) = coordinator_with(model.clone()).await;
    let mut config = coordinator
        .state
        .read()
        .await
        .get_agent(&id)
        .unwrap()
        .state
        .config;
    config
        .settings
        .as_mut()
        .unwrap()
        .additional
        .remove("toolDiscovery");
    coordinator
        .state
        .write()
        .await
        .restore_agent_config(&id, config.clone());
    coordinator
        .run(chat_request(&id, "chat:legacy", "hello"))
        .await
        .unwrap();
    let sent = model.configs();
    assert!(sent[0].allows_tool("calculate"));
    assert!(!sent[0].allows_tool("search_tools"));
    assert!(!sent[0].allows_tool("describe_tool"));
}
#[tokio::test]
async fn full_catalog_rechecks_grants_between_requests_and_omits_disconnected_search() {
    let gate = Gate::new();
    let model = ScriptedModel::gated(
        vec![
            Step::Tools(vec![test_support::calculate_call("first", "2 + 2")]),
            Step::Text(vec!["done"]),
        ],
        gate.clone(),
    );
    let (coordinator, id) = coordinator_with(model.clone()).await;
    let mut config = configure(&coordinator, &id, false).await;
    let session = "chat:recheck";
    let task = {
        let coordinator = coordinator.clone();
        let id = id.clone();
        tokio::spawn(async move {
            coordinator
                .run(chat_request(&id, session, "calculate"))
                .await
        })
    };
    gate.entered().await;
    config
        .tools
        .as_mut()
        .unwrap()
        .retain(|tool| tool.name != "memory_add");
    coordinator
        .state
        .write()
        .await
        .restore_agent_config(&id, config);
    gate.release();
    gate.entered().await;
    let current = coordinator.chat_capabilities(&id, session).await.unwrap();
    gate.release();
    task.await.unwrap().unwrap();
    let sent = model.configs();
    assert!(sent[0].allows_tool("memory_add"));
    assert!(!sent[1].allows_tool("memory_add"));
    assert!(sent
        .iter()
        .all(|config| config.allows_tool("calculate") && !config.allows_tool("connected_search")));
    let current = serde_json::to_value(current).unwrap();
    assert_eq!(current["basis"], "active_turn");
    let revoked = current["readiness"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["name"] == "memory_add")
        .unwrap();
    assert_eq!(revoked["permitted"], false);
    assert_eq!(revoked["stale"], true);
    assert_eq!(revoked["available"], false);
}

#[tokio::test]
async fn tool_discovery_revoked_after_search_before_target_has_no_native_effect() {
    let gate = Gate::new();
    let model = ScriptedModel::gated(
        vec![
            Step::Tools(vec![call("search", "search_tools", "query", "memory_add")]),
            Step::Tools(vec![call(
                "save",
                "memory_add",
                "content",
                "revoked discovery must never save",
            )]),
            Step::Text(vec!["refused"]),
        ],
        gate.clone(),
    );
    let (coordinator, id) = coordinator_with(model).await;
    let mut original = configure(&coordinator, &id, true).await;
    let task = {
        let coordinator = coordinator.clone();
        let id = id.clone();
        tokio::spawn(async move {
            coordinator
                .run(chat_request(&id, "chat:revoke", "save preference"))
                .await
        })
    };
    gate.entered().await;
    gate.release();
    gate.entered().await;
    original
        .tools
        .as_mut()
        .unwrap()
        .retain(|t| t.name != "memory_add");
    coordinator
        .state
        .write()
        .await
        .restore_agent_config(&id, original);
    gate.release();
    gate.entered().await;
    gate.release();
    task.await.unwrap().unwrap();
    assert!(!coordinator
        .state
        .read()
        .await
        .memory
        .read()
        .await
        .snapshot()
        .memories
        .iter()
        .any(|m| m.content == "revoked discovery must never save"));
}
#[tokio::test]
async fn tool_discovery_reminder_verification_never_gets_selector_or_tools() {
    let model = ScriptedModel::new(vec![Step::Text(vec!["status only"])]);
    let (coordinator, id) = coordinator_with(model.clone()).await;
    configure(&coordinator, &id, true).await;
    let mut request = chat_request(&id, "schedule:discovery", "explain supplied status");
    request.source = RunSource::Schedule;
    request.content.metadata = Some(BTreeMap::from([(
        "reminderVerification".into(),
        DataValue::Bool(true),
    )]));
    coordinator.run(request).await.unwrap();
    assert!(model.configs()[0].tools.as_ref().unwrap().is_empty());
}

#[tokio::test]
async fn tool_discovery_helpers_never_reintroduce_filtered_parent_capabilities() {
    use anima_core::{CancelSignal, ModelToolSelector};
    let model = ScriptedModel::new(vec![]);
    let (coordinator, id) = coordinator_with(model).await;
    configure(&coordinator, &id, true).await;
    let parent = coordinator.state.read().await.get_agent(&id).unwrap().state;
    let mut helper = super::helper_config(&parent, "bounded helper".into());
    helper
        .settings
        .as_mut()
        .unwrap()
        .additional
        .insert("toolDiscovery".into(), DataValue::Bool(true));
    let mut helper = coordinator
        .state
        .write()
        .await
        .create_agent(helper)
        .unwrap()
        .state;
    let original = helper.config.clone();
    for name in ["search_tools", "describe_tool"] {
        if !helper.config.allows_tool(name) {
            helper
                .config
                .tools
                .as_mut()
                .unwrap()
                .push(crate::tools::ToolRegistry::new().descriptor(name).unwrap());
        }
    }
    let run = test_support::ledger_run(&coordinator, &helper.id, "helper:discovery").await;
    let catalog = crate::tools::catalog::RunToolCatalog::new(
        &coordinator.state,
        run.clone(),
        CancelSignal::default(),
        &original,
        &helper,
        None,
    );
    for forbidden in [
        "bash",
        "bg_start",
        "spawn_helper",
        "delegate_to_agent",
        "send_message",
        "browser_navigate",
        "core_memory",
        "search_conversations",
    ] {
        assert!(
            catalog.describe(&helper, &run, forbidden).await.is_err(),
            "helper discovered {forbidden}"
        );
        assert!(!catalog.visible_tool_names().contains(forbidden));
    }
    assert!(catalog.describe(&helper, &run, "calculate").await.is_ok());
}

#[tokio::test]
async fn helper_launch_intersects_peer_permissions_after_discovery() {
    for (tool, recipient, task) in [
        ("delegate_to_agent", "agent_id", "task"),
        ("send_message", "to_agent_id", "message"),
    ] {
        let gate = Gate::new();
        let lookup = Step::Tools(vec![call("find", "describe_tool", "name", tool)]);
        let model = ScriptedModel::gated(vec![lookup.clone()], gate.clone());
        let (coordinator, sender) = coordinator_with(model.clone()).await;
        let mut config = test_support::talking(test_support::companion_config("source"));
        config
            .settings
            .as_mut()
            .unwrap()
            .additional
            .insert("toolDiscovery".into(), DataValue::Bool(true));
        let late = crate::tools::ToolRegistry::new()
            .descriptor("get_current_time")
            .unwrap();
        let target = {
            let mut state = coordinator.state.write().await;
            state.restore_agent_config(&sender, config.clone());
            let mut peer = test_support::talking(test_support::companion_config("target"));
            peer.tools.as_mut().unwrap().push(late.clone());
            state.create_agent(peer).unwrap().state.id
        };
        let dispatch = Step::Tools(vec![ToolCall {
            id: "launch".into(),
            name: tool.into(),
            args: BTreeMap::from([
                (recipient.into(), DataValue::String(target.clone())),
                (task.into(), DataValue::String("Check the time".into())),
            ]),
        }]);
        model.enqueue(dispatch.clone());
        model.enqueue(Step::Text(vec!["Done"]));
        let request = chat_request(&sender, "chat:peer-grants", "Ask the other agent");
        let worker = {
            let coordinator = coordinator.clone();
            tokio::spawn(async move { coordinator.run(request).await })
        };
        gate.entered().await;
        gate.release();
        gate.entered().await;
        assert!(model.configs()[1].allows_tool(tool));
        config.tools.as_mut().unwrap().push(late);
        coordinator
            .state
            .write()
            .await
            .restore_agent_config(&sender, config);
        gate.release.add_permits(3);
        worker.await.unwrap().unwrap();
        let state = coordinator.state.read().await;
        assert!(
            state.runs.for_agent(&target).is_empty(),
            "{tool} ran the peer"
        );
        assert!(state.runs.for_agent(&sender)[0]
            .action_receipts
            .iter()
            .any(|r| { r.name == tool && r.status == crate::runs::ActionStatus::Failed }));
        drop(state);

        // A fresh turn really can use the new grant with this same target.
        model.enqueue(lookup);
        model.enqueue(dispatch);
        model.enqueue(Step::Text(vec!["Peer reply"]));
        model.enqueue(Step::Text(vec!["Owner reply"]));
        gate.release.add_permits(4);
        coordinator
            .run(chat_request(
                &sender,
                "chat:fresh-peer",
                "Ask the other agent",
            ))
            .await
            .unwrap();
        let state = coordinator.state.read().await;
        assert_eq!(state.runs.for_agent(&target).len(), 1, "{tool}");
    }
}

async fn origin_discovery_run(helper: bool) {
    use test_support::{calculate_call, companion_config};
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![call("find", "search_tools", "query", "calculate")]),
        Step::Tools(vec![calculate_call("effect", "2+2")]),
        Step::Text(vec!["settled"]),
    ]);
    let (coordinator, source) = coordinator_with(model.clone()).await;
    // A peer request needs the owner's talk grant on both agents.
    let source_config = if helper {
        companion_config("source")
    } else {
        test_support::talking(companion_config("source"))
    };
    coordinator
        .state
        .write()
        .await
        .restore_agent_config(&source, source_config);
    let sender = coordinator
        .state
        .read()
        .await
        .get_agent(&source)
        .unwrap()
        .state;
    let mut target_config = if helper {
        super::helper_config(&sender, "target".into())
    } else {
        test_support::talking(companion_config("target"))
    };
    target_config
        .settings
        .as_mut()
        .unwrap()
        .additional
        .insert("toolDiscovery".into(), DataValue::Bool(true));
    let target = coordinator
        .state
        .write()
        .await
        .create_agent(target_config.clone())
        .unwrap()
        .state
        .id;
    assert!(!sender.config.allows_tool("search_tools"));
    assert!(!target_config.allows_tool("search_tools"));
    let mut request = chat_request(&target, "chat:origin-discovery", "calculate the result");
    request.source = if helper {
        RunSource::Delegation
    } else {
        RunSource::Peer
    };
    request.room = if helper {
        RunRoom::Delegated {
            parent_id: source.clone(),
        }
    } else {
        RunRoom::Peer {
            route: anima_core::AgentCommunicationRoute::start(&source)
                .forward(&source, &target)
                .unwrap(),
        }
    };
    coordinator.run(request).await.unwrap();
    let configs = model.configs();
    assert!(configs[0].allows_tool("search_tools"));
    assert!(!configs[0].allows_tool("calculate"));
    assert!(
        configs[1].allows_tool("calculate"),
        "ordinary discovery must hydrate an upstream-permitted tool"
    );
    let guard = coordinator.state.read().await;
    let run = guard.runs.for_agent(&target).into_iter().next().unwrap();
    assert_eq!(run.action_receipts.len(), 2);
    assert!(
        run.action_receipts
            .iter()
            .all(|r| r.status == crate::runs::ActionStatus::Succeeded),
        "discovery controls and native target use the ordinary receipt lane"
    );
    assert_eq!(
        guard.get_agent(&target).unwrap().state.config,
        target_config
    );
}
#[tokio::test]
async fn tool_discovery_helper_executes_settings_derived_controls_and_granted_target() {
    origin_discovery_run(true).await;
}
#[tokio::test]
async fn tool_discovery_peer_executes_settings_derived_controls_and_granted_target() {
    origin_discovery_run(false).await;
}

#[tokio::test]
async fn tool_discovery_peer_revocation_filters_search_and_blocks_hidden_target() {
    use test_support::{calculate_call, companion_config};
    let gate = Gate::new();
    let model = ScriptedModel::gated(
        vec![
            Step::Tools(vec![call("find", "search_tools", "query", "calculate")]),
            Step::Tools(vec![calculate_call("effect", "2+2")]),
            Step::Text(vec!["refused"]),
        ],
        gate.clone(),
    );
    let (coordinator, source) = coordinator_with(model.clone()).await;
    test_support::grant_talk(&coordinator, &source).await;
    let mut target_config = test_support::talking(companion_config("target"));
    target_config
        .settings
        .as_mut()
        .unwrap()
        .additional
        .insert("toolDiscovery".into(), DataValue::Bool(true));
    let target = coordinator
        .state
        .write()
        .await
        .create_agent(target_config)
        .unwrap()
        .state
        .id;
    let mut request = chat_request(&target, "chat:peer-revoke", "calculate");
    request.source = RunSource::Peer;
    request.room = RunRoom::Peer {
        route: anima_core::AgentCommunicationRoute::start(&source)
            .forward(&source, &target)
            .unwrap(),
    };
    let run = {
        let coordinator = coordinator.clone();
        tokio::spawn(async move { coordinator.run(request).await })
    };
    gate.entered().await;
    let mut source_config = coordinator
        .state
        .read()
        .await
        .get_agent(&source)
        .unwrap()
        .state
        .config;
    source_config.tools = Some(vec![]);
    coordinator
        .state
        .write()
        .await
        .restore_agent_config(&source, source_config);
    gate.release();
    gate.entered().await;
    assert!(!model.configs()[1].allows_tool("calculate"));
    gate.release();
    gate.entered().await;
    gate.release();
    run.await.unwrap().unwrap();
    let guard = coordinator.state.read().await;
    let record = guard.runs.for_agent(&target).into_iter().next().unwrap();
    assert_eq!(record.action_receipts.len(), 1);
    assert_eq!(record.action_receipts[0].name, "search_tools");
    assert_eq!(
        record.action_receipts[0].status,
        crate::runs::ActionStatus::Succeeded
    );
    let snapshot = guard.get_agent(&target).unwrap();
    let search = snapshot
        .messages
        .iter()
        .find(|m| {
            m.role == anima_core::MessageRole::Tool && m.content.text.contains("schemaVisibility")
        })
        .unwrap();
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&search.content.text).unwrap()["tools"],
        serde_json::json!([])
    );
}
