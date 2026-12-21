use super::*;
use crate::agent_runs::{
    action_receipts::RunActionJournal,
    test_support::{companion_config, gated_context, ledger_run, tool_input},
    AgentRunCoordinator,
};
use crate::approvals::{ApprovalPolicy, PolicyAction, RiskClass};
use crate::state::DaemonState;
use anima_core::TaskStatus;
use tokio::sync::{RwLock, Semaphore};

async fn setup(
    root: &Path,
) -> (
    crate::app::SharedDaemonState,
    AgentState,
    ToolExecutionContext,
) {
    let mut state = crate::skills::test_support::with_workspace(DaemonState::new(), root);
    let mut config = companion_config("notes");
    config.tools = Some(
        crate::tools::ToolRegistry::new()
            .resolve_descriptors(["read_file", FILE])
            .unwrap(),
    );
    let agent = state.create_agent(config).unwrap().state;
    state.approvals.set_policy(
        &agent.id,
        ApprovalPolicy::default()
            .with(RiskClass::Read, PolicyAction::Allow)
            .with(RiskClass::Write, PolicyAction::Allow),
    );
    let state = Arc::new(RwLock::new(state));
    let coordinator = AgentRunCoordinator::new(state.clone(), Arc::new(Semaphore::new(1)));
    let run = ledger_run(&coordinator, &agent.id, "chat:brief").await;
    let cancel = state.read().await.live.runs().register(&run.run_id).cancel;
    let journal = RunActionJournal::new(
        &state,
        coordinator.control_plane_transactions(),
        run.clone(),
        cancel.clone(),
        None,
    );
    let context = gated_context(&coordinator, &run, cancel)
        .await
        .with_action_journal(journal);
    (state, agent, context)
}

fn read(id: &str) -> ToolCall {
    ToolCall {
        id: id.into(),
        name: "read_file".into(),
        args: BTreeMap::from([("file_path".into(), DataValue::String("note.txt".into()))]),
    }
}

#[tokio::test]
async fn only_an_unconfigured_run_can_use_the_ambient_filesystem_fallback() {
    let root = tempfile::tempdir().unwrap();
    let (state, agent, context) = setup(root.path()).await;
    let ambient = context.clone().with_workspace_root(None);
    assert!(for_read(&ambient, &agent).await.is_err());
    state.write().await.workspace = None;
    assert!(for_read(&context, &agent).await.is_err());
    assert!(for_read(&ambient, &agent).await.unwrap().is_none());
}

#[tokio::test]
async fn revocation_between_admission_and_observation_cannot_return_untracked_text() {
    let root = tempfile::tempdir().unwrap();
    let (state, agent, mut context) = setup(root.path()).await;
    let call = read("admitted");
    context.handoff = for_read(&context, &agent).await.unwrap().map(Arc::new);
    assert!(context.handoff.is_some());
    let mut revoked = agent.config.clone();
    revoked
        .tools
        .as_mut()
        .unwrap()
        .retain(|t| t.name != "read_file");
    state.write().await.restore_agent_config(&agent.id, revoked);
    let page = FileRange {
        text: "     1| original".into(),
        next_line: None,
    };
    assert!(observe(&context, &call, &page, 0, 2000).await.is_err());
    state
        .write()
        .await
        .restore_agent_config(&agent.id, agent.config.clone());
    assert!(observe(&context, &call, &page, 0, 2000).await.is_err());
}

#[tokio::test]
async fn a_delayed_write_receipt_cannot_retire_a_newer_read_of_its_target() {
    let root = tempfile::tempdir().unwrap();
    let (_state, agent, context) = setup(root.path()).await;
    let file = root.path().join("note.txt");
    let capture = |id| {
        context
            .clone()
            .execute_tool(agent.clone(), tool_input(&agent.id, "chat:brief"), read(id))
    };
    std::fs::write(&file, "original").unwrap();
    assert_eq!(capture("old").await.status, TaskStatus::Success);
    let saved = for_write(&context, None).await.unwrap().unwrap();
    std::fs::write(&file, "new").unwrap();
    assert_eq!(capture("new").await.status, TaskStatus::Success);
    let write = ToolCall {
        name: FILE.into(),
        ..read("saved")
    };
    context
        .action_journal
        .as_ref()
        .unwrap()
        .handoffs
        .file_written(&write, &saved);
    std::fs::write(&file, "changed again").unwrap();
    assert!(for_write(&context, None).await.is_err());
}
