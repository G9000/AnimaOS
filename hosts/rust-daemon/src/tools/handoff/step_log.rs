//! A retry can recover a step before the normal tool checks. Remember the
//! idempotency key and status without making run-local evidence replayable.
use super::{participates, source_argument, References, FILE, MAIL};
use anima_core::{DatabaseAdapter, PersistenceError, PersistenceResult, Step, StepStatus};
use async_trait::async_trait;
use serde_json::{json, Value};
use std::sync::Arc;

pub(crate) struct StepLog {
    pub(crate) inner: Arc<dyn DatabaseAdapter>,
    pub(crate) references: Arc<References>,
}

impl StepLog {
    fn private_tool<'a>(&self, step: &'a Step) -> Option<&'a str> {
        let input = step.input.as_ref()?;
        let name = input.get("name")?.as_str()?;
        if step.step_type != "tool" || !participates(name) {
            return None;
        }
        let explicit = input
            .get("args")?
            .as_object()?
            .keys()
            .any(|k| source_argument(k));
        let implicit = matches!(name, FILE | MAIL | "calculate") && self.references.selected();
        (explicit || implicit).then_some(name)
    }
}

#[async_trait]
impl DatabaseAdapter for StepLog {
    async fn write_step(&self, step: &Step) -> PersistenceResult<()> {
        let Some(name) = self.private_tool(step) else {
            return self.inner.write_step(step).await;
        };
        let record = Step {
            id: step.id.clone(),
            agent_id: step.agent_id.clone(),
            step_index: step.step_index,
            idempotency_key: step.idempotency_key.clone(),
            step_type: step.step_type.clone(),
            status: step.status.clone(),
            input: Some(json!({"name": name, "sourceHandoff": true})),
            output: None,
        };
        self.inner.write_step(&record).await
    }

    async fn get_step_by_idempotency_key(
        &self,
        agent: &str,
        key: &str,
    ) -> PersistenceResult<Option<Step>> {
        let step = self.inner.get_step_by_idempotency_key(agent, key).await?;
        if step.as_ref().is_some_and(|s| {
            s.status != StepStatus::Pending
                && s.input.as_ref().and_then(|i| i.get("sourceHandoff")) == Some(&Value::Bool(true))
        }) {
            return Err(PersistenceError::Query(
                "The previous source selection expired. Check for an existing file or draft before you re-read the source in a new request.".into(),
            ));
        }
        Ok(step)
    }

    async fn list_agent_steps(&self, agent: &str) -> PersistenceResult<Vec<Step>> {
        self.inner.list_agent_steps(agent).await
    }
}
