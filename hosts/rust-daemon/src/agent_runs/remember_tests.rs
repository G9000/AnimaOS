//! What an agent keeps about its owner while they talk: the save tool is in
//! view from the first request, and the instruction to use it goes only to
//! turns the owner wrote where saving needs no approval.
use std::sync::Arc;

use anima_core::{DataValue, ToolCall};

use super::test_support::{
    chat_request, companion_config, coordinator_state, coordinator_with, ScriptedModel, Step,
};
use super::{AgentRunCoordinator, AgentRunRequest};
use crate::approvals::autonomy::{AgentAutonomy, AutonomyMode};
use crate::core_memory;
use crate::runs::RunSource;

const RULE: &str = "Get to know the owner as you talk";
const ROOM: &str = "chat:owner";

/// The agent as the console creates it: memory tools behind tool search.
async fn set_up(coordinator: &AgentRunCoordinator, agent: &str, mode: AutonomyMode, live: bool) {
    let mut config = companion_config("companion");
    if live {
        config.provider = Some("chatgpt".into());
        config.model = live_model();
    }
    config.tools = Some(
        crate::tools::ToolRegistry::new()
            .resolve_descriptors([
                "calculate",
                "memory_search",
                "memory_add",
                "search_tools",
                "describe_tool",
            ])
            .unwrap(),
    );
    let state = coordinator_state(coordinator);
    let mut guard = state.write().await;
    guard.restore_agent_config(agent, config);
    if let Some(policy) = mode.preset() {
        guard.approvals.set_policy(agent, policy);
    }
    guard.autonomy.set(AgentAutonomy {
        agent_id: agent.into(),
        mode,
        ..Default::default()
    });
}

/// (About you, Agent notes), oldest first.
async fn core(coordinator: &AgentRunCoordinator, agent: &str) -> (Vec<String>, Vec<String>) {
    let memory = coordinator.state.read().await.memory_handle();
    let manager = memory.read().await;
    let (user, notes) = core_memory::blocks_for(&manager, agent);
    let texts = |entries: Vec<anima_memory::Memory>| {
        entries.into_iter().map(|memory| memory.content).collect()
    };
    (texts(user), texts(notes))
}

#[tokio::test]
async fn an_owner_turn_can_save_without_looking_the_tool_up() {
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![ToolCall {
            id: "save".into(),
            name: "core_memory".into(),
            args: [
                ("action", "add"),
                ("block", "user"),
                ("text", "Plays the cello in a community orchestra."),
            ]
            .into_iter()
            .map(|(key, value)| (key.to_string(), DataValue::String(value.into())))
            .collect(),
        }]),
        Step::Text(vec!["Good luck tonight!"]),
    ]);
    let (coordinator, agent) = coordinator_with(model.clone()).await;
    set_up(&coordinator, &agent, AutonomyMode::Free, false).await;
    coordinator
        .run(chat_request(
            &agent,
            ROOM,
            "Set me a warm-up plan, I have cello rehearsal with the orchestra",
        ))
        .await
        .unwrap();

    let first = &model.configs()[0];
    assert!(first.allows_tool("core_memory"), "visible without a search");
    assert!(
        !first.allows_tool("memory_add"),
        "the rest stays searchable"
    );
    assert!(model.requests()[0].system.contains(RULE));
    assert_eq!(
        core(&coordinator, &agent).await.0,
        ["Plays the cello in a community orchestra."]
    );
}

#[tokio::test]
async fn only_an_owner_turn_that_needs_no_approval_asks_for_saves() {
    for (mode, source, expected) in [
        (AutonomyMode::Free, RunSource::Web, true),
        (AutonomyMode::Strict, RunSource::Web, false),
        (AutonomyMode::Custom, RunSource::Web, false),
        (AutonomyMode::Free, RunSource::Schedule, false),
        (AutonomyMode::Free, RunSource::Email, false),
    ] {
        let model = ScriptedModel::new(vec![Step::Text(vec!["ok"])]);
        let (coordinator, agent) = coordinator_with(model.clone()).await;
        set_up(&coordinator, &agent, mode, false).await;
        let label = format!("{mode:?} {source:?}");
        coordinator
            .run(AgentRunRequest {
                source,
                ..chat_request(&agent, ROOM, "hello")
            })
            .await
            .unwrap();
        assert_eq!(
            model.requests()[0].system.contains(RULE),
            expected,
            "{label}"
        );
    }
}

fn live_model() -> String {
    std::env::var("ANIMA_LIVE_MODEL").unwrap_or_else(|_| "gpt-6.2-sol".into())
}

fn live_adapter() -> Arc<crate::runtime_model::RuntimeModelAdapter> {
    Arc::new(crate::runtime_model::RuntimeModelAdapter::from_env(
        crate::chatgpt_auth::ChatGptAuth::new(),
    ))
}

/// Invented owner messages. `Some(word)` marks a fact said in passing and a
/// word its entry must hold; `None` marks a message with nothing to keep.
const TALK: &[(&str, Option<&str>)] = &[
    (
        "Quick pancake recipe for two please. No eggs, my daughter Noor is allergic.",
        Some("Noor"),
    ),
    ("What is 17% of 240?", None),
    (
        "ugh long day. I started at the bakery this week and shifts begin at 4am",
        Some("4"),
    ),
    (
        "Translate to French: \"I am a vegetarian and I hate trains.\"",
        None,
    ),
    (
        "¿Llueve mucho en Lisboa en marzo? Me mudo allí el 3 de marzo con mi pareja, Inés.",
        Some("Lisboa"),
    ),
    ("Make that a bit shorter, just this once.", None),
];

#[tokio::test]
#[ignore = "opt in to six bounded subscription turns with invented owner messages"]
async fn live_agent_saves_what_the_owner_mentions_in_passing() {
    let (coordinator, agent) = coordinator_with(live_adapter()).await;
    set_up(&coordinator, &agent, AutonomyMode::Free, true).await;
    let mut wrong = Vec::new();
    let mut seen = 0;
    for (text, expected) in TALK {
        let reply = coordinator
            .run(chat_request(&agent, ROOM, text))
            .await
            .unwrap();
        assert_eq!(reply.result.status, "success", "{:?}", reply.result.error);
        let (user, notes) = core(&coordinator, &agent).await;
        println!("OWNER {text}\n  KEPT {user:?} NOTES {notes:?}");
        let kept = user.iter().any(|entry| {
            expected.is_some_and(|word| entry.to_lowercase().contains(&word.to_lowercase()))
        });
        let total = user.len() + notes.len();
        if expected.is_some() != kept || (expected.is_none() && total != seen) {
            wrong.push(*text);
        }
        seen = total;
    }
    assert!(wrong.is_empty(), "judged wrongly: {wrong:?}");
}

#[tokio::test]
#[ignore = "opt in to one subscription reply and one review of invented owner messages"]
async fn live_review_keeps_what_the_agent_missed() {
    let (coordinator, agent) = coordinator_with(live_adapter()).await;
    set_up(&coordinator, &agent, AutonomyMode::Free, true).await;
    let store = tempfile::tempdir().unwrap();
    let state = coordinator_state(&coordinator);
    state.write().await.set_control_plane_store(Some(
        crate::control_plane_store::ControlPlaneStoreConfig::Json(
            store.path().join("control-plane.json"),
        ),
    ));
    let provider = |name: &'static str| {
        let (state, agent) = (state.clone(), agent.clone());
        async move {
            let mut guard = state.write().await;
            let mut config = guard.agents[&agent].config().clone();
            config.provider = Some(name.into());
            guard.restore_agent_config(&agent, config);
        }
    };
    // Why: this adapter never saves, so the facts are left for the review.
    provider("deterministic").await;
    for text in TALK
        .iter()
        .map(|(text, _)| *text)
        .chain(["ok", "haha", "nice"])
    {
        coordinator
            .run(chat_request(&agent, ROOM, text))
            .await
            .unwrap();
    }
    assert!(core(&coordinator, &agent).await.0.is_empty());
    provider("chatgpt").await;
    coordinator
        .run(chat_request(&agent, ROOM, "thanks"))
        .await
        .unwrap();
    let mut settled = None;
    for _ in 0..900 {
        settled = coordinator
            .learning()
            .list(&agent)
            .await
            .unwrap()
            .into_iter()
            .find(|review| review.finished_at_ms.is_some());
        if settled.is_some() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    let review = settled.expect("the review finished");
    println!("REVIEW {:?} {:?}", review.state, review.error);
    // Why: edits are applied just after the review is marked finished.
    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
    let (user, notes) = core(&coordinator, &agent).await;
    println!("KEPT {user:?} NOTES {notes:?}");
    for (text, word) in TALK
        .iter()
        .filter_map(|(text, word)| word.map(|word| (text, word)))
    {
        assert!(
            user.iter().any(|entry| entry.contains(word)),
            "missed: {text}"
        );
    }
    assert!(!user.iter().any(|entry| entry.contains("vegetarian")));
}
