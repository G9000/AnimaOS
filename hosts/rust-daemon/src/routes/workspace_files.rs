use std::collections::VecDeque;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

use cap_fs_ext::DirExt;
use cap_std::fs::{Dir, Metadata};
use serde::Serialize;
use utoipa::ToSchema;

use super::ApiError;
use crate::app::SharedDaemonState;

const MAX_FILES: usize = 200;
const MAX_ENTRIES: usize = 2_000;
const MAX_DEPTH: usize = 8;
const MAX_PREVIEW_BYTES: usize = 128 * 1024;

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct WorkspaceFileEntry {
    path: String,
    name: String,
    size_bytes: u64,
    modified_at_ms: Option<u64>,
}

#[derive(Serialize, ToSchema)]
pub(super) struct WorkspaceFilesResponse {
    files: Vec<WorkspaceFileEntry>,
    truncated: bool,
}

#[derive(Serialize, ToSchema)]
pub(super) struct WorkspaceFileResponse {
    path: String,
    content: String,
    truncated: bool,
    #[serde(rename = "previewKind", skip_serializing_if = "Option::is_none")]
    preview_kind: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sha256: Option<String>,
    #[serde(rename = "officeContent", skip_serializing_if = "Option::is_none")]
    #[schema(value_type = Object)]
    office_content: Option<crate::document_edits::projection::OfficeInventoryPage>,
}

async fn configured_root(state: &SharedDaemonState) -> Result<PathBuf, ApiError> {
    state
        .read()
        .await
        .workspace
        .as_ref()
        .map(|workspace| workspace.root_path.clone())
        .ok_or_else(|| ApiError::conflict("Configure a workspace before browsing files"))
}

pub(super) async fn list(state: &SharedDaemonState) -> Result<WorkspaceFilesResponse, ApiError> {
    let root = configured_root(state).await?;
    tokio::task::spawn_blocking(move || list_files(&root))
        .await
        .map_err(|_| ApiError::service_unavailable("Workspace file listing failed"))?
}

pub(super) async fn preview(
    state: &SharedDaemonState,
    path: String,
) -> Result<WorkspaceFileResponse, ApiError> {
    preview_with_cursor(state, path, None).await
}

pub(super) async fn preview_with_cursor(
    state: &SharedDaemonState,
    path: String,
    cursor: Option<String>,
) -> Result<WorkspaceFileResponse, ApiError> {
    let root = configured_root(state).await?;
    let preview_root = root.clone();
    let preview_path = path.clone();
    let generated_or_text =
        tokio::task::spawn_blocking(move || preview_file(&preview_root, &preview_path))
            .await
            .map_err(|_| ApiError::service_unavailable("Workspace file preview failed"))?;
    if generated_or_text.is_ok() && cursor.is_none() {
        return generated_or_text;
    }
    let service = state
        .read()
        .await
        .document_edit_service
        .as_ref()
        .and_then(|service| service.upgrade());
    if let Some(service) = service {
        if matches!(
            path.rsplit_once('.')
                .map(|(_, extension)| extension.to_ascii_lowercase())
                .as_deref(),
            Some("docx" | "xlsx" | "pptx")
        ) {
            if let Some(page) = service
                .published_preview(&path, cursor.as_deref())
                .await
                .map_err(|_| {
                    ApiError::bad_request_static(
                        "Published document preview is unavailable or changed",
                    )
                })?
            {
                return Ok(WorkspaceFileResponse {
                    path, content: "Structural content preview. Open the downloaded document to review its layout.".into(),
                    truncated: !page.coverage.complete, preview_kind: Some("office_content"),
                    sha256: Some(page.source_sha256.clone()), office_content: Some(page),
                });
            }
        }
    }
    if cursor.is_some() {
        return Err(ApiError::bad_request_static(
            "This preview has no additional content page",
        ));
    }
    generated_or_text
}

pub(super) async fn download(
    state: &SharedDaemonState,
    path: String,
) -> Result<axum::response::Response, ApiError> {
    download_snapshot(state, path, None).await
}

pub(super) async fn download_job_artifact(
    state: &SharedDaemonState,
    artifact: crate::jobs::JobArtifactFile,
) -> Result<axum::response::Response, ApiError> {
    download_snapshot(state, artifact.path.clone(), Some(artifact)).await
}

async fn download_snapshot(
    state: &SharedDaemonState,
    path: String,
    artifact: Option<crate::jobs::JobArtifactFile>,
) -> Result<axum::response::Response, ApiError> {
    use crate::attachments::documents::source_read::{read_retained_with_slots, shared_read_slots};
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(10);
    validate_download_path(&path)?;
    let (root, slots) = tokio::time::timeout_at(deadline, async {
        let state = state.read().await;
        let root = state
            .workspace
            .as_ref()
            .map(|workspace| workspace.root_path.clone())
            .ok_or_else(|| ApiError::conflict("Configure a workspace before browsing files"))?;
        #[cfg(test)]
        let slots = state
            .workspace_download_read_slots
            .clone()
            .unwrap_or_else(shared_read_slots);
        #[cfg(not(test))]
        let slots = shared_read_slots();
        Ok::<_, ApiError>((root, slots))
    })
    .await
    .map_err(|_| ApiError::service_unavailable("Workspace download timed out"))??;
    let disposition = download_disposition(&path);
    let cancel = anima_core::CancelSignal::new();
    let capture_root = root.clone();
    let capture_path = path.clone();
    let expected_workspace = artifact.as_ref().map(|file| file.workspace_key.clone());
    let captured = read_retained_with_slots(
        move || capture_download(&capture_root, &capture_path, expected_workspace.as_deref()),
        &cancel,
        deadline,
        slots,
    )
    .await
    .map_err(|_| ApiError::service_unavailable("Workspace download is unavailable"))?;
    let bytes = match captured {
        Ok(bytes) => bytes,
        Err(original) if artifact.is_some() => {
            return Err(if original.status == axum::http::StatusCode::NOT_FOUND {
                ApiError::conflict("The file saved by this attempt is missing from the workspace")
            } else {
                original
            });
        }
        Err(original) => {
            let service = state
                .read()
                .await
                .document_edit_service
                .as_ref()
                .and_then(|service| service.upgrade());
            let Some(service) = service else {
                return Err(original);
            };
            tokio::time::timeout_at(deadline, service.published_download(&path))
                .await
                .map_err(|_| ApiError::service_unavailable("Workspace download timed out"))?
                .map_err(|_| {
                    ApiError::bad_request_static("Published document is unavailable or changed")
                })?
                .ok_or(original)?
        }
    };
    if let Some(artifact) = artifact {
        use sha2::{Digest, Sha256};
        if hex::encode(Sha256::digest(&bytes)) != artifact.sha256 {
            return Err(ApiError::conflict(
                "The file has changed since this attempt saved it",
            ));
        }
    }
    if tokio::time::Instant::now() >= deadline {
        return Err(ApiError::service_unavailable(
            "Workspace download timed out",
        ));
    }
    axum::response::Response::builder()
        .header("content-type", "application/octet-stream")
        .header("content-disposition", disposition)
        .header("x-content-type-options", "nosniff")
        .header("cache-control", "no-store")
        .header("content-length", bytes.len().to_string())
        .body(axum::body::Body::from(bytes))
        .map_err(|_| ApiError::service_unavailable("Workspace download is unavailable"))
}

pub(super) fn validate_download_path(path: &str) -> Result<(), ApiError> {
    if path.is_empty()
        || path.len() > 1024
        || path.contains(['\\', ':'])
        || path.chars().any(char::is_control)
        || path
            .split('/')
            .any(|part| matches!(part, "" | "." | "..") || excluded(part))
    {
        return Err(ApiError::bad_request_static(
            "This workspace path cannot be downloaded",
        ));
    }
    if !path.rsplit_once('.').is_some_and(|(_, extension)| {
        matches!(
            extension.to_ascii_lowercase().as_str(),
            "txt" | "md" | "csv" | "html" | "htm" | "docx" | "xlsx" | "pptx" | "pdf"
        )
    }) {
        return Err(ApiError::bad_request_static(
            "Only TXT, Markdown, CSV, HTML and verified Anima-generated DOCX, XLSX, PPTX or PDF files can be downloaded",
        ));
    }
    Ok(())
}

fn capture_download(
    root: &Path,
    relative: &str,
    expected_workspace: Option<&str>,
) -> Result<Vec<u8>, ApiError> {
    use crate::tools::workspace_bytes::{InstructionReadError, WorkspaceBytes};
    let workspace = WorkspaceBytes::open(root).map_err(io_error)?;
    if expected_workspace.is_some_and(|expected| {
        crate::tool_results::canonical_workspace_key(&workspace.canonical_root) != expected
    }) {
        return Err(ApiError::conflict(
            "This output belongs to another workspace",
        ));
    }
    if crate::tools::generated_documents::format_from_path(relative).is_some() {
        return capture_generated(&workspace, relative).map(|(bytes, _)| bytes);
    }
    let bytes = workspace
        .read_file_snapshot_with_policy(
            relative,
            crate::attachments::MAX_TEXT_BYTES,
            |name, metadata| !excluded(name) && !hidden(metadata),
        )
        .map_err(|error| match error {
            InstructionReadError::Missing => ApiError::not_found(),
            InstructionReadError::Oversized => {
                ApiError::bad_request_static("Workspace report exceeds the 1 MiB download limit")
            }
            _ => ApiError::bad_request_static("Workspace report is unavailable or excluded"),
        })?;
    let text = std::str::from_utf8(&bytes)
        .map_err(|_| ApiError::bad_request_static("Only UTF-8 reports can be downloaded"))?;
    validate_report_text(text)?;
    Ok(bytes)
}

pub(super) fn validate_report_text(text: &str) -> Result<(), ApiError> {
    if text
        .chars()
        .any(|character| character.is_control() && !matches!(character, '\n' | '\r' | '\t'))
    {
        return Err(ApiError::bad_request_static(
            "Binary files cannot be downloaded",
        ));
    }
    if credential_fields(text) {
        return Err(ApiError::bad_request_static(
            "Files containing credential fields cannot be downloaded",
        ));
    }
    Ok(())
}

fn capture_generated(
    workspace: &crate::tools::workspace_bytes::WorkspaceBytes,
    relative: &str,
) -> Result<(Vec<u8>, anima_document_content::DocumentSpec), ApiError> {
    use crate::tools::{generated_documents, workspace_bytes::InstructionReadError};
    use anima_document_content::{inspect_generated_document, MAX_GENERATED_DOCUMENT_BYTES};
    validate_download_path(relative)?;
    let format = generated_documents::format_from_path(relative)
        .ok_or_else(|| ApiError::bad_request_static("Unsupported generated document format"))?;
    let bytes = workspace
        .read_file_snapshot_with_policy(relative, MAX_GENERATED_DOCUMENT_BYTES, |name, metadata| {
            !excluded(name) && !hidden(metadata)
        })
        .map_err(|error| match error {
            InstructionReadError::Missing => ApiError::not_found(),
            InstructionReadError::Oversized => {
                ApiError::bad_request_static("Generated document exceeds the 4 MiB limit")
            }
            _ => ApiError::bad_request_static("Generated document is unavailable or excluded"),
        })?;
    let document = inspect_generated_document(format, &bytes).map_err(|_| {
        ApiError::bad_request_static(
            "Only verified Anima-generated documents can be previewed or downloaded",
        )
    })?;
    if generated_documents::source_has_credentials(&document) {
        return Err(ApiError::bad_request_static(
            "Documents containing credential fields cannot be previewed or downloaded",
        ));
    }
    Ok((bytes, document))
}

fn download_disposition(path: &str) -> String {
    use std::fmt::Write;
    let basename = path.rsplit('/').next().expect("validated nonempty path");
    let fallback: String = basename
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '.' | '-' | '_' | ' ') {
                character
            } else {
                '_'
            }
        })
        .collect();
    let mut encoded = String::new();
    for byte in basename.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_') {
            encoded.push(char::from(byte));
        } else {
            write!(&mut encoded, "%{byte:02X}").expect("write to string");
        }
    }
    format!("attachment; filename=\"{fallback}\"; filename*=UTF-8''{encoded}")
}

fn linked(metadata: &Metadata) -> bool {
    crate::tools::workspace_bytes::linked(metadata)
}

fn excluded(name: &str) -> bool {
    crate::tools::generated_documents::excluded_component(name)
}

fn hidden(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use cap_std::fs::MetadataExt;
        metadata.file_attributes() & 0x2 != 0
    }
    #[cfg(not(windows))]
    {
        let _ = metadata;
        false
    }
}

fn io_error(error: std::io::Error) -> ApiError {
    if error.kind() == std::io::ErrorKind::NotFound {
        ApiError::not_found()
    } else {
        ApiError::bad_request_static("Workspace file is unavailable or unreadable")
    }
}

fn open_root(root: &Path) -> Result<Dir, ApiError> {
    let directory = if let (Some(parent), Some(name)) = (root.parent(), root.file_name()) {
        Dir::open_ambient_dir(parent, cap_std::ambient_authority())
            .map_err(io_error)?
            .open_dir_nofollow(name)
            .map_err(io_error)?
    } else {
        Dir::open_ambient_dir(root, cap_std::ambient_authority()).map_err(io_error)?
    };
    let metadata = directory.dir_metadata().map_err(io_error)?;
    if linked(&metadata) || !metadata.is_dir() {
        return Err(ApiError::bad_request_static(
            "Workspace root must be a regular directory",
        ));
    }
    Ok(directory)
}

fn list_files(root: &Path) -> Result<WorkspaceFilesResponse, ApiError> {
    let root = open_root(root)?;
    let mut queue = VecDeque::from([(root, PathBuf::new(), 0)]);
    let mut files = Vec::new();
    let mut visited = 0;
    let mut truncated = false;
    'walk: while let Some((directory, relative_directory, depth)) = queue.pop_front() {
        let entries = match directory.entries() {
            Ok(entries) => entries,
            Err(_) => {
                truncated = true;
                continue;
            }
        };
        let mut bounded = Vec::new();
        for entry in entries {
            if visited == MAX_ENTRIES {
                truncated = true;
                break;
            }
            visited += 1;
            match entry {
                Ok(entry) => bounded.push(entry),
                Err(_) => truncated = true,
            }
        }
        bounded.sort_by_key(|entry| entry.file_name());
        for entry in bounded {
            let name = entry.file_name();
            let Some(name) = name.to_str() else {
                continue;
            };
            if excluded(name) {
                continue;
            }
            let path = relative_directory.join(name);
            let Ok(metadata) = directory.symlink_metadata(name) else {
                truncated = true;
                continue;
            };
            if linked(&metadata) || hidden(&metadata) {
                continue;
            }
            if metadata.is_dir() {
                if depth < MAX_DEPTH {
                    match directory.open_dir_nofollow(name) {
                        Ok(child) => queue.push_back((child, path, depth + 1)),
                        Err(_) => truncated = true,
                    }
                } else {
                    truncated = true;
                }
            } else if metadata.is_file() {
                if files.len() == MAX_FILES {
                    truncated = true;
                    break 'walk;
                }
                files.push(WorkspaceFileEntry {
                    path: path.to_string_lossy().replace('\\', "/"),
                    name: name.to_string(),
                    size_bytes: metadata.len(),
                    modified_at_ms: metadata
                        .modified()
                        .ok()
                        .and_then(|time| time.into_std().duration_since(UNIX_EPOCH).ok())
                        .and_then(|duration| u64::try_from(duration.as_millis()).ok()),
                });
            }
        }
        if visited == MAX_ENTRIES {
            truncated |= !queue.is_empty();
            break;
        }
    }
    files.sort_by(|left, right| left.path.cmp(&right.path));
    Ok(WorkspaceFilesResponse { files, truncated })
}

fn preview_file(root: &Path, relative: &str) -> Result<WorkspaceFileResponse, ApiError> {
    if crate::tools::generated_documents::format_from_path(relative).is_some() {
        let preview = crate::workspace_file_preview::capture(root, relative, MAX_PREVIEW_BYTES)
            .map_err(|error| match error {
                crate::workspace_file_preview::PreviewError::Missing => ApiError::not_found(),
                crate::workspace_file_preview::PreviewError::Unsafe => {
                    ApiError::bad_request_static(
                        "Documents containing credential fields cannot be previewed or downloaded",
                    )
                }
                crate::workspace_file_preview::PreviewError::Oversized => {
                    ApiError::bad_request_static("Generated document exceeds the 4 MiB limit")
                }
                _ => ApiError::bad_request_static(
                    "Only verified Anima-generated documents can be previewed or downloaded",
                ),
            })?;
        return Ok(WorkspaceFileResponse {
            path: preview.path,
            content: preview.content,
            truncated: preview.truncated,
            preview_kind: Some("document"),
            sha256: Some(preview.capture_sha256),
            office_content: None,
        });
    }
    if relative.is_empty()
        || relative.contains(['\\', ':'])
        || Path::new(relative)
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err(ApiError::bad_request_static(
            "File path must be a relative workspace path without traversal",
        ));
    }
    let mut directory = open_root(root)?;
    let mut components = relative.split('/').peekable();
    let file = loop {
        let component = components.next().expect("nonempty validated path");
        if component.is_empty() || excluded(component) {
            return Err(ApiError::bad_request_static(
                "This file is excluded from workspace browsing",
            ));
        }
        let metadata = directory.symlink_metadata(component).map_err(io_error)?;
        if linked(&metadata) || hidden(&metadata) {
            return Err(ApiError::bad_request_static(
                "Linked files are excluded from workspace browsing",
            ));
        }
        if components.peek().is_some() {
            directory = directory.open_dir_nofollow(component).map_err(io_error)?;
            continue;
        }
        if !metadata.is_file() {
            return Err(ApiError::bad_request_static(
                "Only regular text files can be previewed",
            ));
        }
        break open_regular_file(&directory, component)?;
    };
    let metadata = file.metadata().map_err(io_error)?;
    if !metadata.is_file() || linked(&metadata) {
        return Err(ApiError::bad_request_static(
            "Only regular text files can be previewed",
        ));
    }
    let mut bytes = Vec::new();
    file.take((MAX_PREVIEW_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(io_error)?;
    let truncated = bytes.len() > MAX_PREVIEW_BYTES;
    bytes.truncate(MAX_PREVIEW_BYTES);
    let text = match std::str::from_utf8(&bytes) {
        Ok(text) => text,
        Err(error) if truncated && error.error_len().is_none() => {
            std::str::from_utf8(&bytes[..error.valid_up_to()]).expect("valid prefix")
        }
        Err(_) => {
            return Err(ApiError::bad_request_static(
                "Only UTF-8 text files can be previewed",
            ));
        }
    };
    if text
        .chars()
        .any(|character| character.is_control() && !matches!(character, '\n' | '\r' | '\t'))
    {
        return Err(ApiError::bad_request_static(
            "Binary files cannot be previewed",
        ));
    }
    if credential_fields(text) {
        return Err(ApiError::bad_request_static(
            "Files containing credential fields cannot be previewed",
        ));
    }
    Ok(WorkspaceFileResponse {
        path: relative.to_string(),
        content: text.to_string(),
        truncated,
        preview_kind: None,
        sha256: None,
        office_content: None,
    })
}

fn credential_fields(text: &str) -> bool {
    crate::tools::generated_documents::credential_fields(text)
}

fn open_regular_file(directory: &Dir, name: &str) -> Result<cap_std::fs::File, ApiError> {
    let file =
        crate::tools::workspace_bytes::open_regular_file(directory, name).map_err(io_error)?;
    if hidden(&file.metadata().map_err(io_error)?) {
        return Err(ApiError::bad_request_static(
            "Only regular text files can be previewed",
        ));
    }
    Ok(file)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn final_open_rejects_symlink_and_fifo_replacements() {
        let root =
            std::env::temp_dir().join(format!("workspace-safe-open-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("ordinary.txt"), "safe").unwrap();
        let directory = open_root(&root).unwrap();
        assert!(directory
            .symlink_metadata("ordinary.txt")
            .unwrap()
            .is_file());
        std::fs::remove_file(root.join("ordinary.txt")).unwrap();
        std::os::unix::fs::symlink("/etc/passwd", root.join("ordinary.txt")).unwrap();
        assert!(open_regular_file(&directory, "ordinary.txt").is_err());
        std::fs::remove_file(root.join("ordinary.txt")).unwrap();
        assert!(std::process::Command::new("mkfifo")
            .arg(root.join("ordinary.txt"))
            .status()
            .unwrap()
            .success());
        let start = std::time::Instant::now();
        assert!(open_regular_file(&directory, "ordinary.txt").is_err());
        assert!(start.elapsed() < std::time::Duration::from_secs(1));
        drop(directory);
        std::fs::remove_dir_all(root).unwrap();
    }
}
