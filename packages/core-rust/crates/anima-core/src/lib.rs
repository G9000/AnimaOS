//! Host-independent agent execution, policy, and durable state contracts.
//!
//! Hosts supply model adapters, capability executors, and persistence through the ports defined
//! here; HTTP servers, database drivers, and runnable processes belong outside this crate.

pub mod admission;
pub mod agent_files;
pub use admission::{HostRunAdmissionStore, MAX_HOST_RUN_ADMISSION_BYTES};
pub use agent_files::{
    render_agent_files, render_agent_files_with_admissions, truncate_agent_file,
    AgentFileRenderBudget, AgentFileSection, RenderedAgentFiles, RuntimePromptIdentity,
};
pub mod agent;
pub mod communication;
pub use communication::{AgentCommunicationRoute, MAX_AGENT_COMMUNICATION_HOPS};
pub mod capability;
pub mod completion;
pub mod components;
pub use completion::{CompletionObservation, CompletionReview};
pub mod context_window;
pub mod definition;
pub mod delegation;
pub mod request_budget;
pub use delegation::{DelegationPolicy, DelegationRoute};
pub mod engine;
pub mod events;
pub mod evidence;
pub mod execution;
pub mod external_tools;
pub use external_tools::{
    bound_external_result, external_descriptor_digest, prepare_external_tool,
    validate_external_arguments, validate_external_output, ExternalToolDescriptor,
    ExternalToolError, ExternalToolResult,
};
pub mod execution_limits;
pub mod filesystem_checkpoints;
pub mod guarded_repair;
pub mod identity;
pub mod interaction;
pub use identity::{IdentityBinding, IndividualId, OwnerId, WorldResidentBinding};
pub mod learn;
pub mod memory;
pub mod model;
pub mod model_error;
pub mod outcomes;
pub mod persistence;
pub mod policy;
pub mod primitives;
pub mod runtime;
mod runtime_serde;
pub mod skill_evaluation;
pub mod skill_learning;
pub mod skill_packages;
pub mod standing_intents;
pub mod structured_tasks;
pub mod task_regressions;
pub mod tool_output_pruning;
pub mod tool_rpc;
pub mod tool_selection;
pub mod trace_evaluation;
pub mod turn_recovery;
pub use tool_selection::{ModelToolSelector, RunToolRefresher};
pub mod workflow_templates;
pub mod workflows;
pub use workflows::{
    WorkflowDecision, WorkflowInput, WorkflowResumeAction, WorkflowResumeRequest, WorkflowRun,
    WorkflowStatus, WorkflowStep, WorkflowStepKind, WorkflowStepSpec, WorkflowStepStatus,
};

pub use agent::{
    tool_not_configured_error, AgentConfig, AgentConfigUpdate, AgentSettings, AgentState,
    AgentStatus, ModelChoice, PluginDescriptor, TokenUsage, TokenUsageStatus, ToolDescriptor,
    ToolExample,
};
pub use capability::{
    CapabilityAttempt, CapabilityAttemptLineageState, CapabilityContextError, CapabilityError,
    CapabilityErrorCode, CapabilityExecutionContext, CapabilityExecutionReferences,
    CapabilityExecutor, CapabilityKind, CapabilityLeaseKind, CapabilityLineageStore,
    CapabilityManifest, CapabilityManifestInput, CapabilityProfile, CapabilityProfileEntry,
    CapabilityReferenceId, CapabilityReferenceValidator, CapabilityRegistry,
    CapabilityRegistryError, CapabilityResult, CapabilityResultRecorder,
    CapabilityRetryAuthorization, CapabilitySecretReferenceId, DurableCapabilityResult,
    DurableCapabilityStatus, ExecutionFence, ExecutionFencingToken, LogicalInvocation,
    LogicalInvocationBinding, LogicalInvocationError, ManifestCatalog, ManifestCatalogError,
    ReconcileOutcome, RecoveryAction, RecoveryActionKind, RecoveryMode, RecoveryResumeBinding,
    RiskLevel, RuntimeCompatibility, ValidatedRecoveryResume, CAPABILITY_INVOCATION_NAMESPACE,
    MAX_CAPABILITY_ARGUMENT_BYTES, MAX_CAPABILITY_ARGUMENT_DEPTH, MAX_CAPABILITY_ARGUMENT_NODES,
    MAX_CAPABILITY_ID_BYTES, MAX_CAPABILITY_SCHEMA_PAIR_BYTES, MAX_CAPABILITY_SECRET_REFERENCES,
    MAX_DURABLE_RESULT_SIZE_BYTES,
};
pub use components::{Evaluator, EvaluatorDecision, EvaluatorResult, Provider, ProviderResult};
pub use context_window::{
    calibration_factor, select_context, turn_starts, ContextSelection, ContextSummary,
    ContextTokenEstimator, TokenEstimator, CHARS_PER_TOKEN, MAX_CALIBRATION, MAX_CONTEXT_IMAGES,
    MESSAGE_OVERHEAD_TOKENS, MIN_CALIBRATION,
};
pub use definition::{
    AgentDefinition, AgentDefinitionDraft, CapabilityOverride, DefinitionPublisher,
    DefinitionValidationError, HostRequirement, LifecyclePolicy, MemoryPolicy, ModelPolicy,
    ProfileRef, ResolvedCapability, RuntimeLimits, SUPPORTED_DEFINITION_SCHEMA_VERSION,
};
pub use engine::{
    CurrentPolicyResolution, CurrentPolicyResolver, DefinitionResolver, DurableAgentEngine,
    DurableEngineConfig, EngineBoundaryAction, EngineCapabilityResult, EngineCapabilityRuntime,
    EngineControlSignal, EngineCrashInjector, EngineCrashPoint, EngineError, EngineErrorCode,
    EngineLiveEvent, EngineLiveEventSink, EnginePolicyRequest, EngineRunOutcome,
};
pub use events::{EngineEvent, EventType};
pub use evidence::{
    Artifact, ArtifactPort, ArtifactWrite, Citation, Document, DocumentChunk, DocumentChunkPage,
    DocumentPort, Evidence, EvidencePortError, EvidencePortErrorCode, RetrievalHit, RetrievalQuery,
    RetrievalResult, RetrieverPort, MAX_ARTIFACT_BYTES, MAX_CITATIONS,
};
pub use execution::{
    assert_execution_store_conformance, execution_store_conformance_manifest_inventory,
    ApprovalGrantMutation, ApprovalResumeBinding, ApprovalResumeClaim, ApprovalResumeOutcome,
    Attempt, AttemptRecordState, AuthoritativeGrantChange, AuthoritativeGrantChangeKind,
    AuthoritativeGrantState, AuthoritativeGrantStatus, AuthoritativePolicyChange,
    AuthoritativePolicyState, AuthoritativePolicyStatus, Budget, BudgetDecision, CheckpointCursor,
    CheckpointMutation, CheckpointV1, CheckpointV1Builder, CommandOutcome, CommandReceipt,
    CompletedInvocationRecord, CreateRun, DefinitionPin, DispatchGrantMutation,
    DispatchPolicyGuard, DurableResultMutation, DurableRunInput, EventReplayPage,
    ExecutionAttemptProjection, ExecutionCheckpointProjection, ExecutionClock,
    ExecutionCommandProjection, ExecutionCommit, ExecutionCommitOutcome,
    ExecutionDefinitionPinProjection, ExecutionDurableResultProjection, ExecutionError,
    ExecutionErrorCode, ExecutionEventProjection, ExecutionGrantConsumptionProjection,
    ExecutionGrantProjection, ExecutionLease, ExecutionLeaseProjection,
    ExecutionLogicalInvocationProjection, ExecutionOutcomeProjection, ExecutionPolicyProjection,
    ExecutionReceiptProjection, ExecutionRunProjection, ExecutionSerialClaimProjection,
    ExecutionSessionProjection, ExecutionStep, ExecutionStepProjection, ExecutionStore,
    ExecutionStoreError, ExecutionStoreErrorCode, ExecutionStoreFactory, ExecutionStoreProjection,
    ExecutionStoreSnapshot, GrantAuthorityBinding, GrantAuthorityKey, GrantConsumptionSnapshot,
    InMemoryExecutionStore, InvocationAttemptRecord, LiveRuntimeEvent, ManifestPin,
    ManualExecutionClock, OpaqueReference, PendingApprovalRecord,
    PersistenceCapabilitySecretInventory, PersistenceProtection, PersistenceSecretMaterial,
    PersistenceSnapshotSealKey, ProviderContent, ProviderStopReason, ProviderToolCall,
    ProviderTranscriptEntry, RecoveryPauseReason, RecoveryPauseRecord, RecoveryRecord,
    RecoveryTerminalOutcome, RecoveryTerminalResolution, RetryRun, RetryRunOutcome, Run,
    RunPauseReason, RunState, RuntimeCommand, RuntimeCommandKind, RuntimeEvent, RuntimeEventKind,
    SafeEventPayload, Session, SessionConcurrencyPolicy, StepKind, StoreHistoryPage,
    StoreReadCursor, StoreReadPage, StoredRun, UncertainInvocationRecord, Usage,
    MAX_COMMIT_ATTEMPTS, MAX_COMMIT_BATCH_ITEMS, MAX_COMMIT_EVENTS, MAX_COMMIT_RESULTS,
    MAX_COMMIT_STEPS, MAX_DURABLE_RUN_INPUT_BYTES, MAX_STORE_READ_CURSOR_BYTES,
    MAX_STORE_READ_PAGE_SIZE,
};
pub use memory::{
    KnowledgeAccessContext, MemoryHit, MemoryKind, MemoryPort, MemoryPortError,
    MemoryPortErrorCode, MemoryProvenance, MemoryQuery, MemoryQueryResult, MemoryRecord,
    MemoryRetention, MemoryRevision, MemoryScope, MemoryScopeId, MemoryWrite, RetentionPolicy,
    MAX_KNOWLEDGE_HITS, MAX_KNOWLEDGE_SCOPES,
};
pub use model::{
    model_transport_delay, ModelAdapter, ModelGenerateRequest, ModelGenerateResponse,
    ModelStopReason, ModelStreamFrame, ModelStreamSink, ToolCall,
};
pub use model_error::{classify_model_error, ModelFailure, ModelFailureKind};
pub use persistence::{DatabaseAdapter, PersistenceError, PersistenceResult, Step, StepStatus};
pub use policy::{
    ApprovalDecision, ApprovalDecisionKind, ApprovalRequest, ApprovalValidity, AutonomyGrant,
    GrantConsumption, GrantEffect, GrantScope, GrantStatus, PolicyContext, PolicyDecision,
    PolicyEngine, PolicyEvaluation, PolicyReason, PolicyReasonCode, PolicyRestrictions,
    PolicyValidationError,
};
pub use primitives::{
    AgentId, Attachment, AttachmentType, Content, DataValue, LockRecover, Message, MessageId,
    MessageRole, RoomId, TaskResult, TaskStatus, UuidString,
};
pub use runtime::{
    content_retry_key, is_opening_message, new_room_id, run_step_id, AgentRuntime,
    AgentRuntimeSnapshot, CancelCause, CancelSignal, CancelWait, RunControl, RunFrame, RunObserver,
    RuntimeRunBase, RuntimeRunDelta, RuntimeRunUndo, SteeringInbox, CANCELLED_TOOL_RESULT,
    EXECUTION_DEADLINE_ERROR, INCOMPLETE_METADATA_KEY, MAX_RETAINED_EVENTS,
    MODEL_OUTPUT_TRUNCATED_METADATA_KEY, MODEL_STREAM_WITHOUT_FINAL, OPENING_METADATA_KEY,
    REQUEST_INSTRUCTIONS_HEADING, REVISED_METADATA_KEY, RUN_ID_METADATA_KEY, RUN_STOPPED_ERROR,
    STEER_METADATA_KEY, STEP_ID_METADATA_KEY, STOPPED_METADATA_KEY, TOOL_DURATION_METADATA_KEY,
    TOOL_STATUS_METADATA_KEY,
};
