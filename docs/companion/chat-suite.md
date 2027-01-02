# Conversation controls

Each direct web chat has **Model & thinking**, **Tools**, **Reports**, and **Share** controls above the conversation. These controls apply to the selected chat.

## Model and thinking

The composer model chip and Model & thinking panel set the primary model for this conversation. **Inherit** follows the companion's defaults. An explicit selection saves the provider, model and supported reasoning effort without changing those defaults. The panel lists available configured models and only offers reasoning efforts supported by the selected provider/model.

Selections apply when the next turn is durably admitted. A running turn keeps its admitted model; a queued turn resolves its selection when it starts. Helpers inherit that admitted model. Changing a selection does not change tool permissions, approvals or execution limits. Provider fallback behavior remains governed by the existing companion configuration.

Use `/model` to open the panel, `/model inherit` to restore inheritance, or `/model <provider> <model> [effort]` to request an explicit selection. Invalid or unavailable selections return an error.

## Interactive results and reports

Anima can use `show_result` to save a chart, comparison table, document, calculator, editable tracker or dashboard in the current owner chat. Results appear inline and survive reloads. **Pin report** keeps a result beside the chat on wide screens and below it on narrow screens. Pinning is durable. Anima can use `list_results` to find a result and read its current revision before updating it.

Charts support series toggles, comparison tables support filtering, and calculator inputs update a closed arithmetic expression locally. Documents render text or Markdown. Trackers have editable text, number and checkbox columns; dashboards combine up to eight charts, tables, documents, calculators or trackers. Dashboards cannot contain other dashboards. Save your tracker edits to keep them after reopening the conversation; unsaved changes remain local drafts. Calculator input changes stay local to the preview. The JSON export contains the saved structured result.

Try “Build a weekly project dashboard with a task tracker, a cost calculator and a progress chart,” then “Add an owner column to that tracker and keep my current entries.” Anima reads the current saved revision before refining the result. Save local edits before asking for a refinement so the companion can read them.

A result contains structured data and closed arithmetic. Generated JavaScript, executable HTML and embedded frames are unsupported. There are at most 32 saved results per chat, with a 32 KiB payload limit and a 256 KiB combined conversation result limit. Trackers allow 12 columns and 100 rows; their stable keys and typed cells are validated by the daemon.

Updates and pin changes use optimistic revisions. A stale update returns a conflict instead of overwriting a newer result. Request keys make retried saves idempotent. Results carry their source run and tool-call IDs and remain bound to the originating agent, conversation and clear generation. Clearing a chat removes its results.

## Second opinions

Second opinions are off by default. Turn them on under **Settings → Model and skills → Second opinion**. Your agent then puts a **Second opinion** button under a reply when a wrong answer would matter or it is unsure, such as money, health, legal or difficult technical questions. Greetings and routine answers get no button. The button does nothing until you select it, so offering one starts no extra model call. Spoken replies never offer one.

`/review [focus]` checks the latest saved answer at any time, even while the setting is off. The API can also select a saved answer by message ID.

Choose who gives the opinion in the same setting:

- **Same model** (default): the model this chat uses, with a clean start.
- **Another model**: one model you pick for every chat.
- **One of your agents**: that agent's own model and personality. It does not use its memory, knowledge or tools, and nothing is added to its chats.

A reviewer set for one chat through the API wins over this setting.

Every reviewer sees only the saved answer, its preceding owner prompt and bounded status summaries of recorded actions. This is limited evidence, not independent confirmation that an action succeeded. The same model can repeat its own mistakes, so choose another model or agent when you want a more independent check. Quoted content is treated as untrusted. The reviewer has no tools, does not run the answer again, and cannot modify the primary model or perform an action.

Review records show running, completed, failed, cancelled, unavailable or interrupted status. They support explicit cancellation. Each provider attempt has a 60-second deadline; at most two physical review attempts run concurrently, within the existing shared execution budgets. Findings are bounded. A restart marks unfinished reviews interrupted and does not replay them. Clearing or deleting the conversation cancels its review work. A completed review is advice, not an approval.

## Effective tools

The Tools panel and `/tools` show the tools selected by the execution path, their source, availability and approval policy. When idle, the list describes the next owner turn. During a turn, it uses that turn's admitted descriptor ceiling intersected with current grants and connection readiness. New grants do not expand a running turn; revocation can remove availability.

Approval policies can depend on arguments, and normal execution safeguards still apply. The display is informational. It does not grant authority. Connection entries expose labels and states without endpoints or credentials.

## Read-only sharing

Share creates a separate viewer grant for this conversation. The owner receives a non-secret link, viewer ID and secret. The secret is shown once; give the viewer their credentials separately. Opening the link requires those credentials. The viewer's browser must be able to reach this Anima installation; creating a grant does not configure hosting or network access.

Sharing requires durable daemon storage and an owner API key configured with `ANIMAOS_RS_API_KEY`. The owner web console asks for that key when required and holds it only in page memory. Viewer credentials use a separate transport and never authorize owner APIs.

Viewers see only user and assistant text, including future messages until revocation or a chat clear. Rejected revised drafts, tool output, internal metadata, attachments, private files, interactive results and review records are omitted. The viewer page has no owner bootstrap, composer, tools or execution controls. Secrets are sent in headers and persisted only as digests; they are not included in links. Revocation is checked on every read, including after a history load. Clearing the chat ends existing grants. Issue a new grant to restore access.

## Goal progress

Use **Goal progress** in an owner chat to follow work that spans turns. The companion can start a goal with `manage_chat_goal`. Starting a workflow or running a saved template after recording one open goal in the same turn links the new workflow to that goal. If a turn touches several goals, choose the right one yourself. Replaying an earlier workflow request never transfers it to another goal.

Choose **Link existing work** to attach a standalone job or a workflow owned by the same companion. A workflow already includes its step jobs. The Runs and Workflows views show the same timeline as chat. A link changes only the tracker. It does not approve, dispatch or retry anything, change an attempt budget or replace a scheduled check.

- **Original request** preserves the owner’s message when the goal began. Corrections change the current objective. For older goals without a recoverable first request the console shows that the original is unavailable.
- **Open decisions** include pending questions, approvals, and work that needs review. Answering a saved question after interruption leaves recovery under owner control. An answer is recorded once and does not certify the next step.
- **Checked results** come from recorded outcome checks, accepted job outputs and completed workflow tasks with matching saved results. An unfinished tool, a truncated result, a manual resolution or a pending job is never proof of success. After a daemon restart, chat outcome reports retain their evidence and return to **Needs review**. The timeline keeps the same run ID and stops counting the result as checked until the evidence is verified again.
- **Timeline** uses stable IDs for recorded attempts, tool receipts, decisions and steps. It shows up to 128 events, favoring open decisions and checked results. The companion sees the small goal summary through its existing tool. The owner timeline is separate from that context and from read-only conversation shares.

A chat can have one foreground goal. A later message cannot change a waiting goal through the goal tool. Use **Move to waiting** on the foreground goal first if needed, then **Resume goal** on the desired goal. These controls change goal status. Existing jobs and workflows have their own controls. Changing the goal revision invalidates checks tied to its prior revision.

Owner reads are bound to the companion, conversation generation and current workspace. `GET /api/agents/{agent_id}/goal-activity` lists goals with linked work for the owner's Work views. The SDK exposes this through `sessions.goalActivity`, alongside `sessions.goals` and `sessions.updateGoal`. An attachment supplies the chat generation and goal revision plus `link` with the item's kind (`job` or `workflow`), ID and current revision. A stale selection or attempted reassignment is refused.

## API and persistence

Owner routes are under `/api/agents/{agent_id}/sessions/{session_id}`:

| Suffix                 | Operations                                                                     |
| ---------------------- | ------------------------------------------------------------------------------ |
| `/model-preferences`   | GET effective selections; PATCH primary and/or reviewer                        |
| `/capabilities`        | GET effective tools and connection states                                      |
| `/goals`               | GET goals in this chat and their recorded progress                             |
| `/goals/{goal_id}`     | PATCH a goal or link existing work with clear generation and expected revision |
| `/results`             | GET saved results; POST a result with clear generation                         |
| `/results/{id}`        | PATCH pinned state with clear generation and expected revision                 |
| `/reviews`             | GET review records; POST a bounded review request                              |
| `/reviews/{id}/cancel` | POST explicit cancellation                                                     |
| `/shares`              | GET grants; POST a viewer name and required clear generation                   |
| `/shares/{id}`         | DELETE a grant                                                                 |

Viewer-only GET routes are `/api/shared/conversations/{share_id}` and `/api/shared/conversations/{share_id}/messages`. Viewer headers are rejected on other routes. Message pagination accepts only a cursor belonging to the authorized conversation.

The TypeScript SDK exports `ChatModels`, `ChatCapabilitiesClient`, `ChatResultsClient`, `ConversationSharesClient` and the separate `SharedConversationClient`.

Snapshot version 29 stores conversation preferences, results, reviews and viewer grants. Upgrading version 28 preserves the exact prior snapshot as `.pre-chat-suite.bak`. Older daemons refuse the newer format. Restore procedures must use the corresponding backup rather than rewriting its version field.

## Idle chat compaction

After a completed chat turn, the daemon checks the session after 20 seconds.
If estimated conversation usage reaches 70% of its history budget, the daemon
can summarize older turns in the background. It preserves the latest two
exchanges. Compacting before the window is full keeps the blocking compaction
before a reply rare. The existing auto-compaction setting, provider choice and usage
accounting apply. One idle summary runs at a time. An incoming run can start
during summarization and supersede the pending result.
