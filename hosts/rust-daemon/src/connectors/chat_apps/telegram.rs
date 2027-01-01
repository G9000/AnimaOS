//! Telegram's whole Bot API for the connected bot.
use serde_json::json;

use super::multipart::Form;
use super::*;
use crate::connectors::telegram::TelegramTransportError;

/// Telegram ignores case in method names, so every check here does too.
/// These would cut the daemon's own connection or hand out a bot token.
const RESERVED: &[&str] = &[
    "getupdates",
    "setwebhook",
    "deletewebhook",
    "logout",
    "close",
    "getmanagedbottoken",
    "replacemanagedbottoken",
];

const HARD_TO_UNDO: &[&str] = &[
    "banchatmember",
    "banchatsenderchat",
    "deletemessages",
    "deleteforumtopic",
    "deletestickerset",
    "deletestory",
    "deletebusinessmessages",
    "leavechat",
    "sendgift",
    "giftpremiumsubscription",
    "transfergift",
    "upgradegift",
    "convertgifttostars",
    "transferbusinessaccountstars",
    "refundstarpayment",
    "edituserstarsubscription",
];

/// Local work with a file ID, not a Telegram method.
const SAVE_FILE: &str = "saveFile";

/// Text people read. It may start with anything, so it never names a file.
const TEXT_FIELDS: &[&str] = &[
    "text",
    "caption",
    "title",
    "description",
    "short_description",
    "question",
    "explanation",
    "name",
    "message",
    "quote",
    "payload",
    "callback_data",
];

pub(super) fn is_hard_to_undo(method: &str) -> bool {
    HARD_TO_UNDO.contains(&method.to_ascii_lowercase().as_str())
}

fn is_read(method: &str) -> bool {
    method.to_ascii_lowercase().starts_with("get")
}

pub(super) fn check_method(tool: &str, method: &str) -> Result<(), String> {
    if method.len() > 64 || !method.bytes().all(|byte| byte.is_ascii_alphanumeric()) {
        return Err("method must be a Telegram Bot API method name, such as sendPhoto".into());
    }
    if RESERVED.contains(&method.to_ascii_lowercase().as_str()) {
        return Err(format!("{method} is reserved: it would break this connection or reveal a bot token. New messages already arrive on their own."));
    }
    match (tool, is_read(method)) {
        (TELEGRAM_READ, false) => Err(format!(
            "{method} changes something. Use {TELEGRAM_CHANGE}."
        )),
        (TELEGRAM_CHANGE, true) => Err(format!("{method} only reads. Use {TELEGRAM_READ}.")),
        _ => Ok(()),
    }
}

/// Replaces each nested `workspace:` value with a reference to an upload part.
fn attach(
    value: &mut Value,
    field: &str,
    files: &mut Files,
    form: &mut Form,
    count: &mut usize,
) -> Result<(), String> {
    match value {
        Value::String(text) if !TEXT_FIELDS.contains(&field) => {
            if let Some(path) = text.strip_prefix(WORKSPACE_FILE) {
                let (name, bytes) = files.read(path)?;
                let part = format!("file{count}");
                *count += 1;
                *text = format!("attach://{part}");
                form.file(&part, name, bytes);
            }
        }
        Value::Array(values) => {
            for value in values {
                attach(value, field, files, form, count)?;
            }
        }
        Value::Object(fields) => {
            for (name, value) in fields.iter_mut() {
                attach(value, name, files, form, count)?;
            }
        }
        _ => {}
    }
    Ok(())
}

pub(super) fn prepare(
    mut params: Map<String, Value>,
    files: &mut Files,
) -> Result<ApiBody, String> {
    let mut form = Form::default();
    let mut count = 0;
    let mut direct = Vec::new();
    for (name, value) in params.iter_mut() {
        let path = value
            .as_str()
            .filter(|_| !TEXT_FIELDS.contains(&name.as_str()))
            .and_then(|text| text.strip_prefix(WORKSPACE_FILE));
        if let Some(path) = path {
            // Why: Telegram expects a whole-parameter file under that name.
            let (filename, bytes) = files.read(path)?;
            form.file(name, filename, bytes);
            direct.push(name.clone());
        } else {
            attach(value, name, files, &mut form, &mut count)?;
        }
    }
    if direct.is_empty() && count == 0 {
        return Ok(ApiBody::Json(Value::Object(params)));
    }
    for (name, value) in params {
        if !direct.contains(&name) {
            form.text(
                &name,
                match value {
                    Value::String(text) => text,
                    other => other.to_string(),
                },
            );
        }
    }
    Ok(ApiBody::Form(form))
}

fn is_chat(value: &Value, chat: &str) -> bool {
    match value {
        Value::String(id) => id == chat,
        Value::Number(id) => id.to_string() == chat,
        _ => false,
    }
}

fn names_other_chat(value: &Value, chat: &str) -> bool {
    match value {
        Value::Object(fields) => fields.iter().any(|(name, value)| {
            (matches!(name.as_str(), "chat_id" | "from_chat_id") && !is_chat(value, chat))
                || names_other_chat(value, chat)
        }),
        Value::Array(values) => values.iter().any(|value| names_other_chat(value, chat)),
        _ => false,
    }
}

/// Group members may use the bot in their group, not anywhere else it can go.
pub(super) fn check_reach(
    reach: &Reach,
    method: &str,
    params: &Map<String, Value>,
) -> Result<(), String> {
    let allowed = match reach {
        Reach::Everything => true,
        Reach::Nothing => false,
        Reach::Conversation(chat) => {
            let lower = method.to_ascii_lowercase();
            let everyday = is_read(method)
                || [
                    "sendmessage",
                    "sendphoto",
                    "sendaudio",
                    "senddocument",
                    "sendvideo",
                    "sendanimation",
                    "sendvoice",
                    "sendmediagroup",
                    "sendlocation",
                    "sendvenue",
                    "sendcontact",
                    "sendpoll",
                    "senddice",
                    "sendsticker",
                    "sendchataction",
                    "editmessage",
                    "setmessagereaction",
                    "forwardmessage",
                    "copymessage",
                    "stoppoll",
                ]
                .iter()
                .any(|prefix| lower.starts_with(prefix));
            everyday
                && params.contains_key("chat_id")
                && !names_other_chat(&Value::Object(params.clone()), chat)
        }
    };
    allowed.then_some(()).ok_or_else(|| NOT_ALLOWED.into())
}

fn explain(error: TelegramTransportError, changing: bool) -> String {
    match error {
        TelegramTransportError::Timeout
        | TelegramTransportError::Transport
        | TelegramTransportError::InvalidResponse
        | TelegramTransportError::ResponseTooLarge
            if changing =>
        {
            UNCONFIRMED.into()
        }
        other => other.to_string(),
    }
}

impl ChatApps {
    pub(crate) async fn telegram(
        &self,
        agent: &str,
        run: Option<&RunLink>,
        call: &ToolCall,
        root: Option<PathBuf>,
    ) -> Result<String, String> {
        let place = self.telegram_conversation(agent, run).await?;
        let method = text_arg(call, "method").ok_or("method is required")?;
        if call.name == TELEGRAM_READ && method == CONNECTION {
            return self.telegram_overview(&place).await;
        }
        let params = object_arg(call, "params")?.unwrap_or_default();
        let transport = self.telegram.telegram_native();
        let token = self
            .telegram_credentials
            .load(&place.connector.id)
            .await
            .ok()
            .flatten()
            .ok_or("The Telegram bot token is missing. Ask the owner to replace it in Connectors → Telegram.")?;
        if call.name == TELEGRAM_CHANGE && method.eq_ignore_ascii_case(SAVE_FILE) {
            if place.reach != Reach::Everything {
                return Err(NOT_ALLOWED.into());
            }
            let file = params
                .get("file_id")
                .and_then(Value::as_str)
                .ok_or("saveFile needs params.file_id")?;
            let (name, bytes) = transport
                .download(&token, file)
                .await
                .map_err(|error| explain(error, false))?;
            return save_download(root, name, bytes).await;
        }
        check_method(&call.name, method)?;
        check_reach(&place.reach, method, &params)?;
        let body = tokio::task::spawn_blocking(move || prepare(params, &mut Files::new(root)))
            .await
            .map_err(|_| "Could not prepare the request")??;
        let mut waits = 0;
        loop {
            let reply = transport
                .call(&token, method, &body)
                .await
                .map_err(|error| explain(error, call.name == TELEGRAM_CHANGE))?;
            // Why: a limited request was not carried out, so a short wait is safe.
            let wait = reply
                .data
                .pointer("/parameters/retry_after")
                .and_then(Value::as_u64)
                .filter(|seconds| reply.status == 429 && *seconds <= 5 && waits < 3);
            let Some(seconds) = wait else {
                return answer("Telegram", &reply);
            };
            waits += 1;
            tokio::time::sleep(std::time::Duration::from_secs(seconds)).await;
        }
    }

    async fn telegram_overview(
        &self,
        place: &Conversation<TelegramConnectorRecord>,
    ) -> Result<String, String> {
        if place.reach == Reach::Nothing {
            return Err(NOT_ALLOWED.into());
        }
        let connector = &place.connector;
        let state = self.state()?;
        let state = state.read().await;
        let mut recent: Vec<_> = state
            .inbound
            .values()
            .filter(|row| {
                row.connector_id == connector.id
                    && match &place.reach {
                        Reach::Conversation(chat) => &row.chat.id == chat,
                        _ => true,
                    }
            })
            .collect();
        recent.sort_by_key(|row| std::cmp::Reverse(row.update_id));
        let recent: Vec<_> = recent
            .iter()
            .take(RECENT_MESSAGES)
            .map(|row| {
                json!({
                    "message_id": row.message_id,
                    "chat_id": row.chat.id,
                    "from_id": row.sender.id,
                    "from": row.sender.display_name.as_ref().or(row.sender.username.as_ref()),
                    "text": row.normalized_text.chars().take(200).collect::<String>(),
                })
            })
            .collect();
        let data = json!({
            "bot": connector.bot,
            "chat": connector.approved_chat,
            "current_chat_id": place.current,
            "recent_messages": recent,
        });
        answer("Telegram", &ApiReply { status: 200, data })
    }
}
