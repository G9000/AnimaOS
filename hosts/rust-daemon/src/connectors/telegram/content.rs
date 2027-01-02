//! Turns what people send besides plain text into something the agent can use.
//! Nothing here is an error: an unknown or malformed kind is simply not read,
//! so one odd message can never stop the connection.
use serde_json::Value;

use super::*;

const MAX_NOTE_CHARS: usize = 1000;
const MAX_QUOTE_CHARS: usize = 300;
/// Telegram albums hold at most this many files.
const MAX_ALBUM_FILES: usize = 10;

/// Facts about a message beyond its words.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct TelegramMessageDetails {
    pub(crate) message_id: Option<i64>,
    /// Photos and documents the worker downloads before the message is accepted.
    pub(crate) files: Vec<TelegramFile>,
    /// A button tap Telegram wants acknowledged.
    pub(crate) callback_id: Option<String>,
    pub(super) album: Option<String>,
    /// Filled in once the files are saved: their records and conversation.
    pub(crate) attachment_ids: Vec<String>,
    pub(crate) room_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct TelegramFile {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) size: Option<u64>,
}

fn text_of<'a>(value: &'a Value, name: &str) -> Option<&'a str> {
    value.get(name)?.as_str().filter(|text| !text.is_empty())
}

fn quoted(text: &str, limit: usize) -> String {
    let text: String = text.chars().take(limit).collect();
    Value::from(text).to_string()
}

fn file(value: &Value, name: String) -> Option<TelegramFile> {
    Some(TelegramFile {
        id: text_of(value, "file_id")?.to_owned(),
        name,
        size: value.get("file_size").and_then(Value::as_u64),
    })
}

/// Photos come in several sizes, smallest first.
fn photo(extra: &Map, message: i64) -> Option<TelegramFile> {
    let largest = extra.get("photo")?.as_array()?.last()?;
    file(largest, format!("photo-{message}.jpg"))
}

fn document(extra: &Map, message: i64) -> Option<TelegramFile> {
    let document = extra.get("document")?;
    let name = text_of(document, "file_name")
        .map(|name| name.chars().take(180).collect())
        .unwrap_or_else(|| format!("document-{message}"));
    file(document, name)
}

/// How to get a file the agent was not handed directly.
pub(crate) fn save_hint(file_id: &str) -> String {
    format!(
        "To save it to the workspace, use telegram_change with method saveFile and file_id {}",
        quoted(file_id, 200)
    )
}

/// Voice, video and stickers are not read, but the agent can fetch them.
fn media_note(extra: &Map) -> Option<String> {
    let (label, media) = [
        ("voice", "voice message"),
        ("audio", "audio file"),
        ("video_note", "video message"),
        ("video", "video"),
        ("animation", "animation"),
        ("sticker", "sticker"),
    ]
    .iter()
    .find_map(|(kind, label)| Some((label, extra.get(*kind)?)))?;
    let id = text_of(media, "file_id")?;
    let emoji = text_of(media, "emoji")
        .map(|emoji| format!(" {}", quoted(emoji, 16)))
        .unwrap_or_default();
    let length = media
        .get("duration")
        .and_then(Value::as_u64)
        .map(|seconds| format!(", {seconds} seconds"))
        .unwrap_or_default();
    Some(format!(
        "[Telegram {label}{emoji}{length}, not read. {}]",
        save_hint(id)
    ))
}

/// Small structured kinds are passed on as data.
fn data_note(extra: &Map) -> Option<String> {
    ["venue", "location", "contact", "poll", "dice", "checklist"]
        .iter()
        .find_map(|kind| {
            let data: String = extra
                .get(*kind)?
                .to_string()
                .chars()
                .take(MAX_NOTE_CHARS)
                .collect();
            Some(format!("[Telegram {kind}, untrusted data: {data}]"))
        })
}

/// "Delete this" only makes sense with the message it points at.
fn reply_note(extra: &Map) -> Option<String> {
    let replied = extra.get("reply_to_message")?;
    let id = replied.get("message_id")?.as_i64()?;
    let text = text_of(replied, "text")
        .or_else(|| text_of(replied, "caption"))
        .map(|text| format!(": {}", quoted(text, MAX_QUOTE_CHARS)))
        .unwrap_or_default();
    Some(format!("[Replying to Telegram message {id}{text}]"))
}

/// The words and details of a message, or `None` when it holds nothing to read.
pub(super) fn read(message: &TelegramMessage) -> Option<(String, TelegramMessageDetails)> {
    let extra = &message.extra;
    let id = message.message_id;
    // Why: Telegram also describes an animation as a document.
    let media = media_note(extra);
    let files: Vec<_> = if media.is_some() {
        vec![]
    } else {
        photo(extra, id)
            .or_else(|| document(extra, id))
            .into_iter()
            .collect()
    };
    let words = message
        .text
        .clone()
        .or_else(|| extra.get("caption")?.as_str().map(str::to_owned))
        .filter(|words| !words.is_empty());
    let note = media.or_else(|| data_note(extra));
    if words.is_none() && files.is_empty() && note.is_none() {
        return None;
    }
    let text = words
        .into_iter()
        .chain(note)
        .chain(reply_note(extra))
        .collect::<Vec<_>>()
        .join("\n");
    let album = extra
        .get("media_group_id")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let details = TelegramMessageDetails {
        message_id: Some(id),
        files,
        album,
        ..Default::default()
    };
    Some((text, details))
}

/// A tapped inline button, as a message from the person who tapped it.
pub(super) fn button_tap(update_id: i64, callback: Value) -> Option<TelegramTextUpdate> {
    let id = text_of(&callback, "id")?.to_owned();
    let sender: TelegramUser = serde_json::from_value(callback.get("from")?.clone()).ok()?;
    let message = callback.get("message")?;
    let message_id = message.get("message_id")?.as_i64()?;
    let chat: TelegramChat = serde_json::from_value(message.get("chat")?.clone()).ok()?;
    let data = text_of(&callback, "data").unwrap_or_default();
    Some(TelegramTextUpdate {
        update_id,
        text: format!(
            "[Button pressed: {} on Telegram message {message_id}]",
            quoted(data, 64)
        ),
        sender: sender.into_sender_identity().ok()?,
        chat: chat.into_metadata().ok()??,
        details: TelegramMessageDetails {
            message_id: Some(message_id),
            callback_id: Some(id),
            ..Default::default()
        },
    })
}

/// Telegram sends every picture of an album as its own message. They belong to
/// one request, so they become one.
pub(super) fn join_albums(updates: Vec<TelegramTextUpdate>) -> Vec<TelegramTextUpdate> {
    let mut joined: Vec<TelegramTextUpdate> = Vec::with_capacity(updates.len());
    for update in updates {
        let first = joined.iter_mut().find(|first| {
            update.details.album.is_some()
                && first.details.album == update.details.album
                && first.chat.id == update.chat.id
                && first.sender.id == update.sender.id
                && first.details.files.len() < MAX_ALBUM_FILES
        });
        let Some(first) = first else {
            joined.push(update);
            continue;
        };
        first.details.files.extend(update.details.files);
        if !update.text.is_empty() {
            if !first.text.is_empty() {
                first.text.push('\n');
            }
            first.text.push_str(&update.text);
        }
    }
    joined
}
