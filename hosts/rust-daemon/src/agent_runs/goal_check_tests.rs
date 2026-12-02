use super::*;
use crate::agent_runs::test_support::add_chat;
use crate::approvals::{ApprovalPolicy, PolicyAction, RiskClass};
use crate::schedules::SchedulerService;
use crate::sessions::goals::{self, GoalRequest, GoalStatus};

const ORIGIN: &str = "chat:goal-origin";
const MAIN: &str = "chat:goal-main";
const GOAL: &str = "8ea805c5-9458-4aa1-90d1-e87db21f338e";
const REPORT: &str = "The fixture price reached 42. [Quote](https://example.com/quote)\nEvidence: Fixture price is now 42.";
const MATCHED_REPORT: &str = "GOAL_MET\nThe fixture price reached 42. [Quote](https://example.com/quote)\nEvidence: Fixture price is now 42.";

fn create_check(schedule: &str, limit: Option<u32>) -> ToolCall {
    price_check(GOAL, schedule, limit)
}

fn price_check(goal_id: &str, schedule: &str, limit: Option<u32>) -> ToolCall {
    let mut call = call(
        "create_automation",
        &[
            ("prompt", "Check the price. Report when it reaches 42."),
            ("schedule", schedule),
        ],
    );
    let mut check = BTreeMap::from([
        ("goalId".into(), DataValue::String(goal_id.into())),
        ("goalRevision".into(), DataValue::Number(1.0)),
        (
            "reason".into(),
            DataValue::String("The quote may change after opening.".into()),
        ),
        ("completesGoal".into(), DataValue::Bool(true)),
    ]);
    if let Some(n) = limit {
        check.insert("maxChecks".into(), DataValue::Number(n.into()));
    }
    call.args
        .insert("goalCheck".into(), DataValue::Object(check));
    call
}

async fn setup(model: Arc<ScriptedModel>) -> (tempfile::TempDir, AgentRunCoordinator, String) {
    setup_with_tools(
        model,
        &["web_search", "create_automation", "bash", "execute_code"],
    )
    .await
}

async fn setup_with_tools(
    model: Arc<ScriptedModel>,
    tools: &[&str],
) -> (tempfile::TempDir, AgentRunCoordinator, String) {
    let (c, agent) = automating(model, tools).await;
    let tmp = tempfile::tempdir().unwrap();
    add_chat(&c, &agent, ORIGIN).await;
    add_chat(&c, &agent, MAIN).await;
    let mut s = c.state.write().await;
    s.control_plane_store = Some(crate::control_plane_store::ControlPlaneStoreConfig::Json(
        tmp.path().join("control.json"),
    ));
    s.approvals.set_policy(
        &agent,
        ApprovalPolicy::default().with(RiskClass::Network, PolicyAction::Allow),
    );
    s.sessions.get_mut(&agent, MAIN).unwrap().main_chat = true;
    seed_waiting_goal(&mut s, &agent, GOAL, "Watch the public quote");
    drop(s);
    (tmp, c, agent)
}

fn seed_waiting_goal(s: &mut DaemonState, agent: &str, goal_id: &str, objective: &str) {
    let binding = goals::binding(s, s.sessions.get(agent, ORIGIN).unwrap()).unwrap();
    goals::apply(
        &mut s.sessions.get_mut(agent, ORIGIN).unwrap().chat_goals,
        &binding,
        GoalRequest::Start {
            objective: objective.into(),
            next_step: "Wait for a quote".into(),
            status: GoalStatus::Waiting,
        },
        "owner",
        goal_id,
        anima_core::primitives::now_millis(),
    )
    .unwrap();
}

fn scheduler(c: &AgentRunCoordinator) -> SchedulerService {
    let connectors = crate::connectors::runtime::ConnectorManager::new(
        c.state.clone(),
        c.clone(),
        Arc::new(crate::connectors::credentials::InMemoryCredentialStore::default()),
        Arc::new(crate::schedules::tests::NoopTelegram),
    );
    SchedulerService::new(c.state.clone(), c.clone(), connectors)
}

async fn schedule(c: &AgentRunCoordinator, agent: &str) -> crate::schedules::ScheduledPromptRecord {
    c.run(chat_request(
        agent,
        ORIGIN,
        "Continue the price goal after the market opens.",
    ))
    .await
    .unwrap();
    let s = c.state.read().await;
    let records: Vec<_> = s.schedules.values().cloned().collect();
    assert_eq!(
        records.len(),
        1,
        "tool results: {:?}",
        s.agents[agent].messages()
    );
    records.into_iter().next().unwrap()
}

fn reports(s: &DaemonState, agent: &str, room: &str) -> Vec<String> {
    s.agents[agent]
        .messages()
        .iter()
        .filter(|m| {
            m.room_id == room
                && m.content
                    .metadata
                    .as_ref()
                    .is_some_and(|meta| meta.get("goalId") == Some(&DataValue::String(GOAL.into())))
        })
        .filter_map(|m| match m.content.metadata.as_ref()?.get("body")? {
            DataValue::String(s) => Some(s.clone()),
            _ => None,
        })
        .collect()
}

fn numeric_watch(deadline: u64) -> ToolCall {
    let mut create = create_check("every 5 minutes", Some(3));
    let Some(DataValue::Object(check)) = create.args.get_mut("goalCheck") else {
        panic!("fixture must create a goal-linked automation");
    };
    check.insert(
        "watch".into(),
        DataValue::Object(BTreeMap::from([
            (
                "url".into(),
                DataValue::String("https://example.com/quote.json".into()),
            ),
            ("pointer".into(), DataValue::String("/price".into())),
            ("operator".into(), DataValue::String("below".into())),
            ("threshold".into(), DataValue::Number(90.0)),
            ("expiresAtMs".into(), DataValue::Number(deadline as f64)),
        ])),
    );
    create
}

#[tokio::test]
async fn numeric_watch_returns_only_a_matching_value_without_model_calls() {
    let deadline = anima_core::primitives::now_millis() + 3_600_000;
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![numeric_watch(deadline)]),
        Step::Text(vec!["Watch saved"]),
    ]);
    let (_tmp, c, agent) =
        setup_with_tools(model.clone(), &["web_fetch", "create_automation"]).await;
    c.run(chat_request(&agent, ORIGIN, "Watch the public quote at https://example.com/quote.json and tell me if the price goes below 90 before the deadline.")).await.unwrap();
    let record = {
        let s = c.state.read().await;
        assert_eq!(
            s.schedules.len(),
            1,
            "the watch must be admitted: {:?}",
            s.agents[&agent].messages()
        );
        s.schedules.values().next().unwrap().clone()
    };
    let worker = scheduler(&c);
    let admitted_requests = model.requests().len();
    worker
        .set_watch_test_response(serde_json::json!({"price":129.61}))
        .await;
    assert_eq!(worker.tick_at(record.next_due_at_ms).await.unwrap(), 1);
    let next_due = {
        let state = c.state.read().await;
        let saved = &state.schedules[&record.id];
        assert!(saved.enabled);
        assert!(reports(&state, &agent, ORIGIN).is_empty());
        saved.next_due_at_ms
    };
    worker
        .set_watch_test_response(serde_json::json!({"price":83.47}))
        .await;
    assert_eq!(worker.tick_at(next_due).await.unwrap(), 1);
    assert_eq!(worker.tick_at(next_due + 300_000).await.unwrap(), 0);
    let state = c.state.read().await;
    assert!(!state.schedules[&record.id].enabled);
    assert_eq!(model.requests().len(), admitted_requests);
    let findings = reports(&state, &agent, ORIGIN);
    assert_eq!(findings.len(), 1);
    assert!(findings[0].contains("83.47"));
    assert!(findings[0].contains("https://example.com/quote.json"));
    assert!(reports(&state, &agent, MAIN).is_empty());
    assert_eq!(
        state.sessions.get(&agent, ORIGIN).unwrap().chat_goals[0].status,
        GoalStatus::Completed
    );
    let store = state.control_plane_store.clone().unwrap();
    drop(state);
    let mut restored = DaemonState::new();
    let snapshot = crate::control_plane_store::load_control_plane_snapshot(&store)
        .await
        .unwrap()
        .unwrap();
    restored.restore_control_plane_snapshot(snapshot).unwrap();
    restored.set_control_plane_store(Some(store));
    let restarted =
        AgentRunCoordinator::new(Arc::new(RwLock::new(restored)), Arc::new(Semaphore::new(2)));
    assert_eq!(
        scheduler(&restarted)
            .tick_at(next_due + 300_000)
            .await
            .unwrap(),
        0
    );
    assert_eq!(
        reports(&*restarted.state.read().await, &agent, ORIGIN).len(),
        1
    );
}

#[tokio::test]
async fn numeric_watch_distinguishes_unreadable_data_from_expiry_and_cancellation() {
    use crate::schedules::ScheduleOutcomeStatus;
    for stop in ["expiry", "cancellation", "unreadable"] {
        let deadline = anima_core::primitives::now_millis() + 540_000;
        let model = ScriptedModel::new(vec![
            Step::Tools(vec![numeric_watch(deadline)]),
            Step::Text(vec!["Watch saved"]),
        ]);
        let (_tmp, c, agent) =
            setup_with_tools(model.clone(), &["web_fetch", "create_automation"]).await;
        let record = schedule(&c, &agent).await;
        let worker = scheduler(&c);
        let requests = model.requests().len();
        if stop == "cancellation" {
            c.automations()
                .pause(&agent, &record.id, record.created_at_ms + 1)
                .await
                .unwrap();
            assert_eq!(worker.tick_at(record.next_due_at_ms).await.unwrap(), 0);
        } else if stop == "expiry" {
            worker
                .set_watch_test_response(serde_json::json!({"price": 83.47}))
                .await;
            assert_eq!(worker.tick_at(deadline).await.unwrap(), 1);
        } else {
            worker
                .set_watch_test_response(serde_json::json!({"price": "unknown"}))
                .await;
            assert_eq!(worker.tick_at(record.next_due_at_ms).await.unwrap(), 1);
        }
        let state = c.state.read().await;
        let saved = &state.schedules[&record.id];
        assert!(!saved.enabled);
        assert_eq!(model.requests().len(), requests);
        let reports = reports(&state, &agent, ORIGIN);
        match stop {
            "unreadable" => {
                assert_eq!(
                    saved.last_safe_outcome.as_ref().unwrap().status,
                    ScheduleOutcomeStatus::Failed
                );
                assert_eq!(reports.len(), 1);
                assert!(reports[0].contains("could not read a number"));
            }
            "expiry" => {
                assert_eq!(saved.goal_check.as_ref().unwrap().claimed_checks, 0);
                assert_eq!(
                    saved
                        .last_safe_outcome
                        .as_ref()
                        .unwrap()
                        .error_code
                        .as_deref(),
                    Some("watch_expired")
                );
                assert!(reports.is_empty());
            }
            _ => assert!(reports.is_empty()),
        }
    }
}

#[tokio::test]
async fn goal_check_uses_fresh_lookup_once_and_posts_only_to_origin() {
    use crate::tools::web_search::tests::HttpFixture;
    let due = anima_core::primitives::now_millis() + 60_000;
    let when = chrono::DateTime::from_timestamp_millis(due as i64)
        .unwrap()
        .to_rfc3339();
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![create_check(&format!("at {when}"), None)]),
        Step::Text(vec!["Scheduled"]),
        Step::Tools(vec![call("web_search", &[("query", "fixture query")])]),
        Step::Text(vec!["GOAL_MET\nIt’s within your budget now."]),
    ]);
    let (_tmp, mut c, agent) = setup(model.clone()).await;
    c.state
        .write()
        .await
        .sessions
        .get_mut(&agent, ORIGIN)
        .unwrap()
        .chat_goals[0]
        .status = GoalStatus::Foreground;
    let fixture = HttpFixture::new(false, serde_json::json!({"content":[{"type":"text","text":"Title: Current quote\nURL: https://example.com/quote\nHighlights: Fixture price is now 42."}],"isError":false}), None).await;
    c.web_search = Some(fixture.executor.clone());
    let scheduler = scheduler(&c);
    let record = schedule(&c, &agent).await;
    assert_eq!(record.goal_check.as_ref().unwrap().session_id, ORIGIN);
    assert_eq!(record.goal_check.as_ref().unwrap().goal_revision, 2);
    assert_eq!(
        c.state
            .read()
            .await
            .sessions
            .get(&agent, ORIGIN)
            .unwrap()
            .chat_goals[0]
            .status,
        GoalStatus::Waiting
    );
    assert_eq!(scheduler.tick_at(due - 1).await.unwrap(), 0);
    assert_eq!(scheduler.tick_at(due).await.unwrap(), 1);
    assert_eq!(scheduler.tick_at(due + 1).await.unwrap(), 0);
    assert_eq!(fixture.executor.evidence()["logicalSearchCalls"], 1);
    assert!(format!("{:?}", model.requests().last().unwrap().messages)
        .contains("Fixture price is now 42"));
    for config in model.configs().iter().skip(2) {
        let names: Vec<_> = config
            .tools
            .iter()
            .flatten()
            .map(|t| t.name.as_str())
            .collect();
        assert_eq!(names, ["web_search"]);
    }
    {
        let s = c.state.read().await;
        assert_eq!(reports(&s, &agent, ORIGIN).len(), 1);
        let posted = &reports(&s, &agent, ORIGIN)[0];
        assert!(posted.contains("It’s within your budget now."));
        assert!(posted.contains("Fixture price is now 42."));
        assert!(posted.contains("https://example.com/quote"));
        assert!(reports(&s, &agent, MAIN).is_empty());
        assert_eq!(
            s.sessions.get(&agent, ORIGIN).unwrap().chat_goals[0].revision,
            3
        );
        assert_eq!(
            s.sessions.get(&agent, ORIGIN).unwrap().chat_goals[0].status,
            GoalStatus::Completed
        );
    }
    fixture.close().await;
}

#[tokio::test]
async fn a_lookup_can_reconsider_a_future_decision_before_the_first_goal_update() {
    use crate::tools::web_search::tests::HttpFixture;
    const OPENING: &str = "2099-01-14T16:48:00+08:00";
    let lookup = || Step::Tools(vec![call("web_search", &[("query", "fixture query")])]);
    let model = ScriptedModel::new(vec![
        lookup(),
        Step::Text(vec!["The current price is 129."]),
        Step::Tools(vec![create_check(&format!("at {OPENING}"), None)]),
        Step::Text(vec!["It is 129 now. I'll report the opening quote."]),
        lookup(),
        Step::Text(vec!["The current price is 129."]),
    ]);
    let (_tmp, mut c, agent) = setup(model.clone()).await;
    let feed = HttpFixture::new(false, serde_json::json!({"content":[{"type":"text","text":"Title: Current quote\nURL: https://example.com/quote\nHighlights: The current price is 129."}],"isError":false}), None).await;
    c.web_search = Some(feed.executor.clone());
    c.run(chat_request(
        &agent,
        ORIGIN,
        &format!("I can wait for the opening quote at {OPENING} to decide. What's the price now?"),
    ))
    .await
    .unwrap();
    let requests = model.requests();
    assert_eq!(requests.len(), 4);
    assert!(requests[2]
        .messages
        .iter()
        .any(|m| m.role == anima_core::MessageRole::System
            && m.content
                .text
                .contains("No check was scheduled by this turn")));
    let second = c
        .run(chat_request(
            &agent,
            ORIGIN,
            "I only need the price available right now.",
        ))
        .await
        .unwrap();
    assert_eq!(second.result.status, "success");
    assert_eq!(model.requests().len(), 6);
    assert_eq!(c.state.read().await.schedules.len(), 1);
    feed.close().await;
}

#[tokio::test]
async fn updating_the_wait_note_after_scheduling_keeps_the_confirmed_check_live() {
    let mut edit = call(
        "manage_chat_goal",
        &[
            ("action", "update"),
            ("id", GOAL),
            (
                "nextStep",
                "I will check the updated quote when the event arrives.",
            ),
            ("status", "waiting"),
        ],
    );
    edit.args
        .insert("expectedRevision".into(), DataValue::Number(1.0));
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![create_check("on price.updated", Some(1))]),
        Step::Tools(vec![edit]),
        Step::Text(vec!["The opening check is scheduled."]),
        Step::Text(vec![MATCHED_REPORT]),
    ]);
    let (_tmp, c, agent) = setup(model).await;
    let record = schedule(&c, &agent).await;
    assert!(tool_results(&c, &agent)
        .await
        .iter()
        .any(|r| r.contains("would invalidate the confirmed check")));
    let now = anima_core::primitives::now_millis();
    c.automations()
        .emit_owner_event(
            agent.clone(),
            "price-1".into(),
            "price.updated".into(),
            serde_json::json!({"price":42}),
            now,
        )
        .await
        .unwrap();
    let worker = scheduler(&c);
    assert_eq!(worker.tick_at(now).await.unwrap(), 1);
    assert_eq!(worker.tick_at(now + 1).await.unwrap(), 0);
    let state = c.state.read().await;
    assert_eq!(
        state.schedules[&record.id]
            .goal_check
            .as_ref()
            .unwrap()
            .claimed_checks,
        1
    );
    assert_eq!(reports(&state, &agent, ORIGIN).len(), 1);
    assert_eq!(
        state.sessions.get(&agent, ORIGIN).unwrap().chat_goals[0].status,
        GoalStatus::Completed
    );
}

#[tokio::test]
async fn a_goal_check_preserves_the_supplied_instant_or_explains_an_independent_time() {
    let opening = "2099-01-14T16:48:00+08:00";
    let shifted = "2099-01-14T16:48:00+00:00";
    for independent in [false, true] {
        let mut next = create_check(
            &format!("at {}", if independent { shifted } else { opening }),
            None,
        );
        next.id = "corrected-time".into();
        if let Some(DataValue::Object(check)) = next.args.get_mut("goalCheck") {
            if independent {
                check.insert("timeBasis".into(), DataValue::String("independent".into()));
                check.insert(
                    "reason".into(),
                    DataValue::String("Check the closing quote eight hours after opening.".into()),
                );
            }
        }
        let model = ScriptedModel::new(vec![
            Step::Tools(vec![create_check(&format!("at {shifted}"), None)]),
            Step::Tools(vec![next]),
            Step::Text(vec!["The check is saved."]),
        ]);
        let (_tmp, c, agent) = setup(model).await;
        c.run(chat_request(
            &agent,
            ORIGIN,
            &format!("The sale opens at {opening}."),
        ))
        .await
        .unwrap();
        let replies = tool_results(&c, &agent).await;
        assert!(replies
            .iter()
            .any(|r| r.contains(&format!("at {opening}")) && r.contains("retry")));
        let state = c.state.read().await;
        assert_eq!(state.schedules.len(), 1);
        let expected =
            chrono::DateTime::parse_from_rfc3339(if independent { shifted } else { opening })
                .unwrap();
        assert_eq!(
            state.schedules.values().next().unwrap().next_due_at_ms,
            expected.timestamp_millis() as u64
        );
    }
}

#[tokio::test]
async fn recurring_price_check_stays_quiet_until_a_fresh_quote_meets_the_target() {
    use crate::tools::web_search::tests::HttpFixture;
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![create_check("every 5 minutes", Some(3))]),
        Step::Text(vec!["Watching for a price of 42."]),
        Step::Tools(vec![call("web_search", &[("query", "fixture query")])]),
        Step::Text(vec!["CHECKIN_OK"]),
        Step::Tools(vec![call("web_search", &[("query", "fixture query")])]),
        Step::Text(vec![MATCHED_REPORT]),
    ]);
    let (_tmp, mut c, agent) = setup(model).await;
    let quote = |price| {
        serde_json::json!({"content":[{"type":"text","text":
        format!("Title: Current quote\nURL: https://example.com/quote\nHighlights: Fixture price is now {price}.")
    }],"isError":false})
    };
    let fixture = HttpFixture::new(false, quote(75), None).await;
    c.web_search = Some(fixture.executor.clone());
    let worker = scheduler(&c);
    let record = schedule(&c, &agent).await;
    let due = record.next_due_at_ms;
    assert_eq!(worker.tick_at(due).await.unwrap(), 1);
    assert!(reports(&*c.state.read().await, &agent, ORIGIN).is_empty());
    fixture.replace_result(quote(42));
    assert_eq!(worker.tick_at(due + 300_000).await.unwrap(), 1);
    assert_eq!(worker.tick_at(due + 600_000).await.unwrap(), 0);
    let state = c.state.read().await;
    let delivered = reports(&state, &agent, ORIGIN);
    assert_eq!(delivered.len(), 1);
    assert!(delivered[0].contains("42"));
    assert!(delivered[0].contains("https://example.com/quote"));
    assert_eq!(fixture.executor.evidence()["logicalSearchCalls"], 2);
    assert!(!state.schedules[&record.id].enabled);
    assert_eq!(
        state.sessions.get(&agent, ORIGIN).unwrap().chat_goals[0].status,
        GoalStatus::Completed
    );
    drop(state);
    fixture.close().await;
}

#[tokio::test]
async fn a_failed_wake_reports_once_to_the_origin_and_stays_stopped_after_restart() {
    use crate::control_plane_store::load_control_plane_snapshot;
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![create_check("every 5 minutes", Some(2))]),
        Step::Text(vec!["Scheduled"]),
        Step::Fail("fixture model unavailable"),
    ]);
    let (_tmp, c, agent) = setup(model).await;
    let record = schedule(&c, &agent).await;
    let worker = scheduler(&c);
    let due = record.next_due_at_ms;
    assert_eq!(worker.tick_at(due).await.unwrap(), 1);
    let store = {
        let state = c.state.read().await;
        let notes = reports(&state, &agent, ORIGIN);
        assert_eq!(notes.len(), 1);
        assert!(notes[0].contains("failed"));
        assert!(reports(&state, &agent, MAIN).is_empty());
        assert!(!state.schedules[&record.id].enabled);
        assert_eq!(
            state.sessions.get(&agent, ORIGIN).unwrap().chat_goals[0].status,
            GoalStatus::NeedsAttention
        );
        state.control_plane_store.clone().unwrap()
    };
    drop(worker);
    drop(c);
    let mut restored = DaemonState::new();
    restored
        .restore_control_plane_snapshot(load_control_plane_snapshot(&store).await.unwrap().unwrap())
        .unwrap();
    let c = AgentRunCoordinator::new(Arc::new(RwLock::new(restored)), Arc::new(Semaphore::new(2)));
    assert_eq!(scheduler(&c).tick_at(due + 300_000).await.unwrap(), 0);
    assert_eq!(reports(&*c.state.read().await, &agent, ORIGIN).len(), 1);
}

#[tokio::test]
async fn an_interrupted_claim_without_a_run_reports_only_after_the_recovery_save() {
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![create_check("every 5 minutes", Some(2))]),
        Step::Text(vec!["Scheduled"]),
    ]);
    let (_tmp, c, agent) = setup(model).await;
    let record = schedule(&c, &agent).await;
    let now = record.next_due_at_ms;
    let gate = {
        let mut state = c.state.write().await;
        let claimed = state.schedules.get_mut(&record.id).unwrap();
        claimed.last_fired = Some(crate::schedules::ScheduleLastFired {
            fired_at_ms: now,
            scheduled_at_ms: Some(now),
            run_idempotency_key: format!("schedule:{}:{now}", record.id),
            manual: false,
        });
        claimed.goal_check.as_mut().unwrap().claimed_checks = 1;
        state.install_test_control_plane_save_gate(true)
    };
    let worker = scheduler(&c);
    let release = async {
        gate.entered.acquire().await.unwrap().forget();
        gate.release.add_permits(1);
    };
    let (failed, ()) = tokio::join!(worker.tick_at(now), release);
    assert!(failed.is_err());
    assert!(reports(&*c.state.read().await, &agent, ORIGIN).is_empty());
    assert_eq!(worker.tick_at(now).await.unwrap(), 0);
    assert_eq!(worker.tick_at(now + 1).await.unwrap(), 0);
    let state = c.state.read().await;
    let notes = reports(&state, &agent, ORIGIN);
    assert_eq!(notes.len(), 1);
    assert!(notes[0].contains("interrupted"));
    assert!(reports(&state, &agent, MAIN).is_empty());
}

#[tokio::test]
async fn goal_check_final_silent_occurrence_posts_one_expiry() {
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![create_check("on price.updated", Some(2))]),
        Step::Text(vec!["Scheduled"]),
        Step::Text(vec!["CHECKIN_OK"]),
        Step::Text(vec!["CHECKIN_OK"]),
    ]);
    let (_tmp, c, agent) = setup(model).await;
    let scheduler = scheduler(&c);
    let record = schedule(&c, &agent).await;
    assert!(scheduler.run_now(&agent, &record.id).await.is_err());
    let now = anima_core::primitives::now_millis();
    let events = c.automations();
    events
        .emit_owner_event(
            agent.clone(),
            "q1".into(),
            "price.updated".into(),
            serde_json::json!({"price":1}),
            now,
        )
        .await
        .unwrap();
    assert_eq!(scheduler.tick_at(now).await.unwrap(), 1);
    assert!(reports(&*c.state.read().await, &agent, ORIGIN).is_empty());
    let final_due = now + 300_000;
    events
        .emit_owner_event(
            agent.clone(),
            "q2".into(),
            "price.updated".into(),
            serde_json::json!({"price":2}),
            final_due,
        )
        .await
        .unwrap();
    assert_eq!(scheduler.tick_at(final_due).await.unwrap(), 1);
    assert_eq!(scheduler.tick_at(final_due + 300_000).await.unwrap(), 0);
    let s = c.state.read().await;
    assert_eq!(reports(&s, &agent, ORIGIN).len(), 1);
    assert!(reports(&s, &agent, ORIGIN)[0].contains("without a reported finding"));
    assert!(reports(&s, &agent, MAIN).is_empty());
    assert!(!s.schedules[&record.id].enabled);
    assert_eq!(
        s.sessions.get(&agent, ORIGIN).unwrap().chat_goals[0].status,
        GoalStatus::NeedsAttention
    );
    assert_eq!(
        s.schedules[&record.id]
            .goal_check
            .as_ref()
            .unwrap()
            .claimed_checks,
        2
    );
    let removes_at =
        s.schedules[&record.id].updated_at_ms + crate::schedules::FINISHED_ONCE_RETENTION_MS;
    drop(s);
    scheduler.tick_at(removes_at - 1).await.unwrap();
    assert!(c.state.read().await.schedules.contains_key(&record.id));
    scheduler.tick_at(removes_at).await.unwrap();
    let s = c.state.read().await;
    assert!(!s.schedules.contains_key(&record.id));
    assert_eq!(reports(&s, &agent, ORIGIN).len(), 1);
}

#[tokio::test]
async fn goal_check_revision_change_and_cancel_prevent_dispatch() {
    for cancel in [false, true] {
        let model = ScriptedModel::new(vec![
            Step::Tools(vec![create_check("every 5 minutes", Some(2))]),
            Step::Text(vec!["Scheduled"]),
        ]);
        let (_tmp, c, agent) = setup(model.clone()).await;
        let scheduler = scheduler(&c);
        let record = schedule(&c, &agent).await;
        if cancel {
            c.automations()
                .pause(&agent, &record.id, anima_core::primitives::now_millis())
                .await
                .unwrap();
        } else {
            c.change_owner_goal(
                &agent,
                ORIGIN,
                0,
                GoalRequest::Update {
                    id: GOAL.into(),
                    expected_revision: 1,
                    objective: Some("A different request".into()),
                    next_step: None,
                    status: None,
                },
            )
            .await
            .unwrap();
        }
        assert_eq!(scheduler.tick_at(record.next_due_at_ms).await.unwrap(), 0);
        assert_eq!(model.requests().len(), 2);
        assert!(!c.state.read().await.schedules[&record.id].enabled);
    }
}

#[tokio::test]
async fn cancelling_one_watch_after_a_side_question_keeps_the_other_watch_running() {
    const SECOND: &str = "ab4eef68-907d-4d46-8c7a-4773cd28cc70";
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![create_check("on price.updated", Some(2))]),
        Step::Text(vec!["Watching the original quote."]),
        Step::Tools(vec![price_check(SECOND, "on spare.updated", Some(2))]),
        Step::Text(vec!["Watching the spare quote too."]),
        Step::Text(vec!["Four."]),
        Step::Text(vec![MATCHED_REPORT]),
    ]);
    let (_tmp, c, agent) = setup(model.clone()).await;
    let first = schedule(&c, &agent).await;
    seed_waiting_goal(
        &mut *c.state.write().await,
        &agent,
        SECOND,
        "Watch the spare quote",
    );
    c.run(chat_request(
        &agent,
        ORIGIN,
        "Track the spare quote as well.",
    ))
    .await
    .unwrap();
    c.run(chat_request(
        &agent,
        ORIGIN,
        "Side question: what is two plus two?",
    ))
    .await
    .unwrap();
    let second = c
        .state
        .read()
        .await
        .schedules
        .values()
        .find(|record| {
            record
                .goal_check
                .as_ref()
                .is_some_and(|check| check.goal_id == SECOND)
        })
        .expect("second watch was scheduled")
        .id
        .clone();
    let now = anima_core::primitives::now_millis();
    c.automations().pause(&agent, &second, now).await.unwrap();
    for (id, name) in [("spare", "spare.updated"), ("original", "price.updated")] {
        c.automations()
            .emit_owner_event(
                agent.clone(),
                id.into(),
                name.into(),
                serde_json::json!({"price":42}),
                now,
            )
            .await
            .unwrap();
    }
    let worker = scheduler(&c);
    assert_eq!(worker.tick_at(now).await.unwrap(), 1);
    assert_eq!(worker.tick_at(now + 300_000).await.unwrap(), 0);
    let state = c.state.read().await;
    assert_eq!(
        state.schedules[&second]
            .goal_check
            .as_ref()
            .unwrap()
            .claimed_checks,
        0
    );
    assert_eq!(
        state.schedules[&first.id]
            .goal_check
            .as_ref()
            .unwrap()
            .claimed_checks,
        1
    );
    assert_eq!(model.requests().len(), 6);
    assert_eq!(reports(&state, &agent, ORIGIN).len(), 1);
    assert!(reports(&state, &agent, MAIN).is_empty());
}

#[tokio::test]
async fn goal_check_event_replay_does_not_dispatch_twice() {
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![create_check("on price.updated", Some(2))]),
        Step::Text(vec!["Scheduled"]),
        Step::Text(vec![REPORT]),
    ]);
    let (_tmp, c, agent) = setup(model.clone()).await;
    let scheduler = scheduler(&c);
    let record = schedule(&c, &agent).await;
    let now = anima_core::primitives::now_millis();
    let events = c.automations();
    let result = events
        .emit_owner_event(
            agent.clone(),
            "quote-1".into(),
            "price.updated".into(),
            serde_json::json!({"price":42}),
            now,
        )
        .await
        .unwrap();
    assert_eq!(result.accepted, 1);
    assert_eq!(scheduler.tick_at(now).await.unwrap(), 1);
    let result = events
        .emit_owner_event(
            agent.clone(),
            "quote-1".into(),
            "price.updated".into(),
            serde_json::json!({"price":42}),
            now + 300_000,
        )
        .await
        .unwrap();
    assert_eq!(result.duplicate, 1);
    assert_eq!(scheduler.tick_at(now + 300_000).await.unwrap(), 0);
    let s = c.state.read().await;
    assert_eq!(
        s.schedules[&record.id]
            .goal_check
            .as_ref()
            .unwrap()
            .claimed_checks,
        1
    );
    assert!(!s.schedules[&record.id].enabled);
    assert!(format!("{:?}", model.requests().last().unwrap().messages).contains("quote-1"));
}

#[tokio::test]
async fn goal_check_cannot_report_a_timed_finding_without_fresh_evidence() {
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![create_check("every 5 minutes", Some(2))]),
        Step::Text(vec!["Scheduled"]),
        Step::Text(vec![MATCHED_REPORT]),
    ]);
    let (_tmp, c, agent) = setup(model).await;
    let scheduler = scheduler(&c);
    let record = schedule(&c, &agent).await;
    assert_eq!(scheduler.tick_at(record.next_due_at_ms).await.unwrap(), 1);
    let s = c.state.read().await;
    let messages = reports(&s, &agent, ORIGIN);
    assert_eq!(messages.len(), 1);
    assert!(messages[0].contains("couldn't verify the condition"));
    assert!(!messages[0].contains("42"));
    assert_eq!(
        s.sessions.get(&agent, ORIGIN).unwrap().chat_goals[0].status,
        GoalStatus::NeedsAttention
    );
}

#[tokio::test]
async fn goal_check_cancel_while_model_is_running_stops_without_an_origin_post() {
    let gate = crate::agent_runs::test_support::Gate::new();
    let model = ScriptedModel::gated(
        vec![
            Step::Tools(vec![create_check("every 5 minutes", Some(2))]),
            Step::Text(vec!["Scheduled"]),
            Step::Text(vec![MATCHED_REPORT]),
        ],
        gate.clone(),
    );
    let (_tmp, c, agent) = setup(model).await;
    let scheduler = scheduler(&c);
    gate.release.add_permits(2);
    let record = schedule(&c, &agent).await;
    gate.entered().await;
    gate.entered().await;
    let running = tokio::spawn(async move { scheduler.tick_at(record.next_due_at_ms).await });
    gate.entered().await;
    c.automations()
        .pause(&agent, &record.id, anima_core::primitives::now_millis())
        .await
        .unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(5), running)
        .await
        .expect("cancellation stops the pending model request without releasing its gate")
        .unwrap()
        .unwrap();
    let s = c.state.read().await;
    assert!(reports(&s, &agent, ORIGIN).is_empty());
    assert_eq!(
        s.sessions.get(&agent, ORIGIN).unwrap().chat_goals[0].status,
        GoalStatus::NeedsAttention
    );
}

#[tokio::test]
async fn goal_check_restarts_from_saved_origin_and_budget_without_replaying() {
    use crate::control_plane_store::load_control_plane_snapshot;
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![create_check("on price.updated", Some(1))]),
        Step::Text(vec!["Scheduled"]),
    ]);
    let (_tmp, c, agent) = setup(model).await;
    let record = schedule(&c, &agent).await;
    let now = anima_core::primitives::now_millis();
    c.automations()
        .emit_owner_event(
            agent.clone(),
            "restored-quote".into(),
            "price.updated".into(),
            serde_json::json!({"price":42}),
            now,
        )
        .await
        .unwrap();
    let store = c.state.read().await.control_plane_store.clone().unwrap();
    drop(c);
    let snapshot = load_control_plane_snapshot(&store).await.unwrap().unwrap();
    let mut restored =
        DaemonState::with_model_adapter(ScriptedModel::new(vec![Step::Text(vec![MATCHED_REPORT])]));
    restored.restore_control_plane_snapshot(snapshot).unwrap();
    restored.set_control_plane_store(Some(store.clone()));
    let c = AgentRunCoordinator::new(Arc::new(RwLock::new(restored)), Arc::new(Semaphore::new(2)));
    let worker = scheduler(&c);
    assert_eq!(worker.tick_at(now).await.unwrap(), 1);
    assert_eq!(reports(&*c.state.read().await, &agent, ORIGIN).len(), 1);
    drop(worker);
    drop(c);
    let mut restored = DaemonState::new();
    restored
        .restore_control_plane_snapshot(load_control_plane_snapshot(&store).await.unwrap().unwrap())
        .unwrap();
    let c = AgentRunCoordinator::new(Arc::new(RwLock::new(restored)), Arc::new(Semaphore::new(2)));
    assert_eq!(scheduler(&c).tick_at(now + 300_000).await.unwrap(), 0);
    assert_eq!(
        c.state.read().await.schedules[&record.id]
            .goal_check
            .as_ref()
            .unwrap()
            .claimed_checks,
        1
    );
}
