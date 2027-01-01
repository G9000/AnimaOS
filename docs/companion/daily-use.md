# Anima daily-use setup

Anima is a Rust companion with persistent context and work that can run while the
console is closed. The selected feature set is implemented and fixture-tested.
Isolated local testing on 2026-10-12 also verified real ChatGPT replies, identity,
workspace file reading, memory recall, Stop, and persistence across daemon restart.
Messaging accounts, microphone and always-on deployment acceptance remain to be done.
Harness acceptance also verified a real multi-step report with a helper and saved
tasks, correction of existing memories, approved skill reuse, automatic context
compaction, and explicit continuation after an in-flight restart. Completed effects
were preserved; interrupted work was flagged for review before continuation.
Memory context now selects relevant own facts ahead of recent reflections, with
quoted, bounded excerpts. One real fresh-chat check recalled the corrected
preference after twenty newer reflections and eight matching foreign facts,
without using a search tool. Automatic context now keeps lexical matches first
and fills spare slots through the configured embedding backend. Learned recall
uses the existing optional FastEmbed backend; the default local backend remains
download-free. A real one-shot scheduled file task also
restored before due, fired without a manual trigger and retained one completed
write after another restart. Exact bytes and modification time stayed unchanged;
the schedule was left disabled and the isolated daemon stopped. A separate real
scheduled run was then crashed after a successful file write and saved native
action record, before its final conversation committed. Both subsequent restarts
retained the same action evidence and unchanged file; the interrupted schedule
stayed disabled and did not replay. Another one-time task remained enabled and
unclaimed while its due time passed with the daemon off; it ran automatically
after startup and remained completed without replay after a quiet restart. This
was a short local outage, not a test of recurring catch-up or hosted uptime.

The latest merged loop also passed one fresh memory-search/exact-edit/file task
and its tool-free final reply, followed by a quiet restart retaining the original
messages, action records and unchanged file. See the
[harness acceptance evidence](harness-acceptance.md) for tested behavior and gaps.

## Start with one companion

Use the existing [local workflow](../../AGENTS.md#dev-workflow) or
[single-owner VPS installation](../../deploy/vps/README.md#first-installation).
Those are operator instructions. Live acceptance used only an approved isolated
local web console and Rust daemon with synthetic data and no messaging connectors.
Setup asks for a workspace folder first and a model second. It creates the
companion only after the chosen model replies to a short test. The first companion
is named Anima. Change its name, picture, personality, voice or what it calls you
later in Settings. Confirm a real task before relying on tools or schedules.

The workspace folder can be an existing folder on the machine running the daemon.
Enter its path, or use **Browse** from an approved local Windows browser. If the
folder contains an Anima `anima.yaml`, setup previews its saved agents and offers
**Resume workspace**, which needs no model test. A folder without that file can be
used for a new companion; setup keeps its existing files and adds `anima.yaml`.
The folder is inspected again before creating a new companion so a saved
workspace is not accidentally bootstrapped over.

For durable local use, configure control-plane/history and memory persistence as
specified in the [daemon startup examples](../../hosts/rust-daemon/README.md#starting-the-daemon). An ephemeral preview is not a persistent assistant. Keep the
same workspace path and private credential vault across restart.

## Keep one main conversation

Home and **Main chat** open the companion's same saved web conversation on each
visit. The first visit adopts its most recently active eligible web chat, or
creates one if none exists. That identity is saved by the daemon, so other
browsers and restarts return to it. Earlier chats and helper/task/connector
threads keep their own histories and remain available through History and links.
The compatibility command `/new` also returns to the main chat.

Messages from your paired **private** Telegram chat join the main chat too, so
one conversation holds what you say in the console and on Telegram. They are
tagged "via Telegram", and anima's reply to them still goes back to Telegram;
replies to messages typed in the console stay in the console. A Telegram group
keeps its own conversation, and so do Discord channels. Until the console has
resolved the main chat once, Telegram keeps using its own conversation; earlier
Telegram turns stay in that conversation's history. An update the daemon had
already received keeps the conversation it was first given.

The main conversation can be renamed and exported. Ordinary archive and delete
actions are unavailable for it; the existing explicit companion reset remains a
separate destructive operation. If resolution fails, the composer waits and
offers **Retry main chat** instead of creating another conversation. Console and
daemon must both support this feature.

Unless you turn off automatic compaction, anima summarizes older exchanges
as a conversation fills up. Background compaction keeps at least the last two
exchanges intact and keeps more when there’s room. The original transcript
remains searchable. See [conversation history](history.md) for retrieval limits.

When space is tight, anima shortens tool output before replies and user
messages. Long excerpts keep the beginning and end, so a final correction
or error can survive. A large history can take up to four summary steps.
Each step uses the previous result and can incur model charges. If a step
fails or the history is too large, anima keeps the last saved summary.

**What anima kept** expands the saved compaction summary above the transcript,
even when its original boundary is outside the loaded messages. This is the
model-written running summary, not a guarantee that every earlier detail or
durable memory was retained. It keeps fixed sections (goals, people and
preferences, decisions and commitments, files, links and artifacts, open
questions and unfinished work, and where things stand) and carries still-true
details forward in their own words.

If a provider still rejects a reply's request as longer than its context, the
request copy is made smaller once and retried on the same model: large earlier
tool output is replaced by a short marker, then earlier whole turns are left
out. Saved history is unchanged. Such a request never moves to a fallback model.

**Estimated conversation context** shows the selected conversation history plus
its summary against the conversation budget, with reply space reserved
separately. It excludes system instructions, other provider context, tool schemas,
files and the unsent draft. It is not an exact measurement of the complete model
prompt. Old daemons, offline sessions and failed reads show context unavailable.

Press **Ctrl K** (or **⌘ K**) and type words from a saved message. The **Messages**
section returns individual matching messages, including several from the same
conversation and archived history. Choose a result to open a bounded window
around its exact message, with that message highlighted. **Return to latest
messages** returns to the live tail without clearing your draft. A message link
also survives reload. Search has bounded results; narrow the query when more
matches exist. Helper/delegated, hidden, system and pending-deletion messages are
excluded from this search.

## Plans and the inbox

Before a bigger job that changes things outside the chat, the companion calls
`propose_plan` and waits. The plan shows in the chat as numbered steps, with the
ones that will ask again marked **Asks first**. **Start plan** lets it begin;
**Change it** sends your note back so it can revise the plan; **Not now** stops
it. **Don’t ask for plans** adds an always-allow rule for plans, which you can
remove in Permissions. A plan asks even when its approval class is allowed.

The header's inbox button collects everything waiting on you: approvals and
plans, Telegram chats asking to pair, a Telegram bot that needs attention, and
learned skills waiting for a decision. Its **Done today** tab lists what the
companion changed today from its action receipts; reads and searches are left
out. Nothing there can be undone yet.

## Review an interrupted automation

An automation with a recorded interrupted run shows **Needs review**. Some actions
may already have happened. Open **Review interrupted run** to read its history;
each interrupted occurrence keeps its warning even after a later successful run.
Use **Review thread** when that occurrence has a saved thread. If none was saved,
the drawer says so; check the affected files or destination directly.

Opening history or a thread does not execute work. After reviewing possible
effects, choose the existing **Run now** or **Resume** action yourself if needed.
History reloads when the selected companion, automation or run version changes.
While offline it makes no request and hides old rows; reconnect to load fresh history.

## Understand the Capabilities page

Open **Capabilities** to browse registered tools and their prerequisites. Check
**Settings → Permissions** for the tools your agent can use. The catalog also
lists tools that still need a grant or a connection.

Under **Apps & terminals**, a shell command starts a new process with standard
input closed. If a program asks questions, Anima can open an interactive
terminal on a supported host and use the same session to read and reply.
A new shell command cannot send input to the original process. Both methods
follow the owner's execution policy. See [choosing a method](general-purpose-harness.md#choosing-a-method).

**Partial implementation · setup required** describes supported voice features
and reviewed MCP and skill bundles. Read each card for prerequisites.
**Planned · unavailable** marks camera and smart home. An unrecognized status
displays **Implementation status unknown**.
This page checks no devices, accounts or provider health and enables nothing.
Storage labels describe configuration, rather than a successful persistence check.

## Identity and everyday work

Give your companion a purpose and a communication style in chat or Settings. New
companions, workspace managers and agents without a system personality share
the same starting guidance. You can ask for a formal tone or fewer questions
in chat. The personality editor lets you change the style without replacing
the rest of the document.

For a lasting change, ask in a direct owner chat, for example "Be more
sarcastic from now on." It takes effect on the next turn. Say "undo that"
to restore the previous text, even after a restart. Undo stops working if
you edit the personality elsewhere. Requests for one reply or one chat stay
in that conversation. If your companion already used other tools, such as web or mail,
in the same reply, it asks you to repeat the request, so outside text cannot
change it. Use Settings to edit a shared SOUL.md or M.O.T.H.E.R
to change a personality supplied by a companion binding.

### Choose how it talks and whether it grows

Open Settings › You and Anima › Personality. Pick Helpful, Playful or Straight
talker, or write your own. Copy a prompt gives you text to paste into ChatGPT or
another assistant that knows you, and you paste its answer back. Try it shows a
real reply before you save.

New agents grow with you. In direct chats they can keep small things that came up
between you, such as a running joke or an opinion. What I picked up lists each
line, and you can remove one or clear them all. Choose Stay as I am to stop this.
The lines are set aside, neither used nor added to, and return if you turn
growth back on. It still learns facts and working habits. An agent asks before a
bigger change to its character. With strict approvals, each line waits for your OK.

Agents you already had stay as they are until you choose Grow with you. What an
agent picks up is never used by other agents, schedules or shared channels, and
it never changes what the agent may do. M.O.T.H.E.R companions take their
personality from there, so they do not grow here.

An accepted workspace or agent-profile SOUL replaces the complete configured
personality, including these defaults. Without an accepted SOUL, a custom system
personality replaces the built-in fallback. Existing saved personalities stay
as written. Personality changes do not grant tools or bypass approvals.

Use a UTF-8 `SOUL.md` in the configured workspace root for a voice shared by
standalone agents using the root identity. Put work conventions in `ANIMA.md`
or `AGENTS.md`. For example, a field team might use these two short files.

**SOUL.md**

> You are our field coordinator. Summarize observations in plain language.
> When the evidence is inconclusive, say what would resolve it.

**AGENTS.md**

> Read the daily log before preparing the report. Keep the original log
> unchanged. For a requested export, use one row per site and include units.

When a file feeds another program, specify the exact format and check the
saved file. For example, "Write only the site ID to `site.txt`. For a log
entry of `Site ID: 004-B`, the file should contain `004-B` with no extra
text." If you need the original line, ask to copy it verbatim.

The console's instruction preview shows what loaded. See
[standard Markdown files](../../hosts/rust-daemon/README.md#standard-markdown-agent-files)
for priority, limits and protected writes. File contents cannot override owner
permissions. Upstream profile/token files are never required.

Start a chat, give it a concrete task, and watch the tool cards and run status.
Use Stop when needed. Save a useful fact to memory; review and edit it in Memory.
With Collaborate or Operate access, the agent can correct its own visible memories
using their exact IDs and current content. Existing tool selections need an explicit
permission update to enable this new tool; saving unrelated settings does not add it.
For corrections, search for the complete current record before updating it; a
context excerpt is not the full text. Save compact durable facts and preferences,
use Tasks for temporary progress, and review reusable procedures as skills.
Search results show when each note was saved. If notes disagree, the agent can
compare the dates, and a recorded replacement appears above the earlier
statement. The closest notes are offered even when none answers the question,
so the agent may still say it does not know.

To let the companion remove an obsolete saved fact, explicitly enable **Allow
removing saved facts** in its settings. This grants the optional `memory_remove`
tool; it does not remove anything when enabled. Other custom permissions stay
intact when you toggle this option, and unrelated settings saves preserve it.
Switching to a standard access profile clears the option until you enable it again.
The agent must search for the exact current record first. It can remove only one
of its own visible Fact records, and a changed or partial match is refused.
Existing tool approval rules apply. This removes the active saved record;
old chats, reflections, derived historical knowledge, receipts and backups may
still retain its content. It is not complete erasure or automatic consolidation.
Console deletion stays tied to the complete text shown when you open its
confirmation. If the agent changes that text, deletion is refused and Memory
refreshes. Review the current record and explicitly open Delete again; the
console does not retry or fall back to deleting by ID alone.
To combine overlapping saved facts, explicitly enable **Allow consolidating saved
facts** in Settings. The companion must search for the full current text of
two to eight of its own facts, then propose a compact summary. One approved
operation saves that new Fact and moves the originals to historical Reflections,
preserving their original text, IDs and citations. A changed source refuses the
whole batch; search again before proposing another batch. General memory search
can still return those historical notes. This reduces active facts, not storage,
and the summary still needs judgment about accuracy.

When your companion saves a fact, small differences in capitalization, spacing
or a final period usually reuse the original note. A different number, negation
or exception can change the meaning. To correct an existing fact, ask your
companion to replace it. A new note can leave the old one in place.

For a preference you want applied later, include the reason and any exception.
For example, “I prefer direct flights because long layovers hurt my knees,
unless the connection includes an overnight stay.” Conversation reviews work
in the language you write in and link each suggestion to your own words in that
turn. A replacement you did not ask for waits for you to confirm it.

“Don't save this” on a message keeps the turn out of automatic native capture,
learning and turn sync. “Don't save my last message” can withdraw the preceding
message in this chat from a pending review. Common phrases are caught before
anything is sent for review. If you put it another way, the review itself has to
recognize the request, and it can miss one. Neither phrase erases chat history,
completed reviews or an existing saved fact. Use the corresponding delete
control to remove an existing record.

A bounded synthetic acceptance also exercised one model-authored consolidation
of two dragonfruit-allergy facts and one fresh Spanish recall after a quiet
same-store restart with no tools. See the
[harness evidence](harness-acceptance.md); this single example is not a general
accuracy guarantee.

Explicit search now filters eligible records before its lexical result limit, so
stronger foreign matches cannot hide your matching facts. Search and recent reads
exclude hidden text in record IDs, content and tags before limiting results;
corrections refuse those records too. Native vector recall now applies
canonical-record, supplied search-option and tool-visibility checks before
its top matches, so foreign, hidden or removed records still in the index cannot crowd out
your vector-only match. Automatic context now uses this filtered index once per
run, with a five-second result deadline and lexical fallback. Remote embeddings
may add one configured embedding request per run. Choose
`ANIMAOS_RS_MEMORY_EMBEDDINGS=fastembed` for learned multilingual recall; initial
model loading may download public weights. A fixed English/Spanish learned
test verifies ranking and actual fact injection. General semantic quality and
third-party index coverage remain unverified. The native local-index fixture passes;
a custom index using the legacy fallback can only filter its existing shortlist.

The native vector cache now checks the exact saved text before reusing a vector.
A stale vector cannot influence semantic ranking after a correction; the current
fact remains available through lexical recall while reindexing is pending.
Older cache rows without a text fingerprint rebuild once using the selected
backend. A configured remote backend can make embedding requests during this
rebuild. This changes the derived cache, not your saved facts or citations.

Use Files to inspect the chosen workspace. Attach text or an image when useful;
vision requires a compatible model. Selected DOCX, PDF and XLSX attachments in
your own Windows web chat have bounded main-body, text-layer or stored-cell
extraction, with a visible outcome and the original download retained. PDF coverage
reports text pages without inferring scanned content. XLSX includes labeled hidden
sheets, literal unevaluated formulas and possibly stale cached values under strict
cell/text limits; it does not provide workbook calculations or visual fidelity. See
[document coverage and limits](documents.md). OCR and other Office formats remain
storage/download only.

Record a short WAV in the composer when microphone capture is supported. It stays
local until **Add recording** uploads it; **Discard recording** clears it. You can
also attach a supported WAV file. Uploaded WAVs can be explicitly transcribed through the
opt-in OpenAI Platform API into an editable preview. Use transcript appends to
your current draft; Send stays separate. This requires a server API key, not
ChatGPT subscription sign-in. Stop is local; remote inference/billing may
continue. See [selected audio and limits](voice.md).

To hear replies offline, go to **Settings → You and Anima → Voice**.
**Ming · Local** is the default (about 1.8 GB, GPU recommended). You can
switch to **Kokoro · Local** (95 MB, CPU). Download the selected model,
choose an English voice and select
**Preview**. In your own Web Chat, use **Read aloud** on a
saved reply. **Read replies aloud** opts into hearing answers after spoken
input. Browser speech stays available, and a separate OpenAI action requires
server setup and explicit consent to send text. See
[speech output and limits](speech-output.md).

Review tool permission requests in Approvals. Review saved mail drafts in Work and
calendar changes in Connections before sending or applying them. Configure a small schedule in Automations and inspect its
history. Schedules belong to the daemon, so they need that process running; a
closed browser is fine. An enabled, unclaimed one-time task can run after startup
if its due time passed while the daemon was off. Its original due time stays
visible after completion even though the task is disabled. A previously claimed,
interrupted action follows its recovery/review policy; inspect effects before retry.

A chat goal can wait for a change while you move on to another topic or close
the chat. For example, if a price is above your budget and a sale opens later,
the companion can give you the current price and arrange one read-only check at
opening time. It follows your initiative preference. Guided mode asks first.
For repeated checks, ask it to monitor the condition. A watch has a finite
check budget and needs the daemon running.

For an explicitly requested numeric watch, give the companion a public HTTPS
JSON source, the condition, and a deadline. For example, give it a catalog's
JSON price endpoint and ask to hear when the price is below 90 in the
catalog's currency. The companion confirms the saved source, condition, next
check, deadline and maximum checks. A watch makes at most 12 checks, with at
least five minutes between them and a deadline within 30 days.

The daemon reads the selected JSON field on each due check. A valid non-match
is silent. A match posts the observed number and source once in the original
chat and ends the watch. Neither outcome makes a model call. An unreadable
field or unavailable source stops the watch with a notice. Watches require
permission to fetch the source unattended. The first version reads a numeric
JSON field from an exact URL and requires the source to stay in the same
units. Redirects, signed-in pages and HTML price extraction are unsupported.

Open **Pending follow-ups** in the original chat to see why a check is waiting,
when it runs and how many checks it can make. **Cancel follow-up** stops that
watch. Unchanged checks stay quiet. Findings and the final budget-expiry
notice appear in the same chat. If the check fails or the daemon restarts
after claiming it, the chat also tells you when the check has stopped.

For an interrupted, failed or stopped run, inspect its Recorded actions alongside
the actual files or external service. Each action records a bounded argument and
result preview. Reported success means the tool handler reported success; it does
not mean the whole run completed. Reported failure can still leave partial effects.
Outcome unknown means an intent was recorded without a settled result: the action
may have happened, or may never have started. Previews marked shortened are partial.

With a configured control-plane store, the daemon saves the action intent before
dispatch and the reported result before model continuation. A storage failure
stops continuation. Without that store, receipts are temporary and explicitly
marked memory only. Receipts do not commit an interrupted conversation or resume
an action. A crash between the effect and saving its result can still leave an
unknown outcome. Inspect the effect before an explicit retry; scheduled work is
not automatically replayed. Older runs without receipts cannot be backfilled. A persisted unfinished schedule claim is disabled for review on recovery and reports an interrupted local outcome. Inspect the actual effect before explicitly resuming; that local record cannot prove whether an external action happened.

Browser dictation/read-aloud depends on browser speech support and permissions.
An unavailable microphone or speech API does not prevent typed chat. Enable
**Allow web search** in the companion's Settings for anonymous native search and
returned source links. Enable **Allow web page reads** separately to read a
selected URL. Network approvals still apply; neither option runs a request when
enabled. See [web research and source links](web-research.md) for setup and limits.
Choosing a standard access profile replaces custom tool grants.

## Check memory search status

In Memory, choose **Check memory search status** for a daemon-wide vector-index
snapshot. Index disabled or empty does not disable saved memory or lexical search.
Provider/model labels describe configuration, and disk cache configured does not
prove its latest write succeeded or that your saved memories are durable. Local
fixture checks use synthetic records, not your memories; they do not establish
semantic answer quality or provider reachability. No status check happens until
you click. If a previous request is still finishing, wait for it or reload; no
automatic retry or index rebuild runs. Your memory tabs, search and edits stay
separate from this status read.

## When the tool budget runs out

The tool budget counts rounds, so a parallel batch uses one round. The default
is eight. After the limit, Anima gets one final model turn with tools disabled to
report confirmed results and unfinished work. A zero-round setting allows only
that text reply. Stop, provider errors and failed action-record saves still end
the run. An empty, truncated or rejected wrap-up ends the run without a retry.
If the model prints the previous tool request as a bare `<tool_call>` function
block during wrap-up, Anima marks that reply incomplete. It never runs the text
as a command. A saved answer alone cannot establish that the task succeeded.

Those saved replies show **Tool limit reached** beneath the message, including
older replies after reopening a chat. Review the tool results and remaining work;
the notice does not establish that the task succeeded. It leaves the saved reply,
copy/read-aloud text and memory-save action unchanged.

Accepted wrap-ups carry `budgetWrapup: true` in message metadata. The original
tool permissions remain available for the next independent run.

After three consecutive single calls fail with the same canonical arguments and
error, Anima gives the model one internal hint to reconsider the approach or
explain the blocker. The hint adds no turn or tool action and preserves the real
error records. Changed attempts, successful calls and parallel batches reset the
streak. It is advisory; it does not prove that no partial effects occurred.

Three identical fresh single-call plain-text successes can also produce one
hint per streak. For example, the same command may repeatedly print a rejection
and still exit successfully. Anima compares complete inline output within the
same workspace, agent and run. The receipt for each call stays intact. Other
metadata, incomplete captures, changed results, recovery and parallel calls
reset the streak. Identical output alone cannot establish whether an action
had an effect. Necessary polling still works within the usual budget and Stop
controls.

Anima can also notice a repeating sequence of two to four single-call results
after three complete repetitions. It gives at most one cycle hint per run and
leaves every call and result intact, including necessary polling. The default
eight-round limit can reach the two-call threshold; longer sequences need an
already-configured higher limit. The advice adds no request or budget extension
and does not prove that work stopped making progress.
If the model requests a tool that is not configured, one valid single request
can receive a paired refusal and a chance to correct its approach within the
same round budget. The refused request executes nothing and creates no action
receipt. A second refusal, malformed request, reused call ID or mixed unknown
batch ends the run. Permissions remain unchanged. Collapsed chat cards count
tool requests; inspect their status and Recorded actions for execution evidence.

ChatGPT subscription requests can retry once after a classified transient gateway
error, before streaming begins. The retry keeps the same request and account;
auth, quota, schema, ambiguous transport and partial-stream failures do not retry.
An explicit `max_retries: 0` disables transport retries. Final budget wrap-ups
disable them too, including existing API-provider stream retries. A failed
attempt may still consume usage; the limit does not guarantee a billing ceiling.

## Connect only what you use

- Telegram: configure and pair through Connectors. The native daemon handles
  polling, delivery and recovery; no separate gateway is needed.
- Discord: check the bot token, open its invite link, configure permitted users
  or roles, then activate. Channel restrictions and a home channel are optional;
  mentions and threads keep separate conversations. Read the
  [Discord setup and recovery limits](discord.md).
- Gmail and Calendar: configure the Google OAuth app in Connectors → Google OAuth app, register the
  displayed callback URLs, then connect the account. The agent can then list
  messages and events. Email drafts wait in Work and calendar changes in
  Connections for your approval. See [Connected accounts](connected-accounts.md) for search.
- Drive: enable the Google Drive API, paste 1–16 file IDs or recognized links and
  consent. [Selected Drive setup](../../hosts/rust-daemon/README.md#selected-drive-files)
  explains broader Google readonly authorization versus Anima's selected IDs,
  filename-only search and Google Docs/plaintext reads. Disconnect is local;
  account-wide Google revocation can also affect Gmail and Calendar.

Community connectors are reviewed source compiled into the daemon, with full
host privileges and a rebuild. [Contribution boundaries](../../hosts/rust-daemon/CONNECTOR-CONTRIBUTING.md)
are explicit; there is no dynamic module installer or sandbox claim.

## Acceptance before everyday reliance

These checks are **not executed** by the local fixture gates. Perform them when
real service/account testing is authorized, using your own selected accounts:

1. Receive a real streamed model response and stop another run. Confirm the
   conversation and status agree after reconnecting the console.
2. Save a memory and workspace file. Restart the daemon during a quiet period;
   confirm identity, conversation, memory, file and connector state remain.
3. Allow one low-impact external action and verify its actual result. Reject a
   second action and verify it did not happen. Never infer delivery from a tool
   card alone.
4. Send/receive a message through the selected Telegram/Discord channel. Inspect
   unknown send outcomes before retrying. Telegram is at-least-once; Discord/mail
   uncertainty is not an exactly-once guarantee.
5. Read an allowed Drive text file, search its name, and try an unselected ID.
   The last request must be refused. Check unsupported formats are explained.
6. Fire a small schedule and inspect its history. After an interrupted external
   attempt, inspect side effects before making another attempt.
7. For hosted use, follow the [VPS acceptance checklist](../../deploy/vps/README.md#acceptance-checks-before-relying-on-it),
   including reboot and a stopped complete backup/off-site restore rehearsal.

Long-running means durable identity, memory, schedules, progress and recovery.
It does not mean a model process runs forever or an interrupted network action
can resume halfway through. The daemon must remain available, credentials must
be valid, and the owner must review uncertain effects.

For a workspace file, identify its relative path and the result you need.
The agent can use granted file tools or an installed reader through the
terminal. For a file selected in chat, see [file attachments](documents.md).

To save a generated report locally, open **Files**, refresh, select its text,
Markdown or CSV file, then choose **Download current file**. This explicitly
downloads current complete UTF-8 bytes up to 1 MiB; it preserves BOM/CRLF/empty
files and leaves the source unchanged. Preview and download can fail separately;
existing Files exclusions apply. It does not make assistant Markdown links
authoritative or create a persistent artifact. See [document/report use](documents.md).

## Memory after reconnect

After reconnecting or switching companions, Memory shows Loading while it reads fresh data. Old editable rows stay hidden until that read settles. A request finishing from the previous view cannot replace the current rows or evidence.

An edit or delete already submitted may still reach the daemon if you disconnect. The console does not retry it automatically. Reconnect and inspect the fresh list before taking another action; use Refresh when needed.

## Automations after an outage

If the daemon comes back outside an automation’s allowed hours, overdue automatic work waits for the next permitted window. It keeps the pending occurrence and uses the existing skip-missed policy when it runs. Repeated ticks do not create a catch-up burst.

**Run now** remains an explicit manual action and can run outside the window. Work already claimed continues through its normal lifecycle; closing the active-hours window does not stop an in-progress job.

## Preserve tasks after a read failure

If the companion could not read its saved task list, a task write saves nothing. It must successfully read the current list with `todo_read`, merge its changes, then write explicitly. Failed reads leave the saved bytes intact; Anima does not silently repair the list or replace it with an empty one.

A normally missing task file still reads as an empty list and supports the first save. Concurrent updates keep the existing conflict and merged-retry behavior. Owner task editing keeps its existing revision checks.

## Tasks while offline

Tasks pause while disconnected. Unsaved edits and new-task text stay visible read-only; reconnect checks the saved list. If its revision is unchanged, editing resumes with your draft. If it changed, your draft stays intact and Save remains disabled until you explicitly choose **Discard draft and load saved tasks**. Review any draft text you need before discarding it.

A save already submitted is not sent again automatically. The editor waits for that pending save to settle before allowing another save; reconnect checks current saved tasks without treating a lost response as rollback. Running-agent and concurrent-edit restrictions still apply.

## Swarm tasks across dispatches

A logical swarm member keeps the same saved task list when the coordinator resets its runtime for another dispatch. Different swarm/member owners keep separate lists. A new swarm is a new owner; this does not restore a swarm after a daemon restart or import task files left by older ephemeral runtime IDs.

Unread or malformed task files still block model writes until an explicit successful read and merge. Normal companion tasks keep their existing agent ownership and revision checks.

## Generic email

Connect a companion's IMAP/SMTP mailbox under **Connectors → Email** for inbox
previews and owner-approved drafts, or explicitly enable replies to authenticated
allowed senders. Setup sends no test email. See [generic email](email.md) for
server settings, the authentication prerequisite and interrupted-send recovery.
