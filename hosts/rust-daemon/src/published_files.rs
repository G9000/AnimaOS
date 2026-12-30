//! Read-only compatibility for previously published workspace files. Pending records
//! from older snapshots are inert and cannot be approved, applied or replayed.
use crate::{
    app::SharedDaemonState,
    private_storage::PrivateDirectory,
    tools::workspace_bytes::{InstructionReadError, WorkspaceBytes},
};
use anima_core::CancelSignal;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    time::Duration,
};
const MAX_DRAFTS: usize = 8;
const MAX_PATHS: usize = 512;
const MAX_METADATA_BYTES: usize = 2 * 1024 * 1024;
const MAX_BYTES: usize = 4 * 1024 * 1024;
const MAX_HTML_BYTES: usize = 1024 * 1024;
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum FileFormat {
    Docx,
    Xlsx,
    Pptx,
    Html,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Source {
    Attachment {
        attachment_id: String,
        sha256: String,
    },
    Workspace {
        file_path: String,
        sha256: String,
    },
}
impl Source {
    fn sha256(&self) -> &str {
        match self {
            Self::Attachment { sha256, .. } | Self::Workspace { sha256, .. } => sha256,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case", deny_unknown_fields)]
enum ExpectedDestination {
    Absent,
    Present { sha256: String },
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Receipt {
    proposal_id: String,
    profile_key: String,
    workspace_key: String,
    agent_id: String,
    session_id: String,
    clear_generation: u64,
    file_path: String,
    sha256: String,
    size_bytes: u64,
    format: FileFormat,
    source: Source,
    expected_destination: ExpectedDestination,
    review_sha256: String,
    run_id: String,
    approval_id: String,
    tool_call_id: String,
    checkpoint_id: Option<String>,
    published_at_ms: u64,
}

/// The host control plane owns this value; model inputs never deserialize it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PublishedFiles {
    drafts: BTreeMap<String, serde_json::Value>,
    publications: BTreeMap<String, Receipt>,
    reservations: BTreeMap<String, String>,
}

fn valid_hash(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}
fn valid_call_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 128 && !value.chars().any(char::is_control)
}
fn valid_path(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 1024
        && path.trim() == path
        && !path.contains(['\\', ':'])
        && !path.chars().any(char::is_control)
        && path.split('/').all(|p| {
            !matches!(p, "" | "." | "..") && !crate::workspace_file_preview::excluded_component(p)
        })
        && !path
            .split('/')
            .next()
            .is_some_and(|p| p.eq_ignore_ascii_case("uploads"))
}
fn publication_key(profile: &str, workspace: &str, path: &str) -> String {
    let bytes = serde_json::to_vec(&(profile, workspace, path.to_lowercase()))
        .expect("string tuple serializes");
    digest(&bytes)
}
impl PublishedFiles {
    pub(crate) fn validate(&self) -> Result<(), String> {
        if self.drafts.len() > MAX_DRAFTS
            || self.reservations.len() > MAX_DRAFTS
            || self.publications.len() > MAX_PATHS
        {
            return Err("Saved file metadata exceeds its bounds".into());
        }
        if self
            .reservations
            .iter()
            .any(|(key, id)| !valid_hash(key) || !self.drafts.contains_key(id))
        {
            return Err("Saved file reservation is invalid".into());
        }
        for (key, receipt) in &self.publications {
            if !valid_id(&receipt.proposal_id)
                || !valid_hash(&receipt.sha256)
                || !valid_hash(receipt.source.sha256())
                || !valid_hash(&receipt.review_sha256)
                || !valid_path(&receipt.file_path)
                || !valid_id(&receipt.approval_id)
                || !valid_call_id(&receipt.tool_call_id)
                || [
                    &receipt.profile_key,
                    &receipt.workspace_key,
                    &receipt.agent_id,
                    &receipt.session_id,
                    &receipt.run_id,
                ]
                .iter()
                .any(|value| {
                    value.is_empty() || value.len() > 4096 || value.chars().any(char::is_control)
                })
                || receipt
                    .checkpoint_id
                    .as_ref()
                    .is_some_and(|value| !valid_id(value))
                || key
                    != &publication_key(
                        &receipt.profile_key,
                        &receipt.workspace_key,
                        &receipt.file_path,
                    )
                || receipt.size_bytes == 0
                || receipt.size_bytes > MAX_BYTES as u64
                || (receipt.format == FileFormat::Html
                    && receipt.size_bytes > MAX_HTML_BYTES as u64)
            {
                return Err("Document publication receipt is invalid".into());
            }
            if let ExpectedDestination::Present { sha256 } = &receipt.expected_destination {
                if !valid_hash(sha256) {
                    return Err("Document publication preimage is invalid".into());
                }
            }
            if format(&receipt.file_path) != Ok(receipt.format) {
                return Err("Document publication format is invalid".into());
            }
        }
        self.check_capacity()?;
        if serde_json::to_vec(self)
            .map_err(|_| "Document registry cannot be encoded")?
            .len()
            > MAX_METADATA_BYTES
        {
            return Err("Document registry metadata limit exceeded".into());
        }
        Ok(())
    }
    fn check_capacity(&self) -> Result<(), String> {
        let occupied = self
            .publications
            .keys()
            .chain(self.reservations.keys())
            .collect::<BTreeSet<_>>()
            .len();
        if occupied > MAX_PATHS {
            Err("Document publication receipt capacity is full".into())
        } else {
            Ok(())
        }
    }

    pub(crate) fn erase_agent_drafts(&mut self, id: &str) {
        self.drafts
            .retain(|_, record| record["draft"]["scope"]["agent_id"].as_str() != Some(id));
        self.reservations
            .retain(|_, draft| self.drafts.contains_key(draft));
    }

    pub(crate) fn pending_native_scopes(&self) -> impl Iterator<Item = (&str, &str, &str)> {
        self.drafts.values().filter_map(|record| {
            if !matches!(
                record["status"]["state"].as_str(),
                Some("applying" | "recovery_required")
            ) {
                return None;
            }
            let scope = &record["draft"]["scope"];
            Some((
                scope["run_id"].as_str()?,
                scope["agent_id"].as_str()?,
                scope["session_id"].as_str()?,
            ))
        })
    }
    fn publication(
        &self,
        profile_key: &str,
        workspace_key: &str,
        file_path: &str,
    ) -> Option<&Receipt> {
        self.publications.values().find(|p| {
            p.profile_key == profile_key
                && p.workspace_key == workspace_key
                && p.file_path == file_path
        })
    }
}
fn digest(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}
fn format(path: &str) -> Result<FileFormat, String> {
    match path
        .rsplit_once('.')
        .map(|(_, extension)| extension.to_ascii_lowercase())
        .as_deref()
    {
        Some("docx") => Ok(FileFormat::Docx),
        Some("xlsx") => Ok(FileFormat::Xlsx),
        Some("pptx") => Ok(FileFormat::Pptx),
        Some("html" | "htm") => Ok(FileFormat::Html),
        _ => Err("Unsupported saved file format".into()),
    }
}
fn safe_path(path: &str) -> Result<(), String> {
    if !valid_path(path) || crate::logs::redact::redact_secrets(path) != path {
        return Err("Document path is unavailable or excluded".into());
    }
    format(path).map(drop)
}
fn workspace_snapshot(root: &std::path::Path, path: &str) -> Result<Option<Vec<u8>>, String> {
    safe_path(path)?;
    let workspace = WorkspaceBytes::open(root).map_err(|_| "Document workspace is unavailable")?;
    let limit = if format(path)? == FileFormat::Html {
        MAX_HTML_BYTES
    } else {
        MAX_BYTES
    };
    match workspace.read_file_snapshot_with_policy(path, limit, |name, metadata| {
        !crate::workspace_file_preview::excluded_component(name)
            && !crate::workspace_file_preview::hidden(metadata)
    }) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(InstructionReadError::Missing) => Ok(None),
        Err(_) => Err("Document file is unavailable or excluded".into()),
    }
}
/// Authenticated owner downloads require current server provenance and exact actual bytes.
pub(crate) async fn download(
    state: &SharedDaemonState,
    path: &str,
) -> Result<Option<Vec<u8>>, String> {
    if format(path).is_err() {
        return Ok(None);
    }
    safe_path(path)?;
    let (root, profile, workspace_key, owner) = {
        let state = state.read().await;
        state
            .ensure_profile_owned()
            .map_err(|_| "Document profile ownership was lost")?;
        let Some(store) = state.publication_store.as_ref() else {
            return Ok(None);
        };
        let root = state
            .workspace
            .as_ref()
            .ok_or("Document workspace is unavailable")?
            .root_path
            .clone();
        let workspace =
            WorkspaceBytes::open(&root).map_err(|_| "Document workspace is unavailable")?;
        store.canonical_root()?;
        let profile = store.profile_key();
        let key = crate::workspace_file_preview::workspace_key(&workspace.canonical_root);
        if state
            .published_files
            .publication(&profile, &key, path)
            .is_none()
        {
            return Ok(None);
        }
        (root, profile, key, state.profile_owner())
    };
    if let Some(owner) = &owner {
        owner
            .verify_owned()
            .await
            .map_err(|_| "Document profile ownership was lost")?;
    }
    let source_root = root.clone();
    let source_path = path.to_string();
    let cancel = CancelSignal::new();
    let bytes = crate::attachments::documents::source_read::read_retained(
        move || workspace_snapshot(&source_root, &source_path),
        &cancel,
        tokio::time::Instant::now() + Duration::from_secs(10),
    )
    .await
    .map_err(|_| "Document download read is unavailable")??
    .ok_or("Document download is unavailable")?;
    if let Some(owner) = owner {
        owner
            .verify_owned()
            .await
            .map_err(|_| "Document profile ownership was lost")?;
    }
    let source_root = root.clone();
    let source_path = path.to_string();
    let current = crate::attachments::documents::source_read::read_retained(
        move || workspace_snapshot(&source_root, &source_path),
        &cancel,
        tokio::time::Instant::now() + Duration::from_secs(10),
    )
    .await
    .map_err(|_| "Document download read is unavailable")??
    .ok_or("Document download disappeared")?;
    if current != bytes {
        return Err("Published document changed during download".into());
    }
    let state = state.read().await;
    state
        .ensure_profile_owned()
        .map_err(|_| "Document profile ownership was lost")?;
    let current_root = &state
        .workspace
        .as_ref()
        .ok_or("Document workspace is unavailable")?
        .root_path;
    let current_workspace =
        WorkspaceBytes::open(current_root).map_err(|_| "Document workspace is unavailable")?;
    if current_root != &root
        || state
            .publication_store
            .as_ref()
            .map(PrivateDirectory::profile_key)
            .as_deref()
            != Some(profile.as_str())
        || crate::workspace_file_preview::workspace_key(&current_workspace.canonical_root)
            != workspace_key
    {
        return Err("Document download authority changed".into());
    }
    let Some(receipt) = state
        .published_files
        .publication(&profile, &workspace_key, path)
    else {
        return Ok(None);
    };
    if receipt.sha256 != digest(&bytes) {
        return Ok(None);
    }
    if receipt.size_bytes != bytes.len() as u64 {
        return Err("Published document changed".into());
    }
    Ok(Some(bytes))
}

#[cfg(test)]
pub(crate) fn archived_fixture() -> PublishedFiles {
    serde_json::from_value(serde_json::json!({
        "drafts": {"proposal": {
            "status": {"state": "prepared"},
            "draft": {"content_review": {"changes": [{
                "before": "Private fixture original paragraph",
                "after": "Private fixture revised paragraph"
            }]}}
        }},
        "publications": {},
        "reservations": {}
    }))
    .unwrap()
}

#[cfg(test)]
pub(crate) fn publication_fixture(profile: &str, workspace: &str) -> PublishedFiles {
    let path = "copy.docx";
    let key = publication_key(profile, workspace, path);
    let bytes = b"published bytes";
    serde_json::from_value(serde_json::json!({
        "drafts": {},
        "reservations": {},
        "publications": {(key): {
            "proposal_id": "proposal",
            "profile_key": profile,
            "workspace_key": workspace,
            "agent_id": "agent",
            "session_id": "session",
            "clear_generation": 0,
            "file_path": path,
            "sha256": digest(bytes),
            "size_bytes": bytes.len(),
            "format": "docx",
            "source": {"kind":"workspace","file_path":"source.docx","sha256":digest(b"source")},
            "expected_destination": {"state":"absent"},
            "review_sha256": digest(b"review"),
            "run_id": "run",
            "approval_id": "approval",
            "tool_call_id": "call",
            "checkpoint_id": null,
            "published_at_ms": 1
        }}
    }))
    .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stored_receipts_bind_the_original_path_and_profile() {
        let mut saved = publication_fixture("profile", "workspace");
        saved.validate().unwrap();
        saved.publications.values_mut().next().unwrap().file_path = "other.docx".into();
        assert!(saved.validate().is_err());
    }

    #[tokio::test]
    async fn downloads_require_original_workspace_and_unchanged_bytes() {
        let profile = crate::private_storage::test_support::private_directory();
        let store = PrivateDirectory::open_existing(profile.path()).unwrap();
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("copy.docx");
        std::fs::write(&file, b"published bytes").unwrap();
        let workspace = WorkspaceBytes::open(folder.path()).unwrap();
        let key = crate::workspace_file_preview::workspace_key(&workspace.canonical_root);
        let mut daemon = crate::state::DaemonState::new();
        daemon.workspace = Some(crate::control_plane_store::WorkspaceConfig {
            root_path: folder.path().to_path_buf(),
            ..Default::default()
        });
        daemon.published_files = publication_fixture(&store.profile_key(), &key);
        daemon.publication_store = Some(store);
        let state = std::sync::Arc::new(tokio::sync::RwLock::new(daemon));
        assert_eq!(
            download(&state, "copy.docx").await.unwrap(),
            Some(b"published bytes".to_vec())
        );
        assert!(download(&state, "unpublished.docx")
            .await
            .unwrap()
            .is_none());
        std::fs::write(&file, b"changed bytes").unwrap();
        assert!(download(&state, "copy.docx").await.unwrap().is_none());
        let other = tempfile::tempdir().unwrap();
        std::fs::write(other.path().join("copy.docx"), b"published bytes").unwrap();
        state.write().await.workspace.as_mut().unwrap().root_path = other.path().to_path_buf();
        assert!(download(&state, "copy.docx").await.unwrap().is_none());
    }
}
