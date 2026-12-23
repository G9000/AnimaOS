use super::*;
use crate::agent_runs::test_support::{
    calculate_call, chat_request, wait_for, ScriptedModel, Step,
};
use crate::agent_runs::AcceptedRun;
use crate::control_plane_store::load_control_plane_snapshot;
use crate::runs::RunStatus;
use crate::sessions::test_support::within;

#[tokio::test]
async fn interrupted_mcp_change_is_not_repeated_after_durable_restart() {
    let change = prepare_external_tool(
        "apply_change",
        "Apply a synthetic external change",
        json!({
            "type": "object",
            "properties": {"value": {"type": "string"}},
            "required": ["value"],
            "additionalProperties": false
        }),
        None,
    )
    .unwrap();
    let factory = Arc::new(FakeFactory {
        discovery_descriptor: Arc::new(StdMutex::new(Some(change))),
        hold_calls: AtomicBool::new(true),
        ..Default::default()
    });
    let f = Fixture::with_factory(PolicyAction::Allow, factory.clone(), None, |_| {}).await;
    let agent = &f.agent.id;
    let first = ScriptedModel::new(vec![Step::Tools(vec![f.call("apply")])]);
    {
        let mut state = f.state.write().await;
        state.runs.remove(&f.run.run_id);
        state.model_adapter = first.clone();
        let mut config = f.agent.config.clone();
        config.tools.as_mut().unwrap().push(
            crate::tools::ToolRegistry::new()
                .descriptor("calculate")
                .unwrap(),
        );
        state.restore_agent_config(agent, config);
    }
    let session = factory.last_session.lock().unwrap().clone().unwrap();
    let worker = {
        let coordinator = f.coordinator.clone();
        let request = chat_request(agent, "chat:resume-change", "Apply the requested change");
        tokio::spawn(async move { coordinator.run(request).await })
    };
    within(
        "synthetic peer accepted the change",
        session.entered.acquire(),
    )
    .await
    .unwrap()
    .forget();
    assert!(first.configs()[0].allows_tool(&f.alias));
    assert_eq!(factory.calls.load(Ordering::SeqCst), 1);

    // Read the durable crash point while the peer is withholding its response.
    // Shutting down the first coordinator afterwards cannot settle this copy.
    let store = ControlPlaneStoreConfig::Json(f.folder.path().join("control-plane.json"));
    let snapshot = load_control_plane_snapshot(&store).await.unwrap().unwrap();
    let source = snapshot
        .runs
        .iter()
        .find(|r| r.session_id == "chat:resume-change")
        .unwrap()
        .clone();
    assert_eq!(source.action_receipts.len(), 1);
    assert_eq!(source.action_receipts[0].name, f.alias);
    assert_eq!(source.action_receipts[0].status, ActionStatus::Started);
    f.coordinator.stop_run(agent, &source.id).await.unwrap();
    within("interrupted worker stops", worker)
        .await
        .unwrap()
        .unwrap();
    f.manager.shutdown().await;

    factory.hold_calls.store(false, Ordering::SeqCst);
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![calculate_call("inspect", "6*7")]),
        Step::Tools(vec![f.call("attempt-duplicate")]),
        Step::Text(vec!["The earlier change needs verification"]),
    ]);
    let mut daemon = DaemonState::with_model_adapter(model.clone());
    let restored = ControlPlaneStoreConfig::Json(f.folder.path().join("restored.json"));
    daemon.set_control_plane_store(Some(restored.clone()));
    daemon.restore_control_plane_snapshot(snapshot).unwrap();
    let publication = daemon.mcp_publication.clone();
    let state = Arc::new(RwLock::new(daemon));
    let manager = McpManager::new(
        Arc::downgrade(&state),
        Arc::new(Mutex::new(())),
        publication,
        factory.clone(),
    );
    state.write().await.mcp_manager = Some(manager.clone());
    let coordinator = AgentRunCoordinator::new(state.clone(), Arc::new(Semaphore::new(4)))
        .with_mcp(manager.clone());
    let row = manager.get(agent, &f.connection_id).await.unwrap();
    manager
        .connect(agent, &f.connection_id, row.record.version)
        .await
        .unwrap();
    assert!(manager
        .ready_descriptors(agent)
        .iter()
        .any(|t| t.name == f.alias));
    coordinator.auto_recover_unstarted().await;
    let view = coordinator
        .recovery_summary(agent, &source.id)
        .await
        .unwrap();
    assert!(view.eligible && view.review_required);
    assert_eq!(view.unknown_action_count, 1);
    let resume = |reviewed| {
        coordinator.continue_recovery(
            agent.clone(),
            source.id.clone(),
            view.fingerprint.clone(),
            reviewed,
        )
    };
    assert!(resume(false).await.is_err());
    assert!(model.requests().is_empty());
    let AcceptedRun::Created(child) = resume(true).await.unwrap() else {
        panic!("expected one reviewed continuation");
    };
    wait_for(&coordinator, &child.id, RunStatus::Completed).await;
    assert!(matches!(resume(true).await.unwrap(), AcceptedRun::Replayed(r) if r.id == child.id));
    assert_eq!(factory.calls.load(Ordering::SeqCst), 1);
    assert_eq!(
        model.requests().len(),
        3,
        "inspect, try the duplicate, finish"
    );
    assert!(model.configs().iter().all(|c| !c.allows_tool(&f.alias)));
    manager.shutdown().await;

    let durable = load_control_plane_snapshot(&restored)
        .await
        .unwrap()
        .unwrap();
    let original = durable.runs.iter().find(|r| r.id == source.id).unwrap();
    assert_eq!(original.status, RunStatus::Interrupted);
    assert_eq!(original.action_receipts, source.action_receipts);
    assert_eq!(
        original.recovery.as_ref().unwrap().continuation_run_id,
        child.id
    );
    let continuation = durable.runs.iter().find(|r| r.id == child.id).unwrap();
    let successful: Vec<_> = continuation
        .action_receipts
        .iter()
        .filter(|r| r.status == ActionStatus::Succeeded)
        .map(|r| r.name.as_str())
        .collect();
    assert_eq!(successful, ["calculate"]);
}
