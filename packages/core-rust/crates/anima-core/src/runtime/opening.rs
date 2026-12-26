//! A turn in which the agent speaks first, before anyone has written.

use std::collections::BTreeMap;

use super::AgentRuntime;
use crate::model::{ModelGenerateResponse, ModelStopReason};
use crate::primitives::{Content, DataValue, Message, MessageRole, TaskResult};

/// Marks the agent's reply that opened a conversation.
pub const OPENING_METADATA_KEY: &str = "opening";

/// Providers require a user message first. This one exists only in requests:
/// it is never recorded, so no transcript, event or export contains it.
const CUE: &str = "(The conversation has just opened. No one has written yet.)";

pub fn is_opening_message(message: &Message) -> bool {
    message.role == MessageRole::Assistant
        && message
            .content
            .metadata
            .as_ref()
            .and_then(|metadata| metadata.get(OPENING_METADATA_KEY))
            == Some(&DataValue::Bool(true))
}

pub(super) fn cue(agent_id: &str, room_id: &str) -> Message {
    Message {
        id: "opening-cue".into(),
        agent_id: agent_id.into(),
        room_id: room_id.into(),
        role: MessageRole::User,
        created_at_ms: 0,
        content: Content {
            text: CUE.into(),
            ..Content::default()
        },
    }
}

pub(super) fn with_cue(mut history: Vec<Message>) -> Vec<Message> {
    if let Some(first) = history.first().filter(|first| is_opening_message(first)) {
        let cue = cue(&first.agent_id, &first.room_id);
        history.insert(0, cue);
    }
    history
}

/// Marks an acceptable first message; a cut-off or empty one is refused.
pub(super) fn accept(response: &mut ModelGenerateResponse) -> Result<(), &'static str> {
    if response.stop_reason == ModelStopReason::MaxTokens {
        return Err("the opening message was cut off");
    }
    if response.content.text.trim().is_empty() {
        return Err("the opening message was empty");
    }
    response
        .content
        .metadata
        .get_or_insert_with(BTreeMap::new)
        .insert(OPENING_METADATA_KEY.into(), DataValue::Bool(true));
    Ok(())
}

impl AgentRuntime {
    /// Runs one model turn with no user message. The host removes the tools
    /// and says what to write through its run guidance.
    pub async fn open_conversation(&mut self, room_id: String) -> TaskResult<Content> {
        self.run_with_context_and_tools_impl(room_id, Vec::new(), None, |_, _, call| {
            let error = format!("Unknown tool: {}", call.name);
            async move { TaskResult::error(error, 0) }
        })
        .await
    }
}

#[cfg(test)]
#[path = "opening_tests.rs"]
mod tests;
