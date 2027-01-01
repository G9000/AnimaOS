//! Safe local file projections for owner previews.

use std::path::Path;

use anima_document_content::{DocumentSpec, GeneratedFormat};
use cap_std::fs::Metadata;
use sha2::{Digest, Sha256};

use crate::tools::workspace_bytes::{InstructionReadError, WorkspaceBytes};

#[derive(Clone, Debug)]
pub(crate) struct SafeFilePreview {
    pub(crate) path: String,
    pub(crate) content: String,
    pub(crate) truncated: bool,
    pub(crate) capture_sha256: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PreviewError {
    Missing,
    Excluded,
    Oversized,
    Unsupported,
    Unsafe,
    Unavailable,
}

pub(crate) fn workspace_key(root: &Path) -> String {
    hex::encode(Sha256::digest(
        root.as_os_str().to_string_lossy().as_bytes(),
    ))
}

pub(crate) fn hidden(metadata: &Metadata) -> bool {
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

pub(crate) fn format_from_path(path: &str) -> Option<GeneratedFormat> {
    GeneratedFormat::from_extension(path.rsplit_once('.')?.1)
}

pub(crate) fn excluded_component(name: &str) -> bool {
    let name = name.to_lowercase();
    name.starts_with('.')
        || matches!(
            name.as_str(),
            "node_modules"
                | "target"
                | "dist"
                | "build"
                | "vendor"
                | "control-plane.json"
                | "id_rsa"
                | "id_ed25519"
        )
        || [
            "secret",
            "credential",
            "token",
            "api-key",
            "api_key",
            "private-key",
            "private_key",
        ]
        .iter()
        .any(|part| name.contains(part))
        || [".pem", ".key", ".p12", ".pfx", ".keystore"]
            .iter()
            .any(|extension| name.ends_with(extension))
}

pub(crate) fn credential_fields(text: &str) -> bool {
    let lower = text.to_lowercase();
    let compact: String = lower
        .chars()
        .filter(|character| !character.is_whitespace())
        .collect();
    [
        "private key-----",
        "api_key=",
        "api_key:",
        "\"api_key\":",
        "apikey=",
        "\"apikey\":",
        "access_token",
        "refresh_token",
        "client_secret",
        "bearer ",
        "sk-proj-",
        "github_pat_",
        "ghp_",
        "password=",
        "password:",
        "\"password\":",
        "token=",
        "\"token\":",
        "\"secret\":",
    ]
    .iter()
    .any(|marker| lower.contains(marker) || compact.contains(marker))
}

/// Inspect original logical text, before the renderer escapes Markdown punctuation.
pub(crate) fn source_has_credentials(spec: &DocumentSpec) -> bool {
    fn sensitive(value: &serde_json::Value) -> bool {
        match value {
            serde_json::Value::String(text) => {
                credential_fields(text) || crate::logs::redact::redact_secrets(text) != *text
            }
            serde_json::Value::Array(values) => values.iter().any(sensitive),
            serde_json::Value::Object(values) => values.values().any(sensitive),
            _ => false,
        }
    }
    serde_json::to_value(spec).map_or(true, |value| sensitive(&value))
}

fn valid_relative_path(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 1024
        && !value.contains(['\\', ':'])
        && !value.chars().any(char::is_control)
        && value.split('/').all(|part| {
            !part.is_empty() && !matches!(part, "." | "..") && !excluded_component(part)
        })
}

pub(crate) fn capture(
    root: &Path,
    relative: &str,
    max_text_bytes: usize,
) -> Result<SafeFilePreview, PreviewError> {
    if !valid_relative_path(relative) {
        return Err(PreviewError::Excluded);
    }
    let workspace = WorkspaceBytes::open(root).map_err(|_| PreviewError::Unavailable)?;
    let format = format_from_path(relative);
    let max = if format.is_some() {
        anima_document_content::MAX_GENERATED_DOCUMENT_BYTES
    } else {
        max_text_bytes
    };
    let bytes = workspace
        .read_file_snapshot_with_policy(relative, max, |name, metadata| {
            !excluded_component(name) && !hidden(metadata)
        })
        .map_err(|error| match error {
            InstructionReadError::Missing => PreviewError::Missing,
            InstructionReadError::Oversized => PreviewError::Oversized,
            InstructionReadError::Linked | InstructionReadError::NonRegular => {
                PreviewError::Excluded
            }
            _ => PreviewError::Unavailable,
        })?;
    let capture_sha256 = hex::encode(Sha256::digest(&bytes));
    let content = if let Some(format) = format {
        let document = anima_document_content::inspect_generated_document(format, &bytes)
            .map_err(|_| PreviewError::Unsupported)?;
        if source_has_credentials(&document) {
            return Err(PreviewError::Unsafe);
        }
        anima_document_content::render_document(&document)
            .map_err(|_| PreviewError::Unsupported)?
            .preview
    } else {
        let text = std::str::from_utf8(&bytes).map_err(|_| PreviewError::Unsupported)?;
        if text
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
        {
            return Err(PreviewError::Unsupported);
        }
        if credential_fields(text) {
            return Err(PreviewError::Unsafe);
        }
        text.to_owned()
    };
    Ok(SafeFilePreview {
        path: relative.into(),
        content,
        truncated: false,
        capture_sha256,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capture_uses_exact_regular_workspace_bytes_and_refuses_secrets_or_escape() {
        let temp = tempfile::tempdir().unwrap();
        std::fs::write(temp.path().join("notes.md"), "selected evidence").unwrap();
        let preview = capture(temp.path(), "notes.md", 64 * 1024).unwrap();
        assert_eq!(preview.content, "selected evidence");
        assert_eq!(
            preview.capture_sha256,
            hex::encode(Sha256::digest(b"selected evidence"))
        );
        assert_eq!(
            capture(temp.path(), "../notes.md", 64 * 1024).unwrap_err(),
            PreviewError::Excluded
        );
        std::fs::write(temp.path().join("report.txt"), "api_key=do-not-share").unwrap();
        assert_eq!(
            capture(temp.path(), "report.txt", 64 * 1024).unwrap_err(),
            PreviewError::Unsafe
        );
        std::fs::write(temp.path().join("secret.txt"), "ordinary text").unwrap();
        assert_eq!(
            capture(temp.path(), "secret.txt", 64 * 1024).unwrap_err(),
            PreviewError::Excluded
        );
        assert_eq!(
            capture(temp.path(), "notes.md", 4).unwrap_err(),
            PreviewError::Oversized
        );
    }
}
