use super::*;
use crate::agent_runs::test_support::add_chat;
use crate::sessions::goals::{
    self,
    tracking::{LinkRequest, WorkLink},
};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicUsize, Ordering};

const CHAT: &str = "chat:connected";

async fn progress(service: &JobService, agent: &str) -> Value {
    let state = service.state.read().await;
    let session = state.sessions.get(agent, CHAT).unwrap();
    let goals = goals::visible(&state, session);
    assert_eq!(goals.len(), 1);
    goals::activity::History::new(&state, &session.agent_id).view(session, goals[0])
}

fn rows(view: &Value) -> &[Value] {
    view["progress"]["timeline"].as_array().unwrap()
}

fn checked(view: &Value) -> usize {
    rows(view).iter().filter(|r| r["checked"] == true).count()
}

async fn restore(store: &ControlPlaneStoreConfig, calls: &Arc<AtomicUsize>) -> JobService {
    let snapshot = load_control_plane_snapshot(store).await.unwrap().unwrap();
    let mut restored = DaemonState::with_model_adapter(Arc::new(CountingModel(calls.clone())));
    restored.set_control_plane_store(Some(store.clone()));
    restored.restore_control_plane_snapshot(snapshot).unwrap();
    let state = Arc::new(RwLock::new(restored));
    let runs = AgentRunCoordinator::new(state.clone(), Arc::new(Semaphore::new(4)));
    JobService::new(state, runs)
}

#[tokio::test]
async fn goal_activity_keeps_two_tasks_and_one_question_across_restores() {
    let calls = Arc::new(AtomicUsize::new(0));
    let (service, agent, path) = setup_with_model(Arc::new(CountingModel(calls.clone())));
    let store = ControlPlaneStoreConfig::Json(path.clone());
    add_chat(&service.runs, &agent, CHAT).await;
    add_chat(&service.runs, &agent, "chat:other").await;
    let goal = service
        .runs
        .change_owner_goal(
            &agent,
            CHAT,
            0,
            serde_json::from_value(json!({
                "action":"start","objective":"Prepare a report for Jo","status":"waiting"
            }))
            .unwrap(),
        )
        .await
        .unwrap();
    let id = goal["id"].as_str().unwrap();
    let mut definition = input();
    definition.steps[1].kind = WorkflowStepKind::Input;
    definition.steps[1].title = "Choose an audience".into();
    definition.steps[1].prompt = "Who should read the report?".into();
    let flow = service.create_workflow(&agent, definition).await.unwrap();
    let link = || LinkRequest {
        goal_id: id.into(),
        goal_revision: 1,
        work: WorkLink::Workflow {
            id: flow.id.clone(),
        },
        work_revision: flow.revision,
    };
    assert!(service
        .runs
        .link_owner_work(&agent, "chat:other", 0, link())
        .await
        .is_err());
    service
        .runs
        .link_owner_work(&agent, CHAT, 0, link())
        .await
        .unwrap();
    service
        .runs
        .link_owner_work(&agent, CHAT, 0, link())
        .await
        .unwrap();
    service.reconcile_workflows().await.unwrap();
    let queued = progress(&service, &agent).await;
    assert_eq!(queued["progress"]["links"].as_array().unwrap().len(), 1);
    assert_eq!(checked(&queued), 0);
    assert_eq!(queued["progress"]["actor"], "agent");
    assert_eq!(
        queued["progress"]["remaining"],
        json!(["Choose an audience", "Write"])
    );
    assert_eq!(calls.load(Ordering::SeqCst), 0);
    drop(service);

    let service = restore(&store, &calls).await;
    assert_eq!(progress(&service, &agent).await, queued);
    service.start().await.unwrap();
    let paused = wait_status(&service, &agent, &flow.id, WorkflowStatus::AwaitingInput).await;
    service.shutdown().await;
    let question = progress(&service, &agent).await;
    assert_eq!(checked(&question), 1);
    assert_eq!(question["progress"]["currentStep"], "Choose an audience");
    assert_eq!(question["progress"]["actor"], "owner");
    assert_eq!(question["progress"]["remaining"], json!(["Write"]));
    assert_eq!(
        rows(&question)
            .iter()
            .filter(|r| r["needsDecision"] == true)
            .count(),
        1
    );
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    drop(service);

    let service = restore(&store, &calls).await;
    assert_eq!(progress(&service, &agent).await, question);
    let answer = WorkflowResumeRequest {
        revision: paused.revision,
        action: WorkflowResumeAction::Answer,
        value: Some("The planning group".into()),
        acknowledge_uncertain: false,
    };
    service
        .resume_workflow(&agent, &flow.id, answer.clone())
        .await
        .unwrap();
    service
        .resume_workflow(&agent, &flow.id, answer)
        .await
        .unwrap();
    let answered = progress(&service, &agent).await;
    assert_eq!(checked(&answered), 1);
    assert_eq!(answered["progress"]["currentStep"], "Write");
    assert_eq!(answered["progress"]["actor"], "agent");
    assert_eq!(
        rows(&answered)
            .iter()
            .filter(|r| r["kind"] == "decision")
            .count(),
        1
    );
    assert!(!rows(&answered).iter().any(|r| r["needsDecision"] == true));
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    drop(service);

    let service = restore(&store, &calls).await;
    assert_eq!(progress(&service, &agent).await, answered);
    service.start().await.unwrap();
    let done = wait_status(&service, &agent, &flow.id, WorkflowStatus::Completed).await;
    service.shutdown().await;
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    assert_eq!(done.steps[0], paused.steps[0]);
    let final_view = progress(&service, &agent).await;
    assert_eq!(final_view["id"], id);
    assert_eq!(
        final_view["progress"]["originalRequest"],
        "Prepare a report for Jo"
    );
    assert_eq!(checked(&final_view), 2);
    assert_eq!(
        rows(&final_view)
            .iter()
            .filter(|r| r["kind"] == "job")
            .count(),
        2
    );
    assert_eq!(
        rows(&final_view)
            .iter()
            .filter(|r| r["kind"] == "run")
            .count(),
        2
    );
    let ids: std::collections::HashSet<_> = rows(&final_view)
        .iter()
        .map(|r| r["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids.len(), rows(&final_view).len());
    assert!(rows(&question)
        .iter()
        .all(|r| ids.contains(r["id"].as_str().unwrap())));
    assert!(final_view["progress"]["currentStep"].is_null());
    assert_eq!(
        progress(&restore(&store, &calls).await, &agent).await,
        final_view
    );
    let _ = std::fs::remove_file(path);
}

#[tokio::test]
async fn goal_activity_binds_only_the_creating_turn_and_rolls_back_the_entire_save() {
    use crate::runs::{RunRecord, RunStart};
    let (service, agent, path) = setup();
    add_chat(&service.runs, &agent, CHAT).await;
    let mut state = service.state.write().await;
    state
        .update_agent(
            &agent,
            serde_json::from_value(json!({
                "tools":[crate::tools::ToolRegistry::new().descriptor("create_workflow").unwrap()]
            }))
            .unwrap(),
        )
        .unwrap();
    let run = RunRecord::running(
        RunStart {
            agent_id: agent.clone(),
            session_id: CHAT.into(),
            source: RunSource::Web,
            source_ref: None,
            idempotency_key: None,
            text: "Write a two-step report".into(),
            model: "deterministic".into(),
            provider: None,
            parent_run_id: None,
        },
        now_ms(),
    );
    let link = RunLink {
        agent_id: agent.clone(),
        session_id: CHAT.into(),
        run_id: run.id.clone(),
    };
    state.runs.insert(run);
    let scope = goals::binding(&state, state.sessions.get(&agent, CHAT).unwrap()).unwrap();
    goals::apply(
        &mut state.sessions.get_mut(&agent, CHAT).unwrap().chat_goals,
        &scope,
        serde_json::from_value(json!({"action":"start","objective":"Report"})).unwrap(),
        &link.run_id,
        &uuid::Uuid::new_v4().to_string(),
        now_ms(),
    )
    .unwrap();
    let blocked = tempfile::tempdir().unwrap();
    state.set_control_plane_store(Some(ControlPlaneStoreConfig::Json(
        blocked.path().to_owned(),
    )));
    drop(state);
    assert!(service
        .create_workflow_from_run(link.clone(), input())
        .await
        .is_err());
    assert!(service.state.read().await.workflows.is_empty());
    assert_eq!(
        progress(&service, &agent).await["progress"]["links"],
        json!([])
    );
    service
        .state
        .write()
        .await
        .set_control_plane_store(Some(ControlPlaneStoreConfig::Json(path.clone())));
    let flow = service
        .create_workflow_from_run(link.clone(), input())
        .await
        .unwrap();
    let view = progress(&service, &agent).await;
    assert_eq!(
        view["progress"]["links"],
        json!([{"kind":"workflow","id":flow.id}])
    );
    let mut independent = input();
    independent.request_key = "owner-existing".into();
    let other = service
        .create_workflow(&agent, independent.clone())
        .await
        .unwrap();
    let replay = service
        .create_workflow_from_run(link, independent)
        .await
        .unwrap();
    assert_eq!(replay.id, other.id);
    assert_eq!(progress(&service, &agent).await, view);
    let _ = std::fs::remove_file(path);
}
