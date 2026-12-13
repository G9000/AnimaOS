//! Run-local link between files shown to the model and subsequent read_file calls.
//! Keep references across tool rounds and steering, never the file bytes.
use super::AttachmentModelAdapter;
use crate::agent_runs::attachments::ATTACHMENT_INPUT_UNAVAILABLE;
use crate::attachments::{files::read_attachment_bytes, AttachmentKind, AttachmentMetadata};
use crate::history::HistoryStore;
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};

#[derive(Default)]
pub(super) struct TextSelection(Mutex<HashMap<String, AttachmentMetadata>>);

fn key(path: &Path) -> String {
    let path = path.components().collect::<std::path::PathBuf>();
    let path = path.to_string_lossy();
    if cfg!(windows) {
        path.to_lowercase()
    } else {
        path.into_owned()
    }
}

impl TextSelection {
    pub(super) fn remember(&self, rows: Vec<AttachmentMetadata>) {
        let mut files = self.0.lock().unwrap_or_else(|e| e.into_inner());
        for row in rows
            .into_iter()
            .filter(|row| row.kind == AttachmentKind::Text)
        {
            files.entry(key(Path::new(&row.path))).or_insert(row);
        }
    }
}

pub(crate) struct TextAttachmentReads {
    selection: Arc<TextSelection>,
    store: Arc<dyn HistoryStore>,
    agent_id: String,
    session_id: String,
    lease: anima_core::CancelSignal,
}

impl AttachmentModelAdapter {
    pub(crate) fn text_reads(&self) -> Arc<TextAttachmentReads> {
        Arc::new(TextAttachmentReads {
            selection: self.text_selection.clone(),
            store: self.store.clone(),
            agent_id: self.agent_id.clone(),
            session_id: self.session_id.clone(),
            lease: self.workspace_scope_lease.clone(),
        })
    }
}

impl TextAttachmentReads {
    /// Only an unrelated workspace file may use the ordinary filesystem reader.
    /// Once selected, a missing record or a changed file must fail closed.
    pub(crate) async fn read(
        &self,
        root: &Path,
        requested: &Path,
        resolved: &Path,
    ) -> Result<Option<Vec<u8>>, String> {
        let selected = {
            let files = self.selection.0.lock().unwrap_or_else(|e| e.into_inner());
            if files.is_empty() {
                return Ok(None);
            }
            let relative = requested.strip_prefix(root).unwrap_or(requested);
            files
                .get(&key(relative))
                .or_else(|| {
                    resolved
                        .strip_prefix(root)
                        .ok()
                        .and_then(|path| files.get(&key(path)))
                })
                .cloned()
        };
        let Some(selected) = selected else {
            return Ok(None);
        };
        if self.lease.is_cancelled() {
            return Err(ATTACHMENT_INPUT_UNAVAILABLE.into());
        }
        let record = self
            .store
            .get_attachment(&self.agent_id, &selected.id)
            .await
            .ok()
            .flatten()
            .filter(|record| {
                record.agent_id == self.agent_id
                    && record.session_id == self.session_id
                    && record.metadata() == selected
            })
            .ok_or(ATTACHMENT_INPUT_UNAVAILABLE)?;
        let root = root.to_owned();
        let bytes = tokio::task::spawn_blocking(move || read_attachment_bytes(&root, &record))
            .await
            .map_err(|_| ATTACHMENT_INPUT_UNAVAILABLE)?
            .map_err(|_| ATTACHMENT_INPUT_UNAVAILABLE)?;
        if self.lease.is_cancelled() {
            return Err(ATTACHMENT_INPUT_UNAVAILABLE.into());
        }
        Ok(Some(bytes))
    }
}
