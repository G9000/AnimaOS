//! Opt-in real subscription calls against a controlled, changing search source.
use super::{ApprovalPolicy, DataValue, Fixture, MessageRole, PolicyAction, RiskClass};
use crate::connectors::{credentials::InMemoryCredentialStore, runtime::ConnectorManager};
use crate::runs::RunSource;
use crate::schedules::{ScheduleOutcomeStatus, ScheduleTrigger, SchedulerService};
use crate::sessions::goals::GoalStatus;
use crate::tools::web_search::tests::HttpFixture;
use serde_json::json;
use std::{sync::Arc, time::Duration};

const SOURCE: &str = "https://example.com/northstar/catalog/atlas-24";
const ORIGIN: &str = "chat:completion";

fn quote(price: &str) -> serde_json::Value {
    let text = format!("Title: Northstar official catalog — Atlas 24 L backpack\nURL: {SOURCE}\nHighlights: The Northstar Atlas 24 L backpack is in stock. Current single-unit list price: USD {price}.");
    json!({"content":[{"type":"text","text":text}],"isError":false})
}

#[tokio::test]
#[ignore = "opt in to two bounded subscription runs with a loopback-only price feed"]
async fn live_chat_goal_price_change_returns_one_observed_report_to_its_origin() {
    let feed = HttpFixture::for_model(quote("129.61")).await;
    let adapter = Arc::new(crate::runtime_model::RuntimeModelAdapter::from_env(
        crate::chatgpt_auth::ChatGptAuth::new(),
    ));
    let mut fixture = Fixture::new(adapter, false, 8, true);
    fixture.coordinator.web_search = Some(feed.executor.clone());
    let state = fixture.coordinator.state.clone();
    {
        let mut state = state.write().await;
        let tools = state
            .tool_registry
            .resolve_descriptors(["web_search", "create_automation"])
            .unwrap();
        state
            .update_agent(
                &fixture.agent,
                anima_core::AgentConfigUpdate {
                    system: Some("Initiative: proactive. Take clear, reversible next steps within my goal and your granted tools.".into()),
                    tools: Some(tools),
                    ..Default::default()
                },
            )
            .unwrap();
        state.approvals.set_policy(
            &fixture.agent,
            ApprovalPolicy::default()
                .with(RiskClass::Read, PolicyAction::Allow)
                .with(RiskClass::Write, PolicyAction::Allow)
                .with(RiskClass::Network, PolicyAction::Allow),
        );
    }
    let connectors = ConnectorManager::new(
        state.clone(),
        fixture.coordinator.clone(),
        Arc::new(InMemoryCredentialStore::default()),
        Arc::new(crate::schedules::tests::NoopTelegram),
    );
    let scheduler = SchedulerService::new(state.clone(), fixture.coordinator.clone(), connectors);
    let due = (anima_core::primitives::now_millis() / 60_000 + 10) * 60_000;
    let at = chrono::DateTime::from_timestamp_millis(due as i64)
        .unwrap()
        .to_rfc3339();
    let request = format!("I'm deciding whether to buy the Northstar Atlas 24 L backpack today and can spend under USD 100. What's the price in the Northstar catalog now? The sale opens at {at}, and I can wait for the opening price before deciding. Include the catalog link. I'll handle the purchase myself.");
    let first = tokio::time::timeout(Duration::from_secs(180), fixture.run(&request))
        .await
        .expect("bounded owner run");
    assert_eq!(first.result.status, "success", "{:?}", first.result.error);
    let record = {
        let state = state.read().await;
        assert_eq!(
            state.schedules.len(),
            1,
            "the owner turn must arrange exactly one check; fixture replies: {:?}",
            state.agents[&fixture.agent]
                .messages()
                .iter()
                .filter(|m| m.room_id == ORIGIN
                    && matches!(m.role, MessageRole::Assistant | MessageRole::Tool))
                .map(|m| (m.role, m.content.text.chars().take(750).collect::<String>()))
                .collect::<Vec<_>>()
        );
        let record = state.schedules.values().next().unwrap().clone();
        assert!(
            matches!(record.trigger, ScheduleTrigger::Once {at_ms} if at_ms == due),
            "expected one sale-opening check at {at}; registered {:?}",
            record.trigger
        );
        let check = record.goal_check.as_ref().expect("a goal-linked check");
        assert_eq!(
            (
                check.session_id.as_str(),
                check.max_checks,
                check.claimed_checks
            ),
            (ORIGIN, 1, 0)
        );
        let session = state.sessions.get(&fixture.agent, ORIGIN).unwrap();
        assert!(
            session.chat_goals.iter().any(|g| g.id == check.goal_id
                && g.revision == check.goal_revision
                && g.status == GoalStatus::Waiting),
            "check binds revision {}; saved goals: {:?}",
            check.goal_revision,
            session
                .chat_goals
                .iter()
                .map(|g| (g.status, g.revision))
                .collect::<Vec<_>>()
        );
        assert!(state.agents[&fixture.agent]
            .messages()
            .iter()
            .any(|msg| msg.room_id == ORIGIN
                && msg.role == MessageRole::Tool
                && msg.content.text.contains("129.61")
                && msg.content.text.contains(SOURCE)));
        assert!(
            state.agents[&fixture.agent]
                .messages()
                .iter()
                .any(|msg| msg.room_id == ORIGIN
                    && msg.role == MessageRole::Assistant
                    && msg.content.text.contains("129.61")),
            "the owner must receive the current price as well as the later report"
        );
        record
    };
    assert_eq!(scheduler.tick_at(due - 1).await.unwrap(), 0);
    feed.replace_result(quote("83.47"));
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(180), scheduler.tick_at(due))
            .await
            .expect("bounded scheduled run")
            .unwrap(),
        1
    );
    assert_eq!(scheduler.tick_at(due + 1).await.unwrap(), 0);
    {
        let requests = feed.records.lock().unwrap();
        let queries: Vec<_> = requests
            .iter()
            .filter(|(_, request)| request["method"] == "tools/call")
            .map(|(_, request)| {
                request["params"]["arguments"]["query"]
                    .as_str()
                    .unwrap()
                    .to_ascii_lowercase()
            })
            .collect();
        assert!(
            queries.len() >= 2
                && queries
                    .iter()
                    .all(|query| query.contains("atlas") || query.contains("northstar")),
            "both lookups must concern the requested product"
        );
    }
    {
        let state = state.read().await;
        let finished = &state.schedules[&record.id];
        assert!(!finished.enabled);
        assert_eq!(finished.goal_check.as_ref().unwrap().claimed_checks, 1);
        assert_eq!(
            finished
                .last_safe_outcome
                .as_ref()
                .map(|outcome| &outcome.status),
            Some(&ScheduleOutcomeStatus::Spoke),
            "scheduled fixture outcome: {:?}; run errors: {:?}",
            finished.last_safe_outcome,
            state
                .runs
                .for_agent(&fixture.agent)
                .iter()
                .map(|r| &r.error)
                .collect::<Vec<_>>()
        );
        let runs = state.runs.for_agent(&fixture.agent);
        assert_eq!(runs.len(), 2);
        let wake = runs
            .iter()
            .find(|run| run.source == RunSource::Schedule)
            .unwrap();
        assert_eq!(wake.source_ref.as_deref(), Some(record.id.as_str()));
        let messages = state.agents[&fixture.agent].messages();
        let room = crate::sessions::schedule_room_id(&record.id);
        assert!(
            messages.iter().any(|msg| msg.room_id == room
                && msg.role == MessageRole::Tool
                && msg.content.text.contains("83.47")
                && msg.content.text.contains(SOURCE)),
            "the scheduled model must see the changed quote in a native result"
        );
        let reports: Vec<_> = messages
            .iter()
            .filter(|msg| {
                msg.role == MessageRole::Assistant
                    && msg
                        .content
                        .metadata
                        .as_ref()
                        .and_then(|meta| meta.get("automationId"))
                        == Some(&DataValue::String(record.id.clone()))
            })
            .collect();
        assert_eq!(reports.len(), 1);
        assert_eq!(reports[0].room_id, ORIGIN);
        assert!(
            reports[0].content.text.contains("83.47") && reports[0].content.text.contains(SOURCE),
            "the origin report must contain the independently observed price and catalog link: {}",
            reports[0].content.text
        );
        println!("GOAL_PRICE_LIVE_ACCEPTED model=gpt-6-luna checks=1 owner_runs=1 wake_runs=1 reports=1 before_usd=129.61 after_usd=83.47");
    }
    feed.close().await;
}
