//! A lesson that became a skill draft is decided where the draft is: keeping
//! or discarding the skill settles the lesson, so nothing keeps waiting for an
//! answer the owner (or Free mode) already gave.

use super::records::{LearningDecision, LearningRegistry};
use crate::skills::{DraftStatus, SkillRegistry};

/// The lessons one settlement changed, so a failed save can put them back.
#[derive(Debug, Default)]
pub(crate) struct SettledLessons(Vec<(String, String)>);

impl LearningRegistry {
    /// Settles every waiting lesson whose linked draft is decided. A draft
    /// that is gone was decided too: only decided drafts are cleared out.
    pub(crate) fn settle_decided_drafts(&mut self, skills: &SkillRegistry) -> SettledLessons {
        let mut settled = SettledLessons::default();
        for (review_id, review) in &mut self.reviews {
            for proposal in &mut review.proposals {
                if proposal.decision != LearningDecision::Pending {
                    continue;
                }
                let Some(draft_id) = &proposal.skill_draft_id else {
                    continue;
                };
                proposal.decision = match skills.draft(draft_id).map(|draft| draft.status) {
                    Some(DraftStatus::Pending) => continue,
                    Some(DraftStatus::Approved) => LearningDecision::Acknowledged,
                    Some(DraftStatus::Rejected) | None => LearningDecision::Dismissed,
                };
                proposal.decision_version = proposal.decision_version.saturating_add(1);
                settled.0.push((review_id.clone(), proposal.id.clone()));
            }
        }
        settled
    }

    /// Puts back what `settle_decided_drafts` changed.
    pub(crate) fn reopen(&mut self, settled: &SettledLessons) {
        for (review_id, proposal_id) in &settled.0 {
            if let Some(proposal) = self
                .reviews
                .get_mut(review_id)
                .and_then(|review| review.proposals.iter_mut().find(|p| &p.id == proposal_id))
            {
                proposal.decision = LearningDecision::Pending;
                proposal.decision_version = proposal.decision_version.saturating_sub(1);
            }
        }
    }
}
