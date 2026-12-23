//! Host-owned triage. A recommendation never dispatches a tool or grants a permission.
use crate::approvals::{risk_class, RiskClass, DENIED_BY_POLICY};
use crate::runs::{recovery, ActionDurability, ActionStatus, RunRecord, RunStatus};
use crate::skills::feedback::{self, ObservedSkill};
use anima_core::outcomes::OutcomeCriterion;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub(crate) enum FeedbackReason {
    WrongSkill,
    MissingPrerequisite,
    TransientOutage,
    Denied,
    UnknownOutcome,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub(crate) enum DiagnosisKind {
    WrongSkill,
    MissingPrerequisite,
    TransientOutage,
    Denied,
    UnknownOutcome,
    ConflictingFeedback,
    ChangedBase,
    Ambiguous,
    InsufficientEvidence,
    ProceduralError,
    RepeatableMethod,
}

#[derive(Serialize, ToSchema)]
pub(crate) struct SkillDiagnosis {
    pub kind: DiagnosisKind,
    pub action: &'static str,
    pub reason: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub proof: Option<SkillProof>,
}

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SkillProof {
    pub target: Option<ObservedSkill>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub correction_id: Option<String>,
    pub anchors: Vec<String>,
    pub report_sha256: Option<String>,
}

impl DiagnosisKind {
    pub(crate) fn explain(self) -> SkillDiagnosis {
        use DiagnosisKind::*;
        let (action, reason) = match self {
            UnknownOutcome => ("reconcile_first", "Check the external result before repeating an action with an uncertain effect."),
            Denied => ("respect_denial", "The action was denied or stopped. Do not retry it or work around the decision."),
            MissingPrerequisite => ("explain_setup", "Check the required input path and connection settings. Supply the missing prerequisite before continuing."),
            TransientOutage => ("report_outage", "Report the temporary failure. No safe retry is established within the remaining budget."),
            WrongSkill => ("discovery_feedback", "Review why this skill was selected. Keep the procedure unchanged."),
            ConflictingFeedback => ("review", "Owner feedback conflicts. Resolve the disagreement before changing the procedure."),
            ChangedBase => ("review", "The observed package changed. Compare the current version before proposing a repair."),
            Ambiguous => ("review", "The evidence does not identify a single observed skill and version."),
            InsufficientEvidence => ("review", "No verified demonstration supports a permanent procedure change."),
            ProceduralError => ("propose_patch", "An owner correction and checked work support reviewing one step of the observed version."),
            RepeatableMethod => ("propose_skill", "The same method produced independently checked results for different outputs."),
        };
        SkillDiagnosis {
            kind: self,
            action,
            reason,
            proof: None,
        }
    }
}

fn failure(
    run: &RunRecord,
    denied: &std::collections::HashSet<String>,
    retry_available: bool,
    reasons: &[FeedbackReason],
) -> Option<SkillDiagnosis> {
    use DiagnosisKind::*;
    let reported = |reason| reasons.contains(&reason);
    let read = |name: &str| risk_class(name) == RiskClass::Read;
    let failed = || {
        run.action_receipts
            .iter()
            .filter(|r| r.status == ActionStatus::Failed)
    };
    if reported(FeedbackReason::UnknownOutcome)
        || run
            .action_receipts
            .iter()
            .any(|r| r.status != ActionStatus::Succeeded && !read(&r.name))
        || recovery::unconfirmed_tools(run).any(|name| !read(name) && !denied.contains(name))
    {
        return Some(UnknownOutcome.explain());
    }
    if !denied.is_empty()
        || reported(FeedbackReason::Denied)
        || run.stop.is_some()
        || run.status == RunStatus::Cancelled
        || !run.unapproved_tools_at_restart.is_empty()
        || failed().any(|r| {
            r.result_preview.as_deref().is_some_and(|error| {
                error == DENIED_BY_POLICY || error.starts_with(crate::approvals::DENIED_BY_OWNER)
            })
        })
    {
        return Some(Denied.explain());
    }
    let owner = run.effective_input().text.to_ascii_lowercase();
    if reported(FeedbackReason::WrongSkill)
        || owner.contains("wrong skill")
        || owner.contains("wrong guide")
    {
        return Some(WrongSkill.explain());
    }
    // Untrusted previews can only rule out learning. Never retain the error text.
    let error_matches = |text: &str, prefixes: &[&str]| {
        let text = text.trim_start().to_ascii_lowercase();
        prefixes.iter().any(|prefix| text.starts_with(prefix))
    };
    if reported(FeedbackReason::MissingPrerequisite)
        || failed().any(|r| {
            error_matches(
                r.result_preview.as_deref().unwrap_or_default(),
                &[
                    "file not found:",
                    "directory not found:",
                    "missing prerequisite",
                    "not configured",
                    "setup required",
                ],
            )
        })
    {
        return Some(MissingPrerequisite.explain());
    }
    let transient = |text: &str| {
        error_matches(
            text,
            &[
                "http 429",
                "http 502",
                "http 503",
                "http 504",
                "service unavailable",
                "temporarily unavailable",
                "connection timed out",
                "request timed out",
            ],
        )
    };
    if reported(FeedbackReason::TransientOutage)
        || run.error.as_ref().is_some_and(|e| transient(&e.message))
        || failed().any(|r| transient(r.result_preview.as_deref().unwrap_or_default()))
    {
        let mut result = TransientOutage.explain();
        if retry_available
            && failed().next().is_some()
            && failed().all(|r| {
                read(&r.name)
                    && r.durability == ActionDurability::Persistent
                    && transient(r.result_preview.as_deref().unwrap_or_default())
                    && !run.action_receipts.iter().any(|next| {
                        next.name == r.name
                            && next.status == ActionStatus::Succeeded
                            && next.started_at_ms >= r.started_at_ms
                    })
            })
            && run.recovery_attempt < recovery::MAX_RECOVERY_ATTEMPTS
            && run.recovery.is_none()
            && recovery::unconfirmed_tools(run).next().is_none()
            && !run
                .action_receipts
                .iter()
                .any(|r| r.status == ActionStatus::Started)
        {
            result.action = "retry_safe_read";
            result.reason = "Only the failed read may be retried, subject to the existing execution limits and permissions.";
        }
        return Some(result);
    }
    if run.status != RunStatus::Completed
        || run.error.is_some()
        || run.action_receipts.iter().any(|r| {
            r.status != ActionStatus::Succeeded || r.durability != ActionDurability::Persistent
        })
        || recovery::unconfirmed_tools(run).next().is_some()
        || (run.outcome.is_some() && !feedback::output_met(run))
        || temporary(&owner)
    {
        return Some(InsufficientEvidence.explain());
    }
    None
}

pub(super) fn temporary(text: &str) -> bool {
    let text = text.to_ascii_lowercase();
    [
        "workaround",
        "just this once",
        "for now",
        "temporary fix",
        "outage",
        "just a guess",
        "unverified",
    ]
    .iter()
    .any(|s| text.contains(s))
}

pub(crate) fn assess(
    run: &RunRecord,
    denied: &std::collections::HashSet<String>,
    retry_available: bool,
    observations: &[feedback::Observation],
    reasons: &[FeedbackReason],
    unattributed: bool,
) -> SkillDiagnosis {
    use DiagnosisKind::*;
    if let Some(blocked) = failure(run, denied, retry_available, reasons) {
        return blocked;
    }
    if observations.iter().any(|o| o.corrected && o.owner_attested) {
        return ConflictingFeedback.explain();
    }
    if observations.iter().any(|o| o.stale) {
        return ChangedBase.explain();
    }
    if unattributed || observations.len() > 1 {
        return Ambiguous.explain();
    }
    let observed = observations.first();
    if observed.is_some_and(|o| o.corrected) {
        return InsufficientEvidence.explain();
    }
    let attested = observed.is_some_and(|o| o.owner_attested);
    let anchors = demonstrations(run, observed.map_or(0, |o| o.loaded_at_ms), attested);
    let input = run.effective_input().text.to_ascii_lowercase();
    let mut result = match observed {
        Some(_)
            if !anchors.is_empty()
                && !input.contains('?')
                && (input.contains("correction:") || input.contains("is incorrect")) =>
        {
            ProceduralError.explain()
        }
        None if anchors.len() >= 4
            && !run.action_receipts.iter().any(|r| r.name == "load_skill")
            && run.effective_input().skill.is_none() =>
        {
            RepeatableMethod.explain()
        }
        _ => return InsufficientEvidence.explain(),
    };
    result.proof = Some(SkillProof {
        target: observed.map(|o| o.skill.clone()),
        correction_id: None,
        anchors,
        report_sha256: run
            .outcome
            .as_ref()
            .and_then(|outcome| outcome.report_sha256.clone()),
    });
    result
}

pub(super) fn operation(evidence: &serde_json::Value) -> Option<&str> {
    let key = match evidence["tool"].as_str()? {
        "calculate" => "expression",
        "bash" => "command",
        _ => return None,
    };
    evidence["arguments"][key]
        .as_str()
        .filter(|s| !s.trim().is_empty())
}

/// The owner can attest to a use. A host check must cover the contents of
/// this same output. File existence, replies and unrelated successes do not.
fn demonstrations(run: &RunRecord, after: u64, attested: bool) -> Vec<String> {
    use anima_core::outcomes::{OutcomeStatus, OutcomeVerdict};
    if run.action_receipts.len() > super::evidence::ACTION_LIMIT
        || crate::runs::validate_receipts(&run.action_receipts).is_err()
        || run.action_receipts.iter().any(|r| {
            anima_core::skill_learning::safe_learning_excerpt(&r.tool_call_id, 256)
                != r.tool_call_id
        })
    {
        return Vec::new();
    }
    let checked = run.outcome.as_ref().filter(|outcome| {
        matches!(
            outcome.status,
            OutcomeStatus::CriteriaMet | OutcomeStatus::Accepted
        ) && feedback::output_met(run)
    });
    let verified = |path: &str, write: &crate::runs::ActionReceipt| {
        let Ok(args) = serde_json::from_str::<serde_json::Value>(&write.arguments_preview) else {
            return false;
        };
        let Some(content) = args["content"].as_str() else {
            return false;
        };
        let hash = crate::outcomes::digest(content.as_bytes());
        (attested && run.outcome.is_none())
            || checked.is_some_and(|outcome| {
                outcome.definition.criteria.iter().any(|c| {
                    matches!(
                        c,
                        OutcomeCriterion::FileText { .. }
                            | OutcomeCriterion::FileSha256 { .. }
                            | OutcomeCriterion::FileJson { .. }
                    ) && c.path() == Some(path)
                        && outcome.iterations.last().is_some_and(|iteration| {
                            iteration.observations.iter().any(|o| {
                                o.criterion_id == c.id()
                                    && o.verdict == OutcomeVerdict::Met
                                    && o.subject_sha256.as_ref() == Some(&hash)
                            })
                        })
                })
            })
    };
    let mut commands = Vec::new();
    // Only the final write to each path and its own later read can earn credit.
    let mut outputs = std::collections::BTreeMap::new();
    for r in &run.action_receipts {
        if r.started_at_ms < after
            || r.status != ActionStatus::Succeeded
            || r.durability != ActionDurability::Persistent
        {
            continue;
        }
        let Some(evidence) = super::skill_evidence::procedure_evidence(r) else {
            // An unidentifiable write could supersede any earlier read-back.
            if r.name == "write_file" {
                outputs.clear();
            }
            continue;
        };
        if attested
            && run.outcome.is_none()
            && operation(&evidence).is_some_and(|s| run.effective_input().text.contains(s))
        {
            commands.push(format!("receipt:{}", r.tool_call_id));
        }
        let Some(path) = evidence["arguments"]["path"].as_str() else {
            continue;
        };
        if r.name == "write_file" {
            outputs.insert(path.to_owned(), (r, None));
        } else if r.name == "read_file" {
            if let Some((write, read)) = outputs.get_mut(path) {
                if read.is_none()
                    && write
                        .finished_at_ms
                        .is_some_and(|end| end <= r.started_at_ms)
                {
                    *read = Some(r);
                }
            }
        }
    }
    let mut anchors = Vec::new();
    for (path, (write, read)) in outputs {
        let Some(read) = read else { continue };
        if verified(&path, write) {
            anchors.push(format!("receipt:{}", write.tool_call_id));
            anchors.push(format!("receipt:{}", read.tool_call_id));
        }
    }
    if anchors.is_empty() && commands.len() == 1 {
        commands
    } else {
        anchors
    }
}
