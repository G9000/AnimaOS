use super::*;
use crate::agent_runs::test_support::{
    accept_web, add_chat, companion_config, wait_for, ScriptedModel, Step,
};
use crate::control_plane_store::{load_control_plane_snapshot, ControlPlaneStoreConfig};
use crate::routes::personality::chat::{execute, Action};
use crate::runs::RunStatus;
use anima_core::{DataValue, ToolCall};

fn coordinator(state: &Arc<RwLock<DaemonState>>) -> AgentRunCoordinator {
    AgentRunCoordinator::new(state.clone(), Arc::new(tokio::sync::Semaphore::new(1)))
}

fn change(revision: &str) -> Action {
    Action::Change {
        revision: revision.into(),
        old_text: "legacy system".into(),
        new_text: "Dry humor".into(),
    }
}

#[tokio::test]
async fn personality_chat_applies_on_next_run_and_undo_survives_restart() {
    let dir = tempfile::tempdir().unwrap();
    let store = ControlPlaneStoreConfig::Json(dir.path().join("state.json"));
    let model = ScriptedModel::new(vec![]);
    let mut daemon = DaemonState::with_model_adapter(model.clone());
    daemon.set_control_plane_store(Some(store.clone()));
    let mut config = companion_config("Ada");
    let original = "Keep this.\r\nlegacy system\n";
    config.system = Some(original.into());
    let id = daemon.create_agent(config).unwrap().state.id;
    let state = Arc::new(RwLock::new(daemon));
    let runs = coordinator(&state);
    add_chat(&runs, &id, "chat").await;
    let read: Value = serde_json::from_str(
        &execute(runs.clone(), id.clone(), Action::Read {})
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(read["source"], "agent_config");
    assert_eq!(read["content"], original);
    let rev = read["revision"].as_str().unwrap();
    let DataValue::Object(args) = crate::tools::schema_data(
        json!({"action":"change", "revision":rev,"old_text":"legacy system","new_text":"Dry humor"}),
    ) else {
        unreachable!()
    };
    model.enqueue(Step::Tools(vec![ToolCall {
        id: "change".into(),
        name: "change_personality".into(),
        args,
    }]));
    model.enqueue(Step::Text(vec!["Saved"]));
    model.enqueue(Step::Text(vec!["Hello"]));
    for text in ["Use dry humor from now on", "Hello"] {
        let run = accept_web(&runs, &id, "chat", text).await;
        wait_for(&runs, &run, RunStatus::Completed).await;
    }
    let requests = model.requests();
    assert!(requests[0].system.contains("legacy system"));
    assert!(requests[1].system.contains("legacy system"));
    assert!(requests.last().unwrap().system.contains("Dry humor"));
    assert!(execute(runs.clone(), id.clone(), change(rev))
        .await
        .unwrap_err()
        .contains("again"));
    runs.shutdown().await;
    let mut restored = DaemonState::new();
    restored
        .restore_control_plane_snapshot(load_control_plane_snapshot(&store).await.unwrap().unwrap())
        .unwrap();
    restored.set_control_plane_store(Some(store));
    let app = router(Arc::new(RwLock::new(restored)), DaemonConfig::default());
    assert_eq!(
        view(&app, &id).await["content"],
        "Keep this.\r\nDry humor\n"
    );
    let denied = Request::builder()
        .method("POST")
        .uri(format!("/api/agents/{id}/personality/undo"))
        .body(Body::empty())
        .unwrap();
    assert!(!app
        .clone()
        .oneshot(denied)
        .await
        .unwrap()
        .status()
        .is_success());
    for status in [StatusCode::OK, StatusCode::CONFLICT] {
        let mut req = request(&id, "POST", Value::Null);
        *req.uri_mut() = format!("/api/agents/{id}/personality/undo")
            .parse()
            .unwrap();
        assert_eq!(app.clone().oneshot(req).await.unwrap().status(), status);
        assert_eq!(view(&app, &id).await["content"], original);
    }
}

#[tokio::test]
async fn personality_chat_refuses_later_settings_or_disk_edits() {
    for profile in [false, true] {
        let (fixture, state, id) = fixture("personality-undo", profile).await;
        state
            .write()
            .await
            .set_control_plane_store(Some(ControlPlaneStoreConfig::Json(
                fixture.root.join("store.json"),
            )));
        let path = fixture
            .root
            .join(crate::agent_files::profile_relative(&id))
            .join("SOUL.md");
        if profile {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, "legacy system\r\n").unwrap();
        }
        let runs = coordinator(&state);
        let app = router(state.clone(), DaemonConfig::default());
        let before = view(&app, &id).await;
        let result = execute(
            runs.clone(),
            id.clone(),
            change(before["revision"].as_str().unwrap()),
        )
        .await
        .unwrap();
        assert!(result.contains("next run"));
        let current = view(&app, &id).await;
        if profile {
            assert_eq!(current["content"], "Dry humor\r\n");
            std::fs::write(&path, "later").unwrap();
        } else {
            assert!(!fixture.root.join("SOUL.md").exists());
            assert_ok(
                app.clone()
                    .oneshot(request(
                        &id,
                        "PUT",
                        json!({"content":"later","revision":current["revision"]}),
                    ))
                    .await
                    .unwrap(),
            )
            .await;
        }
        assert!(execute(runs, id.clone(), Action::Undo {}).await.is_err());
        assert_eq!(view(&app, &id).await["content"], "later");
    }
}

#[tokio::test]
async fn personality_chat_refuses_shared_and_companion_sources() {
    let (fixture, state, id) = fixture("personality-shared", false).await;
    let path = fixture.root.join("SOUL.md");
    std::fs::write(&path, "legacy system").unwrap();
    let runs = coordinator(&state);
    assert!(execute(runs.clone(), id.clone(), change("rev"))
        .await
        .unwrap_err()
        .contains("Settings"));
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "legacy system");
    for (key, value) in [
        ("workspaceContext", json!({"mode":"companion"})),
        (
            "memoryProvider",
            json!({"version":1,"provider":"mother","connectionId":"connection","workspaceId":"workspace","generation":"generation","subject":"agent","publication":"selected","personaSource":"workspace","accessMode":"companion"}),
        ),
    ] {
        let mut config = companion_config("Bound");
        config
            .settings
            .as_mut()
            .unwrap()
            .additional
            .insert(key.into(), crate::tools::schema_data(value));
        state.write().await.restore_agent_config(&id, config);
        assert!(execute(runs.clone(), id.clone(), change("rev"))
            .await
            .unwrap_err()
            .contains("M.O.T.H.E.R"));
    }
}
