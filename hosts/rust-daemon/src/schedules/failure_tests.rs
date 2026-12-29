//! A failed automation is never silent: a one-time reminder retries, then
//! posts its saved text; a repeating automation says so once per streak.

use std::sync::Arc;

use anima_core::{DataValue, Message};

use super::main_chat_tests::{designate_main_chat, messages_in, meta, once_due_now, MAIN_ROOM};
use super::tests::{due_schedule, service_with_daemon};
use super::*;
use crate::agent_runs::test_support::{calculate_call, companion_config, ScriptedModel, Step};
use crate::connectors::{TelegramChatKind, TelegramChatMetadata};
use crate::state::DaemonState;

const OUTAGE: &str = "503 service unavailable";

type Fixture = (
    SchedulerService,
    SharedDaemonState,
    String,
    ConnectorManager,
    Arc<ScriptedModel>,
);

async fn fixture(steps: Vec<Step>) -> Fixture {
    let model = ScriptedModel::new(steps);
    let mut daemon = DaemonState::with_model_adapter(model.clone());
    let agent_id = daemon
        .create_agent(companion_config("companion"))
        .unwrap()
        .state
        .id;
    let (service, state, _, manager) = service_with_daemon(daemon);
    designate_main_chat(&state, &agent_id).await;
    (service, state, agent_id, manager, model)
}

fn body(message: &Message) -> &str {
    match meta(message, "body") {
        Some(DataValue::String(body)) => body,
        other => panic!("a card has a body: {other:?}"),
    }
}

fn failed(message: &Message) -> bool {
    meta(message, "failed") == Some(&DataValue::Bool(true))
}

async fn schedule(state: &SharedDaemonState, id: &str) -> ScheduledPromptRecord {
    state.read().await.schedules[id].clone()
}

/// Fires a repeating automation at its next due time.
async fn fire_next(service: &SchedulerService, state: &SharedDaemonState, id: &str) {
    let due = schedule(state, id).await.next_due_at_ms;
    assert_eq!(service.tick_at(due).await.unwrap(), 1);
}

async fn telegram(
    state: &SharedDaemonState,
    manager: &ConnectorManager,
    agent_id: &str,
) -> crate::connectors::TelegramConnectorRecord {
    let connector = manager
        .create(
            agent_id.into(),
            crate::connectors::credentials::TelegramBotToken::parse("42:test-token").unwrap(),
        )
        .await
        .unwrap();
    state
        .write()
        .await
        .connectors
        .get_mut(&connector.id)
        .unwrap()
        .approved_chat = Some(TelegramChatMetadata {
        id: "2".into(),
        kind: TelegramChatKind::Private,
        title: None,
        username: None,
    });
    manager.restart(connector.id.clone()).await.unwrap();
    connector
}

async fn telegram_reminder(
    service: &SchedulerService,
    agent_id: &str,
    connector_id: &str,
) -> ScheduledPromptRecord {
    service
        .create(
            agent_id.into(),
            "Remind me to call the bank".into(),
            ScheduleTrigger::Once { at_ms: now_ms() },
            ScheduleTarget::Connector {
                connector_id: connector_id.into(),
            },
            true,
            None,
            Some(now_ms()),
            None,
        )
        .await
        .unwrap()
        .0
}

/// Marks the schedule as fired by a daemon that then stopped.
async fn claim_without_outcome(state: &SharedDaemonState, id: &str) {
    let mut guard = state.write().await;
    let record = guard.schedules.get_mut(id).unwrap();
    record.last_fired = Some(ScheduleLastFired {
        fired_at_ms: now_ms(),
        scheduled_at_ms: Some(record.next_due_at_ms),
        run_idempotency_key: format!("schedule:{id}:1"),
        manual: false,
    });
}

#[tokio::test]
async fn a_reminder_retries_a_temporary_failure_and_posts_one_card() {
    let (service, state, agent, _, model) = fixture(vec![
        Step::Fail(OUTAGE),
        Step::Text(vec!["Call the bank now."]),
    ])
    .await;
    let record = once_due_now(&service, &agent).await;
    assert_eq!(service.tick_at(now_ms()).await.unwrap(), 1);

    let main = messages_in(&state, &agent, MAIN_ROOM).await;
    assert_eq!(main.len(), 1, "{main:?}");
    assert_eq!(body(&main[0]), "Call the bank now.");
    assert!(!failed(&main[0]));
    let record = schedule(&state, &record.id).await;
    assert_eq!(
        record.last_safe_outcome.unwrap().status,
        ScheduleOutcomeStatus::Spoke
    );
    assert_eq!(record.counters.runs, 1, "the retries are one occurrence");
    let asked = &model.requests()[0];
    let input = &asked.messages.last().unwrap().content.text;
    assert!(input.contains("one-time reminder that is due now"));
    assert!(!input.contains(CHECKIN_SENTINEL));
    assert_eq!(unwrap_checkin_prompt(input), "Remind me to call the bank");
}

#[tokio::test]
async fn a_reminder_that_keeps_failing_posts_its_saved_text() {
    let steps = (0..12).map(|_| Step::Fail(OUTAGE)).collect();
    let (service, state, agent, _, _) = fixture(steps).await;
    let record = once_due_now(&service, &agent).await;
    assert_eq!(service.tick_at(now_ms()).await.unwrap(), 1);

    let main = messages_in(&state, &agent, MAIN_ROOM).await;
    assert_eq!(main.len(), 1, "{main:?}");
    assert!(failed(&main[0]));
    assert!(body(&main[0]).contains("Remind me to call the bank"));
    assert_eq!(meta(&main[0], "reminder"), Some(&DataValue::Bool(true)));
    let guard = state.read().await;
    let runs = guard
        .runs
        .for_agent(&agent)
        .iter()
        .filter(|run| run.source == RunSource::Schedule)
        .count();
    assert_eq!(runs, 1 + failure::RETRY_DELAYS.len());
    let record = guard.schedules[&record.id].clone();
    assert_eq!(
        record.last_safe_outcome.unwrap().status,
        ScheduleOutcomeStatus::Failed
    );
    assert_eq!(record.counters.failures, 1);
    assert_eq!(
        record.delivery_events.last().unwrap().result,
        delivery::DeliveryResult::Sent
    );
    DaemonState::new()
        .restore_control_plane_snapshot(guard.control_plane_snapshot())
        .expect("the notice restores");
}

#[tokio::test]
async fn a_reminder_that_started_a_tool_is_not_run_again() {
    let mut steps = vec![Step::Tools(vec![calculate_call("call-1", "1 + 1")])];
    steps.extend((0..12).map(|_| Step::Fail(OUTAGE)));
    let (service, state, agent, _, _) = fixture(steps).await;
    once_due_now(&service, &agent).await;
    assert_eq!(service.tick_at(now_ms()).await.unwrap(), 1);

    let guard = state.read().await;
    let runs = guard.runs.for_agent(&agent);
    assert_eq!(runs.len(), 1, "an action is never repeated");
    assert_eq!(runs[0].tools_started, ["calculate"]);
    drop(guard);
    let main = messages_in(&state, &agent, MAIN_ROOM).await;
    assert_eq!(main.len(), 1);
    assert!(failed(&main[0]));
}

#[tokio::test]
async fn a_reminder_with_nothing_to_say_posts_its_saved_text() {
    for reply in [CHECKIN_SENTINEL, "  "] {
        let (service, state, agent, _, _) = fixture(vec![Step::Text(vec![reply])]).await;
        let record = once_due_now(&service, &agent).await;
        assert_eq!(service.tick_at(now_ms()).await.unwrap(), 1);
        let main = messages_in(&state, &agent, MAIN_ROOM).await;
        assert_eq!(main.len(), 1, "{reply:?}");
        assert!(body(&main[0]).contains("Remind me to call the bank"));
        assert!(!main[0].content.text.contains(CHECKIN_SENTINEL));
        assert_eq!(
            schedule(&state, &record.id)
                .await
                .last_safe_outcome
                .unwrap()
                .status,
            ScheduleOutcomeStatus::Spoke
        );
    }
}

#[tokio::test]
async fn a_repeating_automation_reports_each_failure_streak_once() {
    let (service, state, agent, _, model) = fixture(vec![Step::Fail(OUTAGE)]).await;
    let record = due_schedule(&service, &agent).await;
    fire_next(&service, &state, &record.id).await;
    let main = messages_in(&state, &agent, MAIN_ROOM).await;
    assert_eq!(main.len(), 1, "{main:?}");
    assert!(failed(&main[0]));
    assert!(body(&main[0]).contains("will run again on its schedule"));
    assert_eq!(meta(&main[0], "reminder"), Some(&DataValue::Bool(false)));

    model.enqueue(Step::Fail(OUTAGE));
    fire_next(&service, &state, &record.id).await;
    assert_eq!(messages_in(&state, &agent, MAIN_ROOM).await.len(), 1);
    assert_eq!(
        schedule(&state, &record.id)
            .await
            .counters
            .consecutive_failures,
        2
    );

    // It works again, quietly; the next failure starts a new streak.
    model.enqueue(Step::Text(vec![CHECKIN_SENTINEL]));
    fire_next(&service, &state, &record.id).await;
    model.enqueue(Step::Fail(OUTAGE));
    fire_next(&service, &state, &record.id).await;
    assert_eq!(messages_in(&state, &agent, MAIN_ROOM).await.len(), 2);
}

#[tokio::test]
async fn an_interrupted_run_is_reported_in_the_main_chat() {
    let (service, state, agent, _, model) = fixture(vec![]).await;
    let repeating = due_schedule(&service, &agent).await;
    let reminder = once_due_now(&service, &agent).await;
    for id in [&repeating.id, &reminder.id] {
        claim_without_outcome(&state, id).await;
    }
    reconcile_interrupted(&service.inner, now_ms(), &BTreeSet::new())
        .await
        .unwrap();

    let main = messages_in(&state, &agent, MAIN_ROOM).await;
    assert_eq!(main.len(), 2, "{main:?}");
    let about = |id: &str| {
        let id = DataValue::String(id.into());
        main.iter()
            .find(|message| meta(message, "automationId") == Some(&id))
            .unwrap()
    };
    assert!(body(about(&repeating.id)).contains("the automation is now off"));
    assert!(body(about(&reminder.id)).contains("Remind me to call the bank"));
    assert!(main.iter().all(failed));
    assert!(model.requests().is_empty(), "nothing ran again");
    // Reported once.
    reconcile_interrupted(&service.inner, now_ms(), &BTreeSet::new())
        .await
        .unwrap();
    assert_eq!(messages_in(&state, &agent, MAIN_ROOM).await.len(), 2);
}

#[tokio::test]
async fn a_failed_telegram_reminder_still_sends_its_text_there() {
    let steps = (0..12).map(|_| Step::Fail(OUTAGE)).collect();
    let (service, state, agent, manager, _) = fixture(steps).await;
    let connector = telegram(&state, &manager, &agent).await;
    let record = telegram_reminder(&service, &agent, &connector.id).await;
    assert_eq!(service.tick_at(now_ms()).await.unwrap(), 1);

    let main = messages_in(&state, &agent, MAIN_ROOM).await;
    assert_eq!(main.len(), 1, "{main:?}");
    assert!(failed(&main[0]));
    let guard = state.read().await;
    let copy = guard
        .outbound
        .values()
        .find(|item| item.connector_id == connector.id)
        .expect("Telegram gets the copy");
    assert_eq!(copy.assistant_message_id, main[0].id);
    assert_eq!(copy.text, body(&main[0]));
    assert_eq!(
        guard.schedules[&record.id]
            .delivery_events
            .last()
            .unwrap()
            .outbound_id
            .as_ref(),
        Some(&copy.id)
    );
    DaemonState::new()
        .restore_control_plane_snapshot(guard.control_plane_snapshot())
        .expect("the queued copy restores");
    drop(guard);
    manager.shutdown().await;
}

#[tokio::test]
async fn a_notice_that_could_not_be_saved_leaves_nothing_behind() {
    let (service, state, agent, manager, _) = fixture(vec![]).await;
    let connector = telegram(&state, &manager, &agent).await;
    let record = telegram_reminder(&service, &agent, &connector.id).await;
    claim_without_outcome(&state, &record.id).await;
    let before = schedule(&state, &record.id).await;
    let directory = tempfile::tempdir().unwrap();
    state.write().await.set_control_plane_store(Some(
        crate::control_plane_store::ControlPlaneStoreConfig::Json(directory.path().into()),
    ));

    assert_eq!(
        reconcile_interrupted(&service.inner, now_ms(), &BTreeSet::new()).await,
        Err(ScheduleError::Persistence)
    );
    assert!(messages_in(&state, &agent, MAIN_ROOM).await.is_empty());
    let guard = state.read().await;
    assert!(guard.outbound.is_empty());
    assert!(guard.side_posts.is_empty());
    assert_eq!(guard.schedules[&record.id], before);
    drop(guard);
    state.write().await.set_control_plane_store(None);
    manager.shutdown().await;
}

#[tokio::test]
async fn snoozing_a_reminder_whose_bot_was_removed_moves_it_to_the_main_chat() {
    let (service, state, agent, manager, _) =
        fixture(vec![Step::Text(vec!["Call."]), Step::Text(vec!["Again."])]).await;
    let connector = telegram(&state, &manager, &agent).await;
    let record = telegram_reminder(&service, &agent, &connector.id).await;
    assert_eq!(service.tick_at(now_ms()).await.unwrap(), 1);
    manager.delete(connector.id.clone()).await.unwrap();

    let snoozed = service
        .automations()
        .snooze(&agent, &record.id, 15, now_ms(), None)
        .await
        .unwrap();
    assert!(snoozed.enabled);
    assert_eq!(snoozed.target, ScheduleTarget::Workspace);
    DaemonState::new()
        .restore_control_plane_snapshot(state.read().await.control_plane_snapshot())
        .expect("the daemon starts again after the snooze");

    assert_eq!(service.tick_at(snoozed.next_due_at_ms).await.unwrap(), 1);
    let main = messages_in(&state, &agent, MAIN_ROOM).await;
    assert_eq!(body(main.last().unwrap()), "Again.");
    manager.shutdown().await;
}

async fn telegram_repeating(
    service: &SchedulerService,
    agent_id: &str,
    connector_id: &str,
) -> ScheduledPromptRecord {
    service
        .create(
            agent_id.into(),
            "Morning briefing".into(),
            ScheduleTrigger::Interval {
                interval_ms: 60_000,
            },
            ScheduleTarget::Connector {
                connector_id: connector_id.into(),
            },
            true,
            None,
            Some(now_ms()),
            None,
        )
        .await
        .unwrap()
        .0
}

#[tokio::test]
async fn removing_a_bot_keeps_its_reminders_and_says_what_changed() {
    let (service, state, agent, manager, _) =
        fixture(vec![Step::Text(vec!["Call the bank now."])]).await;
    let connector = telegram(&state, &manager, &agent).await;
    let reminder = telegram_reminder(&service, &agent, &connector.id).await;
    let repeating = telegram_repeating(&service, &agent, &connector.id).await;
    let unrelated = due_schedule(&service, &agent).await;
    manager.delete(connector.id.clone()).await.unwrap();

    let moved = schedule(&state, &reminder.id).await;
    assert!(moved.enabled);
    assert_eq!(moved.target, ScheduleTarget::Workspace);
    assert_eq!(moved.next_due_at_ms, reminder.next_due_at_ms);
    let off = schedule(&state, &repeating.id).await;
    assert!(!off.enabled);
    assert_eq!(schedule(&state, &unrelated.id).await, unrelated);
    let main = messages_in(&state, &agent, MAIN_ROOM).await;
    assert_eq!(main.len(), 1, "{main:?}");
    let (here, now_off) = main[0]
        .content
        .text
        .split_once("These automations are now off")
        .unwrap();
    assert!(here.contains("- Remind me to call the bank"), "{here}");
    assert!(now_off.contains("- Morning briefing"), "{now_off}");
    DaemonState::new()
        .restore_control_plane_snapshot(state.read().await.control_plane_snapshot())
        .expect("the removal restores");

    // The reminder still comes, in the main chat.
    state.write().await.schedules.remove(&unrelated.id);
    assert_eq!(service.tick_at(now_ms()).await.unwrap(), 1);
    let main = messages_in(&state, &agent, MAIN_ROOM).await;
    assert_eq!(body(&main[1]), "Call the bank now.");
    manager.shutdown().await;
}

#[tokio::test]
async fn a_bot_removal_that_could_not_be_saved_changes_nothing() {
    let (service, state, agent, manager, _) = fixture(vec![]).await;
    let connector = telegram(&state, &manager, &agent).await;
    let reminder = telegram_reminder(&service, &agent, &connector.id).await;
    let repeating = telegram_repeating(&service, &agent, &connector.id).await;
    let directory = tempfile::tempdir().unwrap();
    state.write().await.set_control_plane_store(Some(
        crate::control_plane_store::ControlPlaneStoreConfig::Json(directory.path().into()),
    ));
    assert!(manager.delete(connector.id.clone()).await.is_err());
    state.write().await.set_control_plane_store(None);
    assert_eq!(schedule(&state, &reminder.id).await, reminder);
    assert_eq!(schedule(&state, &repeating.id).await, repeating);
    assert!(messages_in(&state, &agent, MAIN_ROOM).await.is_empty());
    assert!(state.read().await.side_posts.is_empty());
    manager.shutdown().await;
}

#[tokio::test]
async fn an_earlier_failed_send_does_not_stop_later_telegram_automations() {
    for (status, runs) in [
        (ConnectorRuntimeStatus::Error, true),
        (ConnectorRuntimeStatus::Degraded, true),
        (ConnectorRuntimeStatus::CredentialRequired, false),
    ] {
        let (service, state, agent, manager, model) =
            fixture(vec![Step::Text(vec!["All good."])]).await;
        let connector = telegram(&state, &manager, &agent).await;

        manager.set_status_for_test(&connector.id, status).await;
        telegram_repeating(&service, &agent, &connector.id).await;
        assert_eq!(service.tick_at(now_ms()).await.unwrap(), 1);

        assert_eq!(model.requests().len(), usize::from(runs), "{status:?}");
        let main = messages_in(&state, &agent, MAIN_ROOM).await;
        assert_eq!(main.len(), 1, "{status:?}");
        assert_eq!(failed(&main[0]), !runs, "{status:?}");
        assert_eq!(state.read().await.outbound.len(), usize::from(runs));
        manager.shutdown().await;
    }
}
