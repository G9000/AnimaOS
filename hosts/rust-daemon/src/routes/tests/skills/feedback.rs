use super::*;
use crate::runs::{RunRecord, RunSource, RunStart, RunStatus};
use crate::sessions::{SessionKind, SessionOrigin, SessionRecord, TitleSource};
use crate::skills::test_support::{content, service};
use crate::skills::ProposedBy;

const CHAT: &str = "chat:feedback";

fn companion(state: &mut DaemonState, name: &str) -> String {
    let mut config = crate::agent_runs::test_support::companion_config(name);
    config.tools = Some(
        crate::tools::ToolRegistry::new()
            .resolve_descriptors(["load_skill"])
            .unwrap(),
    );
    let agent = state.create_agent(config).unwrap().state.id;
    state.sessions.insert(SessionRecord::new(
        &agent,
        CHAT,
        SessionKind::Chat,
        SessionOrigin::Api,
        "Review skills".into(),
        TitleSource::FirstMessage,
        1,
    ));
    agent
}

async fn turn(state: &Arc<RwLock<DaemonState>>, agent: &str, slugs: &[&str]) -> String {
    let mut run = RunRecord::running(
        RunStart {
            agent_id: agent.into(),
            session_id: CHAT.into(),
            source: RunSource::Api,
            source_ref: None,
            idempotency_key: None,
            text: "Private transcript body".into(),
            model: "fixture".into(),
            provider: None,
            parent_run_id: None,
        },
        anima_core::primitives::now_millis(),
    );
    state.write().await.runs.insert(run.clone());
    let skills = service(state);
    for slug in slugs {
        let loaded = skills.load_slug(slug).await.unwrap();
        skills
            .record_use(
                &loaded,
                ProposedBy {
                    agent_id: agent.into(),
                    session_id: CHAT.into(),
                    run_id: run.id.clone(),
                },
            )
            .await
            .unwrap();
    }
    run.finish(
        RunStatus::Completed,
        None,
        anima_core::primitives::now_millis(),
    );
    let mut guard = state.write().await;
    crate::skills::experience::settle_registry_run(&mut guard.skills, &run);
    guard.runs.insert(run.clone());
    run.id
}

fn url(agent: &str, run: &str) -> String {
    format!("/api/agents/{agent}/runs/{run}/skill-feedback")
}

async fn ok(app: &axum::Router, method: &str, uri: &str, body: Option<Value>) -> Value {
    let result = send(app, method, uri, body).await;
    assert_eq!(result.status(), StatusCode::OK, "{method} {uri}");
    assert_eq!(result.headers()["cache-control"], "no-store");
    json_body(result).await
}

#[tokio::test]
async fn skill_feedback_preserves_correction_across_attestation_and_discards_private_text() {
    let (state, _) = daemon("feedback-attest");
    let agent = companion(&mut *state.write().await, "Owner");
    let (record, _) = service(&state)
        .save("notes", content("Notes"))
        .await
        .unwrap();
    let run = turn(&state, &agent, &["notes"]).await;
    let app = router(state.clone(), DaemonConfig::default());
    let mut body = json!({"agentId":agent, "sessionId":CHAT, "runId":run,
        "version":record.approved_hash, "corrected":true});
    let uri = "/api/skills/notes/feedback";
    ok(&app, "POST", uri, Some(body.clone())).await;
    body["corrected"] = json!(false);
    body["verifiedEvidence"] = json!("Private output that must never be copied");
    ok(&app, "POST", uri, Some(body)).await;
    let report = ok(&app, "GET", "/api/skills/notes/learning", None).await;
    assert_eq!(report["versions"][0]["corrected"], 1);
    assert_eq!(report["versions"][0]["ownerAttested"], 1);
    assert_eq!(report["versions"][0]["verified"], 0);
    assert!(!report.to_string().contains("Private"));
    let snapshot = serde_json::to_string(&state.read().await.control_plane_snapshot()).unwrap();
    assert!(!snapshot.contains("Private output"));
    let view = ok(&app, "GET", &url(&agent, &run), None).await;
    assert_eq!(view["diagnosis"]["kind"], "conflicting_feedback");
    assert_eq!(view["reviews"].as_array().unwrap().len(), 1);
    assert_eq!(view["observations"][0]["ownerAttested"], true);
    assert!(!view.to_string().contains("Private"));
}

#[tokio::test]
async fn skill_feedback_retains_the_chosen_version_and_unattributed_correction_across_restart() {
    let (state, _) = daemon("feedback-restart");
    let agent = companion(&mut *state.write().await, "Owner");
    let skills = service(&state);
    let (old, _) = skills.save("notes", content("Notes")).await.unwrap();
    skills.save("tasks", content("Tasks")).await.unwrap();
    let run = turn(&state, &agent, &["tasks", "notes"]).await;
    let (new, _) = skills.save("notes", content("Revised")).await.unwrap();
    let newer_run = turn(&state, &agent, &["notes"]).await;
    let later = turn(&state, &agent, &[]).await;
    let uri = url(&agent, &run);
    let app = router(state.clone(), DaemonConfig::default());
    let view = ok(&app, "GET", &uri, None).await;
    assert_eq!(view["observations"].as_array().unwrap().len(), 2);
    assert_eq!(view["reviews"], json!([]));
    let unknown = json!({"sessionId":CHAT, "skill":null});
    let view = ok(&app, "POST", &uri, Some(unknown.clone())).await;
    assert!(view["reviews"][0]["skill"].is_null());
    assert!(view["observations"]
        .as_array()
        .unwrap()
        .iter()
        .all(|o| o["corrected"] == false));
    let chosen = json!({"slug":"notes","version":old.approved_hash});
    let correction = json!({"sessionId":CHAT,"skill":chosen,"sourceRunId":later});
    let view = ok(&app, "POST", &uri, Some(correction.clone())).await;
    let reviews = &view["reviews"];
    assert_eq!(reviews.as_array().unwrap().len(), 2);
    assert_eq!(reviews[1]["sourceRunId"], later);
    assert_eq!(reviews[1]["skill"], chosen);
    assert_eq!(reviews[1]["stale"], true);
    assert_eq!(reviews[1]["requiresComparison"], true);
    assert!(!view.to_string().contains("Private"));
    let other = ok(&app, "GET", &url(&agent, &newer_run), None).await;
    assert_eq!(other["observations"][0]["version"], new.approved_hash);
    assert_eq!(other["observations"][0]["corrected"], false);
    assert_eq!(other["reviews"], json!([]));
    let snapshot = serde_json::to_vec(&state.read().await.control_plane_snapshot()).unwrap();
    let mut restored = DaemonState::new();
    restored
        .restore_control_plane_snapshot(serde_json::from_slice(&snapshot).unwrap())
        .unwrap();
    let restarted = router(Arc::new(RwLock::new(restored)), DaemonConfig::default());
    for retry in [unknown, correction] {
        let replay = ok(&restarted, "POST", &uri, Some(retry)).await;
        assert_eq!(replay["reviews"], *reviews);
    }
    let changed = json!({"sessionId":CHAT,"skill":null,"sourceRunId":later});
    assert_eq!(
        send(&restarted, "POST", &uri, Some(changed)).await.status(),
        StatusCode::CONFLICT
    );
}

#[tokio::test]
async fn skill_feedback_denies_foreign_fabricated_and_revoked_observations() {
    let (state, root) = daemon("feedback-scope");
    let agent = companion(&mut *state.write().await, "First");
    let other = companion(&mut *state.write().await, "Second");
    let (record, _) = service(&state)
        .save("notes", content("Notes"))
        .await
        .unwrap();
    let run = turn(&state, &agent, &["notes"]).await;
    let foreign = turn(&state, &other, &["notes"]).await;
    let uri = url(&agent, &run);
    let app = router(state.clone(), DaemonConfig::default());
    let input = json!({"sessionId":CHAT,"skill":{"slug":"notes","version":record.approved_hash}});
    for (method, body) in [("GET", None), ("POST", Some(input.clone()))] {
        let denied = app
            .clone()
            .oneshot(request(
                method,
                &uri,
                "https://untrusted.example",
                body.clone(),
            ))
            .await
            .unwrap();
        assert_eq!(denied.status(), StatusCode::FORBIDDEN);
        let denied = send(&app, method, &url(&other, &run), body).await;
        assert_eq!(denied.status(), StatusCode::NOT_FOUND);
    }
    for invalid in [
        json!({"sessionId":"chat:other","skill":input["skill"]}),
        json!({"sessionId":CHAT,"skill":{"slug":"notes","version":"0".repeat(64)}}),
        json!({"sessionId":CHAT,"skill":{"slug":"invented","version":record.approved_hash}}),
        json!({"sessionId":CHAT,"skill":input["skill"],"sourceRunId":foreign}),
        json!({"sessionId":CHAT,"skill":input["skill"],"sourceRunId":"invented"}),
    ] {
        assert!(matches!(
            send(&app, "POST", &uri, Some(invalid)).await.status(),
            StatusCode::CONFLICT | StatusCode::NOT_FOUND
        ));
    }
    assert_eq!(
        send(
            &app,
            "POST",
            &uri,
            Some(json!({"sessionId":CHAT,"independentlyVerified":true}))
        )
        .await
        .status(),
        StatusCode::BAD_REQUEST
    );
    let before = ok(&app, "GET", &uri, None).await;
    assert_eq!(before["reviews"], json!([]));
    ok(&app, "POST", &uri, Some(input.clone())).await;
    let other_view = ok(&app, "GET", &url(&other, &foreign), None).await;
    assert_eq!(other_view["reviews"], json!([]));
    assert_eq!(other_view["observations"][0]["corrected"], false);
    let profile =
        crate::control_plane_store::ControlPlaneStoreConfig::Json(root.join("another-owner.json"));
    state.write().await.set_control_plane_store(Some(profile));
    assert_eq!(
        send(&app, "GET", &uri, None).await.status(),
        StatusCode::CONFLICT
    );
    assert_eq!(
        send(&app, "POST", &uri, Some(input.clone())).await.status(),
        StatusCode::CONFLICT
    );
    state.write().await.set_control_plane_store(None);
    state
        .write()
        .await
        .runs
        .get_mut(&run)
        .unwrap()
        .system_followup = Some(true);
    assert_eq!(
        send(&app, "GET", &uri, None).await.status(),
        StatusCode::CONFLICT
    );
    state
        .write()
        .await
        .runs
        .get_mut(&run)
        .unwrap()
        .system_followup = Some(false);
    state.write().await.workspace.as_mut().unwrap().root_path = temp_workspace("foreign");
    assert_eq!(
        send(&app, "POST", &uri, Some(input.clone())).await.status(),
        StatusCode::CONFLICT
    );
    assert!(!json_body(send(&app, "GET", &uri, None).await)
        .await
        .to_string()
        .contains(&record.approved_hash));
    state.write().await.workspace.as_mut().unwrap().root_path = root;
    ok(
        &app,
        "PATCH",
        "/api/skills/notes",
        Some(json!({"enabled":false})),
    )
    .await;
    assert_eq!(
        send(&app, "POST", &uri, Some(input.clone())).await.status(),
        StatusCode::CONFLICT
    );
    ok(
        &app,
        "PATCH",
        "/api/skills/notes",
        Some(json!({"enabled":true})),
    )
    .await;
    state
        .write()
        .await
        .sessions
        .get_mut(&agent, CHAT)
        .unwrap()
        .clear_generation += 1;
    assert_eq!(
        send(&app, "POST", &uri, Some(input)).await.status(),
        StatusCode::CONFLICT
    );
    let report = ok(&app, "GET", "/api/skills/notes/learning", None).await;
    assert!(!report.to_string().contains(&run));
}

#[tokio::test]
async fn skill_feedback_uses_mirrored_history_and_rechecks_the_whole_package_on_read() {
    let (state, root) = daemon("feedback-mirror");
    let agent = companion(&mut *state.write().await, "Owner");
    let app = router(state.clone(), DaemonConfig::default());
    let mut input = notes();
    input["files"] = json!([{"path":"data.txt","content":"private file content"}]);
    let saved = json_body(send(&app, "PUT", "/api/skills/notes", Some(input)).await).await;
    let hash = &saved["skill"]["approvedHash"];
    let run = turn(&state, &agent, &["notes"]).await;
    let record = state.write().await.runs.remove(&run).unwrap();
    let history = state.read().await.history.store();
    history.upsert_runs(&[record]).await.unwrap();
    let uri = url(&agent, &run);
    let body = json!({"sessionId":CHAT,"skill":{"slug":"notes","version":hash}});
    let (a, b) = tokio::join!(
        ok(&app, "POST", &uri, Some(body.clone())),
        ok(&app, "POST", &uri, Some(body.clone()))
    );
    assert_eq!(a["reviews"], b["reviews"]);
    assert_eq!(a["reviews"].as_array().unwrap().len(), 1);
    assert_eq!(a["reviews"][0]["stale"], false);
    std::fs::write(root.join("skills/notes/data.txt"), "changed on disk").unwrap();
    let updated = ok(&app, "GET", &uri, None).await;
    assert_eq!(updated["diagnosis"]["kind"], "changed_base");
    assert_eq!(updated["reviews"][0]["stale"], true);
    assert_eq!(updated["reviews"][0]["requiresComparison"], true);
    assert!(!updated.to_string().contains("private file"));
}

#[tokio::test]
async fn wrong_skill_is_durable_discovery_feedback_and_never_a_procedure_fault() {
    let (state, _) = daemon("discovery-feedback");
    let agent = companion(&mut *state.write().await, "Owner");
    let (record, _) = service(&state)
        .save("notes", content("Notes"))
        .await
        .unwrap();
    let run = turn(&state, &agent, &["notes"]).await;
    let uri = url(&agent, &run);
    let app = router(state.clone(), DaemonConfig::default());
    let forged = json!({"sessionId":CHAT,"skill":null,"reason":"procedural_error"});
    assert_eq!(
        send(&app, "POST", &uri, Some(forged)).await.status(),
        StatusCode::BAD_REQUEST
    );
    let body = json!({"sessionId":CHAT,"skill":{"slug":"notes","version":record.approved_hash},"reason":"wrong_skill"});
    let view = ok(&app, "POST", &uri, Some(body.clone())).await;
    assert_eq!(view["diagnosis"]["action"], "discovery_feedback");
    assert_eq!(view["reviews"][0]["reason"], "wrong_skill");
    assert_eq!(view["observations"][0]["corrected"], false);
    let snapshot = serde_json::to_vec(&state.read().await.control_plane_snapshot()).unwrap();
    let mut restored = DaemonState::new();
    restored
        .restore_control_plane_snapshot(serde_json::from_slice(&snapshot).unwrap())
        .unwrap();
    let restarted = router(Arc::new(RwLock::new(restored)), DaemonConfig::default());
    assert_eq!(ok(&restarted, "POST", &uri, Some(body)).await, view);
    assert_eq!(ok(&restarted, "GET", &uri, None).await, view);
    let report = ok(&restarted, "GET", "/api/skills/notes/learning", None).await;
    assert_eq!(report["versions"][0]["wrongSkill"], 1);
    assert_eq!(report["versions"][0]["corrected"], 0);
}

#[tokio::test]
async fn an_attestation_alone_cannot_certify_an_unrelated_command() {
    use crate::runs::{ActionDurability, ActionReceipt, ActionStatus};
    let (state, _) = daemon("attested-command");
    let agent = companion(&mut *state.write().await, "Owner");
    let (record, _) = service(&state)
        .save("notes", content("Notes"))
        .await
        .unwrap();
    let app = router(state.clone(), DaemonConfig::default());
    for (command, demonstrated) in [("cargo check", true), ("cargo test", false)] {
        let id = turn(&state, &agent, &["notes"]).await;
        {
            let mut guard = state.write().await;
            let run = guard.runs.get_mut(&id).unwrap();
            run.input.text = "Correction: replace 'Do Notes.' with 'Run cargo check.'".into();
            run.action_receipts.push(ActionReceipt {
                tool_call_id: "check".into(),
                name: "bash".into(),
                status: ActionStatus::Succeeded,
                started_at_ms: run.finished_at_ms.unwrap(),
                finished_at_ms: run.finished_at_ms,
                duration_ms: Some(0),
                arguments_preview: json!({"command": command}).to_string(),
                arguments_truncated: false,
                result_preview: Some("Private result".into()),
                result_truncated: false,
                job_artifact: None,
                durability: ActionDurability::Persistent,
            });
        }
        let uri = url(&agent, &id);
        let before = ok(&app, "GET", &uri, None).await;
        assert_eq!(before["diagnosis"]["kind"], "insufficient_evidence");
        ok(
            &app,
            "POST",
            "/api/skills/notes/feedback",
            Some(json!({
                "agentId": agent, "sessionId": CHAT, "runId": id,
                "version": record.approved_hash, "ownerAttested": true
            })),
        )
        .await;
        let view = ok(&app, "GET", &uri, None).await;
        assert_eq!(
            view["diagnosis"]["kind"] == "procedural_error",
            demonstrated
        );
        if demonstrated {
            assert_eq!(
                view["diagnosis"]["proof"]["anchors"],
                json!(["receipt:check"])
            );
            assert!(view["diagnosis"]["proof"]["reportSha256"].is_null());
        }
        assert!(!view.to_string().contains("Private"));
        assert!(!view.to_string().contains(command));
    }
}

#[tokio::test]
async fn an_attributed_correction_cannot_retarget_a_different_skill_in_the_later_turn() {
    use crate::learning::diagnosis::DiagnosisKind;
    let (state, root) = daemon("linked-skill-review");
    let agent = companion(&mut *state.write().await, "Owner");
    let skills = service(&state);
    let (old, _) = skills.save("notes", content("Notes")).await.unwrap();
    skills.save("tasks", content("Tasks")).await.unwrap();
    let run = turn(&state, &agent, &["notes"]).await;
    let later = turn(&state, &agent, &["tasks"]).await;
    let app = router(state.clone(), DaemonConfig::default());
    ok(&app, "POST", &url(&agent,&run), Some(json!({
        "sessionId":CHAT, "skill":{"slug":"notes","version":old.approved_hash}, "sourceRunId":later
    }))).await;
    let source = state.read().await.runs.get(&later).unwrap().clone();
    let feedback = crate::skills::feedback::for_review(&state, root, &source)
        .await
        .unwrap();
    assert_eq!(feedback.diagnosis.kind, DiagnosisKind::Ambiguous);
    assert!(feedback.diagnosis.proof.is_none());
}

#[tokio::test]
async fn failure_diagnosis_reports_setup_denial_and_safe_retry_limits_without_tool_output() {
    use crate::runs::{ActionDurability, ActionReceipt, ActionStatus};
    for (name, message, attempt, kind, action) in [
        (
            "read_file",
            "File not found: private.txt",
            0,
            "missing_prerequisite",
            "explain_setup",
        ),
        (
            "read_file",
            crate::approvals::DENIED_BY_POLICY,
            0,
            "denied",
            "respect_denial",
        ),
        (
            "connected_search",
            "HTTP 503 Service Unavailable",
            0,
            "transient_outage",
            "retry_safe_read",
        ),
        (
            "connected_search",
            "HTTP 503 Service Unavailable",
            crate::runs::recovery::MAX_RECOVERY_ATTEMPTS,
            "transient_outage",
            "report_outage",
        ),
        (
            "mail_send_message",
            "HTTP 503 Service Unavailable",
            0,
            "unknown_outcome",
            "reconcile_first",
        ),
        (
            "read_file",
            "private unsupported error",
            0,
            "insufficient_evidence",
            "review",
        ),
    ] {
        let (state, _) = daemon("skill-failures");
        let agent = companion(&mut *state.write().await, "Owner");
        service(&state)
            .save("notes", content("Notes"))
            .await
            .unwrap();
        let app = router(state.clone(), DaemonConfig::default());
        let id = turn(&state, &agent, &["notes"]).await;
        {
            let mut guard = state.write().await;
            let scope = anima_core::execution_limits::ExecutionScope::new(
                id.clone(),
                id.clone(),
                Default::default(),
                anima_core::primitives::now_millis(),
            )
            .unwrap();
            guard
                .execution_budgets
                .run_scopes
                .insert(id.clone(), id.clone());
            guard.execution_budgets.scopes.insert(id.clone(), scope);
            let run = guard.runs.get_mut(&id).unwrap();
            run.recovery_attempt = attempt;
            run.action_receipts.push(ActionReceipt {
                tool_call_id: "act".into(),
                name: name.into(),
                status: ActionStatus::Failed,
                started_at_ms: run.created_at_ms,
                finished_at_ms: run.finished_at_ms,
                duration_ms: Some(0),
                arguments_preview: "private arguments".into(),
                arguments_truncated: false,
                result_preview: Some(message.into()),
                result_truncated: false,
                job_artifact: None,
                durability: ActionDurability::Persistent,
            });
        }
        let view = ok(&app, "GET", &url(&agent, &id), None).await;
        assert_eq!(view["diagnosis"]["kind"], kind, "{name} {message}");
        assert_eq!(view["diagnosis"]["action"], action);
        if action == "retry_safe_read" {
            let mut guard = state.write().await;
            let scope = guard.execution_budgets.scopes.get_mut(&id).unwrap();
            assert!(scope.reservations.is_empty());
            scope.deadline_at_ms = 1;
            drop(guard);
            let expired = ok(&app, "GET", &url(&agent, &id), None).await;
            assert_eq!(expired["diagnosis"]["action"], "report_outage");
        }
        assert!(!view["diagnosis"]["reason"].as_str().unwrap().is_empty());
        assert!(!view.to_string().contains("private"));
        assert_eq!(
            state
                .read()
                .await
                .runs
                .get(&id)
                .unwrap()
                .action_receipts
                .len(),
            1
        );
    }
}

#[tokio::test]
async fn diagnosis_prioritizes_an_interrupted_external_write_over_an_outage() {
    use crate::runs::{ActionDurability, ActionReceipt, ActionStatus};
    let (state, _) = daemon("uncertain-skill-outcome");
    let agent = companion(&mut *state.write().await, "Owner");
    service(&state)
        .save("notes", content("Notes"))
        .await
        .unwrap();
    let id = turn(&state, &agent, &["notes"]).await;
    {
        let mut guard = state.write().await;
        let run = guard.runs.get_mut(&id).unwrap();
        run.status = RunStatus::Interrupted;
        run.action_receipts.push(ActionReceipt {
            tool_call_id: "send".into(),
            name: "mail_send_message".into(),
            status: ActionStatus::Started,
            started_at_ms: run.created_at_ms,
            finished_at_ms: None,
            duration_ms: None,
            arguments_preview: "private message".into(),
            arguments_truncated: false,
            result_preview: None,
            result_truncated: false,
            job_artifact: None,
            durability: ActionDurability::Persistent,
        });
        let mut record = guard.skills.get("notes").unwrap().clone();
        record.experiences[0].status = anima_core::skill_learning::SkillUseStatus::Cancelled;
        guard.skills.put(record).unwrap();
    }
    let app = router(state.clone(), DaemonConfig::default());
    let view = ok(
        &app,
        "POST",
        &url(&agent, &id),
        Some(json!({"sessionId":CHAT,"skill":null,"reason":"transient_outage"})),
    )
    .await;
    assert_eq!(view["diagnosis"]["kind"], "unknown_outcome");
    assert_eq!(view["diagnosis"]["action"], "reconcile_first");
    assert!(!view.to_string().contains("private"));
    let guard = state.read().await;
    let run = guard.runs.get(&id).unwrap();
    assert_eq!(run.action_receipts.len(), 1);
    assert!(run.recovery.is_none());
    assert!(guard.skills.pending_drafts().is_empty());
}

#[tokio::test]
async fn skill_feedback_reports_host_checked_output_only_at_the_run_level() {
    use anima_core::outcomes::*;
    let (state, _) = daemon("feedback-outcome");
    let agent = companion(&mut *state.write().await, "Owner");
    service(&state)
        .save("notes", content("Notes"))
        .await
        .unwrap();
    let run = turn(&state, &agent, &["notes"]).await;
    let app = router(state.clone(), DaemonConfig::default());
    let uri = url(&agent, &run);
    assert!(ok(&app, "GET", &uri, None).await["outputCheck"].is_null());
    let definition = OutcomeDefinition {
        criteria: vec![OutcomeCriterion::FileText {
            id: "file".into(),
            path: "private-path.txt".into(),
            contains: "private output".into(),
        }],
        max_corrections: 0,
        acceptance: OutcomeAcceptance::ReportOnly,
    };
    let mut outcome = RunOutcome::new(
        definition,
        run.clone(),
        crate::outcomes::task_hash(state.read().await.runs.get(&run).unwrap()),
        "2".repeat(64),
        "3".repeat(64),
        "4".repeat(64),
    )
    .unwrap();
    outcome
        .settle(OutcomeIteration {
            ordinal: 1,
            binding_sha256: outcome.binding_sha256(),
            semantic_sha256: outcome.semantic_sha256(),
            reply_sha256: "6".repeat(64),
            observations: vec![OutcomeObservation {
                criterion_id: "file".into(),
                verdict: OutcomeVerdict::Met,
                subject_sha256: Some("5".repeat(64)),
                report_sha256: None,
                locator: None,
                detail: "private result detail".into(),
            }],
        })
        .unwrap();
    let digest = outcome.report_sha256.clone().unwrap();
    {
        let mut state = state.write().await;
        let record = state.runs.get_mut(&run).unwrap();
        record.reply_sha256 = outcome.terminal_reply_sha256.clone();
        record.outcome = Some(outcome);
    }
    let view = ok(&app, "GET", &uri, None).await;
    assert_eq!(view["outputCheck"]["reportSha256"], digest);
    assert_eq!(view["outputCheck"]["verdict"], "met");
    assert_eq!(view["observations"][0]["ownerAttested"], false);
    assert_eq!(view["reviews"], json!([]));
    assert!(!view.to_string().contains("private"));
    state.write().await.runs.get_mut(&run).unwrap().reply_sha256 = Some("7".repeat(64));
    assert!(ok(&app, "GET", &uri, None).await["outputCheck"].is_null());
}

#[tokio::test]
async fn skill_feedback_never_evicts_a_live_review_to_accept_a_duplicate_or_overflow() {
    let (state, _) = daemon("feedback-limit");
    let agent = companion(&mut *state.write().await, "Owner");
    service(&state)
        .save("notes", content("Notes"))
        .await
        .unwrap();
    let run = turn(&state, &agent, &["notes"]).await;
    let uri = url(&agent, &run);
    let app = router(state.clone(), DaemonConfig::default());
    let first = json!({"sessionId": CHAT, "skill": null});
    let original = ok(&app, "POST", &uri, Some(first.clone())).await;
    for _ in 1..64 {
        let source = turn(&state, &agent, &[]).await;
        ok(
            &app,
            "POST",
            &uri,
            Some(json!({"sessionId":CHAT, "skill":null, "sourceRunId":source})),
        )
        .await;
    }
    let source = turn(&state, &agent, &[]).await;
    let overflow = json!({"sessionId":CHAT, "skill":null, "sourceRunId":source});
    assert_eq!(
        send(&app, "POST", &uri, Some(overflow)).await.status(),
        StatusCode::CONFLICT
    );
    let replay = ok(&app, "POST", &uri, Some(first)).await;
    assert_eq!(replay["reviews"].as_array().unwrap().len(), 64);
    assert_eq!(replay["reviews"][0], original["reviews"][0]);
}

#[tokio::test]
async fn skill_feedback_failed_save_rolls_back_the_flag_and_review_together() {
    use crate::skills::{feedback::Feedback, SkillError};

    let (state, _) = daemon("feedback-failed-save");
    let agent = companion(&mut *state.write().await, "Owner");
    let (record, _) = service(&state)
        .save("notes", content("Notes"))
        .await
        .unwrap();
    let run = turn(&state, &agent, &["notes"]).await;
    let uri = url(&agent, &run);
    let body = json!({"sessionId":CHAT,"skill":{"slug":"notes","version":record.approved_hash}});
    // Router startup also saves the control plane. Target the feedback save before starting it.
    let gate = state
        .write()
        .await
        .install_test_control_plane_save_gate(true);
    gate.release.add_permits(1);
    let action = Feedback::Correct(serde_json::from_value(body.clone()).unwrap());
    assert!(matches!(
        service(&state).run_feedback(agent, run, action).await,
        Err(SkillError::Unavailable(_))
    ));
    let app = router(state.clone(), DaemonConfig::default());
    let before = ok(&app, "GET", &uri, None).await;
    assert_eq!(before["reviews"], json!([]));
    assert_eq!(before["observations"][0]["corrected"], false);
    let retry = ok(&app, "POST", &uri, Some(body)).await;
    assert_eq!(retry["reviews"].as_array().unwrap().len(), 1);
    assert_eq!(retry["observations"][0]["corrected"], true);
}
