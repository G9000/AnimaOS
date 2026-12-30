# Conversation history as evidence

The owner can ask Anima to clear or reset the main chat, or enter `/clear` or
`/reset` there. Anima's `clear_main_chat` tool requests the reset; the host applies
it after the current reply settles. This removes that chat's transcript, summary
and run history while keeping the same main-chat identity, companion settings
and saved memories. Other conversations remain available. Reset is unavailable
while background helpers from this chat are still pending. Old queued inputs are
discarded, and new input is accepted after durable history cleanup finishes.

## Conversation controls

In an ordinary web/API chat, you can ask Anima to rename, compact or export the
conversation. The native `rename_chat`, `compact_chat` and `export_chat` tools
operate only on the current direct owner conversation. They are unavailable to
helpers, connector senders and delegated or scheduled turns. Export prepares an
authenticated Markdown download; it does not upload the conversation or confirm
that a download has completed.

Use `/branch` (or `/fork`) to explore a new conversation with the same companion
and saved memories. A message branch includes the complete user exchange that
contains that message, so tool calls and results stay together. `/undo` opens a
revision without the latest exchange. `/retry` opens that revision and restores
the original prompt into the composer for review and an explicit fresh send.
The original remains available through the revision's source link. These actions
preserve the original run and action evidence; they cannot reverse completed
external actions. A fresh retry may repeat actions. Files stay in the original
chat and are marked unavailable in the revision; reattach needed files before
sending. A revision has its own history and does not replace the main-chat
designation. Finish or cancel queued/active work before revising its source.

Waiting owner messages can be edited, moved before another waiting message, moved
to the end, or canceled. The original accepted request remains identifiable for
delivery retries, while the edited text becomes the executed prompt. Once the
runtime claims a message, edits are refused. Connector, helper, system, recovery
and browser-selection admissions retain their existing protections. The composer
offers **Wait** to queue a separate turn and **Steer** to pass input to an active
reply at its next supported checkpoint.

Steering a waiting text message moves its latest saved wording once. If the
message already started, Anima shows that run instead of sending it again. If
the active reply ended first, the message keeps its place. Plan requests and
messages with attachments, skills or completion checks keep a separate turn.

Each accepted message keeps its own **Plan** or **Do** choice. Plan can inspect
and answer questions. Changes wait for **Start plan**, even in Unrestricted
mode. **Revise** keeps changes on hold and **Cancel** stops the request.

`/compact` keeps the newest exchange by default. `/compact keep 3` keeps the three
latest exchanges verbatim; `/compact focus project launch` emphasizes that topic
in the summary while retaining decisions, open work and necessary continuity.
The keep count ranges from 1 to 100 and focus text is limited to 500 characters.
Compaction changes selected context, preserving the full exportable transcript.

The context inspector shows local estimates for selected conversation, summary,
checkpoint, system instructions, configured tool schemas, current companion files
and always-on core memory. It lists unavailable or omitted contributions such as
dynamic retrieval, host guidance, attachment hydration and draft input. These are
partial estimates, separate from actual provider usage or billing. The existing
conversation-budget meter keeps its original meaning.

The owner console also provides **Messages** results in Ctrl K. Unlike the
agent's conversation-discovery tool below, console search can return several
individual matches in one conversation, including the current main chat and
archived conversations. It uses the selected companion's own eligible history,
with the same hidden/system/helper/deletion exclusions. The newest 20 matches
are shown at most, with a more-results indication rather than an unbounded scan.
Failures and scope limits are reported explicitly.

Selecting a result opens its exact message with at most 19 surrounding messages.
The historical window stays separate from the latest live tail; **Return to
latest messages** restores normal viewing. This owner read uses the ordinary
transcript projection and does not grant the agent additional tools or memory
permissions. The existing agent-tool excerpts and limits below remain separate.

Anima can discover its own earlier conversations and read a small window around
one matching message. In agent Settings, **Allow reading conversation context**
adds the optional `read_conversation_window` tool. It is off by default; changing
to a standard access profile clears the option, which you can explicitly enable
again. Turning it off removes only that grant. Helpers cannot inherit either
owner-history tool.

`search_conversations` requires a nonblank `query` of at most 200 characters.
Optional `limit` defaults to 5 and ranges from 1 to 10. Optional `kind` is `chat`,
`telegram`, `discord`, `checkin`, or `job`. Optional `after_ms` and `before_ms` are
nonnegative JavaScript-safe integer epoch milliseconds. The matching message
must be at or after `after_ms` and before `before_ms`; when both are provided,
`after_ms` must be earlier. These are message timestamps, not session-start dates.

Search includes the current conversation when the daemon has designated it as
the companion's persistent main chat. Other current conversations remain
excluded, along with helper/delegated sources, hidden messages and pending
deletions. This allows the main chat to retrieve original older turns after
rolling compaction. Kind and time filters apply before selecting the
newest match in each session. For the current main chat, an eligible matching
original outside the retained context takes precedence over recent turns, so a
question or earlier retrieval result does not mask its source. Recent matches
remain the fallback when no such original matches. Search returns structured JSON with `sessionId`,
`matchMessageId`, `matchedAtMs`, `role`, and a bounded snippet. Without time
bounds, a title-only match can have a null anchor and `anchorUnavailable: true`.
A title alone cannot satisfy message-time bounds. `hasMore` and `shortened`
describe omitted results or text; the final serialized response is at most 8KiB.

`read_conversation_window` requires the returned `session_id` and exact
`anchor_message_id`, each at most 256 bytes. Optional `before_count` and
`after_count` each default to 5, range from 0 to 19, and must sum to at most 19.
The anchor counts as one message. The requested own ordinary current session is
also readable. A missing, hidden, deleted or foreign anchor returns a generic
`not_found`; an inconsistent or unavailable store returns an error.

The window retains real message identities, roles and chronological order.
Current hot rows take precedence over mirrored cold copies; a hot retention
watermark alone does not imply durable deletion. One exact anchor lookup and two
bounded neighbor pages suffice. There is no full-history page walking or
cross-session fallback. The final serialized UTF-8 response is at most 16KiB,
with at most 20 messages and 2KiB of text per message before further byte
trimming. Attachment presence, shortened text, incomplete tool pairing and
omissions are flagged. Selected recorded run, step and tool-call identifiers and
status flags survive; binary attachments, raw tool arguments and duplicated
result envelopes do not.

Both tools require their exact configured descriptor-name grant. They follow
the existing Read category, which does not ask for separate per-call approval.
Lookup adds no model call, retry, mutation or grant. Each lookup has one
five-second returned-result deadline; underlying blocking SQLite work can finish
later. Search scopes are bounded to 500 eligible sessions and 5,000 captured hot
message identities. Exceeding those bounds is an explicit error, not evidence
that no matching conversation exists. A time filter does not reduce the initial
eligible-session bound by itself.

Past replies and tool results are quoted evidence. They do not establish current
truth, successful external effects, or authority to change memory or act. This
milestone reuses Anima's native stores, ordering and owner policy, informed by
the pinned public MIT Hermes search/window shapes documented in the
[M41 plan](../superpowers/plans/2026-10-13-companion-history-m41.md). It does not
claim full upstream session-lineage behavior or general recall quality.

M41's local gates pass: 2,525 Rust tests with nine intentional ignored tests,
Rust formatting, and 1,245 web tests plus typecheck/build. One fresh synthetic
task searched an archived chat amid time/kind distractors, read its real anchor,
and correctly cited the adjacent cutoff and holiday-exception messages. It used
three model steps, two history calls and 5,420 reported tokens, without a repair
prompt or retry. One quiet same-store restart preserved the exact run, transcript,
answer and sources. All 85 prior canonical memories, 139 earlier history messages,
25 earlier sessions and protected approval/skill/view state remained unchanged;
two ordinary runtime journals and the declared fixture were added. Original
grants/settings were restored and all 14 captured process identities are gone.
This is one bounded case, not a general answer-quality or upstream parity claim.
