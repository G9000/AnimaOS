use anima_core::{execution_limits::*, *};
use std::sync::{
    atomic::{AtomicU8, Ordering},
    Arc, Mutex,
};
use uuid::Uuid;

const PAUSED: u8 = 1;
const STOPPED: u8 = 2;
const RESUMED: u8 = 3;

#[derive(Clone, Default)]
pub struct DurableControl {
    action: Arc<AtomicU8>,
    cancel: CancelSignal,
}
impl DurableControl {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn stop(&self) {
        self.action.store(STOPPED, Ordering::SeqCst);
        self.cancel.cancel();
    }
    pub fn pause(&self) {
        self.update_before_stop(PAUSED);
    }
    pub fn resume(&self) {
        self.update_before_stop(RESUMED);
    }
    fn update_before_stop(&self, action: u8) {
        let _ = self
            .action
            .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |current| {
                (current != STOPPED).then_some(action)
            });
    }
    /// Restores the existing scope/deadline. Never creates replacement allowance.
    pub fn execution_context(
        &self,
        scope: &ExecutionScope,
        run: Uuid,
        port: Arc<dyn ExecutionBudgetPort>,
        clock: Arc<dyn ExecutionClock>,
    ) -> Result<ExecutionContext, String> {
        scope.validate()?;
        if run.is_nil() {
            return Err("invalid execution run".into());
        }
        Ok(ExecutionContext {
            scope_id: scope.id.clone(),
            run_id: run.to_string(),
            port,
            clock,
            cancel: self.cancel.clone(),
            deadline_at_ms: scope.deadline_at_ms,
            failures: Arc::new(Mutex::new(None)),
            secondary_cancel: None,
        })
    }
}
impl EngineControlSignal for DurableControl {
    fn at_boundary(&self) -> EngineBoundaryAction {
        match self.action.load(Ordering::SeqCst) {
            PAUSED => EngineBoundaryAction::Pause,
            STOPPED => EngineBoundaryAction::Cancel,
            RESUMED => EngineBoundaryAction::Resume,
            _ => EngineBoundaryAction::Continue,
        }
    }
}
