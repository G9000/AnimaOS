use super::*;
use crate::agent_runs::test_support::{chat_request, ScriptedModel, Step};
use anima_core::{DatabaseAdapter, PersistenceResult, Step as Record, StepStatus};
use std::sync::Mutex;

#[derive(Default)]
pub(super) struct Recorder(Mutex<Vec<Record>>);

#[async_trait::async_trait]
impl DatabaseAdapter for Recorder {
    async fn write_step(&self, step: &Record) -> PersistenceResult<()> {
        self.0.lock().unwrap().push(step.clone());
        Ok(())
    }

    async fn get_step_by_idempotency_key(
        &self,
        agent: &str,
        key: &str,
    ) -> PersistenceResult<Option<Record>> {
        Ok(self
            .0
            .lock()
            .unwrap()
            .iter()
            .rev()
            .find(|s| s.agent_id == agent && s.idempotency_key == key)
            .cloned())
    }

    async fn list_agent_steps(&self, agent: &str) -> PersistenceResult<Vec<Record>> {
        Ok(self
            .0
            .lock()
            .unwrap()
            .iter()
            .filter(|s| s.agent_id == agent)
            .cloned()
            .collect())
    }
}

impl Recorder {
    pub(super) fn assert_private(&self, names: &[&str]) {
        let steps = self.0.lock().unwrap();
        assert_eq!(steps.len(), 2 * names.len());
        for (pair, name) in steps.chunks_exact(2).zip(names) {
            assert_eq!(pair[0].status, StepStatus::Pending);
            assert_eq!(pair[1].status, StepStatus::Done);
            assert_eq!(pair[0].idempotency_key, pair[1].idempotency_key);
            for step in pair {
                assert_eq!(
                    step.input,
                    Some(serde_json::json!({"name":name,"sourceHandoff":true}))
                );
                assert!(step.output.is_none());
            }
        }
    }
}

#[tokio::test]
async fn ordinary_steps_keep_their_result_and_pending_drafts_stay_unresolved() {
    let log = crate::tools::handoff::step_log::StepLog {
        inner: Arc::new(Recorder::default()),
        references: Arc::default(),
    };
    let ordinary = Record {
        id: "step1".into(),
        agent_id: "owner".into(),
        step_index: 0,
        idempotency_key: "ordinary".into(),
        step_type: "tool".into(),
        status: StepStatus::Done,
        input: Some(serde_json::json!({"name":"calculate","args":{"expression":"1+1"}})),
        output: Some(serde_json::json!({"status":"success","data":"2"})),
    };
    log.write_step(&ordinary).await.unwrap();
    let result = log
        .get_step_by_idempotency_key("owner", "ordinary")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(result.input, ordinary.input);
    assert_eq!(result.output, ordinary.output);
    let pending = Record {
        id: "step2".into(),
        step_index: 1,
        idempotency_key: "draft".into(),
        status: StepStatus::Pending,
        input: Some(
            serde_json::json!({"name":"mail_create_draft","args":{"sourceRef":"invalid","body":"private"}}),
        ),
        output: None,
        ..ordinary
    };
    log.write_step(&pending).await.unwrap();
    let marker = log
        .get_step_by_idempotency_key("owner", "draft")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(marker.status, StepStatus::Pending);
    assert_eq!(
        marker.input.unwrap(),
        serde_json::json!({"name":"mail_create_draft","sourceHandoff":true})
    );
}

#[tokio::test]
async fn durable_retry_cannot_replay_an_expired_selection_or_resume_writing() {
    let select = call(
        "select",
        "read_file",
        &[("file_path", "quote.txt"), ("for_use", "write_file")],
    );
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![select.clone()]),
        Step::Text(vec!["Read the quote."]),
        Step::Tools(vec![select]),
        Step::Tools(vec![call(
            "unbound",
            "write_file",
            &[("file_path", "reply.txt"), ("content", "expired")],
        )]),
    ]);
    let temp = tempfile::tempdir().unwrap();
    let quote = temp.path().join("quote.txt");
    std::fs::write(&quote, "RM524").unwrap();
    let mut state = crate::skills::test_support::with_workspace(
        DaemonState::with_model_adapter(model.clone()),
        temp.path(),
    );
    let db = Arc::new(Recorder::default());
    state.set_database(db.clone());
    let agent = owner(&mut state, "retry-owner");
    let coordinator =
        AgentRunCoordinator::new(Arc::new(RwLock::new(state)), Arc::new(Semaphore::new(1)));
    let request = || {
        let mut input = chat_request(&agent, "chat:retry", "Select the quote for a file reply.");
        input.idempotency_key = Some("same-owner-request".into());
        input
    };
    let first = coordinator.run(request()).await.unwrap();
    assert_eq!(first.result.status, "success");
    db.assert_private(&["read_file"]);
    std::fs::write(quote, "RM999").unwrap();
    let retried = coordinator.run(request()).await.unwrap();
    assert!(retried.result.error.unwrap().contains("selection expired"));
    assert_eq!(model.requests().len(), 3);
    db.assert_private(&["read_file"]);
    assert!(!temp.path().join("reply.txt").exists());
}
