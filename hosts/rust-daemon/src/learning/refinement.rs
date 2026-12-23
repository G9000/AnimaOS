//! Bounded reviewer suggestions handed to the existing skill approval services.

use anima_core::skill_learning::{apply_patches, TextPatch};
use serde::Deserialize;

use super::records::{
    LearningDecision, LearningReviewState, LearningSkillContent, LearningSkillDraftRequest,
    LearningTrigger,
};
use super::LearningService;
use crate::skills::{parse_skill_file, DraftStatus, SkillError};

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct SkillPatch {
    old_text: String,
    new_text: String,
    #[serde(default)]
    file_path: Option<String>,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct SkillCandidate {
    slug: String,
    expected_hash: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    patches: Vec<SkillPatch>,
    #[serde(default)]
    files: Option<Vec<crate::skills::SkillSupportingFile>>,
}

pub(super) fn valid_candidate(value: &serde_json::Value) -> bool {
    if value.to_string().len() > 4096 || value.get("expected_hash").is_none() {
        return false;
    }
    let Ok(candidate) = serde_json::from_value::<SkillCandidate>(value.clone()) else {
        return false;
    };
    if !crate::skills::is_valid_slug(&candidate.slug) {
        return false;
    }
    match &candidate.expected_hash {
        Some(hash) => {
            hash.len() == 64
                && hash
                    .bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
                && candidate.body.is_none()
                && candidate.files.is_none()
                && !candidate.patches.is_empty()
                && candidate.patches.len() <= 16
                && candidate.patches.iter().all(|p| {
                    !p.old_text.is_empty()
                        && p.old_text != p.new_text
                        && p.file_path.as_ref().is_none_or(|path| {
                            anima_core::skill_packages::validate_supporting_path(path).is_ok()
                        })
                })
        }
        None => {
            candidate.patches.is_empty()
                && candidate
                    .name
                    .as_ref()
                    .is_some_and(|n| crate::skills::validate_name(n).is_ok())
                && candidate
                    .description
                    .as_ref()
                    .is_some_and(|d| crate::skills::validate_description(d).is_ok())
                && candidate
                    .body
                    .as_ref()
                    .is_some_and(|b| crate::skills::validate_body(b).is_ok())
        }
    }
}

mod guard;
pub(super) use guard::{screen_proposals, still_supported};

fn can_activate(brief: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(brief).is_ok_and(|b| {
        b["skillDiagnosis"]["kind"] == "procedural_error"
            && b["skillDiagnosis"]["proof"]["reportSha256"].is_string()
    })
}

impl LearningService {
    pub(crate) fn recover_skill_work(&self) {
        if tokio::runtime::Handle::try_current().is_err() {
            return;
        }
        let service = self.clone();
        tokio::spawn(async move {
            loop {
                let pending: Vec<_> = {
                    let guard = service.state.read().await;
                    guard
                        .learning
                        .reviews
                        .values()
                        .filter(|r| {
                            r.state == LearningReviewState::Completed
                                && r.trigger != LearningTrigger::Conversation
                                && (r.trigger == LearningTrigger::Manual
                                    || guard.learning_auto_allowed(&r.agent_id))
                                && serde_json::from_str::<serde_json::Value>(&r.evidence_brief)
                                    .is_ok_and(|b| b["skillLearningAllowed"] == true)
                                && r.proposals.iter().any(|p| {
                                    p.skill_candidate.is_some()
                                        && p.skill_error.is_none()
                                        && p.decision == LearningDecision::Pending
                                        && match &p.skill_draft_id {
                                            None => true,
                                            Some(id) => {
                                                guard.learning_mode(&r.agent_id)
                                                    == super::LearningMode::Free
                                                    && can_activate(&r.evidence_brief)
                                                    && guard.skills.draft(id).is_some_and(|d| {
                                                        d.status == DraftStatus::Pending
                                                    })
                                            }
                                        }
                                })
                        })
                        .take(10)
                        .map(|r| r.id.clone())
                        .collect()
                };
                if pending.is_empty() {
                    break;
                }
                for id in pending {
                    service.refine_skills(&id).await;
                }
            }
        });
    }

    pub(super) async fn refine_skills(&self, review_id: &str) {
        let _refining = self.refinements.lock().await;
        let review = {
            let guard = self.state.read().await;
            let Some(review) = guard.learning.reviews.get(review_id).filter(|r| {
                r.state == LearningReviewState::Completed
                    && r.trigger != LearningTrigger::Conversation
            }) else {
                return;
            };
            let brief: serde_json::Value =
                serde_json::from_str(&review.evidence_brief).unwrap_or_default();
            if brief["skillLearningAllowed"] != true {
                return;
            }
            if review.trigger != LearningTrigger::Manual
                && !guard.learning_auto_allowed(&review.agent_id)
            {
                return;
            }
            review.clone()
        };
        for proposal in &review.proposals {
            let Some(value) = &proposal.skill_candidate else {
                continue;
            };
            if proposal.skill_error.is_some() || proposal.decision != LearningDecision::Pending {
                continue;
            }
            let result = async {
                let fresh = super::evidence::capture_source(
                    &self.state,
                    &review.agent_id,
                    &review.source_run_id,
                )
                .await
                .map_err(|_| SkillError::conflict("Learning source is unavailable"))?;
                if fresh.digest != review.evidence_digest || fresh.session_id != review.session_id {
                    return Err(SkillError::conflict("Current learning source changed"));
                }
                still_supported(&review, proposal, &fresh.brief)?;
                let draft = if let Some(id) = &proposal.skill_draft_id {
                    self.state
                        .read()
                        .await
                        .skills
                        .draft(id)
                        .cloned()
                        .ok_or_else(|| {
                            SkillError::conflict("Linked draft is no longer available")
                        })?
                } else {
                    let candidate: SkillCandidate = serde_json::from_value(value.clone())
                        .map_err(|_| invalid("Invalid skill candidate"))?;
                    let input = self
                        .prepare_refinement(&review, proposal, candidate)
                        .await?;
                    self.adopt_skill(&review.agent_id, &review.id, &proposal.id, input)
                        .await
                        .map_err(|e| SkillError::Conflict(e.message().into()))?
                        .0
                };
                if draft.status == DraftStatus::Pending && can_activate(&review.evidence_brief) {
                    let service = crate::skills::SkillService::new(
                        self.state.clone(),
                        self.transactions.clone(),
                    );
                    service.activate_learning_draft(draft).await?;
                }
                Ok::<(), SkillError>(())
            }
            .await;
            if let Err(error) = result {
                let _transaction = self.transactions.lock().await;
                let mut guard = self.state.write().await;
                if let Some(p) = guard
                    .learning
                    .reviews
                    .get_mut(review_id)
                    .and_then(|r| r.proposals.iter_mut().find(|p| p.id == proposal.id))
                {
                    p.skill_error = Some(super::evidence::bounded_text(&error.message(), 512));
                }
                let persist = guard.control_plane_persist_request();
                drop(guard);
                let _ = persist.save().await;
            }
        }
    }

    async fn prepare_refinement(
        &self,
        review: &super::LearningReviewRecord,
        proposal: &super::LearningProposal,
        candidate: SkillCandidate,
    ) -> Result<LearningSkillDraftRequest, SkillError> {
        let (root, existing, duplicate_bodies) = {
            let guard = self.state.read().await;
            let root = guard
                .workspace
                .as_ref()
                .ok_or(SkillError::NoWorkspace)?
                .root_path
                .clone();
            let record = guard.skills.get(&candidate.slug).cloned();
            let bodies: Vec<String> = guard
                .skills
                .records()
                .into_iter()
                .filter(|r| r.status == crate::skills::SkillStatus::Active)
                .filter_map(|r| {
                    guard
                        .skills
                        .scanned(&r.slug)
                        .and_then(|f| f.parsed.as_ref().ok())
                        .map(|f| normalize(&f.body))
                })
                .collect();
            (root, record, bodies)
        };
        let slug = candidate.slug.clone();
        let package = crate::skills::service::blocking(move || {
            crate::skills::package::read_package(&root, &slug)
        })
        .await?
        .map_err(SkillError::Unavailable)?;
        if existing.as_ref().map(|r| r.approved_hash.clone()) != candidate.expected_hash {
            return Err(SkillError::conflict("The skill base changed after review"));
        }
        let skill = candidate.content(package.as_ref())?;
        if skill.expected_hash.is_none() && duplicate_bodies.contains(&normalize(&skill.body)) {
            return Err(SkillError::conflict(
                "This procedure already exists. Improve the existing skill.",
            ));
        }
        Ok(LearningSkillDraftRequest {
            expected_version: proposal.decision_version,
            evidence_digest: review.evidence_digest.clone(),
            skill,
        })
    }
}

impl SkillCandidate {
    fn content(
        self,
        package: Option<&crate::skills::package::SkillPackage>,
    ) -> Result<LearningSkillContent, SkillError> {
        if package.map(|p| p.hash()) != self.expected_hash {
            return Err(SkillError::conflict("The skill base changed after review"));
        }
        let (name, description, body, files) = if let Some(package) = package {
            let file = parse_skill_file(&package.bytes).map_err(invalid)?;
            let [patch] = self.patches.as_slice() else {
                return Err(invalid("A repair must quote one unique step"));
            };
            if !guard::whole_step(&file.body, &patch.old_text) {
                return Err(invalid(
                    "The complete step is missing from the current skill",
                ));
            }
            let body = apply_patches(
                &file.body,
                &[TextPatch {
                    old_text: patch.old_text.clone(),
                    new_text: patch.new_text.clone(),
                }],
            )
            .map_err(SkillError::Invalid)?;
            (file.name, file.description, body, package.files.clone())
        } else {
            (
                self.name.unwrap_or_default(),
                self.description.unwrap_or_default(),
                self.body
                    .ok_or_else(|| invalid("New skill needs its procedure"))?,
                Vec::new(),
            )
        };
        crate::threat_scan::refuse_flagged(&body).map_err(SkillError::Invalid)?;
        for file in &files {
            crate::threat_scan::refuse_flagged(&file.content).map_err(SkillError::Invalid)?;
        }
        anima_core::skill_packages::validate_skill_package(
            crate::skills::compose_skill_file(&name, &description, &body).as_bytes(),
            &files,
        )
        .map_err(invalid)?;
        Ok(LearningSkillContent {
            slug: self.slug,
            name,
            description,
            body,
            expected_hash: self.expected_hash,
            files: Some(files),
        })
    }
}

pub(super) fn check_handoff(
    review: &super::LearningReviewRecord,
    proposal: &super::LearningProposal,
    fresh: &str,
    package: Option<&crate::skills::package::SkillPackage>,
    input: &LearningSkillContent,
) -> Result<(), SkillError> {
    if proposal.skill_error.is_some() {
        return Err(SkillError::conflict("The suggested change requires review"));
    }
    if let Some(value) = &proposal.skill_candidate {
        still_supported(review, proposal, fresh)?;
        let candidate = serde_json::from_value::<SkillCandidate>(value.clone())
            .map_err(|_| invalid("Invalid skill candidate"))?;
        if &candidate.content(package)? != input {
            return Err(SkillError::conflict(
                "The draft differs from the diagnosed change",
            ));
        }
    } else if serde_json::from_str::<serde_json::Value>(fresh)
        .is_ok_and(|b| b["skillReviewOnly"] == true)
    {
        return Err(SkillError::conflict(
            "No diagnosed change supports a skill draft",
        ));
    }
    Ok(())
}

fn normalize(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn invalid(message: &str) -> SkillError {
    SkillError::Invalid(message.to_owned())
}
