use super::*;

#[tokio::test]
async fn native_job_artifacts_keep_their_exact_paths_after_restart() {
    use crate::agent_runs::test_support::{companion_config, ScriptedModel, Step};
    use crate::control_plane_store::{load_control_plane_snapshot, ControlPlaneStoreConfig};
    use crate::skills::test_support::with_workspace;
    use anima_core::{DataValue, ToolCall};
    use std::{collections::BTreeMap, time::Duration};

    let temp = tempfile::tempdir().unwrap();
    let workspace = temp.path().join("workspace");
    std::fs::create_dir(&workspace).unwrap();
    let store = ControlPlaneStoreConfig::Json(temp.path().join("control-plane.json"));
    let outputs = [
        ("alpha/report.txt", "First result"),
        ("beta/report.txt", "Second result"),
    ];
    let model = ScriptedModel::new(
        outputs
            .into_iter()
            .flat_map(|(path, text)| {
                [
                    Step::Tools(vec![ToolCall {
                        id: "write-report".into(),
                        name: "write_file".into(),
                        args: BTreeMap::from([
                            ("file_path".into(), DataValue::String(path.into())),
                            ("content".into(), DataValue::String(text.into())),
                        ]),
                    }]),
                    Step::Text(vec!["Report complete."]),
                ]
            })
            .collect(),
    );
    let mut daemon = with_workspace(DaemonState::with_model_adapter(model), &workspace);
    daemon.set_control_plane_store(Some(store.clone()));
    let mut config = companion_config("Report producer");
    config.tools = Some(
        daemon
            .tool_registry
            .resolve_descriptors(["write_file"])
            .unwrap(),
    );
    let agent = daemon.create_agent(config).unwrap().state.id;
    let state = Arc::new(RwLock::new(daemon));
    let runs = crate::agent_runs::AgentRunCoordinator::new(
        state.clone(),
        Arc::new(tokio::sync::Semaphore::new(2)),
    );
    let service = crate::jobs::JobService::new(state.clone(), runs);
    service.start().await.unwrap();
    let mut job_ids = Vec::new();
    for (path, _) in outputs {
        let job = service
            .create(&agent, "Report", "Write report", path)
            .await
            .unwrap();
        let saved = tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let current = state.read().await.jobs[&job.id].clone();
                if !matches!(
                    current.status,
                    crate::jobs::AgentJobStatus::Queued | crate::jobs::AgentJobStatus::Running
                ) {
                    break current;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(
            saved.status,
            crate::jobs::AgentJobStatus::Completed,
            "{saved:?}"
        );
        let artifact = &saved.attempts[0].artifacts[0];
        assert_eq!(artifact.file.path, path);
        assert_eq!(
            state
                .read()
                .await
                .runs
                .get(&artifact.run_id)
                .unwrap()
                .source_ref,
            Some(format!("{}:1", job.id))
        );
        job_ids.push(job.id);
    }
    service.shutdown().await;
    let snapshot = load_control_plane_snapshot(&store).await.unwrap().unwrap();
    let mut restarted = DaemonState::new();
    restarted.restore_control_plane_snapshot(snapshot).unwrap();
    restarted.workspace_download_read_slots = Some(Arc::new(tokio::sync::Semaphore::new(2)));
    let app = router(Arc::new(RwLock::new(restarted)), DaemonConfig::default());
    let request = |owner: &str, job: &str, authorized: bool| {
        let builder = Request::builder()
            .uri(format!(
                "/api/agents/{owner}/jobs/{job}/attempts/1/artifacts/0"
            ))
            .header("host", "127.0.0.1:8080")
            .header("origin", "http://localhost:4200");
        let builder = if authorized {
            crate::routes::owner_test_support::authenticate(builder)
        } else {
            builder
        };
        builder.body(Body::empty()).unwrap()
    };
    for (id, (_, text)) in job_ids.iter().zip(outputs) {
        let response = app
            .clone()
            .oneshot(request(&agent, id, true))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["cache-control"], "no-store");
        let bytes = axum::body::to_bytes(response.into_body(), 1024)
            .await
            .unwrap();
        assert_eq!(bytes.as_ref(), text.as_bytes());
    }
    for (owner, authorized, status) in [
        (agent.as_str(), false, StatusCode::FORBIDDEN),
        ("another-agent", true, StatusCode::NOT_FOUND),
    ] {
        let response = app
            .clone()
            .oneshot(request(owner, &job_ids[0], authorized))
            .await
            .unwrap();
        assert_eq!(response.status(), status);
    }
    std::fs::remove_file(workspace.join(outputs[0].0)).unwrap();
    std::fs::write(workspace.join(outputs[1].0), "Changed result").unwrap();
    for (id, explanation) in job_ids
        .iter()
        .zip(["missing from the workspace", "changed since this attempt"])
    {
        let response = app
            .clone()
            .oneshot(request(&agent, id, true))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::CONFLICT);
        assert_eq!(response.headers()["cache-control"], "no-store");
        let body = axum::body::to_bytes(response.into_body(), 1024)
            .await
            .unwrap();
        assert!(std::str::from_utf8(&body).unwrap().contains(explanation));
    }
}

#[tokio::test]
async fn fp05_origin_runtime_http_review_binds_exact_displayed_output_pair() {
    use crate::control_plane_store::ControlPlaneStoreConfig;
    use sha2::{Digest, Sha256};
    let path = std::env::temp_dir().join(format!(
        "anima-origin-review-http-{}.json",
        uuid::Uuid::new_v4()
    ));
    let mut daemon = DaemonState::new();
    daemon.set_control_plane_store(Some(ControlPlaneStoreConfig::Json(path.clone())));
    let owner = daemon
        .create_agent(test_config("origin-review-http"))
        .unwrap()
        .state
        .id;
    let result = "Owner-visible exact aggregate";
    let digest = hex::encode(Sha256::digest(result.as_bytes()));
    let final_output = serde_json::json!({"generation":1,"sha256":digest,
        "outputs":[{"runId":"callback","replyMessageId":"reply","outputSha256":digest,
            "preview":result,"previewTruncated":false}]});
    let provenance = serde_json::json!({"launchRunId":"launch","childRunIds":["child"],"completionRunIds":["callback"],
        "disposition":"completed","reason":"Exact HTTP review fixture"});
    let job: crate::jobs::AgentJobRecord = serde_json::from_value(serde_json::json!({
        "id":"job_http_origin","agentId":owner,"title":"Review","prompt":"Bounded work",
        "requestKey":"origin-review","status":"completed","revision":2,"attempt":1,
        "createdAtMs":1,"updatedAtMs":4,"startedAtMs":2,"finishedAtMs":4,"result":result,
        "error":null,"maxAttempts":3,"requiresApproval":false,"approvedAtMs":null,"goalId":null,
        "finalOutput":final_output,"delegationEvidence":provenance,"attempts":[{"attempt":1,"status":"completed",
            "startedAtMs":2,"finishedAtMs":4,"result":result,"error":null,"resultTruncated":false,
            "review":null,"finalOutput":final_output,"delegationEvidence":provenance}]
    }))
    .unwrap();
    job.validate().unwrap();
    daemon.jobs.insert(job.id.clone(), job.clone());
    daemon.control_plane_persist_request().save().await.unwrap();
    let bytes = std::fs::read(&path).unwrap();
    let state = Arc::new(RwLock::new(daemon));
    let app = router(state.clone(), DaemonConfig::default());
    let uri = format!("/api/agents/{owner}/jobs/{}/review", job.id);
    for (variant, expected) in [
        ("partial_generation", StatusCode::BAD_REQUEST),
        ("partial_digest", StatusCode::BAD_REQUEST),
        ("missing", StatusCode::CONFLICT),
        ("stale", StatusCode::CONFLICT),
        ("exact", StatusCode::OK),
    ] {
        let mut body =
            serde_json::json!({"revision":2,"decision":"accepted","note":"Exact owner decision"});
        if variant != "missing" && variant != "partial_digest" {
            body["finalOutputGeneration"] =
                serde_json::json!(if variant == "stale" { 2 } else { 1 });
        }
        if variant != "missing" && variant != "partial_generation" {
            body["finalOutputSha256"] = serde_json::json!(digest);
        }
        let response = app
            .clone()
            .oneshot(
                crate::routes::owner_test_support::authenticate(
                    Request::builder()
                        .method("POST")
                        .uri(&uri)
                        .header("host", "127.0.0.1:8080")
                        .header("origin", "http://localhost:4200"),
                )
                .header("content-type", "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), expected, "{variant}");
        assert_eq!(response.headers()["cache-control"], "no-store");
        if variant != "exact" {
            assert_eq!(state.read().await.jobs[&job.id], job, "{variant}");
            assert_eq!(std::fs::read(&path).unwrap(), bytes, "{variant}");
        }
    }
    let saved = state.read().await.jobs[&job.id].clone();
    assert_eq!(
        saved.attempts[0]
            .review
            .as_ref()
            .unwrap()
            .final_output_generation,
        Some(1)
    );
    assert_eq!(
        saved.attempts[0]
            .review
            .as_ref()
            .unwrap()
            .final_output_sha256
            .as_deref(),
        Some(digest.as_str())
    );
    saved.validate().unwrap();
    std::fs::remove_file(path).unwrap();
}

#[tokio::test]
async fn goal_routes_authorize_before_body_and_lookup() {
    let app = router(
        Arc::new(RwLock::new(DaemonState::new())),
        DaemonConfig::default(),
    );
    for (method, path) in [
        ("GET", "/api/goals"),
        ("POST", "/api/goals"),
        ("GET", "/api/goals/missing/jobs"),
        ("POST", "/api/goals/missing/status"),
    ] {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(path)
                    .header("host", "127.0.0.1:8080")
                    .header("origin", "https://untrusted.example")
                    .body(Body::from("not json"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN, "{path}");
        assert_eq!(response.headers()["cache-control"], "no-store");
    }
}

#[tokio::test]
async fn job_supervision_http_requires_owner_revision_and_persists_decisions() {
    use crate::control_plane_store::{load_control_plane_snapshot, ControlPlaneStoreConfig};
    let path = std::env::temp_dir().join(format!(
        "anima-supervision-http-{}.json",
        uuid::Uuid::new_v4()
    ));
    let store = ControlPlaneStoreConfig::Json(path.clone());
    let mut daemon = DaemonState::new();
    daemon.set_control_plane_store(Some(store.clone()));
    let agent = daemon
        .create_agent(test_config("supervision-http"))
        .unwrap()
        .state
        .id;
    let state = Arc::new(RwLock::new(daemon));
    let app = router(state.clone(), DaemonConfig::default());
    let base = format!("/api/agents/{agent}/jobs");
    let request = |uri: &str, value: serde_json::Value| {
        crate::routes::owner_test_support::authenticate(
            Request::builder()
                .method("POST")
                .uri(uri)
                .header("host", "127.0.0.1:8080")
                .header("origin", "http://localhost:4200"),
        )
        .header("content-type", "application/json")
        .body(Body::from(value.to_string()))
        .unwrap()
    };
    let response = app
        .clone()
        .oneshot(request(
            &base,
            serde_json::json!({
                "title":"Proposal", "prompt":"Prepare a brief", "requestKey":"proposal",
                "maxAttempts":1, "requiresApproval":true
            }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let job: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(job["status"], "awaiting_approval");
    assert_eq!(job["maxAttempts"], 1);
    let id = job["id"].as_str().unwrap();
    let approve = format!("{base}/{id}/approve");
    let response = app
        .clone()
        .oneshot(request(&approve, serde_json::json!({"revision":99})))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::CONFLICT);
    assert_eq!(response.headers()["cache-control"], "no-store");
    let response = app
        .clone()
        .oneshot(request(
            &approve,
            serde_json::json!({"revision":job["revision"]}),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let saved = load_control_plane_snapshot(&store).await.unwrap().unwrap();
    assert_eq!(saved.jobs[0].status, crate::jobs::AgentJobStatus::Queued);
    // Model execution is covered by the service suite. Seed its settled result
    // here to verify the owner's HTTP review contract independently.
    let revision = {
        let mut state = state.write().await;
        let current = state.jobs.get_mut(id).unwrap();
        current.status = crate::jobs::AgentJobStatus::Completed;
        current.attempt = 1;
        current.started_at_ms = Some(current.updated_at_ms);
        current.finished_at_ms = Some(current.updated_at_ms);
        current.result = Some("Saved brief".into());
        current.revision
    };
    let review = format!("{base}/{id}/review");
    let response = app
        .clone()
        .oneshot(request(
            &review,
            serde_json::json!({
                "revision":revision,"decision":"changes_requested","note":""
            }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    let response = app
        .clone()
        .oneshot(request(
            &review,
            serde_json::json!({
                "revision":revision,"decision":"accepted","note":"Ready"
            }),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["cache-control"], "no-store");
    let output: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(output["attempts"][0]["result"], "Saved brief");
    assert_eq!(output["attempts"][0]["review"]["decision"], "accepted");
    let response = app.oneshot(request(&review, serde_json::json!({"revision":revision,"decision":"changes_requested","note":"Changed mind"}))).await.unwrap();
    assert_eq!(response.status(), StatusCode::CONFLICT);
    let saved = load_control_plane_snapshot(&store).await.unwrap().unwrap();
    let saved_json = serde_json::to_value(&saved.jobs[0]).unwrap();
    assert_eq!(saved_json["attempts"][0]["review"]["note"], "Ready");
    std::fs::remove_file(path).unwrap();
}

#[tokio::test]
async fn job_http_contract_persists_deduplicates_and_checks_revisions() {
    use crate::control_plane_store::{load_control_plane_snapshot, ControlPlaneStoreConfig};
    let path = std::env::temp_dir().join(format!("anima-job-http-{}.json", uuid::Uuid::new_v4()));
    let config = ControlPlaneStoreConfig::Json(path.clone());
    let mut daemon = DaemonState::new();
    daemon.set_control_plane_store(Some(config.clone()));
    let agent = daemon
        .create_agent(test_config("job-http"))
        .unwrap()
        .state
        .id;
    let app = router(Arc::new(RwLock::new(daemon)), DaemonConfig::default());
    let base = format!("/api/agents/{agent}/jobs");
    let request = |method: &str, uri: &str, body: serde_json::Value| {
        crate::routes::owner_test_support::authenticate(
            Request::builder()
                .method(method)
                .uri(uri)
                .header("host", "127.0.0.1:8080")
                .header("origin", "http://localhost:4200"),
        )
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
    };
    let payload = serde_json::json!({"title":"Brief", "prompt":"Write brief", "requestKey":"one"});
    let response = app
        .clone()
        .oneshot(request("POST", &base, payload.clone()))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["cache-control"], "no-store");
    let job: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(job["status"], "queued");
    let response = app
        .clone()
        .oneshot(request("POST", &base, payload))
        .await
        .unwrap();
    let duplicate: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(duplicate["id"], job["id"]);
    let saved = load_control_plane_snapshot(&config).await.unwrap().unwrap();
    assert_eq!(saved.jobs.len(), 1);
    let cancel = format!("{base}/{}/cancel", job["id"].as_str().unwrap());
    let stale = app
        .clone()
        .oneshot(request(
            "POST",
            &cancel,
            serde_json::json!({"revision":999}),
        ))
        .await
        .unwrap();
    assert_eq!(stale.status(), StatusCode::CONFLICT);
    let response = app
        .clone()
        .oneshot(request(
            "POST",
            &cancel,
            serde_json::json!({"revision":job["revision"]}),
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let response = app
        .oneshot(request("GET", &base, serde_json::Value::Null))
        .await
        .unwrap();
    let list: serde_json::Value = serde_json::from_slice(
        &axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(list["jobs"][0]["status"], "cancelled");
    std::fs::remove_file(path).unwrap();
}

#[tokio::test]
async fn job_routes_authorize_before_parsing_or_agent_lookup() {
    let app = router(
        Arc::new(RwLock::new(DaemonState::new())),
        DaemonConfig::default(),
    );
    for (method, path) in [
        ("GET", "/api/agents/missing/jobs"),
        ("POST", "/api/agents/missing/jobs"),
        ("POST", "/api/agents/missing/jobs/missing/retry"),
        ("POST", "/api/agents/missing/jobs/missing/cancel"),
        ("POST", "/api/agents/missing/jobs/missing/approve"),
        ("POST", "/api/agents/missing/jobs/missing/review"),
    ] {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(path)
                    .header("host", "127.0.0.1:8080")
                    .header("origin", "https://untrusted.example")
                    .body(Body::from("not valid json"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN, "{path}");
    }
}

#[tokio::test]
async fn job_queue_requires_persistence_and_does_not_invoke_an_agent() {
    let mut daemon = DaemonState::new();
    let agent = daemon.create_agent(test_config("job-owner")).unwrap();
    let state = Arc::new(RwLock::new(daemon));
    let app = router(state.clone(), DaemonConfig::default());
    let response = app.oneshot(crate::routes::owner_test_support::authenticate(Request::builder().method("POST")
        .uri(format!("/api/agents/{}/jobs", agent.state.id))
        .header("host", "127.0.0.1:8080").header("origin", "http://localhost:4200")
    )
        .header("content-type", "application/json")
        .body(Body::from(r#"{"title":"First brief","prompt":"Prepare a product brief","requestKey":"first-brief"}"#)).unwrap())
        .await.unwrap();
    assert_eq!(response.status(), StatusCode::CONFLICT);
    assert_eq!(response.headers()["cache-control"], "no-store");
    assert_eq!(
        state
            .read()
            .await
            .get_agent(&agent.state.id)
            .unwrap()
            .messages
            .len(),
        0
    );
}
