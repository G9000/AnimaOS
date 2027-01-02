# Discord conversations

Connect a bot in **Connectors → Discord**. Paste its bot token and choose **Check bot**. The check verifies the application, shows its bot identity and Message Content intent status, and provides an **Add to Discord** link. The token stays with the daemon; it is never included in the invite link.

Use the invite to install the bot in your server, then save and activate the connection. A selected channel is optional. When no users are entered, creation uses the application's verified owner IDs. You can also explicitly allow users or server roles. An empty channel restriction allows authorized people to mention the bot wherever it has server access.

## Replies and threads

- Server-channel messages require a mention by default. A mention selects the bot to answer; the sender must still be authorized.
- Automatic threads give a new request its own conversation. Once the bot participates in a thread, authorized people can follow up without mentioning it again. Enable **Require mentions in threads** when that fits your server.
- New automatic thread names omit raw user, role, and channel mentions. After the first successful reply, Anima attempts an AI-generated title in the background, respecting the agent's `autoTitle` setting. It checks Discord's current name before renaming and preserves a manually changed name. If generation or renaming fails, the temporary title stays; later replies and restarts do not repeat the attempt. Existing threads are left alone.
- Free-response channels answer authorized messages without a mention and reply inline.
- Allowed-channel restrictions include threads under the allowed parent channel. Each channel or thread keeps its own conversation history and replies return to that destination.
- If creating a thread fails, the request does not silently move into a parent-channel conversation. Inspect the connector warning before retrying.

Bot messages and webhooks cannot trigger the assistant. Channel names, display names and message text are untrusted conversation content; they never grant permission.

## What the agent can do in Discord

Connecting a bot gives the agent two tools. `discord_read` reads anything the bot can see. `discord_change` does anything the bot is allowed to do. They follow Discord's own API, so the agent is not held to a fixed list of actions. For example, it can:

- send, edit, pin and delete messages, with embeds, files, polls, link buttons and reactions
- start threads and forum posts, and search channels and members
- create and change channels, roles, permissions, events, emoji, stickers, sounds, webhooks and invites
- time out, kick or ban members and read the audit log
- send a private message to someone who shares a server with the bot
- save an attachment to the workspace, including voice and video files

Three limits apply, in this order:

1. **The bot's Discord permissions.** The **Add to Discord** link asks for every permission these actions use, except Administrator. Untick any you do not want on Discord's screen. A bot added before this change keeps its old permissions until you open the link again or edit its role. Discord also never lets a bot act on a role above its own.
2. **Your permission mode.** Read only allows reading. Operate asks before each change, and **Always allow** covers that one kind of action. Full access asks only before actions that are hard to undo, such as banning someone or deleting a channel. Unrestricted does not ask.
3. **Who is asking.** You, your schedules and the people you list by name can direct the bot anywhere. People let in by a server role can only use it to talk in the channel they are writing in. They cannot delete or pin messages, notify everyone, or get around this with a schedule: a schedule they ask for still delivers its report but cannot act elsewhere. Background workflows cannot act in chat apps while a role or a Telegram group is allowed in. If you limited the connection to one server, no one can reach outside it.

Allowed channels control where people can start a conversation. They do not limit where the agent can act when you ask it to.

Your bot token never reaches the model. Webhook secrets are hidden from it too. The agent does not repeat a change when Discord's answer was lost; it checks first.

Changing the permission mode to **Custom** keeps the tool list you choose. An agent already on Custom gets these tools when you connect a bot. For a bot that was already connected, add them under **Connected work**.

## Files and images

Authorized participants can attach files to a mention in a server channel, or upload without a caption in a thread where Anima already participates (unless thread mentions are required). A configured workspace is required. Files are saved under `uploads/YYYY-MM-DD/` and bound to that conversation; saved inputs survive restart. Existing sender, role and channel restrictions apply before downloading.

Supported inputs are PNG/JPEG/GIF/WebP images (10 MiB each), UTF-8 text/Markdown/CSV/JSON/YAML/XML and common source files (1 MiB each), and common PDF/Office documents (25 MiB each). A message admits up to ten files and 25 MiB in total. Unsupported, malformed or oversized inputs produce an explicit notice. Voice/audio and video processing are not included.

Vision-capable models receive verified images through the existing attachment pipeline; other models receive an unavailable-image notice. Small text files (up to 16 KiB, within the message budget) are included as untrusted quoted data. Larger text files can be opened with `read_file` when the agent has that tool. Selected PDF/DOCX/XLSX documents use the existing bounded extraction limits; PDF excerpts cover the text layer only. Other saved Office formats are not automatically interpreted.

Incoming files stay bound to their conversation. Ordinary replies return to the originating channel or thread as text. Ask the agent to send a file, picture or embed when you want more than text.

## Home channel

The optional home channel is a destination for proactive output. Choose **Discord** as an automation's delivery target to send its non-silent results there. A home channel does not restrict incoming conversations or redirect ordinary replies. Configure a home before choosing Discord delivery.

Changing the home affects future output. Already prepared deliveries retain their original destination. If a connection is disabled or deleted, it cannot deliver scheduled results.

## Permissions and recovery

Enable Message Content intent in the Developer Portal. Private threads also require the bot to have access to that thread.

The bot listens to server messages only. It does not receive private messages, slash commands, taps on buttons and menus, reactions or message edits, and it does not join voice channels.

The daemon owns the persistent Gateway connection and reconciles messages through bounded history scans. Each discovered conversation has its own durable cursor. Very large backlogs and missing permissions can pause reconciliation and appear in status. Message edits or messages deleted before catch-up are not guaranteed to be observed.

New channels are discovered from messages observed while connected. Offline
history recovery covers saved conversations; it does not scan every previously
unseen channel in every server.

Completed inbound messages are not rerun during recovery. Uncertain or partly delivered output is not automatically resent; inspect Discord and resolve the uncertainty in Connectors. A local test pass does not establish acceptance by Discord or your model provider.

Existing selected-channel connections retain their saved history and original inline response behavior until their settings are changed. To use mentions across channels, delete the old selected-channel connection and create a new connection without a selected channel. Deleting the connection retains its saved conversation history; the new connection starts separate conversations. The same bot cannot have overlapping selected-channel and bot-wide connections for one agent.

The conversation format uses control-plane store version 22. The first startup
with a version 21 store preserves an exact `.pre-discord-conversations.bak`
backup before upgrading; earlier upgrade backups are retained. Older binaries
refuse the new version. This code change does not itself open or upgrade a live
store; the running daemon must be restarted to load it.
