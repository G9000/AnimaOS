//! Selected OneDrive and organization-approved SharePoint connections.
pub(crate) mod client;
mod manager;
pub(crate) mod model;
pub(crate) mod store;

pub(crate) use manager::{
    can_tombstone_agent, rollback_agent_records, tombstone_agent_records, MicrosoftFileManager,
    WeakMicrosoftFileManager,
};
pub(crate) use model::{MicrosoftFileError, MicrosoftFileMode, MicrosoftFileStatus};
