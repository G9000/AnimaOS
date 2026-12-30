//! Owner-controlled project membership and explicitly selected shared context.

mod access;
mod agent_removal;
pub(crate) mod connected;
mod context;
pub(crate) mod knowledge;
mod records;
mod registry;
mod restore;
mod service;
mod source_changes;

#[cfg(test)]
mod tests;

pub(crate) use access::{bind_model_adapter, ProjectAccessLease, ProjectAccessRegistry};
pub(crate) use agent_removal::ProjectAgentRemovalCandidate;
pub(crate) use context::{
    capture_context_scope, capture_run_witness, current_authorized_witness, load_context_for_query,
    member_read_lease, preview_context, preview_source, recheck_context, validate_active_lease,
    validate_outcome_sources, validate_project_chat_selection, validate_queued_witness,
    AdmittedProjectContext, ProjectContextReport, ProjectRenderBudget,
};
pub(crate) use records::valid_relative_path;
pub(crate) use records::{
    ProjectContextManifest, ProjectCreationReceipt, ProjectError, ProjectInvalidation,
    ProjectRecord, ProjectResourceRole, ProjectResourceTarget, ProjectSessionBindingPatch,
    ProjectSourceAdmission, ProjectSourceState, ProjectSourceWitness, QueuedProjectWitness,
};
#[cfg(test)]
pub(crate) use records::{ProjectDonorBinding, ProjectResourceRecord, RunProjectBinding};
pub(crate) use registry::ProjectRegistry;
pub(crate) use registry::{ProjectCreateRequest, ProjectPatchRequest};
pub(crate) use restore::{
    restore_projects, validate_run_project_fields, validate_session_project_fields,
};
pub(crate) use service::publish_project_invalidation;
pub(crate) use service::{
    AddKnowledgeFolderRequest, AddResourceRequest, MoveChatRequest, ProjectMutation, ProjectService,
};
pub(crate) use source_changes::ProjectSourceChange;
