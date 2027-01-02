# Telegram conversations

Connect a bot in **Connectors → Telegram**. Create it with Telegram's BotFather, paste its token, send the bot a message and approve that chat. Your private chat continues your main conversation. A group keeps its own conversation, and each message tells the agent who wrote it.

## What you can send

- Text, photos and documents. Photos and readable documents go into the conversation and are saved under `uploads/YYYY-MM-DD/`. An album counts as one message.
- Locations, contacts, polls and venues, which arrive as data.
- Replies to an earlier message, so "delete this one" works.
- Taps on buttons the agent sent.

Voice messages, audio, video and stickers are not listened to or watched. The agent is told that one arrived and can save it to the workspace. Telegram lets bots download files up to 20 MB.

## What the agent can do in Telegram

Connecting a bot gives the agent two tools. `telegram_read` looks up chats, members and files. `telegram_change` calls any other method of Telegram's Bot API. For example, the agent can:

- send photos, documents, voice files, video, albums, locations, polls and stickers
- format messages, add buttons, edit, pin, forward, react to and delete messages
- manage a group's members, topics and invite links where the bot is an administrator
- change the bot's commands, name and description

The same limits apply as in [Discord](discord.md#what-the-agent-can-do-in-discord): what Telegram allows the bot, your permission mode and who is asking. In a private chat you can direct the bot anywhere. In a group, members can only use it in that group.

A few methods are blocked because they would cut the connection or reveal a bot token: `getUpdates`, `setWebhook`, `deleteWebhook`, `logOut`, `close` and the managed bot token methods.

## Limits

- Ordinary replies are plain text. Ask for formatting, buttons or files when you want them.
- Telegram does not let bots read messages from before they joined, or start a private chat with someone who has not written to them.
- The bot does not react to message edits, reactions or channel posts.
