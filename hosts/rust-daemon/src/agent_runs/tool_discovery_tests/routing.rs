use super::*;
use crate::agent_runs::test_support::{accept_web, add_chat, companion_config, wait_for};
use crate::approvals::{ApprovalPolicy, PolicyAction, RiskClass};
use crate::runs::ActionStatus;
use crate::skills::test_support::with_workspace;
use crate::state::DaemonState;
use crate::tools::ToolRegistry;
use tokio::sync::{RwLock, Semaphore};

#[tokio::test]
async fn explicit_local_read_reaches_the_model_without_authorizing_replacement() {
    for discover in [true, false] {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("workspace");
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("input.txt"), "Value 72").unwrap();
        std::fs::write(root.join("SOUL.md"), "Use the voice of a patient guide.").unwrap();
        let mut write = call("substitute", "write_file", "file_path", "input.txt");
        write
            .args
            .insert("content".into(), DataValue::String("Changed".into()));
        let model = ScriptedModel::new(vec![
            Step::Tools(vec![call("read", "read_file", "file_path", "input.txt")]),
            Step::Tools(vec![write]),
            Step::Text(vec!["Value 72. No changes were made."]),
        ]);
        let mut state = with_workspace(DaemonState::with_model_adapter(model.clone()), &root);
        let mut config = companion_config("Routing");
        let tools = ToolRegistry::new()
            .resolve_descriptors(["read_file", "write_file", "web_search"])
            .unwrap();
        config.tools = Some(tools.clone());
        let settings = config.settings.as_mut().unwrap();
        settings
            .additional
            .insert("toolDiscovery".into(), DataValue::Bool(discover));
        settings.max_tool_iterations = Some(2);
        let id = state.create_agent(config).unwrap().state.id;
        state.approvals.set_policy(
            &id,
            ApprovalPolicy::default().with(RiskClass::Write, PolicyAction::Allow),
        );
        let coordinator =
            AgentRunCoordinator::new(Arc::new(RwLock::new(state)), Arc::new(Semaphore::new(1)));
        let chat = "chat:local";
        add_chat(&coordinator, &id, chat).await;
        let run_id = accept_web(
            &coordinator,
            &id,
            chat,
            "Use only read_file to inspect my local file input.txt.",
        )
        .await;
        wait_for(&coordinator, &run_id, RunStatus::Completed).await;
        let requests = model.requests();
        let configs = model.configs();
        assert_eq!(requests.len(), 3);
        assert!(configs[0].allows_tool("read_file"));
        assert!(!configs[0].allows_tool("web_search"));
        assert!(!configs[1].allows_tool("write_file"));
        assert!(configs[2].tools.as_ref().unwrap().is_empty());
        assert!(requests
            .iter()
            .all(|r| r.system.contains("patient guide") && r.system.contains("least intrusive")));
        assert!(requests[1].messages.iter().any(
            |m| m.role == anima_core::MessageRole::Tool && m.content.text.contains("Value 72")
        ));
        assert_eq!(
            std::fs::read_to_string(root.join("input.txt")).unwrap(),
            "Value 72"
        );
        let guard = coordinator.state.read().await;
        assert_eq!(guard.agents[&id].config().tools.as_ref(), Some(&tools));
        let receipts = &guard.runs.get(&run_id).unwrap().action_receipts;
        assert_eq!(receipts.len(), 1);
        assert_eq!(receipts[0].name, "read_file");
        assert_eq!(receipts[0].status, ActionStatus::Succeeded);
    }
}
