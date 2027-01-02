use std::collections::VecDeque;
use std::sync::Mutex as StdMutex;

use reqwest::Method;
use serde_json::json;

use super::discord::{ApiRequest, Request};
use super::*;
use crate::app::SharedDaemonState;
use crate::connectors::credentials::{InMemoryCredentialStore, TelegramBotToken};
use crate::connectors::discord::client::{DiscordTransport, DiscordTransportError};
use crate::connectors::discord::credentials::{DiscordBotToken, InMemoryDiscordCredentialStore};
use crate::connectors::runtime::TelegramTransport;
use crate::connectors::telegram::{
    TelegramSentMessage, TelegramTransportError, TelegramUpdateBatch,
};
use crate::connectors::TelegramBotIdentity;
use crate::runs::{RunRecord, RunStart};

const SECRET: &str = "bot-secret-sentinel";

fn call(name: &str, args: Value) -> ToolCall {
    fn data(value: Value) -> DataValue {
        match value {
            Value::Null => DataValue::Null,
            Value::Bool(value) => DataValue::Bool(value),
            Value::Number(value) => DataValue::Number(value.as_f64().unwrap()),
            Value::String(value) => DataValue::String(value),
            Value::Array(values) => DataValue::Array(values.into_iter().map(data).collect()),
            Value::Object(fields) => {
                DataValue::Object(fields.into_iter().map(|(k, v)| (k, data(v))).collect())
            }
        }
    }
    let DataValue::Object(args) = data(args) else {
        panic!("arguments are an object");
    };
    ToolCall {
        id: "call".into(),
        name: name.into(),
        args,
    }
}

fn change(method: &str, path: &str, body: Value) -> ToolCall {
    call(
        DISCORD_CHANGE,
        json!({"method": method, "path": path, "body": body}),
    )
}

fn workspace() -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    std::fs::write(root.path().join("plan.txt"), "the plan").unwrap();
    std::fs::write(root.path().join("icon.png"), [1u8, 2, 3]).unwrap();
    std::fs::write(root.path().join(".env"), "KEY=secret").unwrap();
    root
}

fn files(root: &tempfile::TempDir) -> Files {
    Files::new(Some(root.path().to_owned()))
}

fn sent(body: &ApiBody) -> String {
    let ApiBody::Form(form) = body else {
        panic!("expected a form, got {body:?}");
    };
    String::from_utf8_lossy(&form.encode().1).into_owned()
}

#[test]
fn a_discord_path_becomes_plain_segments_and_never_leaves_the_api() {
    let request = Request::from_call(&call(
        DISCORD_READ,
        json!({"path": "/api/v10/channels/42/messages?limit=5&after=1", "query": {"around": "9"}}),
    ))
    .unwrap()
    .prepare(&mut Files::new(None))
    .unwrap();
    assert_eq!(request.method, Method::GET);
    assert_eq!(request.segments, ["channels", "42", "messages"]);
    assert_eq!(
        request.query,
        [("limit", "5"), ("after", "1"), ("around", "9")]
            .map(|(name, value)| (name.to_owned(), value.to_owned()))
    );
    for path in [
        "https://evil.example/x",
        "channels/../users/@me",
        "channels/%2e%2e/users",
        "channels/1%2F2",
        "channels//messages",
        "channels/42#x",
        "oauth2/token",
        "auth/login",
    ] {
        assert!(
            Request::from_call(&call(DISCORD_READ, json!({ "path": path }))).is_err(),
            "{path}"
        );
    }
}

#[test]
fn emoji_reach_discord_in_either_spelling() {
    for path in [
        "channels/1/messages/2/reactions/👍/@me",
        "channels/1/messages/2/reactions/%F0%9F%91%8D/@me",
    ] {
        let request = Request::from_call(&change("PUT", path, Value::Null)).unwrap();
        let request = request.prepare(&mut Files::new(None)).unwrap();
        assert_eq!(request.segments[5], "👍");
    }
}

#[test]
fn whole_numbers_stay_whole_and_a_bare_list_can_be_sent() {
    let body = |body| {
        let request = Request::from_call(&change("PATCH", "guilds/3/channels", body)).unwrap();
        request.prepare(&mut Files::new(None)).unwrap().body
    };
    let ApiBody::Json(sent) = body(json!({"list": [{"id": "1", "position": 5}]})) else {
        panic!("expected JSON");
    };
    assert_eq!(sent.to_string(), r#"[{"id":"1","position":5}]"#);
    let ApiBody::Json(sent) = body(json!({"volume": 0.5})) else {
        panic!("expected JSON");
    };
    assert_eq!(sent.to_string(), r#"{"volume":0.5}"#);
}

#[test]
fn everyone_is_only_notified_when_asked_for() {
    let body = |path: &str, body: Value| {
        let request = Request::from_call(&change("POST", path, body)).unwrap();
        match request.prepare(&mut Files::new(None)).unwrap().body {
            ApiBody::Json(body) => body,
            other => panic!("expected JSON, got {other:?}"),
        }
    };
    let quiet = json!({"parse": ["users"], "replied_user": true});
    let sent = body("channels/1/messages", json!({"content": "@everyone"}));
    assert_eq!(sent["allowed_mentions"], quiet);
    let sent = body("channels/1/threads", json!({"message": {"content": "hi"}}));
    assert_eq!(sent["message"]["allowed_mentions"], quiet);
    let loud = json!({"parse": ["everyone"]});
    let sent = body(
        "channels/1/messages",
        json!({"content": "@everyone", "allowed_mentions": loud}),
    );
    assert_eq!(sent["allowed_mentions"], loud);
    let sent = body("guilds/1/channels", json!({"name": "plans"}));
    assert_eq!(sent, json!({"name": "plans"}));
}

#[test]
fn discord_uploads_come_from_the_workspace_and_never_from_credentials() {
    let root = workspace();
    let upload = |args: Value| {
        let request = Request::from_call(&call(DISCORD_CHANGE, args)).unwrap();
        request.prepare(&mut files(&root))
    };
    let message = json!({"method": "POST", "path": "channels/1/messages",
        "body": {"content": "here"}, "files": ["plan.txt"]});
    let text = sent(&upload(message).unwrap().body);
    assert!(text.contains(r#"name="payload_json""#));
    assert!(text.contains(r#"name="files[0]"; filename="plan.txt""#));
    assert!(text.contains("the plan"));

    let icon =
        json!({"method": "PATCH", "path": "guilds/1", "body": {"icon": "workspace:icon.png"}});
    let ApiBody::Json(body) = upload(icon).unwrap().body else {
        panic!("expected JSON");
    };
    assert_eq!(body["icon"], "data:image/png;base64,AQID");

    let sticker = json!({"method": "POST", "path": "guilds/1/stickers",
        "body": {"name": "wave", "tags": "wave"}, "files": ["icon.png"]});
    let text = sent(&upload(sticker).unwrap().body);
    assert!(text.contains(r#"name="tags""#) && text.contains(r#"name="file"; filename"#));

    for path in [".env", "../outside.txt", "missing.txt"] {
        let args = json!({"method": "POST", "path": "channels/1/messages", "files": [path]});
        assert!(upload(args).is_err(), "{path}");
    }
    let mut small = files(&root);
    small.left = 3;
    assert!(small.read("plan.txt").unwrap_err().contains("50 MB"));
}

#[test]
fn a_file_name_can_not_end_its_header() {
    let mut form = multipart::Form::default();
    form.file("files[0]", "a\"\r\nX: y.txt".into(), b"x".to_vec());
    let (_, bytes) = form.encode();
    let text = String::from_utf8(bytes).unwrap();
    assert!(text.contains("filename=\"a_X: y.txt\""), "{text}");
}

#[test]
fn telegram_uploads_whole_parameters_and_album_items() {
    let root = workspace();
    let prepare = |params: Value| {
        let Value::Object(params) = params else {
            panic!("an object");
        };
        telegram::prepare(params, &mut files(&root))
    };
    let photo = json!({"chat_id": 7, "photo": "workspace:icon.png", "caption": "workspace:kept"});
    let text = sent(&prepare(photo).unwrap());
    assert!(text.contains(r#"name="photo"; filename="icon.png""#));
    assert!(text.contains("workspace:kept"));

    let album =
        json!({"chat_id": 7, "media": [{"type": "document", "media": "workspace:plan.txt"}]});
    let text = sent(&prepare(album).unwrap());
    assert!(text.contains(r#"[{"media":"attach://file0","type":"document"}]"#));
    assert!(text.contains(r#"name="file0"; filename="plan.txt""#));

    let plain = json!({"chat_id": 7, "text": "workspace:.env"});
    assert_eq!(
        prepare(plain.clone()).unwrap(),
        ApiBody::Json(plain),
        "words are never read as a file"
    );
    assert!(prepare(json!({"document": "workspace:.env"})).is_err());
}

#[test]
fn always_allow_covers_one_kind_of_action() {
    let action = |method: &str, path: &str| {
        approval_action(&change(method, path, Value::Null)).unwrap_or_default()
    };
    assert_eq!(
        action("post", "channels/42/messages"),
        "POST channels/:id/messages"
    );
    assert_eq!(
        action("PUT", "channels/1/messages/2/reactions/wave/@me"),
        "PUT channels/:id/messages/:id/reactions/:id/@me"
    );
    assert_eq!(
        action("SAVE", "https://cdn.discordapp.com/attachments/1/2/a.png"),
        "SAVE"
    );
    assert_eq!(action("PURGE", "channels/42"), "");
    let telegram = call(TELEGRAM_CHANGE, json!({"method": "sendPhoto"}));
    assert_eq!(approval_action(&telegram).as_deref(), Some("sendPhoto"));
}

#[test]
fn hard_to_undo_actions_are_known() {
    for (method, path, hard) in [
        ("DELETE", "channels/1", true),
        ("DELETE", "guilds/1/roles/2", true),
        ("DELETE", "guilds/1/members/2", true),
        ("PUT", "guilds/1/bans/2", true),
        ("POST", "guilds/1/bulk-ban", true),
        ("POST", "guilds/1/prune", true),
        ("POST", "channels/1/messages/bulk-delete", true),
        ("DELETE", "channels/1/messages/2", false),
        ("DELETE", "channels/1/messages/2/reactions/x/@me", false),
        ("DELETE", "guilds/1/members/2/roles/3", false),
        ("DELETE", "guilds/1/bans/2", false),
        ("POST", "channels/1/messages", false),
        ("PATCH", "guilds/1/members/2", false),
    ] {
        assert_eq!(
            is_hard_to_undo(&change(method, path, Value::Null)),
            hard,
            "{method} {path}"
        );
    }
    let owner = |body| is_hard_to_undo(&change("PATCH", "guilds/1", body));
    assert!(owner(json!({"owner_id": "5"})));
    assert!(!owner(json!({"name": "Den"})));
    let telegram =
        |method: &str| is_hard_to_undo(&call(TELEGRAM_CHANGE, json!({ "method": method })));
    assert!(telegram("banChatMember") && telegram("BANCHATMEMBER") && telegram("leaveChat"));
    assert!(!telegram("sendMessage") && !telegram("deleteMessage"));
}

#[test]
fn telegram_methods_stay_with_their_tool_and_reserved_ones_are_refused() {
    let ok = |tool: &str, method: &str| telegram::check_method(tool, method).is_ok();
    assert!(ok(TELEGRAM_READ, "getChat") && ok(TELEGRAM_CHANGE, "sendPoll"));
    assert!(!ok(TELEGRAM_READ, "sendPoll") && !ok(TELEGRAM_CHANGE, "getChat"));
    for method in [
        "getUpdates",
        "GETUPDATES",
        "setWebhook",
        "logOut",
        "close",
        "getManagedBotToken",
        "send/../x",
    ] {
        assert!(
            !ok(TELEGRAM_READ, method) && !ok(TELEGRAM_CHANGE, method),
            "{method}"
        );
    }
}

#[test]
fn webhook_secrets_are_hidden_wherever_they_appear() {
    let mut value = json!([{
        "id": "5", "token": SECRET, "name": "news",
        "url": format!("https://discord.com/api/webhooks/5/{SECRET}"),
        "content": format!("post to https://discord.com/api/v10/webhooks/5/{SECRET}?wait=1 or see /webhooks/ docs"),
    }]);
    discord::hide_webhook_tokens(&mut value);
    assert!(!value.to_string().contains(SECRET), "{value}");
    assert_eq!(
        value[0]["url"],
        "https://discord.com/api/webhooks/5/{token}"
    );
    assert_eq!(
        value[0]["content"],
        "post to https://discord.com/api/v10/webhooks/5/{token}?wait=1 or see /webhooks/ docs"
    );
}

#[test]
fn someone_let_in_by_a_role_or_group_stays_in_their_own_conversation() {
    let here = Reach::Conversation("42".into());
    let discord =
        |call: &ToolCall| discord::check_reach(&here, &Request::from_call(call).unwrap()).is_ok();
    let read = |path: &str| discord(&call(DISCORD_READ, json!({ "path": path })));
    assert!(read("channels/42/messages") && read("channels/42/pins"));
    assert!(!read("channels/43/messages") && !read("channels/42") && !read("guilds/3/members"));
    assert!(discord(&change(
        "POST",
        "channels/42/messages",
        json!({"content": "hi"})
    )));
    for refused in [
        change("POST", "channels/42/webhooks", json!({"name": "x"})),
        change("POST", "channels/42/messages/bulk-delete", json!({})),
        change("DELETE", "channels/42/messages/7", Value::Null),
        change("PUT", "channels/42/messages/pins/7", Value::Null),
        change("PUT", "guilds/3/members/9/roles/1", Value::Null),
        change(
            "POST",
            "channels/42/messages",
            json!({"message_reference": {"channel_id": "43", "message_id": "1"}}),
        ),
    ] {
        assert!(!discord(&refused), "{:?}", refused.args);
    }

    let telegram = |method: &str, params: Value| {
        telegram::check_reach(&here, method, params.as_object().unwrap()).is_ok()
    };
    assert!(telegram("sendPhoto", json!({"chat_id": 42})));
    assert!(telegram("getChat", json!({"chat_id": "42"})));
    assert!(!telegram("sendPhoto", json!({"chat_id": 43})));
    assert!(!telegram("sendMessage", json!({})));
    assert!(!telegram("banChatMember", json!({"chat_id": 42})));
    assert!(!telegram("setMyName", json!({"chat_id": 42})));
    let from = json!({"chat_id": 42, "from_chat_id": 43, "message_id": 1});
    assert!(!telegram("copyMessage", from));
    let reply = json!({"chat_id": 42, "reply_parameters": {"message_id": 1, "chat_id": 43}});
    assert!(!telegram("sendMessage", reply));
}

struct Fake {
    replies: StdMutex<VecDeque<Result<ApiReply, DiscordTransportError>>>,
    discord: StdMutex<Vec<ApiRequest>>,
    telegram: StdMutex<Vec<(String, ApiBody)>>,
}

#[async_trait::async_trait]
impl DiscordTransport for Fake {
    async fn api(
        &self,
        token: &DiscordBotToken,
        request: &ApiRequest,
    ) -> Result<ApiReply, DiscordTransportError> {
        assert_eq!(token.expose(), SECRET);
        self.discord.lock().unwrap().push(request.clone());
        let next = self.replies.lock().unwrap().pop_front();
        next.unwrap_or(Ok(ApiReply {
            status: 200,
            data: json!({"ok": true}),
        }))
    }
    async fn fetch_media(&self, _: &str) -> Result<(String, Vec<u8>), DiscordTransportError> {
        Ok(("voice.ogg".into(), b"sound".to_vec()))
    }
    async fn get_me(
        &self,
        _: &DiscordBotToken,
    ) -> Result<crate::connectors::discord::DiscordBotIdentity, DiscordTransportError> {
        unreachable!()
    }
    async fn get_channel(
        &self,
        _: &DiscordBotToken,
        _: &str,
    ) -> Result<crate::connectors::discord::DiscordChannelMetadata, DiscordTransportError> {
        unreachable!()
    }
    async fn latest_cursor(
        &self,
        _: &DiscordBotToken,
        _: &str,
    ) -> Result<String, DiscordTransportError> {
        unreachable!()
    }
    async fn receive(
        &self,
        _: &DiscordBotToken,
        _: &str,
        _: &str,
    ) -> Result<crate::connectors::discord::DiscordMessageBatch, DiscordTransportError> {
        unreachable!()
    }
    async fn send_chunk(
        &self,
        _: &DiscordBotToken,
        _: &str,
        _: &str,
        _: &str,
    ) -> Result<crate::connectors::discord::DiscordSendReceipt, DiscordTransportError> {
        unreachable!()
    }
}

#[async_trait::async_trait]
impl TelegramTransport for Fake {
    async fn get_me(
        &self,
        _: &TelegramBotToken,
    ) -> Result<TelegramBotIdentity, TelegramTransportError> {
        unreachable!()
    }
    async fn get_updates(
        &self,
        _: &TelegramBotToken,
        _: i64,
    ) -> Result<TelegramUpdateBatch, TelegramTransportError> {
        unreachable!()
    }
    async fn send_message(
        &self,
        _: &TelegramBotToken,
        _: &str,
        _: &str,
    ) -> Result<Vec<TelegramSentMessage>, TelegramTransportError> {
        unreachable!()
    }
    async fn call(
        &self,
        _: &TelegramBotToken,
        method: &str,
        body: &ApiBody,
    ) -> Result<ApiReply, TelegramTransportError> {
        let mut calls = self.telegram.lock().unwrap();
        calls.push((method.to_owned(), body.clone()));
        Ok(if calls.len() == 1 && method == "sendDice" {
            ApiReply {
                status: 429,
                data: json!({"ok": false, "parameters": {"retry_after": 0}}),
            }
        } else if method == "sendGame" {
            ApiReply {
                status: 400,
                data: json!({"ok": false, "description": "Bad Request: wrong game"}),
            }
        } else {
            ApiReply {
                status: 200,
                data: json!({"ok": true}),
            }
        })
    }
}

struct World {
    apps: ChatApps,
    fake: Arc<Fake>,
    state: SharedDaemonState,
    agent: String,
}

/// One agent with a Discord bot in channel 22 of server 33 and a Telegram bot
/// in the private chat 700. Person 44 is named; anyone else came by a role.
async fn world() -> World {
    let mut state = DaemonState::new();
    let config = crate::agent_runs::test_support::companion_config("chat-apps");
    let agent = state.create_agent(config).unwrap().state.id;
    let discord: DiscordConnectorRecord = serde_json::from_value(json!({
        "id": "d1", "agentId": agent, "roomId": "discord:d1",
        "bot": {"id": "11", "username": "fixture"},
        "channel": {"id": "22", "guildId": "33", "name": "general", "kind": "guildText"},
        "approvedUserIds": ["44"], "credentialGeneration": 1, "cursor": "0",
        "enabled": true, "createdAtMs": 1, "updatedAtMs": 1
    }))
    .unwrap();
    let telegram: TelegramConnectorRecord = serde_json::from_value(json!({
        "id": "t1", "agentId": agent, "roomId": "telegram:t1", "bot": {"id": "12"},
        "approvedChat": {"id": "700", "kind": "private"},
        "createdAtMs": 1, "updatedAtMs": 1
    }))
    .unwrap();
    for (message, sender) in [("900", "44"), ("901", "55")] {
        let row = serde_json::from_value(json!({
            "connectorId": "d1", "messageId": message, "agentId": agent, "roomId": "discord:d1",
            "sender": {"id": sender}, "channelId": "22", "text": "hello",
            "receivedAtMs": 1, "processingState": "processing", "runIdempotencyKey": message
        }))
        .unwrap();
        state
            .discord_inbound
            .insert(("d1".into(), message.into()), row);
    }
    for (update, chat, kind) in [(1, "700", "private"), (2, "-800", "group")] {
        let row = serde_json::from_value(json!({
            "connectorId": "t1", "updateId": update, "messageId": 70 + update,
            "agentId": agent, "roomId": "telegram:t1", "normalizedText": "hi",
            "sender": {"id": "700"}, "chat": {"id": chat, "kind": kind},
            "receivedAtMs": 1, "processingState": "processing", "runIdempotencyKey": "k"
        }))
        .unwrap();
        state.inbound.insert(("t1".into(), update), row);
    }
    state.discord_connectors.insert("d1".into(), discord);
    state.connectors.insert("t1".into(), telegram);

    let discord_credentials = Arc::new(InMemoryDiscordCredentialStore::default());
    let telegram_credentials = Arc::new(InMemoryCredentialStore::default());
    discord_credentials
        .put("d1", 1, "11", &DiscordBotToken::parse(SECRET).unwrap())
        .await
        .unwrap();
    telegram_credentials
        .put("t1", TelegramBotToken::parse(SECRET).unwrap())
        .await
        .unwrap();
    let fake = Arc::new(Fake {
        replies: StdMutex::default(),
        discord: StdMutex::default(),
        telegram: StdMutex::default(),
    });
    let registry = Arc::new(ConnectorRegistry::with_discord(fake.clone(), fake.clone()));
    let state = Arc::new(RwLock::new(state));
    World {
        apps: ChatApps {
            state: Arc::downgrade(&state),
            discord_credentials,
            discord: registry.clone(),
            telegram_credentials,
            telegram: registry,
        },
        fake,
        state,
        agent,
    }
}

impl World {
    async fn run(
        &self,
        source: RunSource,
        source_ref: Option<&str>,
        parent: Option<&RunLink>,
    ) -> RunLink {
        let session = match source {
            RunSource::Discord => "discord:d1",
            RunSource::Telegram => "telegram:t1",
            _ => "chat:1",
        };
        let record = RunRecord::queued(
            RunStart {
                agent_id: self.agent.clone(),
                session_id: session.into(),
                source,
                source_ref: source_ref.map(str::to_owned),
                idempotency_key: None,
                text: "go".into(),
                model: "m".into(),
                provider: None,
                parent_run_id: parent.map(|run| run.run_id.clone()),
            },
            1,
        );
        let link = RunLink {
            run_id: record.id.clone(),
            session_id: session.into(),
            agent_id: self.agent.clone(),
        };
        self.state.write().await.runs.insert(record);
        link
    }

    async fn discord(&self, run: &RunLink, call: &ToolCall) -> Result<String, String> {
        self.apps.discord(&self.agent, Some(run), call, None).await
    }

    async fn telegram(&self, run: &RunLink, call: &ToolCall) -> Result<String, String> {
        self.apps.telegram(&self.agent, Some(run), call, None).await
    }

    fn reply(&self, status: u16, data: Value) {
        let reply = Ok(ApiReply { status, data });
        self.fake.replies.lock().unwrap().push_back(reply);
    }

    fn paths(&self) -> Vec<String> {
        let calls = self.fake.discord.lock().unwrap();
        calls
            .iter()
            .map(|call| format!("{} {}", call.method, call.segments.join("/")))
            .collect()
    }
}

#[tokio::test]
async fn reach_follows_who_really_started_the_run() {
    let world = world().await;
    let named = world.run(RunSource::Discord, Some("d1:900"), None).await;
    let by_role = world.run(RunSource::Discord, Some("d1:901"), None).await;
    let unknown = world.run(RunSource::Discord, Some("d1:999"), None).await;
    let owner = world.run(RunSource::Discord, Some("d1"), None).await;
    let private = world.run(RunSource::Telegram, Some("t1:1"), None).await;
    let group = world.run(RunSource::Telegram, Some("t1:2"), None).await;
    let email = world.run(RunSource::Email, None, None).await;
    let helper = world.run(RunSource::Delegation, None, Some(&by_role)).await;
    let orphan = world.run(RunSource::Delegation, None, None).await;
    let state = world.state.read().await;
    let here = |id: &str| Reach::Conversation(id.into());
    for (run, discord, telegram) in [
        (&named, Reach::Everything, Reach::Everything),
        (&owner, Reach::Everything, Reach::Everything),
        (&private, Reach::Everything, Reach::Everything),
        (&by_role, here("22"), Reach::Nothing),
        (&helper, here("22"), Reach::Nothing),
        (&group, Reach::Nothing, here("-800")),
        (&unknown, Reach::Nothing, Reach::Nothing),
        (&email, Reach::Nothing, Reach::Nothing),
        (&orphan, Reach::Nothing, Reach::Nothing),
    ] {
        assert_eq!(reach(&state, Some(run), App::Discord), discord);
        assert_eq!(reach(&state, Some(run), App::Telegram), telegram);
    }
    assert_eq!(reach(&state, None, App::Discord), Reach::Nothing);
}

#[test]
fn a_guest_can_not_choose_to_notify_everyone() {
    let body = json!({"content": "@everyone", "allowed_mentions": {"parse": ["everyone"]}});
    let mut request = Request::from_call(&change("POST", "channels/42/messages", body)).unwrap();
    request.drop_mention_choice();
    let ApiBody::Json(body) = request.prepare(&mut Files::new(None)).unwrap().body else {
        panic!("a plain message")
    };
    assert_eq!(body["allowed_mentions"]["parse"], json!(["users"]));
}

#[tokio::test]
async fn deferred_work_keeps_the_limits_of_whoever_asked_for_it() {
    let world = world().await;
    let schedule = |id: &str, guest: bool| -> crate::schedules::ScheduledPromptRecord {
        serde_json::from_value(json!({
            "id": id, "agentId": world.agent, "prompt": "go",
            "trigger": {"interval": {"intervalMs": 60_000}},
            "target": crate::schedules::ScheduleTarget::Workspace,
            "nextDueAtMs": 1, "createdAtMs": 1, "updatedAtMs": 1, "askedByGuest": guest,
        }))
        .unwrap()
    };
    let mut state = world.state.write().await;
    for (id, guest) in [("mine", false), ("theirs", true)] {
        state.schedules.insert(id.into(), schedule(id, guest));
    }
    drop(state);
    let mine = world.run(RunSource::Schedule, Some("mine"), None).await;
    let theirs = world.run(RunSource::Schedule, Some("theirs"), None).await;
    let gone = world.run(RunSource::Schedule, Some("gone"), None).await;
    let job = world.run(RunSource::Job, Some("job:1"), None).await;
    let by_role = world.run(RunSource::Discord, Some("d1:901"), None).await;
    let recovered = world.run(RunSource::Discord, None, None).await;
    let mut state = world.state.write().await;
    state.runs.get_mut(&recovered.run_id).unwrap().recovery_of = Some(by_role.run_id.clone());
    let of = |state: &DaemonState, run| reach(state, Some(run), App::Discord);
    assert_eq!(of(&state, &mine), Reach::Everything);
    assert_eq!(of(&state, &theirs), Reach::Nothing);
    assert_eq!(of(&state, &gone), Reach::Nothing);
    assert_eq!(of(&state, &recovered), Reach::Conversation("22".into()));
    assert!(asked_by_guest(&state, &by_role) && !asked_by_guest(&state, &mine));

    for connector in state.discord_connectors.values_mut() {
        connector.settings = None;
    }
    for connector in state.connectors.values_mut() {
        connector.approved_chat = None;
    }
    assert_eq!(of(&state, &job), Reach::Everything);
    for connector in state.discord_connectors.values_mut() {
        let settings = connector.settings.insert(Default::default());
        settings.approved_role_ids = vec!["77".into()];
    }
    assert_eq!(of(&state, &job), Reach::Nothing, "a guest may have asked");
}

#[tokio::test]
async fn a_named_person_can_do_anything_and_a_role_member_can_not() {
    let world = world().await;
    let named = world.run(RunSource::Discord, Some("d1:900"), None).await;
    let by_role = world.run(RunSource::Discord, Some("d1:901"), None).await;
    let create = change("POST", "guilds/33/channels", json!({"name": "plans"}));
    let answer = world.discord(&named, &create).await.unwrap();
    assert!(answer.contains("Untrusted Discord content"));
    assert_eq!(
        world.discord(&by_role, &create).await.unwrap_err(),
        NOT_ALLOWED
    );
    let hello = change("POST", "channels/22/messages", json!({"content": "hello"}));
    world.discord(&by_role, &hello).await.unwrap();
    assert_eq!(
        world.paths(),
        ["POST guilds/33/channels", "POST channels/22/messages"]
    );
}

#[tokio::test]
async fn a_one_server_connection_stays_in_that_server() {
    let world = world().await;
    let owner = world.run(RunSource::Discord, Some("d1"), None).await;
    let set_scope = |scope: Option<String>| {
        let state = world.state.clone();
        async move {
            let mut state = state.write().await;
            state.discord_connectors.get_mut("d1").unwrap().guild_scope = scope;
        }
    };
    set_scope(Some("33".into())).await;
    let rename = |id: &str| change("PATCH", &format!("channels/{id}"), json!({"name": "x"}));
    world.reply(200, json!({"id": "50", "guild_id": "33"}));
    world.discord(&owner, &rename("50")).await.unwrap();
    world.reply(200, json!({"id": "51", "guild_id": "99"}));
    for refused in [
        rename("51"),
        change("DELETE", "guilds/99/roles/1", Value::Null),
        change("PATCH", "users/@me", json!({"username": "x"})),
        change("POST", "users/@me/channels", json!({"recipient_id": "5"})),
    ] {
        let error = world.discord(&owner, &refused).await.unwrap_err();
        assert!(error.contains("one server"), "{error}");
    }
    assert_eq!(
        world.paths(),
        ["GET channels/50", "PATCH channels/50", "GET channels/51"]
    );
    set_scope(None).await;
    let direct = change("POST", "users/@me/channels", json!({"recipient_id": "5"}));
    world.discord(&owner, &direct).await.unwrap();
}

#[tokio::test]
async fn a_webhook_is_used_without_the_model_seeing_its_secret() {
    let world = world().await;
    let owner = world.run(RunSource::Discord, Some("d1"), None).await;
    world.reply(200, json!({"id": "5", "token": "hook-secret"}));
    world.reply(200, json!({"id": "9", "token": "hook-secret"}));
    let post = change("POST", "webhooks/5/{token}", json!({"content": "news"}));
    let answer = world.discord(&owner, &post).await.unwrap();
    assert!(!answer.contains("hook-secret"), "{answer}");
    assert_eq!(world.paths()[1], "POST webhooks/5/hook-secret");
}

#[tokio::test]
async fn refusals_explain_themselves_and_lost_changes_are_not_repeated() {
    let world = world().await;
    let owner = world.run(RunSource::Discord, Some("d1"), None).await;
    let pin = change("PUT", "channels/22/messages/pins/1", Value::Null);
    world.reply(
        403,
        json!({"message": "Missing Permissions", "code": 50013}),
    );
    let error = world.discord(&owner, &pin).await.unwrap_err();
    assert!(error.contains("403") && error.contains("Missing Permissions"));

    let queue = |error| {
        let mut replies = world.fake.replies.lock().unwrap();
        replies.push_back(Err(error));
    };
    queue(DiscordTransportError::Uncertain);
    let error = world.discord(&owner, &pin).await.unwrap_err();
    assert_eq!(error, UNCONFIRMED);
    assert_eq!(world.paths().len(), 2);

    queue(DiscordTransportError::RateLimited {
        retry_after_ms: 1,
        global: false,
    });
    world.discord(&owner, &pin).await.unwrap();
    assert_eq!(world.paths().len(), 4);

    queue(DiscordTransportError::RateLimited {
        retry_after_ms: 600_000,
        global: false,
    });
    let error = world.discord(&owner, &pin).await.unwrap_err();
    assert!(error.contains("600 seconds") && error.contains("not carried out"));
}

#[tokio::test]
async fn the_overview_gives_the_agent_its_bearings_without_secrets() {
    let world = world().await;
    let read = call(DISCORD_READ, json!({"path": "connection"}));
    let by_role = world.run(RunSource::Discord, Some("d1:901"), None).await;
    let answer = world.discord(&by_role, &read).await.unwrap();
    assert!(answer.contains(r#""current_channel_id":"22""#), "{answer}");
    assert!(answer.contains(r#""current_guild_id":"33""#));
    assert!(answer.contains(r#""message_id":"900""#));
    assert!(answer.contains("add_permissions_url") && !answer.contains(SECRET));

    let private = world.run(RunSource::Telegram, Some("t1:1"), None).await;
    let read = call(TELEGRAM_READ, json!({"method": "connection"}));
    let answer = world.telegram(&private, &read).await.unwrap();
    assert!(answer.contains(r#""current_chat_id":"700""#), "{answer}");
    assert!(answer.contains(r#""message_id":71"#) && !answer.contains(SECRET));

    let mut state = world.state.write().await;
    state.discord_connectors.get_mut("d1").unwrap().enabled = false;
    drop(state);
    let read = call(DISCORD_READ, json!({"path": "users/@me"}));
    let error = world.discord(&private, &read).await.unwrap_err();
    assert!(error.contains("not connected or is turned off"));
}

#[tokio::test]
async fn telegram_calls_wait_out_short_limits_and_pass_refusals_on() {
    let world = world().await;
    let private = world.run(RunSource::Telegram, Some("t1:1"), None).await;
    let dice = call(
        TELEGRAM_CHANGE,
        json!({"method": "sendDice", "params": {"chat_id": 700}}),
    );
    world.telegram(&private, &dice).await.unwrap();
    assert_eq!(world.fake.telegram.lock().unwrap().len(), 2);
    let game = call(TELEGRAM_CHANGE, json!({"method": "sendGame"}));
    let error = world.telegram(&private, &game).await.unwrap_err();
    assert!(error.contains("wrong game"), "{error}");
}

#[tokio::test]
async fn an_attachment_is_saved_as_a_new_workspace_file() {
    let world = world().await;
    let root = workspace();
    let owner = world.run(RunSource::Discord, Some("d1"), None).await;
    let save = call(
        DISCORD_CHANGE,
        json!({"method": "SAVE", "path": "https://cdn.discordapp.com/attachments/1/2/voice.ogg"}),
    );
    let mut paths = Vec::new();
    for _ in 0..2 {
        let answer = world
            .apps
            .discord(
                &world.agent,
                Some(&owner),
                &save,
                Some(root.path().to_owned()),
            )
            .await
            .unwrap();
        let path = answer.split(" to ").nth(1).unwrap();
        let path = path.split(". ").next().unwrap().to_owned();
        assert_eq!(std::fs::read(root.path().join(&path)).unwrap(), b"sound");
        paths.push(path);
    }
    assert_ne!(paths[0], paths[1]);
    let by_role = world.run(RunSource::Discord, Some("d1:901"), None).await;
    assert_eq!(
        world.discord(&by_role, &save).await.unwrap_err(),
        NOT_ALLOWED
    );
}
