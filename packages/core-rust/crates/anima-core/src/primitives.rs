use std::collections::BTreeMap;
use std::sync::{Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// Current Unix time in milliseconds, or zero before the epoch.
pub fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

/// Recovers the guard after a callback panics. Callers must tolerate partial
/// updates because recovering a poisoned lock cannot restore invariants.
pub fn lock_recover<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    match mutex.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    }
}

/// Method-style alias for [`lock_recover`].
pub trait LockRecover<T> {
    fn lock_recover(&self) -> MutexGuard<'_, T>;
}

impl<T> LockRecover<T> for Mutex<T> {
    fn lock_recover(&self) -> MutexGuard<'_, T> {
        lock_recover(self)
    }
}

pub type UuidString = String;
pub type AgentId = String;
pub type RoomId = String;
pub type MessageId = String;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default)]
pub enum DataValue {
    #[default]
    Null,
    Bool(bool),
    Number(f64),
    String(String),
    Array(Vec<DataValue>),
    Object(BTreeMap<String, DataValue>),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum AttachmentType {
    File,
    Image,
    Url,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Attachment {
    pub attachment_type: AttachmentType,
    pub name: String,
    pub data: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mime_type: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Content {
    pub text: String,
    pub attachments: Option<Vec<Attachment>>,
    pub metadata: Option<BTreeMap<String, DataValue>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum MessageRole {
    User,
    Assistant,
    System,
    Tool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Message {
    pub id: MessageId,
    pub agent_id: AgentId,
    pub room_id: RoomId,
    pub content: Content,
    pub role: MessageRole,
    pub created_at_ms: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum TaskStatus {
    Success,
    Error,
}

impl TaskStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Success => "success",
            Self::Error => "error",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TaskResult<T> {
    pub status: TaskStatus,
    pub data: Option<T>,
    pub error: Option<String>,
    pub duration_ms: u64,
}

impl<T> TaskResult<T> {
    pub fn success(data: T, duration_ms: u64) -> Self {
        Self {
            status: TaskStatus::Success,
            data: Some(data),
            error: None,
            duration_ms,
        }
    }

    pub fn error(message: impl Into<String>, duration_ms: u64) -> Self {
        Self {
            status: TaskStatus::Error,
            data: None,
            error: Some(message.into()),
            duration_ms,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{TaskResult, TaskStatus};

    #[test]
    fn task_result_builders_set_expected_status() {
        let success = TaskResult::success("done", 42);
        assert_eq!(success.status, TaskStatus::Success);
        assert_eq!(success.data, Some("done"));
        assert_eq!(success.error, None);

        let error: TaskResult<()> = TaskResult::error("boom", 7);
        assert_eq!(error.status, TaskStatus::Error);
        assert_eq!(error.error.as_deref(), Some("boom"));
    }
}
