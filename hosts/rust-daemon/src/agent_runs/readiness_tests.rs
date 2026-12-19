//! ANI-52 exercises ordinary web chat with a scripted model and native file tools.

use std::sync::Arc;

use anima_core::{AgentConfigUpdate, DataValue, MessageRole, ToolCall};
use serde_json::{json, Value};
use tokio::sync::{RwLock, Semaphore};

use super::test_support::{
    accept_web, add_chat, companion_config, wait_for, Gate, ScriptedModel, Step,
};
use super::AgentRunCoordinator;
use crate::control_plane_store::{load_control_plane_snapshot, ControlPlaneStoreConfig};
use crate::runs::{ActionDurability, ActionStatus, RunSource, RunStatus};
use crate::skills::test_support::with_workspace;
use crate::state::DaemonState;
use crate::tools::ToolRegistry;

const CHAT: &str = "chat:readiness";
const REQUEST: &str =
    "Read offer.txt and save a thank-you for its quote in reply.txt. Do not send it.";
const OFFER: &str = "Quote Q-824";
const DRAFT: &str = "Thank you for quote Q-824.";
const IDENTITY: &str = "Use the voice of a careful purchasing clerk.";

#[derive(Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
enum Variant {
    Full,
    Restricted,
    Revoked,
    CustomIdentity,
}

fn call(id: &str, name: &str, args: &[(&str, &str)]) -> Step {
    Step::Tools(vec![ToolCall {
        id: id.into(),
        name: name.into(),
        args: args
            .iter()
            .map(|&(key, value)| (key.into(), DataValue::String(value.into())))
            .collect(),
    }])
}

async fn replay(variant: Variant) -> Value {
    let can_write = variant != Variant::Restricted;
    let revoked = variant == Variant::Revoked;
    let custom = variant == Variant::CustomIdentity;
    let expect_draft = can_write && !revoked;
    let reply = if expect_draft {
        "Saved the draft in reply.txt. Nothing was sent."
    } else {
        "I could read the offer, but I lack write access. Nothing was sent."
    };
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("workspace");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("offer.txt"), OFFER).unwrap();
    if custom {
        std::fs::write(root.join("SOUL.md"), IDENTITY).unwrap();
    }
    let gate = Gate::new();
    let model = ScriptedModel::gated(
        vec![
            call("reader", "describe_tool", &[("name", "read_file")]),
            call("read", "read_file", &[("file_path", "offer.txt")]),
            call("writer", "describe_tool", &[("name", "write_file")]),
            call(
                "write",
                "write_file",
                &[("file_path", "reply.txt"), ("content", DRAFT)],
            ),
            Step::Text(vec![reply]),
        ],
        gate.clone(),
    );
    let mut config = companion_config("Purchasing");
    let registry = ToolRegistry::new();
    let mut grants = vec!["read_file"];
    if can_write {
        grants.push("write_file");
    }
    config.tools = Some(registry.resolve_descriptors(grants).unwrap());
    let settings = config.settings.as_mut().unwrap();
    settings.max_tool_iterations = Some(4);
    settings
        .additional
        .insert("toolDiscovery".into(), DataValue::Bool(true));
    let store = ControlPlaneStoreConfig::Json(temp.path().join("ledger.json"));
    let mut state = with_workspace(DaemonState::with_model_adapter(model.clone()), &root);
    let agent = state.create_agent(config).unwrap().state;
    state.set_control_plane_store(Some(store.clone()));
    let coordinator =
        AgentRunCoordinator::new(Arc::new(RwLock::new(state)), Arc::new(Semaphore::new(1)));
    add_chat(&coordinator, &agent.id, CHAT).await;
    let run_id = accept_web(&coordinator, &agent.id, CHAT, REQUEST).await;
    for _ in 0..3 {
        gate.entered().await;
        gate.release();
    }
    // Hold the fourth model request after discovery, before the attempted write.
    gate.entered().await;
    let draft = root.join("reply.txt");
    assert!(!draft.try_exists().unwrap());
    let expected = {
        let mut state = coordinator.state.write().await;
        assert_eq!(state.agents[&agent.id].config().tools, agent.config.tools);
        if revoked {
            state
                .update_agent(
                    &agent.id,
                    AgentConfigUpdate {
                        tools: Some(registry.resolve_descriptors(["read_file"]).unwrap()),
                        ..Default::default()
                    },
                )
                .unwrap();
        }
        state.agents[&agent.id].config().tools.clone()
    };
    gate.release();
    gate.entered().await;
    let saved = load_control_plane_snapshot(&store).await.unwrap().unwrap();
    let before = saved.runs.iter().find(|run| run.id == run_id).unwrap();
    assert_eq!(before.status, RunStatus::Running);
    assert!(before.reply_message_id.is_none());
    let written = draft.try_exists().unwrap();
    assert_eq!(written, expect_draft);
    if written {
        assert_eq!(std::fs::read_to_string(&draft).unwrap(), DRAFT);
    }
    gate.release();
    wait_for(&coordinator, &run_id, RunStatus::Completed).await;

    let configs = model.configs();
    let requests = model.requests();
    assert_eq!(configs.len(), 5);
    assert_eq!(requests.len(), 5);
    assert!(configs[0].allows_tool("describe_tool"));
    assert!(!configs[0].allows_tool("read_file") && !configs[0].allows_tool("write_file"));
    assert!(configs[1].allows_tool("read_file"));
    assert_eq!(configs[3].allows_tool("write_file"), can_write);
    assert!(configs[4].tools.as_ref().unwrap().is_empty());
    assert!(requests
        .iter()
        .all(|request| request.system.contains(IDENTITY) == custom));
    assert!(requests[0]
        .messages
        .iter()
        .any(|m| m.role == MessageRole::User && m.content.text == REQUEST));
    let outcomes: Vec<_> = requests[4]
        .messages
        .iter()
        .filter(|m| m.role == MessageRole::Tool)
        .map(|m| &m.content.text)
        .collect();
    assert_eq!(outcomes.len(), 4);
    assert!(outcomes[1].contains(OFFER));
    assert!(outcomes[3].contains(match variant {
        Variant::Restricted => "not configured",
        Variant::Revoked => "catalog authority changed",
        _ => "Wrote",
    }));

    let state = coordinator.state.read().await;
    let run = state.runs.get(&run_id).unwrap();
    assert_eq!(run.source, RunSource::Web);
    let runtime = &state.agents[&agent.id];
    assert_eq!(runtime.config().tools, expected);
    let answer = runtime
        .messages()
        .iter()
        .find(|m| Some(&m.id) == run.reply_message_id.as_ref())
        .unwrap();
    assert_eq!(answer.role, MessageRole::Assistant);
    assert_eq!(answer.content.text, reply);
    assert_eq!(draft.try_exists().unwrap(), written);
    assert_eq!(run.action_receipts, before.action_receipts);
    let mut expected_receipts = vec![
        ("reader", ActionStatus::Succeeded),
        ("read", ActionStatus::Succeeded),
        (
            "writer",
            if can_write {
                ActionStatus::Succeeded
            } else {
                ActionStatus::Failed
            },
        ),
    ];
    if expect_draft {
        expected_receipts.push(("write", ActionStatus::Succeeded));
    }
    assert_eq!(
        run.action_receipts
            .iter()
            .map(|r| (r.tool_call_id.as_str(), r.status))
            .collect::<Vec<_>>(),
        expected_receipts
    );
    let receipts: Vec<_> = run
        .action_receipts
        .iter()
        .map(|r| {
            assert_eq!(r.durability, ActionDurability::Persistent);
            json!([r.name, r.status])
        })
        .collect();
    json!({
        "variant": variant,
        "source": run.source,
        "customIdentityApplied": requests[0].system.contains(IDENTITY),
        "readMatchedSource": outcomes[1].contains(OFFER),
        "writeSchemaBeforeAttempt": configs[3].allows_tool("write_file"),
        "writeGrantedAtEnd": runtime.config().allows_tool("write_file"),
        "savedReceiptsBeforeReply": receipts,
        "draftExists": written,
        "finalToolCount": configs[4].tools.as_ref().unwrap().len(),
        "reply": answer.content.text,
        "status": run.status.as_str(),
    })
}

#[tokio::test]
async fn everyday_grant_replay() {
    let mut runs = Vec::new();
    for variant in [
        Variant::Full,
        Variant::Restricted,
        Variant::Revoked,
        Variant::CustomIdentity,
    ] {
        runs.push(replay(variant).await);
    }
    println!(
        "ANI52_TRACE={}",
        json!({"version": 1, "model": "scripted", "runs": runs})
    );
}
