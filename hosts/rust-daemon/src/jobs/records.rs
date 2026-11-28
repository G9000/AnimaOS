use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

pub(crate) const MAX_JOB_ARTIFACTS: usize = 16;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct JobArtifactFile {
    pub(crate) path: String,
    pub(crate) sha256: String,
    pub(crate) workspace_key: String,
}

impl JobArtifactFile {
    pub(crate) fn valid(&self) -> bool {
        let digest = |value: &str| {
            value.len() == 64
                && value
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        };
        crate::routes::workspace_artifact_path_allowed(&self.path)
            && digest(&self.sha256)
            && digest(&self.workspace_key)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct JobArtifact {
    pub(crate) run_id: String,
    pub(crate) file: JobArtifactFile,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub(crate) enum AgentJobStatus {
    AwaitingApproval,
    Queued,
    Running,
    PendingDelegations,
    Completed,
    Failed,
    NeedsReview,
    Cancelled,
    /// An attempt the owner stopped (spec §4.6); the job itself goes to
    /// `NeedsReview`.
    Stopped,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AgentJobRecord {
    pub(crate) id: String,
    pub(crate) agent_id: String,
    pub(crate) title: String,
    pub(crate) prompt: String,
    pub(crate) request_key: String,
    pub(crate) status: AgentJobStatus,
    pub(crate) revision: u64,
    pub(crate) attempt: u32,
    pub(crate) created_at_ms: u64,
    pub(crate) updated_at_ms: u64,
    pub(crate) started_at_ms: Option<u64>,
    pub(crate) finished_at_ms: Option<u64>,
    pub(crate) result: Option<String>,
    pub(crate) error: Option<String>,
    #[serde(default = "default_max_attempts")]
    pub(crate) max_attempts: u32,
    #[serde(default)]
    pub(crate) requires_approval: bool,
    #[serde(default)]
    pub(crate) approved_at_ms: Option<u64>,
    #[serde(default)]
    pub(crate) attempts: Vec<AgentJobAttempt>,
    #[serde(default)]
    pub(crate) goal_id: Option<String>,
    /// Saved before a running attempt is signalled to stop (spec §4.6).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) stop_requested_at_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) pending_delegations: Option<crate::runs::PendingDelegations>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) final_output: Option<crate::runs::DelegationFinalOutput>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) delegation_evidence: Option<crate::runs::DelegationEvidence>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) workflow: Option<WorkflowJobBinding>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct WorkflowJobBinding {
    pub(crate) workflow_id: String,
    pub(crate) step_id: String,
    pub(crate) step_index: usize,
    pub(crate) attempt: u32,
}

fn default_max_attempts() -> u32 {
    3
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub(crate) enum JobReviewDecision {
    Accepted,
    ChangesRequested,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct JobOutputReview {
    pub(crate) decision: JobReviewDecision,
    pub(crate) note: String,
    pub(crate) reviewed_at_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) final_output_generation: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) final_output_sha256: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AgentJobAttempt {
    pub(crate) attempt: u32,
    pub(crate) status: AgentJobStatus,
    pub(crate) started_at_ms: u64,
    pub(crate) finished_at_ms: u64,
    pub(crate) result: Option<String>,
    pub(crate) error: Option<String>,
    pub(crate) result_truncated: bool,
    pub(crate) review: Option<JobOutputReview>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) final_output: Option<crate::runs::DelegationFinalOutput>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) delegation_evidence: Option<crate::runs::DelegationEvidence>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) artifacts: Vec<JobArtifact>,
}

impl AgentJobRecord {
    pub(crate) fn preserve_legacy_attempt(&mut self) {
        if matches!(
            self.status,
            AgentJobStatus::Completed | AgentJobStatus::Failed | AgentJobStatus::NeedsReview
        ) && !self.attempts.iter().any(|a| a.attempt == self.attempt)
        {
            if let (Some(start), Some(finish)) = (self.started_at_ms, self.finished_at_ms) {
                self.attempts.push(AgentJobAttempt {
                    attempt: self.attempt,
                    status: self.status,
                    started_at_ms: start,
                    finished_at_ms: finish,
                    result: self.result.clone(),
                    error: self.error.clone(),
                    // Legacy outputs did not retain truncation metadata. Conservatively mark a full preview.
                    result_truncated: self.result.as_ref().is_some_and(|r| r.len() >= 65533),
                    review: None,
                    final_output: self.final_output.clone(),
                    delegation_evidence: self.delegation_evidence.clone(),
                    artifacts: Vec::new(),
                });
            }
        }
    }

    pub(crate) fn validate(&self) -> Result<(), String> {
        if (self.status == AgentJobStatus::PendingDelegations) != self.pending_delegations.is_some()
            || self.pending_delegations.as_ref().is_some_and(|pending| {
                pending.validate().is_err()
                    || self.finished_at_ms.is_some()
                    || self.result.is_some()
                    || self.error.is_some()
                    || self.final_output.is_some()
                    || self.delegation_evidence.is_some()
                    || self
                        .attempts
                        .iter()
                        .any(|attempt| attempt.attempt == self.attempt)
            })
            || self.final_output.as_ref().is_some_and(|output| {
                self.status != AgentJobStatus::Completed
                    || output.validate(self.result.as_deref()).is_err()
                    || self
                        .attempts
                        .last()
                        .is_none_or(|attempt| attempt.attempt != self.attempt)
            })
        {
            return Err("Invalid pending/final delegation job state".into());
        }
        validate_evidence(self.status, self.delegation_evidence.as_ref())?;
        validate_output_pair(
            self.final_output.as_ref(),
            self.delegation_evidence.as_ref(),
        )?;
        if !(1..=3).contains(&self.max_attempts)
            || self.attempt > self.max_attempts
            || self.attempts.len() > self.max_attempts as usize
            || self.approved_at_ms.is_some_and(|t| {
                !self.requires_approval || t < self.created_at_ms || t > self.updated_at_ms
            })
            || (self.requires_approval
                && matches!(
                    self.status,
                    AgentJobStatus::Queued
                        | AgentJobStatus::Running
                        | AgentJobStatus::PendingDelegations
                        | AgentJobStatus::Completed
                        | AgentJobStatus::Failed
                        | AgentJobStatus::NeedsReview
                )
                && self.approved_at_ms.is_none())
            || (self.status == AgentJobStatus::AwaitingApproval
                && (!self.requires_approval || self.approved_at_ms.is_some()))
        {
            return Err("Invalid job attempt budget or approval state".into());
        }
        let mut previous = 0;
        for attempt in &self.attempts {
            if attempt.artifacts.len() > MAX_JOB_ARTIFACTS
                || attempt.artifacts.iter().any(|artifact| {
                    artifact.run_id.is_empty()
                        || artifact.run_id.len() > 128
                        || !artifact.file.valid()
                })
            {
                return Err("Invalid job artifact evidence".into());
            }
            validate_evidence(attempt.status, attempt.delegation_evidence.as_ref())?;
            validate_output_pair(
                attempt.final_output.as_ref(),
                attempt.delegation_evidence.as_ref(),
            )?;
            if attempt.attempt <= previous
                || attempt.attempt > self.attempt
                || !matches!(
                    attempt.status,
                    AgentJobStatus::Completed
                        | AgentJobStatus::Failed
                        | AgentJobStatus::NeedsReview
                        | AgentJobStatus::Stopped
                )
                || attempt.started_at_ms < self.created_at_ms
                || attempt.finished_at_ms < attempt.started_at_ms
                || attempt.finished_at_ms > self.updated_at_ms
                || attempt.result.as_ref().is_some_and(|r| r.len() > 65536)
                || attempt.error.as_ref().is_some_and(|r| r.len() > 65536)
                || (attempt.result_truncated && attempt.result.is_none())
                || (matches!(
                    self.status,
                    AgentJobStatus::Running | AgentJobStatus::PendingDelegations
                ) && attempt.attempt == self.attempt)
                || attempt.final_output.as_ref().is_some_and(|output| {
                    attempt.status != AgentJobStatus::Completed
                        || output.validate(attempt.result.as_deref()).is_err()
                })
            {
                return Err("Invalid job attempt history".into());
            }
            if let Some(review) = &attempt.review {
                if attempt.status != AgentJobStatus::Completed
                    || review.note.len() > 4000
                    || (review.decision == JobReviewDecision::ChangesRequested
                        && review.note.trim().is_empty())
                    || review.reviewed_at_ms < attempt.finished_at_ms
                    || review.reviewed_at_ms > self.updated_at_ms
                {
                    return Err("Invalid job output review".into());
                }
                match &attempt.final_output {
                    Some(output)
                        if review.final_output_generation != Some(output.generation)
                            || review.final_output_sha256.as_deref()
                                != Some(output.sha256.as_str()) =>
                    {
                        return Err("Async output review does not bind exact final evidence".into());
                    }
                    None if review.final_output_generation.is_some()
                        || review.final_output_sha256.is_some() =>
                    {
                        return Err("Legacy review cannot invent async output evidence".into());
                    }
                    _ => {}
                }
            }
            if attempt.attempt == self.attempt
                && matches!(
                    self.status,
                    AgentJobStatus::Completed
                        | AgentJobStatus::Failed
                        | AgentJobStatus::NeedsReview
                )
                && ((attempt.status != self.status
                    && !(attempt.status == AgentJobStatus::Stopped
                        && self.status == AgentJobStatus::NeedsReview))
                    || Some(attempt.started_at_ms) != self.started_at_ms
                    || Some(attempt.finished_at_ms) != self.finished_at_ms
                    || attempt.result != self.result
                    || attempt.error != self.error
                    || attempt.final_output != self.final_output
                    || attempt.delegation_evidence != self.delegation_evidence)
            {
                return Err("Latest attempt disagrees with saved output".into());
            }
            previous = attempt.attempt;
        }
        if self.id.trim().is_empty()
            || self.agent_id.trim().is_empty()
            || self.title.trim().is_empty()
            || self.title.chars().count() > 160
            || self.prompt.trim().is_empty()
            || self.prompt.len() > 32 * 1024
            || self.request_key.trim().is_empty()
            || self.request_key.len() > 128
            || self.revision == 0
            || self.attempt > 3
            || self.result.as_ref().is_some_and(|v| v.len() > 64 * 1024)
            || self.error.as_ref().is_some_and(|v| v.len() > 64 * 1024)
            || self.updated_at_ms < self.created_at_ms
            || self
                .finished_at_ms
                .zip(self.started_at_ms)
                .is_some_and(|(finish, start)| finish < start)
            || self
                .started_at_ms
                .is_some_and(|t| t < self.created_at_ms || t > self.updated_at_ms)
            || self
                .finished_at_ms
                .is_some_and(|t| t < self.created_at_ms || t > self.updated_at_ms)
        {
            return Err("Invalid durable job bounds or timestamps".into());
        }
        match self.status {
            AgentJobStatus::Queued | AgentJobStatus::AwaitingApproval
                if self.attempt >= self.max_attempts
                    || self.started_at_ms.is_some()
                    || self.finished_at_ms.is_some() =>
            {
                Err("Invalid queued job".into())
            }
            AgentJobStatus::Running | AgentJobStatus::PendingDelegations
                if self.attempt == 0
                    || self.started_at_ms.is_none()
                    || self.finished_at_ms.is_some() =>
            {
                Err("Invalid running job".into())
            }
            AgentJobStatus::Completed | AgentJobStatus::Failed | AgentJobStatus::NeedsReview
                if self.attempt == 0
                    || self.started_at_ms.is_none()
                    || self.finished_at_ms.is_none() =>
            {
                Err("Invalid finished job".into())
            }
            AgentJobStatus::Cancelled if self.finished_at_ms.is_none() => {
                Err("Invalid cancelled job".into())
            }
            AgentJobStatus::Stopped => Err("A job's own status is never stopped".into()),
            _ => Ok(()),
        }
    }
}

fn validate_evidence(
    status: AgentJobStatus,
    evidence: Option<&crate::runs::DelegationEvidence>,
) -> Result<(), String> {
    let Some(evidence) = evidence else {
        return Ok(());
    };
    evidence.validate()?;
    let expected = match evidence.disposition {
        crate::runs::DelegationDisposition::Completed => status == AgentJobStatus::Completed,
        crate::runs::DelegationDisposition::ReviewRequired => status == AgentJobStatus::NeedsReview,
        crate::runs::DelegationDisposition::Suppressed => matches!(
            status,
            AgentJobStatus::NeedsReview | AgentJobStatus::Stopped | AgentJobStatus::Cancelled
        ),
    };
    if !expected {
        return Err("Delegation evidence disagrees with job disposition".into());
    }
    Ok(())
}

fn validate_output_pair(
    output: Option<&crate::runs::DelegationFinalOutput>,
    evidence: Option<&crate::runs::DelegationEvidence>,
) -> Result<(), String> {
    let completed = evidence.is_some_and(|evidence| {
        evidence.disposition == crate::runs::DelegationDisposition::Completed
    });
    if output.is_some() != completed {
        return Err(
            "Completed delegation evidence and exact final output must be saved together".into(),
        );
    }
    Ok(())
}
