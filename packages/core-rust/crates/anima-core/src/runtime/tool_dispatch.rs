use std::future::Future;
use std::sync::OnceLock;

use uuid::Uuid;

use super::{observer::tool_result_text, AgentRuntime, PreparedToolStep, RunFrame};
use crate::execution_limits::SettlementOutcome;
use crate::primitives::now_millis;
use crate::runtime_serde::{tool_step_input_json, tool_step_output_json};
use crate::{
    AgentState, Content, DataValue, EventType, Message, Step, StepStatus, TaskResult, TaskStatus,
    ToolCall,
};

pub(super) struct FinishedToolStep<'a> {
    pub(super) tool_call: &'a ToolCall,
    pub(super) idempotency_key: String,
    step_index: i32,
    pub(super) recovered: bool,
    pub(super) result: TaskResult<Content>,
    pub(super) duration_ms: u64,
}

impl FinishedToolStep<'_> {
    pub(super) fn finished_frame(&self, step_id: &str) -> RunFrame {
        RunFrame::ToolFinished {
            step_id: step_id.to_owned(),
            tool_call_id: self.tool_call.id.clone(),
            name: self.tool_call.name.clone(),
            status: self.result.status,
            duration_ms: self.duration_ms,
            result: tool_result_text(&self.result),
            recovered: self.recovered,
        }
    }
}

impl AgentRuntime {
    pub(super) async fn execute_tool_step<'a, F, Fut>(
        &self,
        mut step: PreparedToolStep<'a>,
        step_id: &str,
        message: &Message,
        execute_tool: &F,
        budget_failure: &OnceLock<String>,
    ) -> FinishedToolStep<'a>
    where
        F: Fn(AgentState, Message, ToolCall) -> Fut,
        Fut: Future<Output = TaskResult<Content>>,
    {
        let start = now_millis();
        let recovered = step.recovered_result.is_some();
        let result = self
            .dispatch_tool(&mut step, step_id, message, execute_tool, budget_failure)
            .await
            .unwrap_or_else(|error| {
                let reason = self
                    .winning_cancel()
                    .map_or_else(|| error.clone(), |cancel| cancel.tool_result().into());
                let _ = budget_failure.set(error);
                TaskResult::error(reason, 0)
            });
        FinishedToolStep {
            tool_call: step.tool_call,
            step_index: step.step_index,
            idempotency_key: step.idempotency_key,
            recovered,
            result,
            duration_ms: if recovered {
                0
            } else {
                now_millis().saturating_sub(start)
            },
        }
    }

    async fn dispatch_tool<F, Fut>(
        &self,
        step: &mut PreparedToolStep<'_>,
        step_id: &str,
        message: &Message,
        execute_tool: &F,
        budget_failure: &OnceLock<String>,
    ) -> Result<TaskResult<Content>, String>
    where
        F: Fn(AgentState, Message, ToolCall) -> Fut,
        Fut: Future<Output = TaskResult<Content>>,
    {
        let mut permit = match (&self.execution_context, &step.recovered_result) {
            (Some(context), None) => {
                let mut permit = context.reserve_tool(&step.idempotency_key).await?;
                if let Err(error) = permit.revalidate().await {
                    let _ = permit.finish(SettlementOutcome::ProvenNeverSent).await;
                    return Err(error);
                }
                Some(permit)
            }
            _ => None,
        };
        if let Some(observer) = &self.observer {
            observer.on_frame(RunFrame::ToolStarted {
                step_id: step_id.to_owned(),
                tool_call: observer.recorded_tool_call(step.tool_call).into_owned(),
            });
        }
        if let Some(result) = step.recovered_result.take() {
            return Ok(result);
        }

        let mut started = false;
        let call = Box::pin(async {
            if let Some(cancel) = self.winning_cancel() {
                return Err(cancel.run_error().to_owned());
            }
            if let Some(context) = &self.execution_context {
                context.check_live()?;
            }
            started = true;
            Ok(execute_tool(self.state.clone(), message.clone(), step.tool_call.clone()).await)
        });
        let result = match &self.execution_context {
            Some(context) => {
                let cancel = self.control.as_ref().map(|control| control.cancel.clone());
                context
                    .until_retired(call, cancel)
                    .await
                    .and_then(|result| result)
            }
            None => call.await,
        };
        if let Some(permit) = &mut permit {
            let outcome = if started {
                SettlementOutcome::Unknown { observed: None }
            } else {
                SettlementOutcome::ProvenNeverSent
            };
            if let Err(error) = permit.finish(outcome).await {
                // Accounting can fail after a real effect. Keep its result in the transcript.
                let _ = budget_failure.set(error);
            }
        }
        result
    }

    pub(super) async fn persist_tool_results(&mut self, results: &[FinishedToolStep<'_>]) {
        let Some(db) = self.db.clone() else { return };
        for step in results.iter().filter(|step| !step.recovered) {
            let terminal = Step {
                id: Uuid::new_v4().to_string(),
                agent_id: self.persistence_agent_id().to_owned(),
                step_index: step.step_index,
                idempotency_key: step.idempotency_key.clone(),
                step_type: "tool".to_string(),
                status: match step.result.status {
                    TaskStatus::Success => StepStatus::Done,
                    TaskStatus::Error => StepStatus::Failed,
                },
                input: Some(tool_step_input_json(
                    &self.recorded_tool_call(step.tool_call),
                )),
                output: Some(tool_step_output_json(&step.result)),
            };
            if let Err(error) = db.write_step(&terminal).await {
                self.record_event(
                    EventType::AgentMessage,
                    DataValue::String(format!(
                        "failed to persist done/failed step: step_index={}, error={error}",
                        step.step_index
                    )),
                );
            }
        }
    }
}
