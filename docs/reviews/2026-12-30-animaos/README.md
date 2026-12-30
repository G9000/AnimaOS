# AnimaOS system review

30 December 2026 · Local working tree based on `b6684e71` · Product and architecture review

> **Implementation update.** This review and its diagrams capture the behavior before the seven approved changes. The [current owner guide](../../../apps/docs/src/content/docs/companion-workflows.mdx) covers local permissions, Plan, Archive, Delete, Reset, automation recipients and delivery receipts, and Steer. It also explains how to enable or revoke [Unrestricted mode](../../../apps/docs/src/content/docs/companion-workflows.mdx#work-without-approval-prompts) for one companion.

[Explore the 61 journeys](index.html) · [Open the 14-page print edition](system-map.pdf) · [Read the decision register](#decision-register)

**Keep the short setup and the simple main chat. Fix the points where the system changes an owner’s intent, loses the way back to a task or claims more than the evidence supports.** The most consequential failures occur when control passes between a folder and a local profile, a conversation and a queued run, a workflow and a job, or an internal record and an external service.

The interactive map opens offline in a browser. Its overview links to six example routes. Every journey shows its entry, scope, steps, limits, nearby features and source locations. Seventeen journeys also show how the route changes under 70 conditions. The tools view compares all 123 native tools in three presets. The evidence view indexes the 404 operations declared by the local daemon. Use the print edition if a file viewer displays the HTML source.

## What deserved a second look

| Owner expectation | Evidence from this checkout | Decision I recommend |
| --- | --- | --- |
| “Use my saved settings.” | A normal restart preserved Operate. A new profile importing the generated folder allowed commands and delegation that previously required a prompt. | Let folders describe a project. Confirm effective authority locally before first use. |
| “Plan this before acting.” | With Plan queued behind a busy turn, a later Do removed its instruction. That happened even when the later request returned HTTP 400. | Save intent with the accepted run. If planning promises a pause, enforce it before covered changes. |
| “Remove what you said you would.” | Reset returned an error after deleting a note. A different agent’s private note survived successful deletion in the owner export, even after restart. | Distinguish clear, reset, archive and erase. Verify each affected store and show what remains. |
| “Let me finish this.” | An accepted replacement could not close a goal with an exhausted rejected job. The 51st workflow was rejected after 50 finished. | Preserve the history, give owners a way to supersede failed work and bound active work separately. |
| “Send it to the right person, once.” | The service choice can resolve an approved group. The visible card can imply success before an external receipt. Both are code-path risks. | Bind a named audience and reconcile ambiguous delivery before another attempt. |

## The current system

```mermaid
flowchart TD
  Start["Tray, launcher or remembered owner"] --> Profile{"Local profile?"}
  Profile -->|New| Welcome{"Welcome"}
  Welcome -->|Set up| Setup["Folder and permissions → model check"]
  Welcome -->|Open| Resume["Inspect manifest → create missing agents"]
  Setup --> Chat["Select companion and conversation"]
  Resume --> Chat
  Profile -->|Returning| Chat
  Share["Viewer link"] --> View["Shared conversation only"]
  Chat --> Host["Rust daemon · authenticate, scope and admit"]
  Client["SDK, CLI, terminal UI"] --> Host
  Inbound["Approved inbound channel"] --> Host
  Tick["Schedule, job or account event"] --> Host
  Host --> Context["Admit instructions, history, memory, project and tools"]
  Context --> Model["Core runtime and configured model"]
  Model -->|Answer| Record["Persist answer, result and run state"]
  Model -->|Question| Person["Owner input"]
  Person --> Model
  Model -->|Action| Gate{"Tool scope, arguments and policy"}
  Gate -->|Ask| Review{"Owner decision"}
  Gate -->|Allow| Execute["Host dispatches the permitted operation"]
  Review -->|Allow| Execute
  Gate -->|Deny| Blocked["Refusal or stop"]
  Review -->|Decline| Blocked
  Execute -->|Observation| Model
  Execute -->|If delegated| Task["Helper, job or workflow"]
  Task -->|Evidence| Record
  Record -->|When requested| Verify["Check criteria and review"]
  Record -->|When configured| Report["Stage outbound report"]
  Report --> Receipt{"Provider acknowledgement?"}
  Receipt -->|Yes| Sent["Record confirmation for that destination"]
  Receipt -->|Uncertain| Check["Inspect the attempt before a repeat"]
```

The picture summarizes possible routes. A one-time reminder can fire without an ordinary model turn. A draft, a human checkpoint and a tool approval are different decisions. A background trigger has its own source restrictions. A direct reply can finish without any tools.

### Where to draw the boundaries

| Boundary | Current responsibility | Product consequence |
| --- | --- | --- |
| Installed app and launcher | [Supervisor](../../../hosts/anima/src/supervisor/control_api.rs) and [development entry](../../../tools/workspace-dev/src/main.ts) start or open the local service. The [single-owner VPS package](../../../deploy/vps/README.md) is a separate operator path. | Name the running host and selected execution target. A closed tab, sleeping host and stopped service have different effects. |
| Clients | [Web entry](../../../apps/web/src/app/AppEntry.tsx), [SDK](../../../packages/sdk/src/runs.ts), [CLI](../../../packages/cli/src/client.ts), [terminal UI](../../../packages/tui/src/session-api.ts) and [playground](../../../apps/playground/src/lib/owner-session.ts) submit or display work. | A client should reconnect to the original request and reflect authoritative state. A viewer is scoped to a shared conversation. |
| Daemon | [Run admission](../../../hosts/rust-daemon/src/routes/runs.rs), [tool scope](../../../hosts/rust-daemon/src/agent_runs/tool_scope.rs), [policy](../../../hosts/rust-daemon/src/state/approval_state.rs), [jobs](../../../hosts/rust-daemon/src/jobs.rs), [delivery](../../../hosts/rust-daemon/src/schedules/delivery.rs) and [persistence](../../../hosts/rust-daemon/src/app/persistence.rs) own side effects and durable records. | Enforce authority, ordering, cancellation and reconciliation here. The UI can explain the result. |
| Engine | [Rust core](../../../packages/core-rust/crates/anima-core/src/runtime.rs) builds requests and runs the model loop. The [harness](../../../packages/core-rust/crates/anima-harness/src/lib.rs) supports embedding. The [crate list](../../../Cargo.toml) also separates scheduling, memory, documents, processes, adapters, the Steward and swarms. | Keep host storage and HTTP details outside the reusable core. Approval and effect guarantees must survive model or client changes. |
| Data | The [workspace manifest](../../../hosts/rust-daemon/src/routes/workspace.rs), [control snapshot](../../../hosts/rust-daemon/src/state.rs), [history](../../../hosts/rust-daemon/src/app/persistence.rs#L576), memory, credentials and remote receipts have different lifecycles. | Specify exactly what survives folder changes, restart, disconnection, reset, deletion and export. A manifest cannot serve as a full backup. |

### The decision behind the navigation

The eight Settings pages are coherent for configuration. Trouble starts when day-to-day work is reachable only by knowing which setting contains its manager.

| Page | Keep here | Expose at the point of use |
| --- | --- | --- |
| You and the agent | Identity, purpose, voice, look and notifications | The active recipient, browser scope and precise consequences of destructive actions |
| Memory | Browse, fix, share and export stored facts | Why a fact was used, who owns it and a way to correct it |
| Permissions | Presets, exceptions, policy and the tool catalogue | The one missing permission, exact target and the smallest useful change |
| Connections | Accounts, selected sources, rooms, tool servers and bundles | Sender, audience, pending drafts, calendar changes and connection repair |
| Automations | Timing, rules, workflow templates and step configuration | A stable link to the actual run, current checkpoint and next due time |
| Work | Tasks, goals, jobs, files and drafts | Open the specific item, its parent and the valid next action |
| Model and skills | Models, helpers, fallbacks, evaluations, skills and learning | Whether this chat is using an override and where to accept or undo a lesson |
| System | Host, cost, logs, health, updates and workspace location | Which machine acted, what stopped and how to resume safely |

**Keep the models for different kinds of work separate.** A checklist, a timer and an approval need different transitions. The design opportunity is to connect the existing records with stable links and a common way to find outstanding decisions. One giant task list would hide which object actually authorizes the next action.

## Product choices worth debating

| Choice | What the current approach buys | Cost or risk | Recommendation |
| --- | --- | --- | --- |
| Plan as guidance or as a checkpoint | A model can answer small questions without ceremony. | The label can promise a stop the system does not enforce. | Keep explanations lightweight. Bind mode to each turn, then enforce review for multi-step changes or rename the mode to match guidance. |
| Folder portability or local trust | Import can recreate a roster quickly. | Recreating tools alone can grant more ordinary authority than the original owner selected. | Keep roster portability. Add a one-time local approval summary on import. |
| Central Inbox or independent queues | Feature-specific decisions preserve precise rules. | Owners cannot tell when they can leave. | Derive an attention list from those records. Route each action to the correct agent, object and revision. Keep optional suggestions distinct from blockers. |
| Focused chat or permanent panels | A quiet chat remains an approachable front door. | Removing a viewer without a replacement strands saved outputs. | Put a compact result link and any waiting-message cancellation on the original turn. Open details on demand. |
| Automatic retries or duplicate avoidance | Retry improves recovery from transient errors. | A missing acknowledgement may follow an actual send. | Reconcile by destination and attempt identity. Require a deliberate decision if the effect remains uncertain. |
| Historical acceptance or current validity | Restoring uncertain evidence conservatively avoids stale authority. | An owner’s previous decision can appear to have vanished. | Preserve the decision and separately show whether its evidence can still be verified. |

## What to change first

1. **Protect authorization and destructive actions.** Address 01-07 first. Start with the reproduced folder import, Plan, Reset and Delete failures. Test actual host state after a restart and an interrupted response. Exercise messaging with fake transports before any live evaluation.
2. **Make work finishable.** Resolve 08-15. Give a rejected final attempt a legitimate end state. Separate retention from concurrency. Open the exact workflow from every caller. Keep waiting reminders and other decisions discoverable. Preserve the interval anchor and current prompt revision.
3. **Make saved work retrievable and controls honest.** Address 16-27. Expose narrow permission repair, a stable result link, older pending checks and distinct historical decisions. Reuse authoritative mode, host and recipient labels. Retain the shorter onboarding sequence.

Start with three rehearsals from page 14 of the print edition. Compare two sample supplier quotes and recover the result after 21 later messages. Prepare a recurring meeting brief with a named destination and a lost acknowledgement. Import, reset and delete separate fictional agents while checking exactly which records survive. These are proposed acceptance checks. This review did not run all three scenarios end to end.

## Decision register

Each item links to the matching interactive entry. The observed condition and proposed change are separate. Priority reflects potential consequence and recovery difficulty. It does not estimate incident frequency.

### Protect intent, authority and data

#### [01 · A folder can reopen with stronger permissions](index.html#decision/01)

**Daemon.** I set up Operate, restarted the same profile, then imported its generated anima.yaml into a fresh profile. Command execution and delegation stayed on Ask after restart. Both became Allow after import. The manifest carries tool names without the original approval mode.

An owner can think the familiar name and folder preserve the same limits. The new profile can run ordinary commands or delegate without the prompts the owner selected. Independent safeguards still apply.

**Should a folder carry authority to another installation?** Treat the folder as a project description. Preview grants, require a local choice and default to asking when policy is absent. Keep an ordinary restart silent. Never import credentials or silently replace a same-name agent.

**Acceptance check.** Create each preset, restart and import on another profile. Compare effective policy before the first turn. Empty, legacy and conflicting manifests must never increase authority without a choice.

[CompanionSetup.tsx:542](../../../apps/web/src/components/onboarding/CompanionSetup.tsx#L542) · [workspace.rs:383](../../../hosts/rust-daemon/src/routes/workspace.rs#L383) · [workspace.rs:481](../../../hosts/rust-daemon/src/routes/workspace.rs#L481) · [workspace.rs:618](../../../hosts/rust-daemon/src/routes/workspace.rs#L618) · [workspace.rs:728](../../../hosts/rust-daemon/src/routes/workspace.rs#L728) · [approval_state.rs:172](../../../hosts/rust-daemon/src/state/approval_state.rs#L172) · [autonomy.rs:28](../../../hosts/rust-daemon/src/approvals/autonomy.rs#L28) · [permissions.rs:217](../../../hosts/rust-daemon/src/permissions.rs#L217) · [workspace_agent_yaml.rs:22](../../../hosts/rust-daemon/src/routes/workspace_agent_yaml.rs#L22)

#### [02 · A later message can change a queued Plan](index.html#decision/02)

**Daemon.** With a first reply held open, I queued a Plan and captured the next model request. The Plan instruction was present in the control. It disappeared after a later Do, even when that later request failed with HTTP 400 for a missing skill. The mode is shared with the session.

A user can be waiting to review a plan while the model receives ordinary instructions. No external action ran in this test. Independent tool approvals still apply.

**Is Plan a promise to stop before acting or a preference for how to answer?** Save mode and related instructions with each accepted run. Make rejected submissions side-effect free. If Plan promises review, enforce that gate in the host before changes. Otherwise name the option “Suggest a plan” and explain the limits.

**Acceptance check.** Hold A, queue Plan B, then accept or reject Do C. Reload, edit and resume. B must retain its own mode in the actual model request. Test read-only questions and single actions separately.

[ComposerMode.tsx:228](../../../apps/web/src/components/ComposerMode.tsx#L228) · [runs.rs:231](../../../hosts/rust-daemon/src/routes/runs.rs#L231) · [runs.rs:250](../../../hosts/rust-daemon/src/routes/runs.rs#L250) · [runs.rs:263](../../../hosts/rust-daemon/src/routes/runs.rs#L263) · [skills.rs:68](../../../hosts/rust-daemon/src/agent_runs/skills.rs#L68) · [approval_state.rs:305](../../../hosts/rust-daemon/src/state/approval_state.rs#L305) · [runtime.rs:61](../../../hosts/rust-daemon/src/skills/runtime.rs#L61)

#### [03 · Deleting an agent leaves private memory in export](index.html#decision/03)

**Daemon.** The Delete row promises removal of the agent’s memories. I added a unique private note, deleted its agent successfully and saw the agent disappear. The all-agent memory export still contained that note immediately and after a restart.

An owner can hand someone an export containing information they thought was erased. This test proves retention in the owner export. It does not establish disclosure to another agent or account.

**Does Delete mean removal from the directory, archival or erasure?** Offer distinct archive and erase actions. Explain exactly what survives, including shared facts, files, external stores and backup policy. Commit local erasure to all relevant stores and report any residue before declaring success.

**Acceptance check.** Seed private, shared and unrelated records. Delete a removable agent, restart and check roster, sessions, memory search, recall, index and exports. Verify the intended shared items and other agents survive.

[SettingsPanel.tsx:378](../../../apps/web/src/components/SettingsPanel.tsx#L378) · [mod.rs:2467](../../../hosts/rust-daemon/src/routes/mod.rs#L2467) · [lifecycle.rs:245](../../../hosts/rust-daemon/src/connectors/runtime/lifecycle.rs#L245) · [memory_export.rs:243](../../../hosts/rust-daemon/src/routes/memory_export.rs#L243)

#### [04 · Reset can partially erase the agent and then fail](index.html#decision/04)

**Console + daemon.** With one private core note, I clicked Reset in the built console. The same note appeared in core and recent memory. The two deletes returned 200 and 404. The note was gone, the browser said “not found” and the personality save never ran. A separate simulated 1,001-item page left one item untreated.

A failure can appear after a note has already gone. Success on a bounded page can leave other memories. The UI has no reliable summary of the remaining work.

**Should one confirmation trigger a series of independent destructive calls?** Make the daemon own a scoped reset. Preview affected counts, deduplicate by identity, cover all pages, preserve shared facts and make retries resumable. Show partial completion until the final check succeeds.

**Acceptance check.** Test a core note shared by the two views, over 1,000 private facts, a shared workspace SOUL.md and an injected failure midway. Retry, restart and compare counts, personality, chats and files.

[SettingsPanel.tsx:360](../../../apps/web/src/components/SettingsPanel.tsx#L360) · [ViewHarness.tsx:1284](../../../apps/web/src/ViewHarness.tsx#L1284) · [agents.rs:516](../../../hosts/rust-daemon/src/routes/agents.rs#L516) · [mod.rs:145](../../../hosts/rust-daemon/src/core_memory/mod.rs#L145) · [core_memory.rs:267](../../../hosts/rust-daemon/src/routes/core_memory.rs#L267) · [memory_edits.rs:469](../../../hosts/rust-daemon/src/routes/memory_edits.rs#L469)

#### [05 · A Telegram destination can be a group](index.html#decision/05)

**Source.** The automation editor selects the service. The scheduling tool describes a private destination. The host can resolve the first approved Telegram chat, which can be a group. A group report follows the group room path and may have no main-chat copy.

A permitted room is not necessarily the intended audience for a personal report. This is a code-path risk. No live message or disclosure was observed.

**Is authorizing a bot also consent to send every future report to that room?** Choose a named room per automation, visibly distinguish groups from private chats and bind its ID. Require another choice if that binding changes. Show the audience on previews and receipts.

**Acceptance check.** Configure one private chat and two groups in different orders. Save, reload, remove a destination and trigger again. Require an explicit choice whenever the exact destination is absent or changed.

[ViewHarness.tsx:2742](../../../apps/web/src/ViewHarness.tsx#L2742) · [AutomationEditor.tsx:513](../../../apps/web/src/components/automations/AutomationEditor.tsx#L513) · [tools.rs:1899](../../../hosts/rust-daemon/src/tools.rs#L1899) · [automations.rs:662](../../../hosts/rust-daemon/src/schedules/automations.rs#L662) · [schedules.rs:975](../../../hosts/rust-daemon/src/schedules.rs#L975) · [schedules.rs:1178](../../../hosts/rust-daemon/src/schedules.rs#L1178) · [inbound.rs:40](../../../hosts/rust-daemon/src/connectors/runtime/inbound.rs#L40)

#### [06 · A queued report can say it was sent](index.html#decision/06)

**Source.** The main-chat card can say a copy was sent based on the destination before the separate delivery record confirms it. Deferred sends and transport failures have their own states. Some uncertain Telegram failures can be retried. Discord has explicit inspection of uncertain sends.

The owner can rely on a report that is still waiting, or retry one that already arrived. A provider acknowledgement cannot establish that a person read it. No duplicate delivery was tested live.

**Which evidence justifies “sent”, and who decides whether to retry an uncertain send?** Bind the card to a destination-specific delivery receipt. Distinguish waiting, submitted, confirmed by provider, failed and unknown. Reconcile uncertainty or ask before a repeat that could duplicate an effect.

**Acceptance check.** Hold delivery outside its window, simulate acceptance with a lost response, restart the worker and inspect chat and history. Never claim confirmation early. Require evidence or an explicit decision before repeating an uncertain send.

[AutomationMessageCard.tsx:59](../../../apps/web/src/components/sessions/AutomationMessageCard.tsx#L59) · [AutomationMessageCard.tsx:294](../../../apps/web/src/components/sessions/AutomationMessageCard.tsx#L294) · [main_chat.rs:85](../../../hosts/rust-daemon/src/schedules/main_chat.rs#L85) · [deferred.rs:93](../../../hosts/rust-daemon/src/schedules/deferred.rs#L93) · [deferred.rs:136](../../../hosts/rust-daemon/src/schedules/deferred.rs#L136) · [delivery.rs:144](../../../hosts/rust-daemon/src/schedules/delivery.rs#L144) · [schedules.rs:306](../../../hosts/rust-daemon/src/routes/schedules.rs#L306) · [delivery.rs:254](../../../hosts/rust-daemon/src/connectors/runtime/delivery.rs#L254) · [workers.rs:401](../../../hosts/rust-daemon/src/connectors/runtime/workers.rs#L401) · [delivery.rs:188](../../../hosts/rust-daemon/src/connectors/discord/delivery.rs#L188)

#### [07 · Steer can resubmit work that already started](index.html#decision/07)

**Daemon + handler.** Steer stops the waiting item, then submits a new request under a new key. A finished run returned HTTP 202 with completed state. An isolated client handler issued a new send for running, completed and cancelled responses. A second click could get another key.

The original could already have acted by the time the replacement arrives. This demonstrates a duplicate-submission path, without showing a repeated external effect.

**Should Steer transfer one queued intent or create another turn?** Convert only a still-queued item on the server in one state transition. Feed the same stable intent key through retries. Report that it already started if the state changed.

**Acceptance check.** Race promotion against Steer, double-click, drop the response and retry. Observe exactly one accepted intent. Running or completed work must open its current state without a second send.

[useSessionCommands.ts:202](../../../apps/web/src/hooks/useSessionCommands.ts#L202) · [runs.ts:271](../../../packages/sdk/src/runs.ts#L271) · [runs.rs:581](../../../hosts/rust-daemon/src/routes/runs.rs#L581) · [useSessionCommands.test.tsx:891](../../../apps/web/src/hooks/useSessionCommands.test.tsx#L891) · [run_stop.rs:200](../../../hosts/rust-daemon/src/state/run_stop.rs#L200)

### Make work finishable

#### [08 · A rejected final attempt can trap the whole goal](index.html#decision/08)

**Daemon.** I requested changes on the last attempt of a linked job. Retry, cancel and a second review each returned 409. I accepted a linked replacement. Completing the parent goal still returned 409 because the original job was neither accepted nor cancelled.

A goal can have the requested output and no legitimate way to close successfully. Adding another job consumes budget without resolving the old decision.

**How should an owner retire an unsatisfactory attempt without rewriting history?** Add a reasoned “Supersede” or “Close without success” decision. Retain the rejected output, review, costs and link to the replacement. Recompute the parent’s completion condition from required jobs.

**Acceptance check.** Reject the last attempt, authorize and accept a replacement, resolve the original and close the goal. Confirm the activity log still shows both attempts and the full budget cost.

[AgentRuns.tsx:549](../../../apps/web/src/components/AgentRuns.tsx#L549) · [WorkspaceGoals.tsx:310](../../../apps/web/src/components/WorkspaceGoals.tsx#L310) · [jobs.rs:350](../../../hosts/rust-daemon/src/jobs.rs#L350) · [jobs.rs:391](../../../hosts/rust-daemon/src/jobs.rs#L391) · [jobs.rs:499](../../../hosts/rust-daemon/src/jobs.rs#L499) · [goals.rs:251](../../../hosts/rust-daemon/src/jobs/goals.rs#L251)

#### [09 · Finished workflows can prevent all new starts](index.html#decision/09)

**Daemon.** I finished 50 workflows in an isolated workspace. The 51st returned HTTP 409 for exhausted workflow history with no work running. Source also caps job history at 200 and goal history at 50. I reached the workflow limit only.

Ordinary use or an account rule can consume a lifetime allowance. Waiting for a free worker will not repair full history.

**Should storage retention decide whether the next task can start?** Separate active concurrency from historical retention. Offer a bounded archive or compaction path. Retain essential receipts, references and event deduplication keys, and explain capacity before a trigger is lost.

**Acceptance check.** Run at least 51 sequential workflows and trigger an account rule across the boundary. Repeat the same source event. A new event starts once, prior receipts remain retrievable and the replay cannot start another run.

[workflows.rs:19](../../../hosts/rust-daemon/src/jobs/workflows.rs#L19) · [workflows.rs:127](../../../hosts/rust-daemon/src/jobs/workflows.rs#L127) · [jobs.rs:16](../../../hosts/rust-daemon/src/jobs.rs#L16) · [jobs.rs:304](../../../hosts/rust-daemon/src/jobs.rs#L304) · [goals.rs:210](../../../hosts/rust-daemon/src/jobs/goals.rs#L210) · [account_workflows.rs:685](../../../hosts/rust-daemon/src/account_workflows.rs#L685)

#### [10 · “Open workflows” lands on a page without workflows](index.html#decision/10)

**Console.** At desktop and phone widths I followed Project → Workflows → Preview → Open original agent’s workflows. The browser went to #/work, without the workflow controls. Opening #/automations/steps showed the controls. The account-rule path and some tool guidance also point toward Work.

Owners lose the exact record at the moment they need to approve, resume or inspect it. They must know which other Settings page contains it.

**Should a workflow be found by its owner, its trigger or the work it created?** Give every workflow one destination by owner and ID. Open that record from Project, a rule, a job or chat. Keep the editor under Automations if desired. Let Back return to the caller.

**Acceptance check.** Open the same running and finished workflow from projects, account rules and chat at 390 and 1280 pixels. Verify owner, exact record, permitted actions and Back. Reject a revoked link clearly.

[ProjectHome.tsx:246](../../../apps/web/src/components/projects/ProjectHome.tsx#L246) · [ConnectedAccountsPanel.tsx:716](../../../apps/web/src/components/connected-accounts/ConnectedAccountsPanel.tsx#L716) · [WorkPage.tsx:52](../../../apps/web/src/pages/WorkPage.tsx#L52) · [ViewHarness.tsx:2762](../../../apps/web/src/ViewHarness.tsx#L2762) · [WorkspaceWorkflows.tsx:509](../../../apps/web/src/components/WorkspaceWorkflows.tsx#L509) · [workflows.rs:57](../../../hosts/rust-daemon/src/tools/workflows.rs#L57)

#### [11 · A workflow task offers actions its parent owns](index.html#decision/11)

**Daemon + source.** A completed child task appears in the regular jobs response. Generic job controls include review actions. A direct review of that child returned HTTP 409 and directed me to use the workflow. The host guard is correct.

The console invites an action it cannot finish. Retrying it cannot advance the parent workflow.

**Can the same execution appear in several places with different owners of its actions?** Keep the child visible for evidence. Show the parent and step, replace inapplicable actions with “Open workflow” and leave standalone job controls intact.

**Acceptance check.** Create one independent job and one workflow task. Inspect both before, during and after completion. Only valid actions should appear. Follow the child link to the owning step without losing evidence.

[AgentRuns.tsx:444](../../../apps/web/src/components/AgentRuns.tsx#L444) · [AgentRuns.tsx:549](../../../apps/web/src/components/AgentRuns.tsx#L549) · [AgentRuns.tsx:654](../../../apps/web/src/components/AgentRuns.tsx#L654) · [jobs.rs:170](../../../hosts/rust-daemon/src/jobs.rs#L170) · [jobs.rs:358](../../../hosts/rust-daemon/src/jobs.rs#L358) · [jobs.rs:480](../../../hosts/rust-daemon/src/jobs.rs#L480) · [jobs.rs:901](../../../hosts/rust-daemon/src/jobs.rs#L901) · [workflows.rs:464](../../../hosts/rust-daemon/src/jobs/workflows.rs#L464)

#### [12 · A reminder waiting for you also appears under Done](index.html#decision/12)

**Console + source.** A due reminder said “Needs you” in chat and appeared under Done in Automations with “Waiting for you” in the detail. No Inbox button followed me there. The grouping follows whether it fired. The host can retire an eligible disabled occurrence after 24 hours without acknowledgement.

An important reminder can disappear from the active list while the person still owes a response. A historical card can also lose its visible body.

**Does Done describe the timer or the person’s decision?** Use Due, Snoozed, Acknowledged and Dismissed for the person’s state. Show the trigger separately. Keep unacknowledged occurrences visible until a documented expiry or explicit action.

**Acceptance check.** Fire once, navigate away, snooze, restart, advance beyond 24 hours, acknowledge from a second tab and reopen. The list, Inbox, history and chat should agree on what still needs action.

[AutomationMessageCard.tsx:185](../../../apps/web/src/components/sessions/AutomationMessageCard.tsx#L185) · [automation-cards.ts:147](../../../apps/web/src/lib/automation-cards.ts#L147) · [automation-cards.test.ts:110](../../../apps/web/src/lib/automation-cards.test.ts#L110) · [AutomationsPage.tsx:178](../../../apps/web/src/pages/AutomationsPage.tsx#L178) · [AutomationsPage.tsx:427](../../../apps/web/src/pages/AutomationsPage.tsx#L427) · [schedules.rs:1468](../../../hosts/rust-daemon/src/schedules.rs#L1468)

#### [13 · The Inbox sees only some decisions](index.html#decision/13)

**Source.** The header counts off-screen approvals, Telegram pairing or problems and pending lessons. Other surfaces own questions, workflow checkpoints, job reviews, drafts, calendar changes, checked outcomes and due reminders. The header can vanish when its subset is empty.

There is no dependable answer to “Can I walk away?” A badge on one page does not tell an owner what blocks another agent or a background run.

**Is Inbox a list of exceptions or the owner’s complete list of pending decisions?** Make it a derived list of actionable records with owner, age, reason and deep link. Keep the decision on the original versioned object. Separate blocking decisions from optional suggestions, with an explicit agent scope.

**Acceptance check.** Leave one item of each kind pending, switch agents, reconnect and resolve in a second tab. Count each once, explain the scope, keep in-view decisions easy to find and reject a stale action.

[needs-you.ts:45](../../../apps/web/src/lib/needs-you.ts#L45) · [useNeedsYou.ts:62](../../../apps/web/src/hooks/useNeedsYou.ts#L62) · [NeedsYouPanel.tsx:161](../../../apps/web/src/components/inbox/NeedsYouPanel.tsx#L161) · [ViewHarness.tsx:2488](../../../apps/web/src/ViewHarness.tsx#L2488) · [WorkspaceShell.tsx:989](../../../apps/web/src/components/WorkspaceShell.tsx#L989)

#### [14 · Saving a name can move the next interval](index.html#decision/14)

**Daemon + source.** A name-only API patch kept the original due time. The editor sends the prompt and active hours too. Replaying that shape with unchanged timing moved an hourly automation’s next run by about 2.6 seconds, exactly the elapsed interval since creation.

Renaming shortly before the due time can push a check out by nearly a whole interval. I tested intervals, without drawing conclusions about cron timing.

**Which edits should deliberately restart a clock?** Send changed fields only. Compare the normalized trigger on the host and preserve its original anchor when timing is unchanged. Preview the new due time for deliberate timing changes.

**Acceptance check.** Rename just before an hourly occurrence, edit its prompt, reload and check next due. Change the interval once, verify one recalculation, then repeat the identical save. Test time zones and daylight changes separately.

[AutomationsPage.tsx:116](../../../apps/web/src/pages/AutomationsPage.tsx#L116) · [AutomationsPage.test.tsx:559](../../../apps/web/src/pages/AutomationsPage.test.tsx#L559) · [automations.ts:241](../../../packages/sdk/src/automations.ts#L241) · [schedules.rs:121](../../../hosts/rust-daemon/src/routes/contracts/schedules.rs#L121) · [automations.rs:1114](../../../hosts/rust-daemon/src/schedules/automations.rs#L1114) · [automations.rs:1140](../../../hosts/rust-daemon/src/schedules/automations.rs#L1140) · [timing.rs:299](../../../hosts/rust-daemon/src/schedules/timing.rs#L299)

#### [15 · A side question can see text you already edited](index.html#decision/15)

**Daemon.** I edited a waiting message and asked a side question with /btw. The local model received the original text in the side request. The main turn used the edited version. The original is legitimately retained for replay checks.

An owner can remove sensitive or wrong wording and still send it as context for the side answer. I captured the discrepancy with fictional text on a local model endpoint.

**Which version is current for model context?** Resolve the effective text once for every model-facing snapshot. Retain the original only where needed for audit and duplicate detection. Show the source turn and revision beside a side answer.

**Acceptance check.** Queue text with a unique marker, edit away that marker, ask aside, then run it. Inspect both model requests and verify the marker is absent. Replaying the original client key must still deduplicate.

[queue_controls.rs:144](../../../hosts/rust-daemon/src/agent_runs/queue_controls.rs#L144) · [attachments.rs:199](../../../hosts/rust-daemon/src/agent_runs/attachments.rs#L199) · [side_questions.rs:100](../../../hosts/rust-daemon/src/agent_runs/side_questions.rs#L100) · [runs.rs:202](../../../hosts/rust-daemon/src/routes/contracts/runs.rs#L202)

#### [16 · Repairing one tool points at 18 permissions](index.html#decision/16)

**Console + daemon.** In the live test console, Operate showed create_workflow as unavailable. “Review tool access” focused Connected work, with 6 of 18 enabled. Its group switch also covers mail, calendar edits and automations. A narrower workflow option exists below.

An owner trying to start one workflow could enable unrelated capabilities and switch to Custom. The navigation itself grants nothing. Provider scopes and dispatch checks still apply.

**What is the smallest change that can satisfy this request?** Open the narrow workflow control first, explain any paired grants, preview additions and removals and recheck the same chat after saving. Offer the larger group as a separate explicit choice.

**Acceptance check.** Follow Repair for each unavailable tool. Verify the first proposed change excludes unrelated grants. Cancel and compare exact grants. Apply the small change and verify the new chat scope.

[ChatReadiness.tsx:372](../../../apps/web/src/components/ChatReadiness.tsx#L372) · [CustomPermissions.tsx:251](../../../apps/web/src/components/settings/CustomPermissions.tsx#L251) · [CustomPermissions.tsx:390](../../../apps/web/src/components/settings/CustomPermissions.tsx#L390) · [CustomPermissions.tsx:476](../../../apps/web/src/components/settings/CustomPermissions.tsx#L476) · [CustomPermissions.tsx:566](../../../apps/web/src/components/settings/CustomPermissions.tsx#L566) · [SettingsPanel.tsx:1031](../../../apps/web/src/components/SettingsPanel.tsx#L1031)

#### [17 · Saved reports have no matching chat entry point](index.html#decision/17)

**Console + source.** The show_result descriptor promises a pinned, editable display beside chat. The console intentionally excludes that panel. With a pinned fixture, opening and reloading the conversation made zero result requests and showed no report title. Projects can still reference saved results. Files have a separate preview.

An agent can truthfully report a successful save and give the owner instructions that cannot work. The user has to know a different route to find it.

**Should chat expose a saved object directly, or should the tool stop promising this interaction?** Keep chat simple. Place an “Open result” link on the saving turn with revision and a small, on-demand viewer. Until that works, constrain the tool description and responses to reachable actions.

**Acceptance check.** Save a comparison, close chat, reload, find it from the original message and the project. Update a tracker concurrently and verify a stale revision cannot overwrite edits. No persistent side panel is required.

[chat-suite.md:15](../../../docs/companion/chat-suite.md#L15) · [chat_results.rs:59](../../../hosts/rust-daemon/src/tools/chat_results.rs#L59) · [tool_scope.rs:204](../../../hosts/rust-daemon/src/agent_runs/tool_scope.rs#L204) · [ViewHarness.test.tsx:1043](../../../apps/web/src/ViewHarness.test.tsx#L1043) · [ProjectSourcePicker.tsx:59](../../../apps/web/src/components/projects/ProjectSourcePicker.tsx#L59) · [WorkspaceArtifactPreview.tsx:300](../../../apps/web/src/components/artifacts/WorkspaceArtifactPreview.tsx#L300)

#### [18 · An older checked task can lose its review card](index.html#decision/18)

**Isolated handler.** A cold session requests 20 recent runs. With an older message still loaded, the isolated transcript builder showed its outcome with 19 newer runs, lost it with 20 and restored it when supplied all runs. Fetching older messages does not itself fetch their outcome records.

Execution evidence can still exist on the server while the person cannot see the associated review in that conversation. This does not prove data loss.

**Should a pending decision expire merely because chat continued?** Fetch the runs referenced by visible messages and independently query outstanding reviews. Resolve a direct run link without depending on the recent page. Keep historical fetching bounded.

**Acceptance check.** Create a pending check, send 21 later messages, reload in another browser and navigate from the message, search and Inbox. All three should recover the same current review exactly once.

[useSessionRuns.ts:7](../../../apps/web/src/hooks/useSessionRuns.ts#L7) · [useSessionRuns.ts:60](../../../apps/web/src/hooks/useSessionRuns.ts#L60) · [transcript.ts:890](../../../apps/web/src/lib/transcript.ts#L890) · [runs.rs:529](../../../hosts/rust-daemon/src/routes/runs.rs#L529) · [events.rs:343](../../../hosts/rust-daemon/src/live/events.rs#L343)

#### [19 · Restart changes the meaning of an accepted check](index.html#decision/19)

**Source.** Restoration moves criteria met, awaiting-owner and accepted outcomes into Needs review. The refresh path revalidates a narrower set that excludes Needs review. Acceptance requires Awaiting owner. The visible refresh button need not restore an actionable review.

Fresh evidence deserves rechecking, yet an owner may see a past decision apparently disappear. Repeating the original task to recover the card could repeat an external action.

**Can the system preserve what I approved and tell me separately whether that evidence is still current?** Keep an immutable historical receipt and a separate current verification state. Offer a read-only recheck with reasons and an explicit path to a new decision. Never silently restore old authority.

**Acceptance check.** Accept an outcome, restart with unchanged evidence, repeat with changed evidence and then with evidence unavailable. Preserve the decision history, differentiate each case and perform no original side effect.

[ledger.rs:1415](../../../hosts/rust-daemon/src/runs/ledger.rs#L1415) · [runtime_tests.rs:285](../../../hosts/rust-daemon/src/outcomes/runtime_tests.rs#L285) · [mod.rs:792](../../../hosts/rust-daemon/src/outcomes/mod.rs#L792) · [mod.rs:807](../../../hosts/rust-daemon/src/outcomes/mod.rs#L807) · [OutcomeStatus.tsx:168](../../../apps/web/src/components/sessions/OutcomeStatus.tsx#L168) · [OutcomeStatus.tsx:378](../../../apps/web/src/components/sessions/OutcomeStatus.tsx#L378)

### Make scope and labels predictable

#### [20 · A new Operate agent is labelled Custom](index.html#decision/20)

**Console + daemon.** The real test directory showed “Custom access” for a freshly created Operate agent. It infers the name from older Observe, Collaborate and Operate sets of 17, 30 and 52 tools. The daemon returned 23, 62 and 78 configured tools for the three current presets. Permissions can read the actual mode.

Owners can think the system changed their grants. The mismatch is in the label and is separate from the actual authority change on a fresh import.

**Should clients reconstruct permission modes from tool names?** Use the authoritative mode and effective policy everywhere, with an explicit label for genuinely custom or inherited access. Version compatibility logic for older hosts.

**Acceptance check.** Compare setup, Agents, Permissions and chat readiness for every preset, a customized agent and a helper. Verify mode labels agree while the individual tool counts can legitimately differ.

[AgentsView.tsx:106](../../../apps/web/src/components/AgentsView.tsx#L106) · [AgentsView.tsx:142](../../../apps/web/src/components/AgentsView.tsx#L142) · [agent-access.ts:209](../../../apps/web/src/lib/agent-access.ts#L209) · [SettingsPanel.tsx:825](../../../apps/web/src/components/SettingsPanel.tsx#L825) · [permissions.rs:141](../../../hosts/rust-daemon/src/permissions.rs#L141) · [agent-access.ts:178](../../../apps/web/src/lib/agent-access.ts#L178)

#### [21 · Chat with a helper opens a different agent](index.html#decision/21)

**Console.** I selected “Chat with Retained helper” in a fixture containing an inactive helper. The main composer said “Message Anima”. The directory offers the action, but normal selection falls back to a standalone companion.

A person may send instructions to the wrong recipient. The guard against resuming an ineligible helper is useful. The misleading button creates the problem.

**Can a retained helper be contacted directly?** Replace the action for an ineligible helper with “View parent work” or explain why it is unavailable. Confirm the selected identity before enabling a new send.

**Acceptance check.** Test active and expired helpers, agents, the Steward and a removed parent. The visible recipient must match the action, or the UI must explain the alternative before sending.

[WorkspaceShell.tsx:911](../../../apps/web/src/components/WorkspaceShell.tsx#L911) · [AgentsView.tsx:127](../../../apps/web/src/components/AgentsView.tsx#L127) · [active-agent.ts:22](../../../apps/web/src/lib/active-agent.ts#L22) · [ViewHarness.tsx:389](../../../apps/web/src/ViewHarness.tsx#L389)

#### [22 · Workspace preview can recommend the wrong credential](index.html#decision/22)

**Source.** Import preview folds all agents into one configured flag, using summaries that omit the separate ChatGPT sign-in status. Providers without a key requirement can appear configured before a server answers. The warning suggests adding a key.

One unavailable secondary agent can imply everyone is offline. People using a subscription or a local server may search for a key they do not need.

**What does readiness mean before the first reply?** Show readiness per affected agent. Separate known configuration, active sign-in, local server reachability and a tested reply. Give the exact repair path and retain the option to open offline.

**Acceptance check.** Preview a mixed roster with signed-in ChatGPT, a stopped local endpoint, a missing provider key and one valid override. Each row should name its own remedy without asking for unrelated credentials.

[mod.rs:3063](../../../hosts/rust-daemon/src/routes/mod.rs#L3063) · [workspace.rs:191](../../../hosts/rust-daemon/src/routes/workspace.rs#L191) · [runtime_model.rs:456](../../../hosts/rust-daemon/src/runtime_model.rs#L456) · [ResumeCard.tsx:42](../../../apps/web/src/components/onboarding/ResumeCard.tsx#L42) · [useModelChoice.ts:96](../../../apps/web/src/components/onboarding/useModelChoice.ts#L96)

#### [23 · The simple chat hides waiting-message controls](index.html#decision/23)

**Source.** A pre-send hint says “Sends next”. After submission, the queued label, inline Cancel and waiting editor depend on Show work, which defaults off. A queued prompt can look like ordinary sent history during a long reply.

A person may stop the active reply while intending to cancel a later message, or send a correction twice. The minimal chat is worth keeping.

**Which information is essential even with technical detail turned off?** For a message still waiting behind another run, keep a small “Waiting · Cancel” action. Delay it briefly to avoid flashing on normal sends. Keep tool traces and queue ordering behind Show work.

**Acceptance check.** Hold an active answer, queue a second on mobile in the default view and cancel only that message. Verify the first finishes normally. Fast replies should add no persistent clutter.

[appearance-preferences.ts:113](../../../apps/web/src/lib/appearance-preferences.ts#L113) · [RunActivity.tsx:395](../../../apps/web/src/components/sessions/RunActivity.tsx#L395) · [ConversationControls.tsx:179](../../../apps/web/src/components/sessions/ConversationControls.tsx#L179) · [ChatScreen.tsx:1975](../../../apps/web/src/components/ChatScreen.tsx#L1975) · [run_stop.rs:200](../../../hosts/rust-daemon/src/state/run_stop.rs#L200)

#### [24 · System can misstate where a command runs](index.html#decision/24)

**Source.** System says commands run in the workspace and execution on another machine or in a sandbox is unavailable. Specific permissions and the host support separate operator-configured local, Docker and SSH targets. Ordinary workspace commands are still local by default. The repository also includes a separate single-owner VPS package. Its current deployment has not been verified.

An owner may confuse where Anima lives with where an individual action executes. An available adapter does not prove a target is configured.

**Which location should I be able to verify before I approve this call?** Show the actual host, workspace root and configured execution targets separately. Put the chosen target on any relevant approval and receipt. Keep absent infrastructure out of the primary flow.

**Acceptance check.** Compare an empty setup with a named local and isolated remote test target. Verify System, Permissions, the action preview and receipt agree. Unavailable targets must fail without a silent fallback.

[SystemPage.tsx:90](../../../apps/web/src/pages/SystemPage.tsx#L90) · [SystemPage.tsx:124](../../../apps/web/src/pages/SystemPage.tsx#L124) · [CustomPermissions.tsx:421](../../../apps/web/src/components/settings/CustomPermissions.tsx#L421) · [execution.rs:6](../../../hosts/rust-daemon/src/tools/execution.rs#L6) · [README.md:3](../../../deploy/vps/README.md#L3) · [README.md:13](../../../deploy/vps/README.md#L13)

#### [25 · Changing everyone’s folder lives inside Add agent](index.html#decision/25)

**Source.** Embedded setup offers a workspace folder change. The confirmation correctly explains that it affects all agents and does not move files. The entry point is underneath creation of one companion.

A workspace owner looking for storage settings may never find it. A person adding one agent might assume the change applies to that agent alone.

**Is changing the shared root part of creating a companion?** Place the primary action beside the current folder in System. Link to it from setup with the affected agent count, file behavior and a return path. Keep the existing confirmation.

**Acceptance check.** Start from System and from Add agent with two existing agents. Preview and cancel, then change a disposable workspace. Verify both resolve the new root while original files stay in place.

[CompanionSetup.tsx:435](../../../apps/web/src/components/onboarding/CompanionSetup.tsx#L435) · [WorkspaceFolderChange.tsx:174](../../../apps/web/src/components/onboarding/WorkspaceFolderChange.tsx#L174) · [SystemPage.tsx:116](../../../apps/web/src/pages/SystemPage.tsx#L116)

#### [26 · The same word Reset means opposite things](index.html#decision/26)

**Source.** The slash command /reset aliases /clear. Its description says it clears the main chat and keeps memories. Reset in Manage agent clears personality and agent memories while keeping chats. Separately, /new means return to the main chat.

Instructions such as “reset it” can lead a person to erase exactly what they wanted to keep. A persistent main chat is a valid choice, but the verbs obscure the object.

**Can every irreversible action name the object it changes?** Use “Clear main chat”, “Reset personality and memory” and “Delete agent” consistently. Keep old slash aliases as compatibility prompts with explicit consequences. Distinguish Home from creating a fresh thread.

**Acceptance check.** Use /reset from a side thread and choose Reset in Manage agent. Before confirmation, each must name the exact target, what stays and what is removed. Cancelling changes nothing.

[slash-commands.ts:56](../../../apps/web/src/lib/slash-commands.ts#L56) · [slash-commands.ts:87](../../../apps/web/src/lib/slash-commands.ts#L87) · [slash-commands.ts:91](../../../apps/web/src/lib/slash-commands.ts#L91) · [SettingsPanel.tsx:360](../../../apps/web/src/components/SettingsPanel.tsx#L360) · [SettingsPanel.tsx:378](../../../apps/web/src/components/SettingsPanel.tsx#L378)

#### [27 · The product guide describes a different first run](index.html#decision/27)

**Source.** The product brief still lays out four onboarding steps beginning with a model and ending with voice. The implemented welcome has two paths. New setup asks for folder and permissions, then model. Later offers and voice settings handle the rest.

A reviewer using the written brief could reintroduce friction or mark the intended design as missing. A complete visual style check cannot resolve conflicting product promises.

**Which user journey is the reference when instructions, screenshots and tests disagree?** Keep the shorter setup. Document one current route and its acceptance criteria beside the test, with a separate proposal section for alternatives. Check that help and tool descriptions point to real controls.

**Acceptance check.** Trace the published setup guidance on a fresh install and a returning profile. Each named control and step should exist. Check the guided route when changing navigation or tool descriptions.

[PRODUCT.md:27](../../../apps/web/PRODUCT.md#L27) · [CompanionSetup.tsx:42](../../../apps/web/src/components/onboarding/CompanionSetup.tsx#L42) · [CompanionSetup.tsx:515](../../../apps/web/src/components/onboarding/CompanionSetup.tsx#L515) · [useFirstChat.ts:49](../../../apps/web/src/hooks/useFirstChat.ts#L49) · [onboarding-transport.acceptance.ts:45](../../../apps/web-e2e/src/console/onboarding-transport.acceptance.ts#L45)

## Verification and interpretation

The review used an already modified local checkout. Other work continued while it ran. The console was rebuilt and the browser and design checks were repeated after the source changed. The findings describe the local behavior observed on 30 December 2026, based on commit `b6684e71b0893c38bc8171d6f952b704fbd07d24` with uncommitted changes. They are not release or deployment claims.

| Evidence | Result and limits |
| --- | --- |
| Current console | The web build completed. The standard offline Edge suite passed 188 tests. Seven special release cases were skipped, comprising six workspace download tests and one forced-restart memory test. The final Phosphor coverage check passed. Its component and screen counts measure design coverage only. |
| Isolated HTTP | The Rust daemon and private test-home helper built with the repository validation wrapper. One [onboarding transport test](../../../apps/web-e2e/src/console/onboarding-transport.acceptance.ts#L45) passed with local provider and authentication recovery. Disposable profiles used synthetic agents, JSON control and memory stores, SQLite history and separate credential namespaces. |
| Additional browser observations | Five focused fixture checks reproduced the workflow link at widths 390 and 1280, helper selection, the unanswered reminder and the missing pinned result. The built console against an isolated real host also showed the misleading access label, broad repair target and partial Reset. These checks were temporary review probes. |
| Runtime observations | Local requests compared normal restart and manifest import, captured per-turn model instructions and queued edits, exercised private memory exports, tested stop responses, and measured schedule drift and goal and workflow limits. The controlled provider supplied no external actions. |
| Handler evidence | A simulated 1,001-record page, controlled stop responses and a transcript builder with 19 and 20 newer runs isolated client behavior. A handler result cannot establish an external side effect. |
| Coverage | A local import traversal from [the web entry](../../../apps/web/src/main.tsx) covered 346 modules and 202 of 207 production TSX files. Five UI modules fell outside reachable imports. The three saved-result views were also checked against a real browser fixture. A diagram or a test file by itself does not establish a usable route. |
| Limits | Ten decisions are based on source alone. No live bot, external account write, paid image or model call, user-data deletion, device action, cloud deployment or upgrade was performed. Actual delivery, provider behavior, production persistence and self-hosted recovery remain unverified. The full Rust test and lint suites were outside this documentation-only review. |

### Useful control observations

| Reproduction | Control | Changed condition | Result |
| --- | --- | --- | --- |
| Permission restore | New Operate profile and an ordinary restart | Import its generated manifest on a new profile | Write and network remained Allow. Command execution and delegation moved from Ask to Allow. |
| Queued Plan | Hold A and queue Plan B with no C | Submit Do C, first valid and then invalid in separate trials | The model request for B had the instruction only in the control. The invalid C returned HTTP 400. |
| Message edit | Main model request after a queued edit | Side question while waiting | The main request received the edited marker. The side request had the old one. |
| Reset | One synthetic private core fact | Click the console Reset control | Two deletes of the same ID returned 200 and 404. The fact was gone. The UI said “not found” without saving the personality. |
| Delete | Unique second private note visible in the owner export | Delete agent and restart | The agent was absent from the roster. The test note remained in the all-agent export. |
| Goal review | Reject the final allowed attempt | Accept a linked replacement and request goal completion | Retry, cancel, re-review and completion were each refused with HTTP 409. |
| Workflow capacity | Finish 50 workflows | Start number 51 | HTTP 409 for full history with all 50 terminal. Other history limits came from source. |
| Interval edit | Name-only API patch left the due time fixed | Editor-shaped patch included unchanged timing inputs | Next due shifted 2,602 ms in this probe and was exactly one hour after save. That shift matched the elapsed time in this trial. |
| Saved result | An owner fixture contained a pinned report | Open and reload the chat | Zero report-title matches and no results-list request. Files still have their own viewer. |

### What the tool counts mean

The [daemon catalogue](../../../hosts/rust-daemon/src/routes/capabilities.rs) returned 123 native entries. The three counts below are different observations on an empty Windows test profile for the next ordinary owner turn. An available tool can still need a matching target, an argument-specific confirmation or a reachable service.

| Preset | Configured on the agent | In this owner turn’s scope | Locally available |
| --- | ---: | ---: | ---: |
| Read only | 23 | 23 | 21 |
| Operate | 62 | 79 | 72 |
| Full access | 78 | 95 | 87 |

For Operate the host added 17 owner-context controls. Four browser handlers, two image tools and the code interpreter were in scope but locally unavailable. Tool inventory and the 404 [OpenAPI declarations](../../../hosts/rust-daemon/src/routes/mod.rs#L152) describe the surface of the system. The review did not execute every tool or endpoint.

The linked source paths are relative to this checkout. Line references describe the reviewed working tree and may move as its files change. The interactive map and print edition work without a network connection. Only opening the source files requires this repository.
