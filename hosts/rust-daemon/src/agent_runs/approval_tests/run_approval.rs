use super::*;
use crate::runs::ActionStatus;

async fn inspecting_agent(steps: Vec<Step>) -> (AgentRunCoordinator, String) {
    let (coordinator, agent) = free_bash_agent(steps).await;
    crate::agent_runs::test_support::add_chat(&coordinator, &agent, "chat:s").await;
    coordinator
        .state
        .write()
        .await
        .approvals
        .set_policy(&agent, ApprovalPolicy::default());
    (coordinator, agent)
}

fn check(id: &str) -> Step {
    Step::Tools(vec![bash_call(id, "pwd")])
}

#[tokio::test]
async fn allow_run_reduces_three_prompts_to_one_and_keeps_three_dispatch_receipts() {
    if !anima_process::Custody::supports_strong() {
        return;
    }
    for (choice, prompts) in [
        (ApprovalDecisionKind::AllowOnce, 3),
        (ApprovalDecisionKind::AllowRun, 1),
    ] {
        let (coordinator, agent) = inspecting_agent(vec![
            check("first"),
            check("second"),
            check("third"),
            Step::Text(vec!["Checked"]),
            check("another-run"),
            Step::Text(vec!["Done"]),
        ])
        .await;
        let hub = coordinator.state.read().await.live.clone();
        let mut subscription = hub.subscribe(&agent).unwrap();
        let running = spawn_run(&coordinator, chat_request(&agent, "chat:s", "check"));
        for _ in 0..prompts {
            let pending = pending_approvals(&coordinator, 1).await.remove(0);
            assert!(pending.run_scope.is_some());
            let saved = serde_json::to_value(&pending).unwrap();
            let restored: crate::approvals::ApprovalRequest =
                serde_json::from_value(saved).unwrap();
            assert!(restored.run_scope.is_none());
            let allowed = coordinator
                .decide_approval(&pending.id, decision(choice, 1))
                .await
                .unwrap();
            let resolution = allowed.resolution.unwrap();
            assert_eq!(resolution.decision, Some(choice));
            assert_eq!(resolution.matcher, None);
            assert_eq!(resolution.rule_id, None);
        }
        tokio::time::timeout(Duration::from_secs(10), running)
            .await
            .expect("no more reviews")
            .unwrap()
            .unwrap();
        let events = events_until(&mut subscription, "run.completed").await;
        let asked = events
            .iter()
            .filter(|e| e["type"] == "approval.requested")
            .collect::<Vec<_>>();
        assert_eq!(asked.len(), prompts);
        assert_eq!(asked[0]["approval"]["canAllowRun"], true);
        let run_id = asked[0]["approval"]["runId"].as_str().unwrap();
        {
            let state = coordinator.state.read().await;
            let run = state.runs.get(run_id).unwrap();
            assert_eq!(run.action_receipts.len(), 3);
            for receipt in &run.action_receipts {
                assert_eq!(receipt.name, "bash");
                assert_eq!(receipt.status, ActionStatus::Succeeded, "{receipt:?}");
            }
            assert!(state.approvals.rules_for(&agent).is_empty());
            assert!(state
                .sessions
                .get(&agent, "chat:s")
                .unwrap()
                .session_allowances
                .is_empty());
        }
        let next = spawn_run(&coordinator, chat_request(&agent, "chat:s", "check again"));
        let pending = pending_approvals(&coordinator, 1).await.remove(0);
        assert_ne!(pending.run_id, run_id);
        coordinator
            .decide_approval(&pending.id, decision(ApprovalDecisionKind::Deny, 1))
            .await
            .unwrap();
        next.await.unwrap().unwrap();
    }
}

#[tokio::test]
async fn run_approval_revoked_at_spawn_refuses_both_original_and_repeated_checks() {
    if !anima_process::Custody::supports_strong() {
        return;
    }
    for blocked in ["first", "repeat"] {
        let mut steps = vec![check("first")];
        if blocked == "repeat" {
            steps.push(check("repeat"));
        }
        steps.push(check("after"));
        steps.push(Step::Text(vec!["Done"]));
        let (coordinator, agent) = inspecting_agent(steps).await;
        let (entered, resume) = coordinator.approval_waiters.gate_spawn(blocked);
        let running = spawn_run(&coordinator, chat_request(&agent, "chat:s", "check"));
        let first = pending_approvals(&coordinator, 1).await.remove(0);
        coordinator
            .decide_approval(&first.id, decision(ApprovalDecisionKind::AllowRun, 1))
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(10), entered)
            .await
            .expect("the shell reached its final approval check")
            .unwrap();
        {
            let mut state = coordinator.state.write().await;
            let run = state.runs.get(&first.run_id).unwrap();
            let intent = run.action_receipts.last().unwrap();
            assert_eq!(intent.tool_call_id, blocked);
            assert_eq!(intent.status, ActionStatus::Started);
            if blocked == "repeat" {
                assert_eq!(run.action_receipts[0].status, ActionStatus::Succeeded);
            }
            state.approvals.set_policy(
                &agent,
                ApprovalPolicy::default().with(RiskClass::Exec, PolicyAction::Deny),
            );
            state
                .approvals
                .set_policy(&agent, ApprovalPolicy::default());
        }
        resume.send(()).unwrap();
        let after = pending_approvals(&coordinator, 1).await.remove(0);
        assert_eq!(after.tool_call_id, "after");
        {
            let state = coordinator.state.read().await;
            let run = state.runs.get(&first.run_id).unwrap();
            let refused = run.action_receipts.last().unwrap();
            assert_eq!(refused.tool_call_id, blocked);
            assert_eq!(refused.status, ActionStatus::Failed);
            assert!(refused
                .result_preview
                .as_deref()
                .unwrap()
                .contains(crate::approvals::APPROVAL_LOST));
        }
        coordinator
            .decide_approval(&after.id, decision(ApprovalDecisionKind::Deny, 1))
            .await
            .unwrap();
        running.await.unwrap().unwrap();
    }
}

#[tokio::test]
async fn an_approved_check_waits_for_a_busy_app_and_then_checks_what_it_runs() {
    if !anima_process::Custody::supports_strong() {
        return;
    }
    for changed in [false, true] {
        let workspace = tempfile::tempdir().unwrap();
        let folder = workspace.path().join("checked");
        std::fs::create_dir(&folder).unwrap();
        let mut call = bash_call("first", "pwd");
        call.args.insert(
            "cwd".into(),
            anima_core::DataValue::String("checked".into()),
        );
        let (coordinator, agent) =
            inspecting_agent(vec![Step::Tools(vec![call]), Step::Text(vec!["Done"])]).await;
        {
            let mut state = coordinator.state.write().await;
            let current = std::mem::replace(&mut *state, crate::state::DaemonState::new());
            *state = crate::skills::test_support::with_workspace(current, workspace.path());
        }
        let (entered, resume) = coordinator.approval_waiters.gate_spawn("first");
        let running = spawn_run(&coordinator, chat_request(&agent, "chat:s", "check"));
        let first = pending_approvals(&coordinator, 1).await.remove(0);
        coordinator
            .decide_approval(&first.id, decision(ApprovalDecisionKind::AllowRun, 1))
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(10), entered)
            .await
            .expect("the shell reached its final approval check")
            .unwrap();
        let busy = coordinator.state.write().await;
        resume.send(()).unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        if changed {
            std::fs::remove_dir(&folder).unwrap();
        }
        drop(busy);
        running.await.unwrap().unwrap();
        let state = coordinator.state.read().await;
        let receipt = &state.runs.get(&first.run_id).unwrap().action_receipts[0];
        if changed {
            assert_eq!(receipt.status, ActionStatus::Failed);
            let refusal = receipt.result_preview.as_deref().unwrap();
            assert!(
                refusal.contains("Cannot bind this command safely"),
                "{refusal}"
            );
        } else {
            assert_eq!(receipt.status, ActionStatus::Succeeded, "{receipt:?}");
        }
    }
}

#[tokio::test]
async fn a_failed_allow_run_save_never_authorizes_later_calls() {
    if !anima_process::Custody::supports_strong() {
        return;
    }
    let (coordinator, agent) = inspecting_agent(vec![
        check("first"),
        check("second"),
        Step::Text(vec!["Done"]),
    ])
    .await;
    let hub = coordinator.state.read().await.live.clone();
    let mut subscription = hub.subscribe(&agent).unwrap();
    let running = spawn_run(&coordinator, chat_request(&agent, "chat:s", "check"));
    events_until(&mut subscription, "approval.requested").await;
    let first = pending_approvals(&coordinator, 1).await.remove(0);
    let save = coordinator
        .state
        .write()
        .await
        .install_test_control_plane_save_gate(true);
    let deciding = spawn_decision(&coordinator, &first.id, ApprovalDecisionKind::AllowRun);
    tokio::time::timeout(Duration::from_secs(5), save.entered.acquire())
        .await
        .expect("the decision reached the save")
        .unwrap()
        .forget();
    save.release.add_permits(1);
    assert_eq!(
        deciding.await.unwrap().unwrap_err().status(),
        StatusCode::SERVICE_UNAVAILABLE
    );
    assert_still_waiting(&coordinator, &agent, &first).await;
    coordinator
        .decide_approval(&first.id, decision(ApprovalDecisionKind::AllowOnce, 1))
        .await
        .unwrap();
    let second = pending_approvals(&coordinator, 1).await.remove(0);
    assert_eq!(second.tool_call_id, "second");
    coordinator
        .decide_approval(&second.id, decision(ApprovalDecisionKind::Deny, 1))
        .await
        .unwrap();
    running.await.unwrap().unwrap();
}

#[tokio::test]
async fn changed_arguments_ask_and_denial_disarms_previous_run_approval() {
    if !anima_process::Custody::supports_strong() {
        return;
    }
    let mut other = bash_call("different", "pwd");
    other
        .args
        .insert("cwd".into(), anima_core::DataValue::String(".".into()));
    let (coordinator, agent) = inspecting_agent(vec![
        check("first"),
        check("same"),
        Step::Tools(vec![other.clone()]),
        Step::Tools(vec![anima_core::ToolCall {
            id: "denied".into(),
            ..other
        }]),
        check("after-denial"),
        Step::Text(vec!["Done"]),
    ])
    .await;
    let running = spawn_run(&coordinator, chat_request(&agent, "chat:s", "check"));
    for (expected, choice) in [
        ("first", ApprovalDecisionKind::AllowRun),
        ("different", ApprovalDecisionKind::Deny),
        ("after-denial", ApprovalDecisionKind::AllowOnce),
    ] {
        let pending = pending_approvals(&coordinator, 1).await.remove(0);
        assert_eq!(pending.tool_call_id, expected);
        coordinator
            .decide_approval(&pending.id, decision(choice, 1))
            .await
            .unwrap();
    }
    running.await.unwrap().unwrap();
    let results = tool_results(&coordinator, &agent).await;
    assert!(results[3].contains(ALREADY_DENIED_BY_OWNER));
}

#[tokio::test]
async fn allow_run_rejects_an_expanded_matcher_and_unbound_or_risky_requests() {
    if !anima_process::Custody::supports_strong() {
        return;
    }
    let (coordinator, agent) = inspecting_agent(vec![
        check("bound"),
        Step::Tools(vec![bash_call("compound", "pwd; pwd")]),
        Step::Tools(vec![bash_call("risky", "rm -rf ./approval-fixture-output")]),
        Step::Text(vec!["Done"]),
    ])
    .await;
    let running = spawn_run(&coordinator, chat_request(&agent, "chat:s", "check"));
    for expected in ["bound", "compound", "risky"] {
        let pending = pending_approvals(&coordinator, 1).await.remove(0);
        assert_eq!(pending.tool_call_id, expected);
        let mut input = decision(ApprovalDecisionKind::AllowRun, 1);
        if expected == "bound" {
            assert!(pending.run_scope.is_some());
            input.matcher = Some(ApprovalMatcher {
                kind: MatcherKind::Any,
                value: String::new(),
            });
        } else {
            assert!(pending.run_scope.is_none());
        }
        let refused = coordinator
            .decide_approval(&pending.id, input)
            .await
            .unwrap_err();
        assert_eq!(refused.status(), StatusCode::BAD_REQUEST);
        assert_still_waiting(&coordinator, &agent, &pending).await;
        coordinator
            .decide_approval(&pending.id, decision(ApprovalDecisionKind::Deny, 1))
            .await
            .unwrap();
    }
    running.await.unwrap().unwrap();
    assert!(tool_results(&coordinator, &agent)
        .await
        .iter()
        .all(|text| text.contains("Denied by owner")));
}

#[tokio::test]
async fn steering_or_revocation_requires_new_review_even_after_restore() {
    if !anima_process::Custody::supports_strong() {
        return;
    }
    enum Change {
        Steer,
        Policy,
        Tools,
        Mode,
    }
    for change in [Change::Steer, Change::Policy, Change::Tools, Change::Mode] {
        let (coordinator, agent) = inspecting_agent(vec![
            check("before"),
            Step::Tools(vec![bash_call("wait", "pwd -P")]),
            check("after"),
            Step::Text(vec!["Done"]),
        ])
        .await;
        let running = spawn_run(&coordinator, chat_request(&agent, "chat:s", "check"));
        let first = pending_approvals(&coordinator, 1).await.remove(0);
        coordinator
            .decide_approval(&first.id, decision(ApprovalDecisionKind::AllowRun, 1))
            .await
            .unwrap();
        let wait = pending_approvals(&coordinator, 1).await.remove(0);
        assert_eq!(wait.tool_call_id, "wait");
        {
            let guard = coordinator.state.read().await;
            assert!(wait.can_allow_run(&guard, wait.created_at_ms));
            assert!(!wait.can_allow_run(&guard, wait.expires_at_ms));
        }
        if matches!(change, Change::Steer) {
            crate::agent_runs::steer_tests::accept(
                &coordinator,
                crate::agent_runs::steer_tests::message(
                    &agent,
                    "key-steer",
                    "please check again",
                    crate::agent_runs::SessionRunMode::Steer,
                ),
            )
            .await;
        } else if matches!(change, Change::Policy) {
            let mut state = coordinator.state.write().await;
            state.approvals.set_policy(
                &agent,
                ApprovalPolicy::default().with(RiskClass::Exec, PolicyAction::Deny),
            );
            state
                .approvals
                .set_policy(&agent, ApprovalPolicy::default());
        } else {
            let mut state = coordinator.state.write().await;
            let original = state.agents[&agent].config().clone();
            let mut restricted = original.clone();
            if matches!(change, Change::Tools) {
                restricted.tools = Some(vec![]);
            } else {
                crate::permissions::PermissionMode::ReadOnly.store(&mut restricted);
            }
            state.restore_agent_config(&agent, restricted);
            assert!(!wait.can_allow_run(&state, wait.created_at_ms));
            state.restore_agent_config(&agent, original);
        }
        {
            let guard = coordinator.state.read().await;
            assert!(!wait.can_allow_run(&guard, wait.created_at_ms));
        }
        let stale = coordinator
            .decide_approval(&wait.id, decision(ApprovalDecisionKind::AllowRun, 1))
            .await
            .unwrap_err();
        assert_eq!(stale.status(), StatusCode::CONFLICT);
        coordinator
            .decide_approval(&wait.id, decision(ApprovalDecisionKind::AllowOnce, 1))
            .await
            .unwrap();
        let again = pending_approvals(&coordinator, 1).await.remove(0);
        assert_eq!(again.tool_call_id, "after");
        coordinator.stop_run(&agent, &again.run_id).await.unwrap();
        let stale = coordinator
            .decide_approval(&again.id, decision(ApprovalDecisionKind::AllowRun, 1))
            .await
            .unwrap_err();
        assert_eq!(stale.status(), StatusCode::CONFLICT);
        running.await.unwrap().unwrap();
    }
}
