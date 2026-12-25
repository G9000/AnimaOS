# What an ordinary chat can do

Start with the owner’s request and supplied sources. A file task needs only the grants for the requested reads and changes. Check the output against current sources and the action receipts. Use a connected service only when the request needs it and access has been granted.

[The case contracts](../manifest.json) define the permitted effects. [The replay](trace.json) exercises the local file path with synthetic data. [The installed host check](host.md) covers the Capabilities page and observed configuration. The other rows below describe the checked-out implementation. A configured provider still needs a successful operation in the intended account and scope.

## Capability matrix

| Area and relevant goal                                                  | What the daemon supports and where the owner intervenes                                                                                                                                                                                                                                                                | Evidence needed before claiming success                                                                                                                                                                                                                                   |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Files][files] · read, create or edit local files                       | Grant `read_file` for workspace text and `write_file` or `edit_file` for changes. Write policy applies. The owner's task may be narrower than the workspace. Use only named inputs. Ask for the specific missing file or access if blocked.                                                                            | Check content and references against the sources before saving. Read back only when authorized. For a write-only file, rely on the write receipt and avoid claiming an independent content check. For a plan edit, compare the entire proposed diff against the original. |
| [Commands and scripts][process]                                         | Check approved working directory, executable, interpreter and execution access. Use a temporary script when an installed tool has no suitable direct command.                                                                                                                                                          | Check the exit status, read back a distinct output and record any unavailable permission.                                                                                                                                                                                 |
| [Selected sources][sources]                                             | Enable a source for search. Verify the current grant, selection, generation and connection.                                                                                                                                                                                                                            | Identify the source and version. Recheck before relying on a result or sharing it.                                                                                                                                                                                        |
| [Email][mail]                                                           | The owner connects Gmail, Outlook or generic email. `mail_list_messages` reads recent inbox content. `mail_create_draft` saves a [draft for review][mail-manager] under Write policy. Sending requires the owner's approval in Connectors.                                                                             | A pending draft ID and matching fields prove a draft in Anima. They prove no provider draft and no send. If a send is uncertain, check Sent before trying again.                                                                                                          |
| [Calendar][calendar]                                                    | The owner connects Google Calendar. `calendar_list_events` reads a chosen time window. Create, update and delete save [pending changes][calendar-manager] for the owner to approve.                                                                                                                                    | Match event ID, time and zone. An empty result covers only that window. A pending change ID proves the proposal. Check the applied state and a fresh listing for the change itself.                                                                                       |
| [Browser profiles][browser] · use an explicitly requested portal source | Requires a supported Windows installation, an owner-selected policy on the direct chat, explicit browser grants and Exec checks, including observation. An authenticated policy needs [owner login and a ready matching profile][profiles] for that agent and origin. No helper access.                                | A live observation of the permitted page and expected field proves a read. Actions bind to the current document and observation. Verify any authorized effect independently on the destination. A saved profile cannot prove current sign-in.                             |
| [MCP][mcp] · read a selected external source                            | The owner enables and connects the agent's service and completes any authentication. Check [access mode][mcp-policy] and current tool binding. Strict or Custom Ask needs exact descriptor review and a separate alias grant. Free or Custom Allow uses existing automatic authority. Custom Deny blocks use.          | Require a successful result from the exact permitted alias for the intended resource. Retain provenance and coverage. A connection, candidate list or schema proves no source content. Reconnect when disconnected. Do not route around denied access.                    |
| [Helper routes][helper] · optional independent review                   | Standalone agents can request `spawn_helper` under Delegate policy. Async launches require a grant. Use the current route or an owner-saved provider, model and fallback chain. [Helper configuration][coordinator] filters inherited tools, including process, browser and MCP tools. Assignments can tighten limits. | A queued handle proves acceptance. Inspect terminal child status, committed output, any schema validation, receipts and changed files. A helper response cannot substitute for the one simulated review required by the case.                                             |
| [Interactive programs and agents][coding]                               | Use the installed command in a terminal or through ACP. Keep sessions bound to their owner and applicable approvals.                                                                                                                                                                                                   | Send a follow-up, observe the result and verify it independently. Stop the session and confirm the terminal state.                                                                                                                                                        |

## When to stop

The [frozen evaluation manifest](../manifest.json) records each case’s permitted results and stopping conditions. In ordinary chat, ask for missing information or permissions before proceeding. If delivery is uncertain, check the destination before retrying. Saving a draft never authorizes sending it.

The synthetic cases specify file lists. In ordinary chat, [native file reads][read-path] resolve against the workspace and check protected paths and attachment access. A tool grant does not enforce the case-specific list. Use only authorized inputs and isolate the workspace where a hard file boundary is needed.

## From chat to a verifiable answer

1. [The web route][runs] accepts `POST /api/agents/{agent_id}/sessions/{session_id}/runs`. [The queue][queue] binds the request to its agent, session and run. [File admission][admission] captures accepted instructions. A custom `SOUL.md` changes the run's voice. It confers no tool authority.
2. [The coordinator][coordinator] selects the turn's tools, binds the approval gate and action journal and invokes [the Rust runtime][runtime]. The runtime builds each model request with the current visible schemas. With discovery enabled, [the catalog][catalog] can expose an eligible schema on the next call. Discovery must never grant access. Automatic MCP authority comes from existing owner policy and saves no reviewed grant.
3. [Dispatch][dispatch] rechecks the live grant, scope, cancellation and applicable [policy][policy]. Read-class calls skip the approval prompt. Write, Exec and Delegate decisions depend on owner policy and arguments. Exact approval and connector confirmation can still be required. [The journal][journal] saves an intent before native execution and records its outcome. A refusal before dispatch can leave a tool error without a target receipt.
4. The runtime returns settled results to the model. At the tool-round limit it requests a final answer with no tools. Check the committed reply, run status and action receipts against the observed artifact. A completed conversation can accurately report a blocked task. A `started` receipt without a settled outcome requires reconciliation before retrying.

**What Capabilities can establish.** [Host inventory][inventory] lists registered tools and requirements. [Chat capabilities][scope] evaluates the next owner turn or the active turn's captured scope against current grants, readiness and policy. Its connection list comes from MCP. Native account status, exact arguments, resource selection and successful reads need separate evidence. Neither view changes grants.

**Where inventory overstates readiness.** The helper entry calls out shell and background exclusions. The [actual helper filter][coordinator] also excludes browser, MCP and conversation-history tools. Terminal entries describe shell, app and ACP access, while [dispatch][dispatch] separately checks whether the host permits local execution. An installed program needs a successful launch and an observed result before we can claim that it works.

**Cost.** [Usage records][usage] track model calls, including helpers and fallback models. Check `/api/usage/records` for the relevant calls and [summary totals][summary] for priced micro-USD, subscription calls, unpriced calls and truncation. Unknown costs are unresolved. External CLI or service charges require separate provider evidence. The scripted replay measures no real provider spend.

**Stop.** [Stop][stop] cancels queued work, signals running work and affected children, resolves pending run approvals and retires browser scope. Wait for terminal status. Inspect all saved receipts and files. Check any independent [app or ACP sessions][coding] and pending connector records separately. Stopping a run cannot undo an existing write or recall a message. Reconcile uncertain effects at their destination. The [everyday cancellation check](../README.md) covers a late call after cancellation. Revoking a grant during the replay exercises a different boundary.

## Reproduce the four runs

Run from the repository root.

```powershell
bun tools/workspace-dev/scripts/run-task.ts --cwd . --rust-cache validation -- bun tools/workspace-dev/scripts/run-rust-daemon-tests.ts --lib agent_runs::readiness_tests::everyday_grant_replay -- --exact --nocapture
```

[The test][replay] starts at the daemon's web-chat acceptance path. It uses the same synthetic request every time to read a note and save an unsent reply citing its reference. A scripted model asks for the reader, reads the note, asks for the writer and attempts the write even if discovery refused it. The daemon executes native tools in a fresh temporary workspace. The test checks the real source text at the model boundary, file contents, unchanged grants except for the explicit revocation, persisted receipts before the final reply, and the committed response.

| Variant          | What to verify                                                                                                             |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Full task grants | Reader and writer become visible in turn. The draft matches the request.                                                   |
| Restricted       | Only the reader is granted. Writer discovery fails. The attempted write produces no file or write receipt.                 |
| Revoked          | The writer schema has reached the model. Removing its grant before dispatch blocks the write and preserves prior receipts. |
| Custom identity  | The admitted `SOUL.md` voice reaches every request. File access and results match the full-grant case.                     |

Compare the `ANI52_TRACE=` JSON with [the archived trace](trace.json). Compare grants and receipts by variant. The original request and reply text differ. Only synthetic outcome text and selected status fields are exported. The model's tool choices and replies are scripted. This verifies host enforcement and evidence, without measuring model judgment or exercising a browser UI, remote account or provider.

[files]: ../../../../hosts/rust-daemon/src/tools/filesystem.rs
[read-path]: ../../../../hosts/rust-daemon/src/tools/filesystem/search.rs
[process]: ../../../../hosts/rust-daemon/src/tools/process.rs
[sources]: ../../../../hosts/rust-daemon/src/connected_search/mod.rs
[mail]: ../../../../hosts/rust-daemon/src/tools/mail.rs
[mail-manager]: ../../../../hosts/rust-daemon/src/connectors/mail/mod.rs
[calendar]: ../../../../hosts/rust-daemon/src/tools/calendar.rs
[calendar-manager]: ../../../../hosts/rust-daemon/src/connectors/gcalendar/mod.rs
[browser]: ../../../../hosts/rust-daemon/src/browser/service.rs
[profiles]: ../../../../hosts/rust-daemon/src/browser/service_profiles.rs
[mcp]: ../../../../hosts/rust-daemon/src/mcp/service.rs
[mcp-policy]: ../../../../hosts/rust-daemon/src/mcp/records.rs
[helper]: ../../../../hosts/rust-daemon/src/agent_runs/helper_options.rs
[coordinator]: ../../../../hosts/rust-daemon/src/agent_runs.rs
[policy]: ../../../../hosts/rust-daemon/src/approvals/policy.rs
[runs]: ../../../../hosts/rust-daemon/src/routes/runs.rs
[queue]: ../../../../hosts/rust-daemon/src/agent_runs/queue.rs
[admission]: ../../../../hosts/rust-daemon/src/agent_files/runtime.rs
[runtime]: ../../../../packages/core-rust/crates/anima-core/src/runtime.rs
[catalog]: ../../../../hosts/rust-daemon/src/tools/catalog.rs
[dispatch]: ../../../../hosts/rust-daemon/src/tools.rs
[journal]: ../../../../hosts/rust-daemon/src/agent_runs/action_receipts.rs
[inventory]: ../../../../hosts/rust-daemon/src/routes/capabilities.rs
[scope]: ../../../../hosts/rust-daemon/src/agent_runs/tool_scope.rs
[usage]: ../../../../hosts/rust-daemon/src/usage/mod.rs
[summary]: ../../../../hosts/rust-daemon/src/usage/summary.rs
[stop]: ../../../../hosts/rust-daemon/src/agent_runs/stop.rs
[coding]: ../../../../hosts/rust-daemon/src/routes/process_sessions.rs
[replay]: ../../../../hosts/rust-daemon/src/agent_runs/readiness_tests.rs
