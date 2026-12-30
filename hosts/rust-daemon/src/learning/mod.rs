mod adoption;
mod capture;
mod conversation;
pub(crate) mod diagnosis;
mod evidence;
mod records;
mod refinement;
mod service;
mod settlement;
mod skill_evidence;
mod skill_source;
#[cfg(test)]
mod tests;

pub(crate) use capture::{contains_credentials, withhold_memory};
pub(crate) use conversation::{counts_as_owner_turn, owner_only_connector_chat, withdraw_previous};
#[cfg(test)]
pub(crate) use records::LearningTrigger;
pub(crate) use records::{
    LearningDecision, LearningMode, LearningPolicy, LearningPolicyResponse, LearningProposal,
    LearningRegistry, LearningReviewRecord, LearningReviewState, LearningSkillDraftRequest,
    LearningSkillSource, LearningSnapshot,
};
pub(crate) use service::shadow_config;
pub(crate) use service::LearningService;
pub(crate) use skill_evidence::owner_source;
pub(crate) use skill_source::validate_skill_source;

#[cfg(test)]
pub(crate) fn baseline_correction_signal(text: &str) -> bool {
    skill_evidence::correction_signal(text)
}
