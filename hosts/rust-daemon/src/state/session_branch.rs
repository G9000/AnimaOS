use anima_core::{Message, RuntimeRunDelta, RuntimeRunUndo, TokenUsage};

use super::DaemonState;
use crate::sessions::SessionRecord;

/// What `commit_session_branch` changed, so a failed save can put it back.
#[derive(Debug)]
pub(crate) struct SessionBranchUndo {
    agent_id: String,
    session_id: String,
    delta: RuntimeRunDelta,
    undo: RuntimeRunUndo,
}

impl DaemonState {
    pub(crate) fn commit_session_branch(
        &mut self,
        record: SessionRecord,
        messages: Vec<Message>,
    ) -> Option<SessionBranchUndo> {
        let runtime = self.agents.get_mut(&record.agent_id)?;
        let delta = RuntimeRunDelta {
            messages,
            events: Vec::new(),
            event_total: 0,
            token_usage: TokenUsage::default(),
            step_count: 0,
            last_task: None,
            status: runtime.state().status,
        };
        let undo = runtime.apply_run_delta(&delta);
        let (agent_id, session_id) = (record.agent_id.clone(), record.id.clone());
        self.sessions.insert(record);
        Some(SessionBranchUndo {
            agent_id,
            session_id,
            delta,
            undo,
        })
    }

    /// Removes exactly what `commit_session_branch` added.
    pub(crate) fn revert_session_branch(&mut self, undo: SessionBranchUndo) {
        if let Some(runtime) = self.agents.get_mut(&undo.agent_id) {
            runtime.revert_run_delta(&undo.delta, undo.undo);
        }
        self.sessions.remove(&undo.agent_id, &undo.session_id);
    }
}
