use super::test_support::{
    accept, add_chat, ask_before_writes, calculate_call, coordinator_with, decision, gated_context,
    ledger_run, pending_approvals, remember_call, tool_input, tool_results, wait_for,
    ScriptedModel, Step,
};
use super::{AcceptedRun, AgentRunCoordinator};
use crate::approvals::{ApprovalDecisionKind, ApprovalMatcher, ApprovalRule};
use crate::permissions::PermissionMode;
use crate::runs::RunStatus;
use anima_core::{CancelSignal, DataValue, ToolCall};
use std::collections::BTreeMap;

const SESSION: &str = "chat:plan";

fn proposal(id: &str) -> ToolCall {
    ToolCall {
        id: id.into(),
        name: crate::tools::PLAN_TOOL.into(),
        args: BTreeMap::from([
            ("title".into(), DataValue::String("Save the note".into())),
            (
                "steps".into(),
                DataValue::Array(vec![DataValue::Object(BTreeMap::from([(
                    "action".into(),
                    DataValue::String("Save one private note".into()),
                )]))]),
            ),
        ]),
    }
}

async fn configure(coordinator: &AgentRunCoordinator, agent: &str, mode: PermissionMode) {
    let mut state = coordinator.state.write().await;
    let mut config = state.agents[agent].config().clone();
    config.tools = Some(
        crate::tools::ToolRegistry::new()
            .resolve_descriptors(["calculate", "memory_add", "propose_plan"])
            .unwrap(),
    );
    config.system = Some("Speak like a librarian.".into());
    mode.store(&mut config);
    state.restore_agent_config(agent, config);
    mode.apply(&mut state, agent, Some(ask_before_writes()), true);
}

async fn queue_plan(coordinator: &AgentRunCoordinator, agent: &str) -> String {
    add_chat(coordinator, agent, SESSION).await;
    let mut request = accept(agent, SESSION, "Save one note.");
    request.plan = true;
    let start = coordinator.web_start(
        agent.into(),
        SESSION.into(),
        request.text.clone(),
        request.idempotency_key.clone(),
    );
    let AcceptedRun::Created(run) = coordinator.accept_run(request, start).await.unwrap() else {
        panic!("a new plan should be queued");
    };
    run.id
}

#[tokio::test]
async fn plan_hides_actions_even_in_unrestricted_and_waits_for_one_explicit_start() {
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![calculate_call("inspect", "2+2")]),
        Step::Tools(vec![proposal("first")]),
        Step::Tools(vec![proposal("revised")]),
        Step::Tools(vec![remember_call("write", "approved")]),
        Step::Text(vec!["Saved."]),
    ]);
    let (coordinator, agent) = coordinator_with(model.clone()).await;
    configure(&coordinator, &agent, PermissionMode::Unrestricted).await;
    coordinator
        .state
        .write()
        .await
        .approvals
        .add_rule(ApprovalRule {
            id: "rule-plan".into(),
            agent_id: agent.clone(),
            tool: crate::tools::PLAN_TOOL.into(),
            matcher: ApprovalMatcher::any(),
            created_at_ms: 1,
            from_approval_id: None,
        })
        .unwrap();
    let id = queue_plan(&coordinator, &agent).await;
    let first = pending_approvals(&coordinator, 1).await.remove(0);
    assert_eq!(first.tool, crate::tools::PLAN_TOOL);
    assert_eq!(first.run_id, id);
    assert_eq!(model.requests().len(), 2);
    assert!(model.requests()[0].system.contains(super::guidance::PLAN));
    assert!(!model.requests()[0]
        .system
        .contains(super::guidance::UNRESTRICTED));
    assert!(model.requests()[0]
        .system
        .contains("Speak like a librarian"));
    for config in model.configs() {
        assert!(config.allows_tool("calculate"));
        assert!(config.allows_tool(crate::tools::PLAN_TOOL));
        assert!(!config.allows_tool("memory_add"));
    }
    for kind in [
        ApprovalDecisionKind::AllowAlways,
        ApprovalDecisionKind::AllowSession,
    ] {
        assert!(coordinator
            .decide_approval(&first.id, decision(kind, first.revision))
            .await
            .is_err());
    }
    let mut revise = decision(ApprovalDecisionKind::Deny, first.revision);
    revise.note = Some("Change the plan: refine the wording.".into());
    coordinator
        .decide_approval(&first.id, revise)
        .await
        .unwrap();
    let revised = pending_approvals(&coordinator, 1).await.remove(0);
    assert_ne!(first.id, revised.id);
    assert!(!model.configs()[2].allows_tool("memory_add"));
    coordinator
        .decide_approval(
            &revised.id,
            decision(ApprovalDecisionKind::AllowOnce, revised.revision),
        )
        .await
        .unwrap();
    wait_for(&coordinator, &id, RunStatus::Completed).await;
    assert!(model.configs()[3].allows_tool("memory_add"));
    assert!(tool_results(&coordinator, &agent)
        .await
        .iter()
        .any(|result| result == "stored memory: approved"));
}

#[tokio::test]
async fn unrestricted_do_tells_the_model_about_the_standing_grant_without_replacing_its_identity() {
    use super::test_support::accept_web;
    for mode in [PermissionMode::Unrestricted, PermissionMode::FullAccess] {
        let model = ScriptedModel::new(vec![Step::Text(vec!["Ready."])]);
        let (coordinator, agent) = coordinator_with(model.clone()).await;
        configure(&coordinator, &agent, mode).await;
        add_chat(&coordinator, &agent, SESSION).await;
        let id = accept_web(&coordinator, &agent, SESSION, "Answer here").await;
        wait_for(&coordinator, &id, RunStatus::Completed).await;
        let request = &model.requests()[0];
        assert!(request.system.contains("Speak like a librarian"));
        assert!(!request.system.contains(super::guidance::PLAN));
        assert_eq!(
            request.system.contains(super::guidance::UNRESTRICTED),
            mode == PermissionMode::Unrestricted
        );
    }
}

#[tokio::test]
async fn plan_start_does_not_preapprove_the_next_action() {
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![proposal("p")]),
        Step::Tools(vec![remember_call("w", "after consent")]),
        Step::Text(vec!["Saved."]),
    ]);
    let (coordinator, agent) = coordinator_with(model).await;
    configure(&coordinator, &agent, PermissionMode::Custom).await;
    let id = queue_plan(&coordinator, &agent).await;
    for tool in [crate::tools::PLAN_TOOL, "memory_add"] {
        let pending = pending_approvals(&coordinator, 1).await.remove(0);
        assert_eq!(pending.tool, tool);
        coordinator
            .decide_approval(
                &pending.id,
                decision(ApprovalDecisionKind::AllowOnce, pending.revision),
            )
            .await
            .unwrap();
    }
    wait_for(&coordinator, &id, RunStatus::Completed).await;
}

#[tokio::test]
async fn plan_refuses_direct_dispatch_and_cancellation_never_unlocks_actions() {
    let (coordinator, agent) = coordinator_with(ScriptedModel::new(vec![])).await;
    configure(&coordinator, &agent, PermissionMode::Unrestricted).await;
    let link = ledger_run(&coordinator, &agent, SESSION).await;
    let state = {
        let mut guard = coordinator.state.write().await;
        guard.runs.get_mut(&link.run_id).unwrap().plan = true;
        guard.get_agent(&agent).unwrap().state
    };
    let cancel = CancelSignal::new();
    let context = gated_context(&coordinator, &link, cancel.clone()).await;
    let input = tool_input(&agent, SESSION);
    for name in [
        "memory_add",
        "write_file",
        "edit_file",
        "multi_edit",
        "show_result",
        "bash",
        "execute_code",
        "browser_act",
        "browser_transfer",
        "desktop_observe",
        "desktop_act",
        "spawn_helper",
        "create_workflow",
        "send_message",
        "manage_mcp",
        "mcp_unclassified",
        "generate_image",
    ] {
        let mut call = remember_call(name, "bypass");
        call.name = name.into();
        let result = context
            .clone()
            .execute_tool(state.clone(), input.clone(), call)
            .await;
        assert!(result.error.unwrap().contains("Start plan"), "{name}");
    }
    let mut malformed = proposal("invalid");
    malformed.args.remove("steps");
    assert!(context
        .clone()
        .execute_tool(state.clone(), input.clone(), malformed)
        .await
        .error
        .is_some());
    assert!(coordinator
        .state
        .read()
        .await
        .approvals
        .pending()
        .is_empty());
    let waiting = tokio::spawn(context.clone().execute_tool(
        state.clone(),
        input.clone(),
        proposal("valid"),
    ));
    let pending = pending_approvals(&coordinator, 1).await.remove(0);
    let attempted = context
        .clone()
        .execute_tool(state, input, remember_call("w", "still waiting"))
        .await;
    assert!(attempted.error.unwrap().contains("Start plan"));
    coordinator
        .decide_approval(
            &pending.id,
            decision(ApprovalDecisionKind::Deny, pending.revision),
        )
        .await
        .unwrap();
    assert!(waiting.await.unwrap().error.is_some());
    assert!(cancel.is_cancelled());
}

#[tokio::test(flavor = "current_thread")]
async fn unstarted_plan_keeps_the_reply_without_learning_or_triggering_other_work() {
    use super::test_support::accept_web;
    use crate::memory_provider::test_support::{inject, FakeProvider};
    use crate::schedules::{test_automation, ScheduleTrigger};
    use std::sync::Arc;

    let external = Arc::new(FakeProvider::new("plan-boundary"));
    let _provider = inject(external.clone());
    let model = ScriptedModel::new(vec![
        Step::Text(vec!["Inspected only."]),
        Step::Text(vec!["Ordinary response."]),
    ]);
    let (coordinator, agent) = coordinator_with(model).await;
    configure(&coordinator, &agent, PermissionMode::Unrestricted).await;
    let mut schedule = test_automation(&agent, "on-completion");
    schedule.trigger = ScheduleTrigger::Event {
        topic: "task.completed".into(),
    };
    coordinator
        .state
        .write()
        .await
        .schedules
        .insert("on-completion".into(), schedule);
    let id = queue_plan(&coordinator, &agent).await;
    wait_for(&coordinator, &id, RunStatus::Completed).await;
    {
        let state = coordinator.state.read().await;
        assert!(state.agents[&agent]
            .messages()
            .iter()
            .any(|m| m.content.text == "Inspected only."));
        assert!(state.automation_events.snapshot().is_empty());
        assert!(!state
            .learning
            .snapshot()
            .conversation_counts
            .contains_key(&agent));
    }
    // The next ordinary turn is a barrier for delayed writes and a positive control.
    let next = accept_web(&coordinator, &agent, SESSION, "Answer normally.").await;
    wait_for(&coordinator, &next, RunStatus::Completed).await;
    external
        .wait_until(|p| {
            p.turns
                .lock()
                .unwrap()
                .iter()
                .any(|turn| turn.user_text == "Answer normally.")
        })
        .await;
    let memory = {
        let state = coordinator.state.read().await;
        let events = state.automation_events.snapshot();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].payload["runId"], next);
        assert_eq!(
            state.learning.snapshot().conversation_counts.get(&agent),
            Some(&1)
        );
        state.memory_handle()
    };
    let memories = memory.read().await.snapshot().memories;
    assert_eq!(memories.len(), 1);
    assert_eq!(memories[0].content, "Ordinary response.");
    assert_eq!(external.turns.lock().unwrap().len(), 1);
}
