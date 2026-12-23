//! Owner-only review requests. A request is a reference, never a reviewer dispatch.
mod source;

use std::collections::{BTreeSet, HashSet};

use anima_core::skill_learning::SkillUseStatus;
use serde::{Deserialize, Serialize};

use super::{is_valid_slug, registry::is_hex_hash, SkillError, SkillRecord, SkillService};
use crate::app::SharedDaemonState;
use crate::learning::diagnosis::{self, FeedbackReason, SkillDiagnosis};
use crate::runs::RunRecord;
use crate::state::DaemonState;

pub(crate) use source::binding;
use source::{digest, output_check, session_scope};
pub(super) use source::{eligible, lookup, Packages};

const MAX_REVIEWS: usize = 64;
const NO_USE: &str = "No matching authorized terminal skill load was observed";

pub(crate) fn output_met(run: &RunRecord) -> bool {
    output_check(run)
        .is_some_and(|check| check.verdict == anima_core::outcomes::OutcomeVerdict::Met)
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ObservedSkill {
    pub slug: String,
    pub version: String,
}

#[derive(Debug, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Correction {
    pub session_id: String,
    /// A non-procedural cause can withhold a repair, never authorize one.
    pub reason: Option<FeedbackReason>,
    /// The later owner turn, when the correction came from the same chat.
    pub source_run_id: Option<String>,
    /// Null leaves attribution unknown, including when only one skill ran.
    #[serde(deserialize_with = "Option::deserialize")]
    #[schema(required = true)]
    pub skill: Option<ObservedSkill>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SkillReviewRequest {
    id: String,
    run_id: String,
    source_run_id: String,
    requested_at_ms: u64,
    skill: Option<ObservedSkill>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reason: Option<FeedbackReason>,
    stale: bool,
}

impl SkillReviewRequest {
    fn key(
        scope: &str,
        run: &str,
        source: &str,
        skill: Option<&ObservedSkill>,
        reason: Option<FeedbackReason>,
    ) -> String {
        match reason {
            None => digest(("skill-correction-v1", scope, run, source, skill)),
            Some(reason) => digest(("skill-feedback-v1", scope, run, source, skill, reason)),
        }
    }

    fn matches(&self, scope: &str) -> bool {
        self.id
            == Self::key(
                scope,
                &self.run_id,
                &self.source_run_id,
                self.skill.as_ref(),
                self.reason,
            )
    }
}

pub(crate) fn validate_reviews(rows: &[SkillReviewRequest]) -> Result<(), String> {
    let mut ids = HashSet::new();
    let mut sources = HashSet::new();
    if rows.len() > MAX_REVIEWS
        || rows.iter().any(|row| {
            !is_hex_hash(&row.id)
                || !ids.insert(&row.id)
                || (row.run_id != row.source_run_id && !sources.insert(&row.source_run_id))
                || row.requested_at_ms == 0
                || [&row.run_id, &row.source_run_id]
                    .iter()
                    .any(|s| s.is_empty() || s.len() > 300)
                || row
                    .skill
                    .as_ref()
                    .is_some_and(|s| !is_valid_slug(&s.slug) || !is_hex_hash(&s.version))
        })
    {
        return Err("Invalid skill review requests".into());
    }
    Ok(())
}

pub(super) fn wrong_skill(
    state: &DaemonState,
    workspace: &str,
    run: &RunRecord,
    slug: &str,
    version: &str,
) -> bool {
    let Some(session) = state.sessions.get(&run.agent_id, &run.session_id) else {
        return false;
    };
    session.skill_reviews.iter().any(|row| {
        row.run_id == run.id
            && row.reason == Some(FeedbackReason::WrongSkill)
            && row
                .skill
                .as_ref()
                .is_some_and(|s| s.slug == slug && s.version == version)
            && session_scope(state, workspace, run).is_some_and(|scope| row.matches(&scope))
    })
}

#[derive(Serialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Observation {
    #[serde(flatten)]
    pub skill: ObservedSkill,
    #[schema(value_type = String)]
    status: SkillUseStatus,
    pub loaded_at_ms: u64,
    pub corrected: bool,
    pub owner_attested: bool,
    pub stale: bool,
}

#[derive(Serialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
struct ReviewView {
    #[serde(flatten)]
    request: SkillReviewRequest,
    requires_comparison: bool,
}

#[derive(Serialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
struct OutputCheck {
    report_sha256: String,
    #[schema(value_type = String)]
    verdict: anima_core::outcomes::OutcomeVerdict,
}

#[derive(Serialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunFeedback {
    pub diagnosis: SkillDiagnosis,
    agent_id: String,
    session_id: String,
    run_id: String,
    pub observations: Vec<Observation>,
    reviews: Vec<ReviewView>,
    output_check: Option<OutputCheck>,
}

pub(crate) enum Feedback {
    Read,
    Correct(Correction),
    Attest {
        session_id: String,
        skill: ObservedSkill,
    },
}

struct Context {
    run: RunRecord,
    packages: Packages,
    scope: String,
    sources: HashSet<String>,
    denied: HashSet<String>,
    retry_available: bool,
}

fn retry_available(state: &DaemonState, run_id: &str) -> bool {
    let budgets = &state.execution_budgets;
    let Some(id) = budgets.run_scopes.get(run_id) else {
        return false;
    };
    let Some(scope) = budgets.scopes.get(id) else {
        return false;
    };
    let now = anima_core::primitives::now_millis();
    scope.allowance(now).is_ok()
        && scope.consumption().is_ok_and(|usage| {
            usage.tool_calls < scope.limits.max_tool_calls
                && usage.inflight_operations < scope.limits.max_inflight_operations
                && usage.retries < scope.limits.max_retries
        })
}

impl Context {
    async fn read(
        state: &SharedDaemonState,
        root: std::path::PathBuf,
        run: RunRecord,
        source_id: Option<&str>,
    ) -> Result<Self, SkillError> {
        let (slugs, mut pending, denied, retry_available) = {
            let state = state.read().await;
            let session = state
                .sessions
                .get(&run.agent_id, &run.session_id)
                .ok_or(SkillError::NotFound)?;
            let slugs = state
                .skills
                .records()
                .into_iter()
                .filter(|r| {
                    r.experiences
                        .iter()
                        .any(|e| e.agent_id == run.agent_id && e.run_id == run.id)
                })
                .map(|r| r.slug.clone())
                .collect();
            let pending = session
                .skill_reviews
                .iter()
                .filter(|r| r.run_id == run.id)
                .map(|r| r.source_run_id.clone())
                .collect::<BTreeSet<_>>();
            let denied = state
                .approvals
                .records()
                .filter(|a| {
                    a.run_id == run.id
                        && a.agent_id == run.agent_id
                        && a.session_id == run.session_id
                        && a.status == crate::approvals::ApprovalStatus::Denied
                })
                .map(|a| a.tool.clone())
                .chain(run.denied_tools.iter().cloned())
                .collect();
            let retry = run
                .action_receipts
                .iter()
                .any(|r| r.status == crate::runs::ActionStatus::Failed)
                && retry_available(&state, &run.id);
            (slugs, pending, denied, retry)
        };
        let packages = Packages::read(root, slugs).await?;
        let scope = session_scope(&*state.read().await, &packages.workspace, &run)
            .ok_or_else(|| SkillError::conflict(NO_USE))?;
        let mut sources = HashSet::from([run.id.clone()]);
        if let Some(id) = source_id {
            pending.insert(id.to_owned());
        }
        pending.remove(&run.id);
        for id in pending {
            let Some(source) = lookup(state, &id).await? else {
                continue;
            };
            if source.id == id
                && source.agent_id == run.agent_id
                && source.session_id == run.session_id
                && source.status.is_terminal()
                && run
                    .finished_at_ms
                    .is_some_and(|end| source.created_at_ms >= end)
                && session_scope(&*state.read().await, &packages.workspace, &source).as_ref()
                    == Some(&scope)
            {
                sources.insert(id);
            }
        }
        if source_id.is_some_and(|id| !sources.contains(id)) {
            return Err(SkillError::conflict(
                "Correction source must be a later owner turn in this chat",
            ));
        }
        Ok(Self {
            run,
            packages,
            scope,
            sources,
            denied,
            retry_available,
        })
    }

    fn collect_observations(&self, state: &DaemonState) -> Vec<Observation> {
        let mut observations = Vec::new();
        for record in state.skills.records() {
            for entry in &record.experiences {
                if entry.run_id == self.run.id
                    && eligible(state, &self.packages.workspace, &self.run, record, entry)
                {
                    observations.push(Observation {
                        skill: ObservedSkill {
                            slug: record.slug.clone(),
                            version: entry.version.clone(),
                        },
                        status: entry.status,
                        loaded_at_ms: entry.loaded_at_ms,
                        corrected: entry.corrected,
                        owner_attested: entry.owner_attested,
                        stale: self.packages.stale(record, entry),
                    });
                }
            }
        }
        observations
    }

    fn observations(&self, state: &DaemonState) -> Result<Vec<Observation>, SkillError> {
        let observations = self.collect_observations(state);
        if observations.is_empty() {
            return Err(SkillError::conflict(NO_USE));
        }
        Ok(observations)
    }

    fn review_view(&self, state: &DaemonState) -> Result<RunFeedback, SkillError> {
        let session = state
            .sessions
            .get(&self.run.agent_id, &self.run.session_id)
            .ok_or(SkillError::NotFound)?;
        Ok(self.view(
            self.collect_observations(state),
            session.skill_reviews.clone(),
        ))
    }

    fn view(
        &self,
        observations: Vec<Observation>,
        requests: Vec<SkillReviewRequest>,
    ) -> RunFeedback {
        let reviews: Vec<_> = requests
            .into_iter()
            .filter(|row| {
                row.run_id == self.run.id
                    && row.matches(&self.scope)
                    && self.sources.contains(&row.source_run_id)
            })
            .filter_map(|mut request| {
                if let Some(skill) = &request.skill {
                    let observed = observations
                        .iter()
                        .find(|o| o.skill == *skill && (request.reason.is_some() || o.corrected))?;
                    request.stale |= observed.stale;
                }
                Some(ReviewView {
                    requires_comparison: request.stale,
                    request,
                })
            })
            .collect();
        let reasons: Vec<_> = reviews.iter().filter_map(|r| r.request.reason).collect();
        let diagnosis = diagnosis::assess(
            &self.run,
            &self.denied,
            self.retry_available,
            &observations,
            &reasons,
            reviews.iter().any(|r| r.request.skill.is_none()),
        );
        RunFeedback {
            diagnosis,
            agent_id: self.run.agent_id.clone(),
            session_id: self.run.session_id.clone(),
            run_id: self.run.id.clone(),
            observations,
            reviews,
            output_check: output_check(&self.run),
        }
    }
}

/// Called inside a learning or approval transaction. Never acquire the same lock again.
pub(crate) async fn for_review(
    state: &SharedDaemonState,
    root: std::path::PathBuf,
    run: &RunRecord,
) -> Result<RunFeedback, SkillError> {
    use diagnosis::DiagnosisKind;
    let context = Context::read(state, root.clone(), run.clone(), None).await?;
    let (mut current, linked) = {
        let guard = state.read().await;
        let session = guard
            .sessions
            .get(&run.agent_id, &run.session_id)
            .ok_or(SkillError::NotFound)?;
        let linked = session
            .skill_reviews
            .iter()
            .find(|row| {
                row.source_run_id == run.id && row.run_id != run.id && row.matches(&context.scope)
            })
            .cloned();
        (context.review_view(&guard)?, linked)
    };
    // An earlier failure can constrain a later correction. It cannot supply
    // the successful demonstration or select a different observed version.
    let Some(link) = linked else {
        return Ok(current);
    };
    let previous = lookup(state, &link.run_id)
        .await?
        .ok_or(SkillError::NotFound)?;
    let earlier = Context::read(state, root, previous, Some(&run.id)).await?;
    let original = earlier.review_view(&*state.read().await)?;
    if !original.reviews.iter().any(|r| r.request.id == link.id) {
        return Err(SkillError::conflict(NO_USE));
    }
    if matches!(
        current.diagnosis.kind,
        DiagnosisKind::InsufficientEvidence
            | DiagnosisKind::ProceduralError
            | DiagnosisKind::RepeatableMethod
    ) {
        if original.diagnosis.proof.is_some() {
            current.diagnosis = DiagnosisKind::Ambiguous.explain();
        } else if original.diagnosis.kind != DiagnosisKind::InsufficientEvidence {
            current.diagnosis = original.diagnosis.kind.explain();
        } else if link.stale {
            current.diagnosis = DiagnosisKind::ChangedBase.explain();
        } else if link.skill.is_none()
            || current.observations.first().map(|o| &o.skill) != link.skill.as_ref()
        {
            current.diagnosis = DiagnosisKind::Ambiguous.explain();
        } else if let Some(proof) = &mut current.diagnosis.proof {
            proof.correction_id = Some(link.id);
        }
    }
    Ok(current)
}

impl SkillReviewRequest {
    fn retained(&self, state: &DaemonState, run: &RunRecord) -> bool {
        state.skills.records().into_iter().any(|record| {
            record.experiences.iter().any(|e| {
                e.agent_id == run.agent_id
                    && e.session_id == run.session_id
                    && e.run_id == self.run_id
                    && self
                        .skill
                        .as_ref()
                        .is_none_or(|s| s.slug == record.slug && s.version == e.version)
            })
        })
    }

    fn enqueue(
        self,
        state: &DaemonState,
        run: &RunRecord,
        requests: &mut Vec<Self>,
    ) -> Result<bool, SkillError> {
        if requests.iter().any(|row| row.id == self.id) {
            return Ok(false);
        }
        if self.source_run_id != self.run_id
            && requests.iter().any(|row| {
                row.source_run_id == self.source_run_id && row.run_id != row.source_run_id
            })
        {
            return Err(SkillError::conflict(
                "This correction already refers to another observation",
            ));
        }
        if requests.len() >= MAX_REVIEWS {
            requests.retain(|row| row.retained(state, run));
        }
        if requests.len() >= MAX_REVIEWS {
            return Err(SkillError::conflict(
                "This chat has reached its skill review limit",
            ));
        }
        requests.push(self);
        Ok(true)
    }
}

struct Update {
    record: Option<SkillRecord>,
    requests: Vec<SkillReviewRequest>,
}

impl Update {
    fn prepare(
        state: &DaemonState,
        context: &Context,
        action: Feedback,
        observations: &[Observation],
    ) -> Result<Option<Self>, SkillError> {
        let run = &context.run;
        let (choice, source_id, correction, reason) = match action {
            Feedback::Read => return Ok(None),
            Feedback::Attest { skill, .. } => (Some(skill), None, false, None),
            Feedback::Correct(c) => (c.skill, c.source_run_id, true, c.reason),
        };
        let mut stale = false;
        let record = if let Some(skill) = &choice {
            let observed = observations
                .iter()
                .find(|o| o.skill == *skill)
                .ok_or_else(|| SkillError::conflict(NO_USE))?;
            if !correction && observed.status != SkillUseStatus::Completed {
                return Err(SkillError::conflict(
                    "Owner attestation requires a completed use",
                ));
            }
            if !correction && observed.owner_attested {
                return Ok(None);
            }
            let mut record = state
                .skills
                .get(&skill.slug)
                .cloned()
                .ok_or(SkillError::NotFound)?;
            let entry = record
                .experiences
                .iter_mut()
                .find(|e| {
                    e.agent_id == run.agent_id
                        && e.session_id == run.session_id
                        && e.run_id == run.id
                        && e.version == skill.version
                })
                .ok_or_else(|| SkillError::conflict(NO_USE))?;
            stale = observed.stale;
            entry.stale |= stale;
            entry.corrected |= correction && reason.is_none();
            entry.owner_attested |= !correction;
            Some(record)
        } else {
            None
        };
        let mut requests = state
            .sessions
            .get(&run.agent_id, &run.session_id)
            .ok_or(SkillError::NotFound)?
            .skill_reviews
            .clone();
        if correction {
            let source_run_id = source_id.unwrap_or_else(|| run.id.clone());
            let request = SkillReviewRequest {
                id: SkillReviewRequest::key(
                    &context.scope,
                    &run.id,
                    &source_run_id,
                    choice.as_ref(),
                    reason,
                ),
                run_id: run.id.clone(),
                source_run_id,
                skill: choice,
                reason,
                stale,
                requested_at_ms: anima_core::primitives::now_millis().max(1),
            };
            if !request.enqueue(state, run, &mut requests)? {
                return Ok(None);
            }
        }
        Ok(Some(Self { record, requests }))
    }

    fn swap(self, state: &mut DaemonState, run: &RunRecord) -> Result<Self, SkillError> {
        let session = state
            .sessions
            .get_mut(&run.agent_id, &run.session_id)
            .ok_or(SkillError::NotFound)?;
        let record = match self.record {
            Some(record) => state.skills.put(record).map_err(SkillError::conflict)?,
            None => None,
        };
        let requests = std::mem::replace(&mut session.skill_reviews, self.requests);
        Ok(Self { record, requests })
    }
}

impl SkillService {
    pub(crate) async fn run_feedback(
        &self,
        agent: String,
        run_id: String,
        action: Feedback,
    ) -> Result<RunFeedback, SkillError> {
        self.locked(move |service, root| async move {
            let run = lookup(&service.state, &run_id)
                .await?
                .filter(|r| r.agent_id == agent && r.id == run_id)
                .ok_or(SkillError::NotFound)?;
            let (session, source) = match &action {
                Feedback::Read => (&run.session_id, None),
                Feedback::Attest { session_id, .. } => (session_id, None),
                Feedback::Correct(c) => (&c.session_id, c.source_run_id.as_deref()),
            };
            if session != &run.session_id || !run.status.is_terminal() {
                return Err(SkillError::conflict(NO_USE));
            }
            let context = Context::read(&service.state, root, run, source).await?;
            let mut guard = service.state.write().await;
            let observations = context.observations(&guard)?;
            let Some(update) = Update::prepare(&guard, &context, action, &observations)? else {
                let reviews = guard
                    .sessions
                    .get(&agent, &context.run.session_id)
                    .ok_or(SkillError::NotFound)?
                    .skill_reviews
                    .clone();
                drop(guard);
                return Ok(context.view(observations, reviews));
            };
            let previous = update.swap(&mut guard, &context.run)?;
            let persist = guard.control_plane_persist_request();
            drop(guard);
            if let Err(error) = persist.save().await {
                previous.swap(&mut *service.state.write().await, &context.run)?;
                return Err(SkillError::Unavailable(error.to_string()));
            }
            let guard = service.state.read().await;
            let observations = context.observations(&guard)?;
            let reviews = guard
                .sessions
                .get(&agent, &context.run.session_id)
                .ok_or(SkillError::NotFound)?
                .skill_reviews
                .clone();
            drop(guard);
            Ok(context.view(observations, reviews))
        })
        .await
    }
}
