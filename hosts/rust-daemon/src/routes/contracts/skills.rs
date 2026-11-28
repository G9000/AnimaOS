//! Skill bodies (spec §8.4).

use serde::Serialize;
use utoipa::ToSchema;

use crate::skills::{DraftSource, DraftView, ScannedFile, SkillDraft, SkillRecord};

#[derive(Clone, Debug, Serialize, utoipa::ToSchema)]
#[allow(dead_code)]
pub(crate) struct SkillSupportingFileSchema {
    pub(crate) path: String,
    pub(crate) content: String,
    /// Omitted for UTF-8 text; binary assets use base64.
    pub(crate) encoding: Option<String>,
}

/// A registered skill (spec §8.1).
#[derive(Clone, Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SkillResponse {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) instructions_hash: Option<String>,
    pub(crate) agent_created: bool,
    pub(crate) last_used_at_ms: Option<u64>,
    pub(crate) slug: String,
    /// The approved front matter's name, never a changed file's.
    pub(crate) name: String,
    pub(crate) description: String,
    pub(crate) enabled: bool,
    /// `active`, `changed`, `missing`, or `invalid`.
    pub(crate) status: String,
    /// Lowercase hex SHA-256 of the approved `SKILL.md`.
    pub(crate) approved_hash: String,
    pub(crate) approved_at_ms: u64,
    pub(crate) updated_at_ms: u64,
}

impl From<&SkillRecord> for SkillResponse {
    fn from(record: &SkillRecord) -> Self {
        Self {
            instructions_hash: None,
            agent_created: record.agent_created,
            last_used_at_ms: record.experiences.iter().map(|e| e.loaded_at_ms).max(),
            slug: record.slug.clone(),
            name: record.name.clone(),
            description: record.description.clone(),
            enabled: record.enabled,
            status: record.status.as_str().into(),
            approved_hash: record.approved_hash.clone(),
            approved_at_ms: record.approved_at_ms,
            updated_at_ms: record.updated_at_ms,
        }
    }
}

#[derive(Clone, Debug, Serialize, ToSchema)]
pub(crate) struct SkillsEnvelope {
    pub(crate) skills: Vec<SkillResponse>,
}

#[derive(Clone, Debug, Serialize, ToSchema)]
pub(crate) struct SkillEnvelope {
    pub(crate) skill: SkillResponse,
}

/// What a `SKILL.md` holds now. Not approved content: clients show it as
/// text only.
#[derive(Clone, Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SkillFileResponse {
    #[schema(value_type = Vec<SkillSupportingFileSchema>)]
    pub(crate) files: Vec<crate::skills::SkillSupportingFile>,
    /// The complete package hash; send it back to approve all these files.
    /// `null` when the file could not be read whole.
    pub(crate) hash: Option<String>,
    pub(crate) name: Option<String>,
    pub(crate) description: Option<String>,
    pub(crate) body: Option<String>,
    /// Why the file is not a valid `SKILL.md`.
    pub(crate) problem: Option<String>,
}

impl From<&ScannedFile> for SkillFileResponse {
    fn from(file: &ScannedFile) -> Self {
        let parsed = file.parsed.as_ref().ok();
        Self {
            files: file.files.clone(),
            hash: file.hash.clone(),
            name: parsed.map(|parsed| parsed.name.clone()),
            description: parsed.map(|parsed| parsed.description.clone()),
            body: parsed.map(|parsed| parsed.body.clone()),
            problem: file.problem().map(str::to_string),
        }
    }
}

#[derive(Clone, Debug, Serialize, ToSchema)]
pub(crate) struct SkillDetailEnvelope {
    pub(crate) skill: Option<SkillResponse>,
    pub(crate) file: Option<SkillFileResponse>,
}

#[derive(Clone, Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SkillDeleteResponse {
    pub(crate) deleted: bool,
    /// Where the folder went, workspace-relative; `null` when it had none.
    pub(crate) trash_path: Option<String>,
}

#[derive(Clone, Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProposedByResponse {
    pub(crate) agent_id: String,
    pub(crate) session_id: String,
    pub(crate) run_id: String,
}

/// A draft waiting for the owner, or decided (spec §8.2). Untrusted until
/// approved: clients show its text as text only.
#[derive(Clone, Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SkillDraftResponse {
    #[schema(value_type = Vec<SkillSupportingFileSchema>)]
    pub(crate) files: Vec<crate::skills::SkillSupportingFile>,
    /// `skd_<uuid>`, or `file:<slug>` for a `SKILL.md` without a record.
    pub(crate) id: String,
    pub(crate) slug: String,
    pub(crate) name: String,
    pub(crate) description: String,
    pub(crate) body: String,
    /// `agent`, `import`, or `file`.
    pub(crate) source: String,
    pub(crate) proposed_by: Option<ProposedByResponse>,
    pub(crate) learning_source: Option<crate::learning::LearningSkillSource>,
    pub(crate) github_source: Option<crate::skills::github::GitHubSkillSource>,
    pub(crate) url_source: Option<crate::skills::source::UrlSkillSource>,
    /// The skill's approved hash when the draft was made; `null` for a new slug.
    pub(crate) base_hash: Option<String>,
    /// The skill's approved hash now; `null` when it has no record.
    pub(crate) current_hash: Option<String>,
    /// The skill was approved again since this draft was made.
    pub(crate) stale: bool,
    /// A file draft's `SKILL.md` hash: send it back as `hash` to approve it.
    pub(crate) file_hash: Option<String>,
    pub(crate) created_at_ms: u64,
    /// `pending`, `approved`, or `rejected`.
    pub(crate) status: String,
    pub(crate) decided_at_ms: Option<u64>,
    /// `autonomy:free` when the draft was approved automatically because its
    /// agent runs in Free; `null` when the owner decided it (or it waits).
    pub(crate) decided_by: Option<String>,
    /// Why a file draft's `SKILL.md` is not valid.
    pub(crate) problem: Option<String>,
}

impl From<&DraftView> for SkillDraftResponse {
    fn from(view: &DraftView) -> Self {
        let draft = &view.draft;
        Self {
            files: draft.files.clone(),
            id: draft.id.clone(),
            slug: draft.slug.clone(),
            name: draft.name.clone(),
            description: draft.description.clone(),
            body: draft.body.clone(),
            source: draft.source.as_str().into(),
            proposed_by: draft.proposed_by.as_ref().map(|by| ProposedByResponse {
                agent_id: by.agent_id.clone(),
                session_id: by.session_id.clone(),
                run_id: by.run_id.clone(),
            }),
            learning_source: draft.learning_source.clone(),
            github_source: draft.github_source.clone(),
            url_source: draft.url_source.clone(),
            base_hash: draft.base_hash.clone(),
            current_hash: view.current_hash.clone(),
            stale: draft.is_pending()
                && draft.source != DraftSource::File
                && draft.base_hash != view.current_hash,
            file_hash: draft.file_hash.clone(),
            created_at_ms: draft.created_at_ms,
            status: draft.status.as_str().into(),
            decided_at_ms: draft.decided_at_ms,
            decided_by: draft.decided_by.clone(),
            problem: view.problem.clone(),
        }
    }
}

impl SkillDraftResponse {
    /// A draft just changed by the owner or a tool.
    pub(crate) fn of(draft: &SkillDraft, current_hash: Option<String>) -> Self {
        Self::from(&DraftView {
            draft: draft.clone(),
            problem: None,
            current_hash,
        })
    }
}

#[derive(Clone, Debug, Serialize, ToSchema)]
pub(crate) struct SkillDraftsEnvelope {
    pub(crate) drafts: Vec<SkillDraftResponse>,
}

#[derive(Clone, Debug, Serialize, ToSchema)]
pub(crate) struct SkillDraftEnvelope {
    pub(crate) draft: SkillDraftResponse,
}

#[derive(Clone, Debug, Serialize, ToSchema)]
pub(crate) struct ApprovedSkillDraftEnvelope {
    pub(crate) skill: SkillResponse,
    pub(crate) draft: SkillDraftResponse,
}

/// Skills agents in Free saved themselves, newest first.
#[derive(Clone, Debug, Serialize, ToSchema)]
pub(crate) struct SkillLedgerEnvelope {
    pub(crate) entries: Vec<crate::skills::ledger::SkillLedgerEntry>,
}

/// An automatic change, undone: the skill with its previous content back, or
/// `removed` when the agent had created it.
#[derive(Clone, Debug, Serialize, ToSchema)]
pub(crate) struct SkillRevertResponse {
    /// `null` when the skill was removed.
    pub(crate) skill: Option<SkillResponse>,
    pub(crate) removed: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_import_provenance_reaches_the_owner_review_response_unchanged() {
        let original = "\u{feff}---\r\nname: Notes\r\ndescription: Capture notes\r\ncustom: retained\r\n---\r\nUse the original files.\r\n";
        let mut draft = SkillDraft::new(
            "notes",
            crate::skills::SkillFile {
                name: "Notes".into(),
                description: "Capture notes".into(),
                body: "Use the original files.".into(),
            },
            DraftSource::Import,
            None,
            None,
            1,
        );
        draft.url_source = Some(crate::skills::source::UrlSkillSource {
            requested_url: "https://example.com/notes/SKILL.md".into(),
            source_url: "https://cdn.example.com/notes/SKILL.md".into(),
            observed_at_ms: 1,
            package_hash: "a".repeat(64),
            original_skill_text: Some(original.into()),
            coverage: "referenced_files".into(),
            files: vec![],
        });
        let body = serde_json::to_value(SkillDraftResponse::of(&draft, None)).unwrap();
        assert_eq!(body["urlSource"]["originalSkillText"], original);
        assert_eq!(body["urlSource"]["coverage"], "referenced_files");
        assert_eq!(
            body["urlSource"]["sourceUrl"],
            "https://cdn.example.com/notes/SKILL.md"
        );
        assert_eq!(body["status"], "pending");
    }
}
