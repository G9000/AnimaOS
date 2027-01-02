//! Discord's whole REST API for the connected bot, inside the owner's limits.
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::Method;
use serde_json::json;

use super::multipart::Form;
use super::*;
use crate::connectors::discord::client::{invite_url, DiscordTransport, DiscordTransportError};
use crate::connectors::discord::credentials::DiscordBotToken;

/// Written in place of a webhook's secret; the daemon fills it in.
const WEBHOOK_TOKEN: &str = "{token}";
/// Fields Discord expects as inline image or sound data.
const INLINE_MEDIA: &[&str] = &[
    "image",
    "avatar",
    "banner",
    "icon",
    "splash",
    "discovery_splash",
    "cover_image",
    "sound",
];
const MAX_FILES: usize = 10;
const OTHER_SERVER: &str =
    "The owner limited this Discord connection to one server, and this is outside it.";

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Request {
    method: Method,
    segments: Vec<String>,
    query: Vec<(String, String)>,
    body: Option<Value>,
    files: Vec<String>,
    reason: Option<String>,
}

/// One prepared HTTP call; nothing in it names a host or a credential.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct ApiRequest {
    pub(crate) method: Method,
    pub(crate) segments: Vec<String>,
    pub(crate) query: Vec<(String, String)>,
    pub(crate) body: ApiBody,
    pub(crate) reason: Option<String>,
}

/// What a request touches, for the owner's one-server limit.
#[derive(Debug, PartialEq, Eq)]
enum Target<'a> {
    Server(&'a str),
    Channel(&'a str),
    Webhook(&'a str),
    Invite(&'a str),
    /// Reads that belong to no server.
    Public,
    /// The bot itself, private messages or every server at once.
    Account,
}

fn percent_decode(text: &str) -> Result<String, String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        let byte = (bytes[index] == b'%')
            .then(|| text.get(index + 1..index + 3))
            .flatten()
            .and_then(|pair| u8::from_str_radix(pair, 16).ok());
        out.push(byte.unwrap_or(bytes[index]));
        index += if byte.is_some() { 3 } else { 1 };
    }
    String::from_utf8(out).map_err(|_| "path is not valid text".to_owned())
}

fn path_segment(part: &str) -> Result<String, String> {
    let part = percent_decode(part)?;
    if part.is_empty()
        || part == "."
        || part == ".."
        || part.len() > 256
        || part.contains(['/', '\\', '?', '#'])
        || part.chars().any(char::is_control)
    {
        return Err("path contains an invalid part".into());
    }
    Ok(part)
}

fn is_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 20 && value.bytes().all(|byte| byte.is_ascii_digit())
}

fn scalar(value: &Value) -> Option<String> {
    match value {
        Value::String(value) => Some(value.clone()),
        Value::Bool(_) | Value::Number(_) => Some(value.to_string()),
        _ => None,
    }
}

/// Saving an attachment is local work, not a Discord endpoint.
pub(super) fn is_save(call: &ToolCall) -> bool {
    text_arg(call, "method").is_some_and(|method| method.eq_ignore_ascii_case("SAVE"))
}

fn method_of(call: &ToolCall) -> Result<Method, String> {
    if call.name == DISCORD_READ {
        return Ok(Method::GET);
    }
    match text_arg(call, "method")
        .unwrap_or_default()
        .to_ascii_uppercase()
        .as_str()
    {
        "POST" => Ok(Method::POST),
        "PUT" => Ok(Method::PUT),
        "PATCH" => Ok(Method::PATCH),
        "DELETE" => Ok(Method::DELETE),
        _ => Err("method must be POST, PUT, PATCH, DELETE or SAVE".into()),
    }
}

fn query_of(call: &ToolCall, inline: &str) -> Result<Vec<(String, String)>, String> {
    let mut query = Vec::new();
    for pair in inline.split('&').filter(|pair| !pair.is_empty()) {
        let (name, value) = pair.split_once('=').unwrap_or((pair, ""));
        query.push((
            percent_decode(name)?,
            percent_decode(&value.replace('+', " "))?,
        ));
    }
    for (name, value) in object_arg(call, "query")?.unwrap_or_default() {
        let values = match value {
            Value::Array(values) => values,
            one => vec![one],
        };
        for value in values {
            let value = scalar(&value).ok_or("query values must be text, numbers or true/false")?;
            query.push((name.clone(), value));
        }
    }
    Ok(query)
}

fn files_of(call: &ToolCall) -> Result<Vec<String>, String> {
    match call.args.get("files") {
        None | Some(DataValue::Null) => Ok(vec![]),
        Some(DataValue::Array(values)) if values.len() <= MAX_FILES => values
            .iter()
            .map(|value| match value {
                DataValue::String(path) if !path.trim().is_empty() => {
                    Ok(path.strip_prefix(WORKSPACE_FILE).unwrap_or(path).to_owned())
                }
                _ => Err("files must be workspace paths".to_owned()),
            })
            .collect(),
        Some(_) => Err(format!("files takes up to {MAX_FILES} workspace paths")),
    }
}

impl Request {
    pub(super) fn from_call(call: &ToolCall) -> Result<Self, String> {
        let raw = text_arg(call, "path").ok_or("path must be a Discord API path")?;
        if raw.contains("://") || raw.contains(['\\', '#']) {
            return Err("path must be relative, such as channels/{channel_id}/messages".into());
        }
        let (path, inline_query) = raw.split_once('?').unwrap_or((raw, ""));
        let path = path.trim_matches('/');
        let path = path
            .strip_prefix("api/v10/")
            .or_else(|| path.strip_prefix("v10/"))
            .unwrap_or(path);
        let segments = path
            .split('/')
            .map(path_segment)
            .collect::<Result<Vec<_>, _>>()?;
        if matches!(segments[0].as_str(), "oauth2" | "auth") {
            return Err("Sign-in endpoints are not available. Read the connection overview for the bot's identity and permission link.".into());
        }
        let body = match call.args.get("body") {
            None | Some(DataValue::Null) => None,
            // Why: a few endpoints take a bare list, which a tool body cannot be.
            Some(DataValue::Object(fields)) if fields.len() == 1 && fields.contains_key("list") => {
                Some(json_of(&fields["list"]))
            }
            Some(value @ (DataValue::Object(_) | DataValue::Array(_))) => Some(json_of(value)),
            Some(_) => return Err("body must be an object".into()),
        };
        Ok(Self {
            method: method_of(call)?,
            query: query_of(call, inline_query)?,
            files: files_of(call)?,
            reason: text_arg(call, "reason").map(|reason| reason.chars().take(200).collect()),
            segments,
            body,
        })
    }

    fn parts(&self) -> Vec<&str> {
        self.segments.iter().map(String::as_str).collect()
    }

    /// The endpoint without specific IDs, e.g. `POST channels/:id/messages`.
    pub(super) fn action(&self) -> String {
        let mut previous = "";
        let mut route = Vec::new();
        for part in &self.segments {
            let fixed = part.len() <= 40
                && !matches!(previous, "reactions" | "invites" | "templates")
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || matches!(byte, b'@' | b'-' | b'_'));
            route.push(if fixed { part.as_str() } else { ":id" });
            previous = part;
        }
        format!("{} {}", self.method, route.join("/"))
    }

    pub(super) fn is_hard_to_undo(&self) -> bool {
        let parts = self.parts();
        if self.method == Method::DELETE {
            // Why: small actions that are easy to repeat are not a loss.
            return !matches!(
                parts.as_slice(),
                ["channels", _, "messages", _]
                    | ["channels", _, "messages", _, "reactions", ..]
                    | ["channels", _, "messages", "pins", _]
                    | ["channels", _, "pins", _]
                    | ["channels", _, "thread-members", _]
                    | ["webhooks", _, _, "messages", _]
                    | ["guilds", _, "members", _, "roles", _]
                    | ["guilds", _, "bans", _]
            );
        }
        matches!(
            parts.as_slice(),
            ["guilds", _, "bans", _]
                | ["guilds", _, "bulk-ban"]
                | ["guilds", _, "prune"]
                | ["channels", _, "messages", "bulk-delete"]
        ) || (matches!(parts.as_slice(), ["guilds", _])
            && self
                .body
                .as_ref()
                .is_some_and(|body| body.get("owner_id").is_some()))
    }

    fn target(&self) -> Target<'_> {
        match self.parts().as_slice() {
            ["guilds", id, ..]
            | ["applications", _, "guilds", id, ..]
            | ["users", "@me", "guilds", id, ..]
                if is_id(id) =>
            {
                Target::Server(id)
            }
            ["channels" | "stage-instances", id, ..] if is_id(id) => Target::Channel(id),
            ["webhooks", id, ..] if is_id(id) => Target::Webhook(id),
            ["invites", code, ..] => Target::Invite(code),
            ["stage-instances"] => self
                .body
                .as_ref()
                .and_then(|body| body.get("channel_id")?.as_str())
                .map_or(Target::Account, Target::Channel),
            _ if self.method == Method::GET => Target::Public,
            _ => Target::Account,
        }
    }

    /// Replies and forwards can quote another channel's message.
    fn quoted_channels(&self) -> Vec<&str> {
        let body = self.body.as_ref();
        [body, body.and_then(|body| body.get("message"))]
            .into_iter()
            .flatten()
            .filter_map(|body| body.pointer("/message_reference/channel_id")?.as_str())
            .collect()
    }

    /// A guest may not borrow the bot's right to notify everyone or a role.
    pub(super) fn drop_mention_choice(&mut self) {
        if let Some(Value::Object(body)) = &mut self.body {
            body.remove("allowed_mentions");
        }
    }

    /// Named people are notified; everyone and roles only when asked for.
    fn default_mentions(&mut self) {
        if !matches!(self.method, Method::POST | Method::PATCH) {
            return;
        }
        let forum_post = match self.parts().as_slice() {
            ["channels", _, "messages"]
            | ["channels", _, "messages", _]
            | ["webhooks", _, _]
            | ["webhooks", _, _, "messages", _] => false,
            ["channels", _, "threads"] => true,
            _ => return,
        };
        let message = match (&mut self.body, forum_post) {
            (Some(body), true) => body.get_mut("message"),
            (body, false) => body.as_mut(),
            _ => None,
        };
        if let Some(Value::Object(message)) = message {
            message
                .entry("allowed_mentions")
                .or_insert_with(|| json!({"parse": ["users"], "replied_user": true}));
        }
    }

    /// Reads any workspace files and builds the exact call to send.
    pub(super) fn prepare(mut self, files: &mut Files) -> Result<ApiRequest, String> {
        if !self.files.is_empty() && self.body.is_none() {
            self.body = Some(json!({}));
        }
        self.default_mentions();
        if let Some(body) = &mut self.body {
            inline_media(body, files)?;
        }
        let sticker = matches!(self.parts().as_slice(), ["guilds", _, "stickers"]);
        let body = match self.body {
            None => ApiBody::Empty,
            Some(body) if self.files.is_empty() => ApiBody::Json(body),
            Some(body) => {
                let mut form = Form::default();
                match (&body, sticker) {
                    (Value::Object(fields), true) => {
                        for (name, value) in fields {
                            form.text(name, scalar(value).unwrap_or_else(|| value.to_string()));
                        }
                    }
                    _ => form.text("payload_json", body.to_string()),
                }
                for (index, path) in self.files.iter().enumerate() {
                    let (name, bytes) = files.read(path)?;
                    let field = if sticker {
                        "file".to_owned()
                    } else {
                        format!("files[{index}]")
                    };
                    form.file(&field, name, bytes);
                }
                ApiBody::Form(form)
            }
        };
        Ok(ApiRequest {
            method: self.method,
            segments: self.segments,
            query: self.query,
            body,
            reason: self.reason,
        })
    }
}

fn inline_media(value: &mut Value, files: &mut Files) -> Result<(), String> {
    let Value::Object(fields) = value else {
        return Ok(());
    };
    for (name, value) in fields.iter_mut() {
        let path = value
            .as_str()
            .filter(|_| INLINE_MEDIA.contains(&name.as_str()))
            .and_then(|text| text.strip_prefix(WORKSPACE_FILE))
            .map(str::to_owned);
        if let Some(path) = path {
            let (filename, bytes) = files.read(&path)?;
            let data = STANDARD.encode(bytes);
            *value = format!("data:{};base64,{data}", mime_of(&filename)).into();
        } else {
            inline_media(value, files)?;
        }
    }
    Ok(())
}

fn hide_in_links(text: &str) -> String {
    const MARK: &str = "/webhooks/";
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find(MARK) {
        let (before, link) = rest.split_at(at + MARK.len());
        out.push_str(before);
        rest = link;
        let Some((id, after)) = link.split_once('/').filter(|(id, _)| is_id(id)) else {
            continue;
        };
        let end = after
            .find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '-' | '_')))
            .unwrap_or(after.len());
        if end > 0 {
            out.push_str(&format!("{id}/{WEBHOOK_TOKEN}"));
            rest = &after[end..];
        }
    }
    out.push_str(rest);
    out
}

/// A webhook's token lets anyone post as it, so the model never sees one.
pub(super) fn hide_webhook_tokens(value: &mut Value) {
    match value {
        Value::Object(fields) => {
            for (name, value) in fields.iter_mut() {
                if name == "token" && value.is_string() {
                    *value = WEBHOOK_TOKEN.into();
                } else {
                    hide_webhook_tokens(value);
                }
            }
        }
        Value::Array(values) => values.iter_mut().for_each(hide_webhook_tokens),
        Value::String(text) => *text = hide_in_links(text),
        _ => {}
    }
}

fn explain(error: DiscordTransportError) -> String {
    match error {
        DiscordTransportError::RateLimited { retry_after_ms, .. } => format!(
            "Discord asks to wait {} seconds before trying again. This request was not carried out.",
            retry_after_ms.div_ceil(1000)
        ),
        DiscordTransportError::Uncertain => UNCONFIRMED.into(),
        DiscordTransportError::Transport => "The daemon could not reach Discord".into(),
        DiscordTransportError::ResponseTooLarge => {
            "Discord's answer was too large. Ask for less with a limit or a narrower path.".into()
        }
        DiscordTransportError::Configuration => "Discord is not available on this daemon".into(),
        other => format!("Discord could not complete this: {}", other.category()),
    }
}

/// Short platform waits are the daemon's job, not the model's. A limited
/// request was not carried out, so sending it again is safe.
async fn send(
    transport: &dyn DiscordTransport,
    token: &DiscordBotToken,
    request: &ApiRequest,
) -> Result<ApiReply, String> {
    let mut waits = 0;
    loop {
        match transport.api(token, request).await {
            Err(DiscordTransportError::RateLimited { retry_after_ms, .. })
                if waits < 3 && retry_after_ms <= 5_000 =>
            {
                waits += 1;
                tokio::time::sleep(std::time::Duration::from_millis(retry_after_ms + 50)).await;
            }
            other => return other.map_err(explain),
        }
    }
}

async fn lookup(
    transport: &dyn DiscordTransport,
    token: &DiscordBotToken,
    kind: &str,
    id: &str,
) -> Result<Value, String> {
    let request = ApiRequest {
        method: Method::GET,
        segments: vec![kind.into(), id.into()],
        query: vec![],
        body: ApiBody::Empty,
        reason: None,
    };
    let reply = send(transport, token, &request).await?;
    answer("Discord", &reply)?;
    Ok(reply.data)
}

async fn check_server(
    transport: &dyn DiscordTransport,
    token: &DiscordBotToken,
    server: &str,
    request: &Request,
) -> Result<(), String> {
    let in_server = |value: &Value| value.get("guild_id").and_then(Value::as_str) == Some(server);
    let allowed = match request.target() {
        Target::Server(id) => id == server,
        Target::Channel(id) => in_server(&lookup(transport, token, "channels", id).await?),
        Target::Webhook(id) => in_server(&lookup(transport, token, "webhooks", id).await?),
        Target::Invite(code) => {
            let invite = lookup(transport, token, "invites", code).await?;
            invite.pointer("/guild/id").and_then(Value::as_str) == Some(server)
        }
        Target::Public => true,
        Target::Account => false,
    };
    if !allowed {
        return Err(OTHER_SERVER.into());
    }
    for channel in request.quoted_channels() {
        if !is_id(channel) || !in_server(&lookup(transport, token, "channels", channel).await?) {
            return Err(OTHER_SERVER.into());
        }
    }
    Ok(())
}

pub(super) fn check_reach(reach: &Reach, request: &Request) -> Result<(), String> {
    let allowed = match reach {
        Reach::Everything => true,
        Reach::Nothing => false,
        // Why: channel settings, invites and webhooks stay with the owner, and
        // so does moderation: other people's messages, reactions and pins.
        Reach::Conversation(channel) => {
            let parts = request.parts();
            let own_reaction = matches!(
                parts.as_slice(),
                [_, _, "messages", _, "reactions", _, "@me"]
            );
            let moderates = !own_reaction && matches!(request.method, Method::PUT | Method::DELETE);
            matches!(
                parts.as_slice(),
                ["channels", id, "messages" | "pins" | "typing" | "polls", ..] if id == channel
            ) && !moderates
                && !request.is_hard_to_undo()
                && request.quoted_channels().iter().all(|id| id == channel)
        }
    };
    allowed.then_some(()).ok_or_else(|| NOT_ALLOWED.into())
}

impl ChatApps {
    pub(crate) async fn discord(
        &self,
        agent: &str,
        run: Option<&RunLink>,
        call: &ToolCall,
        root: Option<PathBuf>,
    ) -> Result<String, String> {
        let place = self
            .discord_conversation(agent, run, text_arg(call, "connection_id"))
            .await?;
        if call.name == DISCORD_READ && text_arg(call, "path") == Some(CONNECTION) {
            return self.discord_overview(&place).await;
        }
        let transport = self
            .discord
            .discord_native()
            .ok_or("Discord is not available on this daemon")?;
        if call.name == DISCORD_CHANGE && is_save(call) {
            if place.reach != Reach::Everything {
                return Err(NOT_ALLOWED.into());
            }
            let url = text_arg(call, "path").ok_or("path must be the attachment's url")?;
            let (name, bytes) = transport.fetch_media(url).await.map_err(explain)?;
            return save_download(root, name, bytes).await;
        }
        let mut request = Request::from_call(call)?;
        check_reach(&place.reach, &request)?;
        if place.reach != Reach::Everything {
            request.drop_mention_choice();
        }
        let connector = &place.connector;
        let token = self
            .discord_credentials
            .load(
                &connector.id,
                connector.credential_generation,
                &connector.bot.id,
            )
            .await
            .ok()
            .flatten()
            .ok_or("The Discord bot token is missing. Ask the owner to replace it in Connectors → Discord.")?;
        if let Some(server) = &connector.guild_scope {
            check_server(transport, &token, server, &request).await?;
        }
        if let ["webhooks", id, WEBHOOK_TOKEN, ..] = request.parts().as_slice() {
            let webhook = lookup(transport, &token, "webhooks", id).await?;
            request.segments[2] = webhook
                .get("token")
                .and_then(Value::as_str)
                .ok_or("Discord does not share a token for this webhook")?
                .to_owned();
        }
        let request = tokio::task::spawn_blocking(move || request.prepare(&mut Files::new(root)))
            .await
            .map_err(|_| "Could not prepare the request")??;
        let mut reply = send(transport, &token, &request).await?;
        hide_webhook_tokens(&mut reply.data);
        answer("Discord", &reply)
    }

    async fn discord_overview(
        &self,
        place: &Conversation<DiscordConnectorRecord>,
    ) -> Result<String, String> {
        let only = match &place.reach {
            Reach::Nothing => return Err(NOT_ALLOWED.into()),
            Reach::Conversation(channel) => Some(channel),
            Reach::Everything => None,
        };
        let connector = &place.connector;
        let visible = |channel: &String| only.is_none_or(|only| only == channel);
        let state = self.state()?;
        let state = state.read().await;
        let mut recent: Vec<_> = state
            .discord_inbound
            .values()
            .filter(|row| row.connector_id == connector.id && visible(&row.channel_id))
            .collect();
        recent.sort_by_key(|row| std::cmp::Reverse(row.received_at_ms));
        let recent: Vec<_> = recent
            .iter()
            .take(RECENT_MESSAGES)
            .map(|row| {
                json!({
                    "message_id": row.message_id,
                    "channel_id": row.channel_id,
                    "author_id": row.sender.id,
                    "author": row.sender.display_name.as_ref().or(row.sender.username.as_ref()),
                    "text": row.text.chars().take(200).collect::<String>(),
                })
            })
            .collect();
        let conversations: Vec<_> = connector
            .conversations
            .iter()
            .rev()
            .filter(|row| visible(&row.channel.id))
            .take(MAX_LISTED_CONVERSATIONS)
            .map(|row| {
                json!({
                    "channel_id": row.channel.id,
                    "guild_id": row.channel.guild_id,
                    "name": row.channel.name,
                    "parent_channel_id": row.channel.parent_channel_id,
                })
            })
            .collect();
        let current_guild = place
            .current
            .as_deref()
            .and_then(|id| connector.destination_for_channel(id))
            .map(|row| row.channel.guild_id);
        let application = connector
            .application_id
            .as_deref()
            .unwrap_or(&connector.bot.id);
        let home = connector
            .settings
            .as_ref()
            .and_then(|settings| settings.home_channel_id.as_ref());
        let data = json!({
            "connection_id": connector.id,
            "bot": connector.bot,
            "application_id": application,
            "current_channel_id": place.current,
            "current_guild_id": current_guild,
            "limited_to_guild_id": connector.guild_scope,
            "home_channel_id": home,
            "conversations": conversations,
            "recent_messages": recent,
            "add_permissions_url": invite_url(application),
        });
        answer("Discord", &ApiReply { status: 200, data })
    }
}
