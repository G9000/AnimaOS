use super::{desktop_config, request, ACT};
use crate::agent_runs::test_support::{ScriptedModel, Step};
use crate::live::{LiveHub, LiveRun};
use crate::runs::{RunRecord, RunSource, RunStart};
use anima_core::turn_recovery::{TurnBinding, TurnCheckpoint, TurnCheckpointSink, TurnToolIntent};
use anima_core::{AgentRuntime, Content, DataValue, MessageRole, TaskResult, TaskStatus};
use std::sync::{Arc, Mutex};

#[derive(Default)]
struct Checkpoints(Mutex<Vec<TurnToolIntent>>);

#[async_trait::async_trait]
impl TurnCheckpointSink for Checkpoints {
    async fn save(&self, checkpoint: TurnCheckpoint) -> Result<(), String> {
        assert!(!serde_json::to_string(&checkpoint)
            .unwrap()
            .contains("private-desktop-sentinel"));
        self.0.lock().unwrap().extend(checkpoint.pending_tools);
        Ok(())
    }
}

#[tokio::test]
async fn desktop_values_reach_dispatch_but_never_history_activity_or_the_next_request() {
    let private = "password=private-desktop-sentinel";
    let call = request(
        ACT,
        &[
            ("observationId", "fresh"),
            ("controlId", "c2"),
            ("action", "set_value"),
            ("value", private),
        ],
    );
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![call.clone()]),
        Step::Text(vec!["Refused."]),
    ]);
    let mut runtime = AgentRuntime::new(desktop_config(), model.clone());
    let record = RunRecord::running(
        RunStart {
            agent_id: runtime.state().id.clone(),
            session_id: "chat:desktop".into(),
            source: RunSource::Web,
            source_ref: None,
            idempotency_key: None,
            text: "Fill the test field".into(),
            model: "scripted".into(),
            provider: None,
            parent_run_id: None,
        },
        10,
    );
    let hub = LiveHub::new(32);
    let active = LiveRun::register(hub.clone(), &record, None);
    runtime.set_run_id(&record.id);
    runtime.set_run_observer(active.observer());
    let checkpoints = Arc::new(Checkpoints::default());
    runtime.set_turn_checkpoint_sink(
        TurnBinding {
            root_run_id: record.id.clone(),
            attempt_run_id: record.id.clone(),
            agent_id: record.agent_id.clone(),
            session_id: record.session_id.clone(),
            original_input_digest: "a".repeat(64),
            attempt_input_digest: "a".repeat(64),
            workspace_digest: "b".repeat(64),
            config_digest: "c".repeat(64),
            automatic_eligible: false,
        },
        checkpoints.clone(),
    );
    let result = runtime
        .run_with_context_and_tools(
            Vec::new(),
            Content {
                text: "Fill the test field".into(),
                ..Content::default()
            },
            |_, _, actual| {
                assert_eq!(actual, call);
                let error = super::observed().action(&actual).unwrap_err();
                async move { TaskResult::error(error, 0) }
            },
        )
        .await;
    assert_eq!(result.status, TaskStatus::Success);
    assert_eq!(
        checkpoints.0.lock().unwrap().as_slice(),
        [TurnToolIntent::from_call(&call)]
    );
    let cards = hub.runs().view(&record.id).unwrap().tools;
    assert_eq!(cards.len(), 1);
    assert!(!cards[0]
        .arguments_preview
        .contains("private-desktop-sentinel"));
    assert!(cards[0].arguments_preview.contains("set_value"));
    let requests = model.requests();
    assert_eq!(requests.len(), 2);
    let next = &requests[1].messages;
    assert_eq!(
        next.iter().map(|m| m.role).collect::<Vec<_>>(),
        [MessageRole::User, MessageRole::Assistant, MessageRole::Tool]
    );
    let args = match &next[1].content.metadata.as_ref().unwrap()["toolCalls"] {
        DataValue::Array(calls) => &calls[0],
        _ => panic!("expected assistant tool call"),
    };
    assert!(format!("{args:?}").contains("set_value"));
    for output in [
        format!("{next:?}"),
        format!("{:?}", runtime.messages()),
        format!("{:?}", runtime.events()),
        format!("{:?}", runtime.snapshot()),
    ] {
        assert!(!output.contains("private-desktop-sentinel"));
    }
}

#[tokio::test]
async fn desktop_action_receipts_keep_the_target_but_omit_the_field_value() {
    use crate::agent_runs::{
        action_receipts::RunActionJournal, test_support::ledger_run, AgentRunCoordinator,
    };
    use crate::state::DaemonState;
    use tokio::sync::{RwLock, Semaphore};

    let mut daemon = DaemonState::new();
    let agent = daemon.create_agent(desktop_config()).unwrap().state;
    let state = Arc::new(RwLock::new(daemon));
    let coordinator = AgentRunCoordinator::new(state.clone(), Arc::new(Semaphore::new(1)));
    let link = ledger_run(&coordinator, &agent.id, "chat:desktop").await;
    let cancel = state.read().await.live.runs().register(&link.run_id).cancel;
    let journal = RunActionJournal::new(
        &state,
        coordinator.control_plane_transactions(),
        link.clone(),
        cancel,
        None,
    );
    let private = "private-desktop-sentinel";
    let call = request(
        ACT,
        &[
            ("observationId", "fresh"),
            ("controlId", "c2"),
            ("action", "set_value"),
            ("value", private),
        ],
    );
    journal.begin(&call).await.unwrap();
    journal
        .finish(&call, &TaskResult::error("No action ran", 0), 0)
        .await
        .unwrap();
    let guard = state.read().await;
    let receipts = &guard.runs.get(&link.run_id).unwrap().action_receipts;
    assert_eq!(receipts.len(), 1);
    let args: serde_json::Value = serde_json::from_str(&receipts[0].arguments_preview).unwrap();
    assert_eq!(args["controlId"], "c2");
    assert_eq!(args["action"], "set_value");
    assert!(!serde_json::to_string(&receipts).unwrap().contains(private));
}
