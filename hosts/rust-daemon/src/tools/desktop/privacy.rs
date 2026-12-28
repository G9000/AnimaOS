//! The owner sees the exact proposed text while deciding. History and the
//! next model request keep the action and its target without the field text.
use std::borrow::Cow;
use std::sync::{Arc, Mutex};

use anima_core::{DataValue, ToolCall};

pub(crate) fn recorded(call: &ToolCall) -> Cow<'_, ToolCall> {
    if call.name != super::ACT || !call.args.contains_key("value") {
        return Cow::Borrowed(call);
    }
    let mut record = call.clone();
    record.args.insert(
        "value".into(),
        DataValue::String("[private desktop value]".into()),
    );
    Cow::Owned(record)
}

// Queued live events share this single copy. Erase it only after settlement
// commits, so a failed save still lets the owner inspect the pending request.
#[derive(Clone)]
pub(crate) struct LiveReview(Arc<Mutex<Option<String>>>);

impl LiveReview {
    pub(crate) fn new(arguments: String) -> Self {
        Self(Arc::new(Mutex::new(Some(arguments))))
    }

    pub(crate) fn read(&self) -> Option<String> {
        self.0
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
    }

    pub(crate) fn clear(&self) {
        *self.0.lock().unwrap_or_else(|error| error.into_inner()) = None;
    }
}

impl std::fmt::Debug for LiveReview {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("LiveReview")
    }
}

impl PartialEq for LiveReview {
    fn eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }
}

impl Eq for LiveReview {}
