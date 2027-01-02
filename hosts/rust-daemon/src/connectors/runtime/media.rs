//! Saves photos and documents from the approved Telegram chat before their
//! message is accepted, using the same verified records as web uploads.
use sha2::{Digest, Sha256};

use super::*;
use crate::attachments::{
    files::save_upload,
    validation::{sanitize_upload_name, validate_upload},
    AttachmentKind, AttachmentRecord,
};
use crate::connectors::telegram::{
    save_hint, TelegramFile, TelegramTextUpdate, MAX_DOWNLOAD_BYTES,
};
use crate::history::HistoryStore;

struct Destination {
    connector_id: String,
    agent_id: String,
    chat_id: String,
    room_id: String,
    root: Option<std::path::PathBuf>,
    store: Arc<dyn HistoryStore>,
}

impl ConnectorManager {
    /// Never fails: a file that cannot be saved becomes a note in the message,
    /// so one bad download can not stop later messages.
    pub(super) async fn prepare_updates(
        &self,
        connector_id: &str,
        token: &TelegramBotToken,
        updates: &mut [TelegramTextUpdate],
    ) {
        let place = {
            let state = self.state.read().await;
            let Some(connector) = state.connectors.get(connector_id) else {
                return;
            };
            let Some(chat) = &connector.approved_chat else {
                return;
            };
            // Why: a redelivered message keeps what was already accepted.
            for update in updates.iter_mut() {
                if let Some(accepted) = state
                    .inbound
                    .get(&(connector_id.to_owned(), update.update_id))
                {
                    update.text = accepted.normalized_text.clone();
                    update.details.files.clear();
                    update.details.attachment_ids = accepted.attachment_ids.clone();
                }
            }
            Destination {
                connector_id: connector_id.to_owned(),
                agent_id: connector.agent_id.clone(),
                chat_id: chat.id.clone(),
                room_id: super::inbound::update_room(&state, connector),
                root: state
                    .workspace
                    .as_ref()
                    .map(|workspace| workspace.root_path.clone()),
                store: state.history.store(),
            }
        };
        for update in updates
            .iter_mut()
            .filter(|update| update.chat.id == place.chat_id)
        {
            if let Some(callback) = &update.details.callback_id {
                // Why: without this the button keeps spinning on the person's phone.
                let body = ApiBody::Json(serde_json::json!({"callback_query_id": callback}));
                let _ = self
                    .registry
                    .telegram_native()
                    .call(token, "answerCallbackQuery", &body)
                    .await;
            }
            for file in std::mem::take(&mut update.details.files) {
                match self
                    .save_file(token, &place, update.update_id, &file, &mut update.text)
                    .await
                {
                    Ok(id) => update.details.attachment_ids.push(id),
                    Err(problem) => update.text.push_str(&format!(
                        "\n[Telegram file {} was not read: {problem}. {}]",
                        serde_json::Value::from(file.name.as_str()),
                        save_hint(&file.id)
                    )),
                }
            }
            if !update.details.attachment_ids.is_empty() {
                update.details.room_id = Some(place.room_id.clone());
                if update.text.trim().is_empty() {
                    update.text = "[Sent a file without a message]".into();
                }
            }
        }
    }

    async fn save_file(
        &self,
        token: &TelegramBotToken,
        place: &Destination,
        update_id: i64,
        file: &TelegramFile,
        text: &mut String,
    ) -> Result<String, &'static str> {
        let root = place.root.clone().ok_or("no workspace is configured")?;
        if file
            .size
            .is_some_and(|size| size > MAX_DOWNLOAD_BYTES as u64)
        {
            return Err("it is over Telegram's 20 MB limit for bots");
        }
        let session_id = crate::sessions::session_id_for_room(&place.room_id);
        let key = format!(
            "{}\0{session_id}\0{update_id}\0{}",
            place.connector_id, file.id
        );
        let digest = hex::encode(Sha256::digest(key.as_bytes()));
        let id = format!("att-telegram-{digest}");
        // Why: saved before an interrupted acceptance: use it instead of a new copy.
        let saved = place.store.get_attachment(&place.agent_id, &id).await;
        if saved.is_ok_and(|saved| saved.is_some()) {
            return Ok(id);
        }
        let (_, bytes) = self
            .registry
            .telegram_native()
            .download(token, &file.id)
            .await
            .map_err(|_| "the download failed")?;
        let upload = validate_upload(&file.name, &bytes)
            .ok()
            .filter(|upload| upload.kind != AttachmentKind::Audio)
            .ok_or("this file type can not be read directly")?;
        let extension = upload.name.rsplit_once('.').map_or("bin", |(_, end)| end);
        // Why: the source keeps common names apart without hiding the original one.
        let unique = sanitize_upload_name(&format!("{}-{}", &digest[..12], upload.name), extension);
        let date = chrono::Utc::now().format("%Y-%m-%d").to_string();
        let size = bytes.len() as u64;
        let (bytes, saved) = tokio::task::spawn_blocking(move || {
            let saved = save_upload(&root, &date, &unique, &bytes);
            (bytes, saved)
        })
        .await
        .map_err(|_| "it could not be saved")?;
        let saved = saved.map_err(|_| "it could not be saved")?;
        let record = AttachmentRecord {
            id: id.clone(),
            agent_id: place.agent_id.clone(),
            session_id,
            name: upload.name,
            mime: upload.mime,
            size,
            kind: upload.kind,
            path: saved.path,
            created_at_ms: now_ms(),
            workspace_root: saved.workspace_root,
            sha256: saved.sha256,
        };
        crate::connectors::chat_apps::quote_text_file("Telegram", text, &record, &bytes);
        place
            .store
            .upsert_attachments(&[record])
            .await
            .map_err(|_| "it could not be saved")?;
        Ok(id)
    }
}
