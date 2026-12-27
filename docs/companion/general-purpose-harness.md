# How Anima works on an unfamiliar task

Start a chat with the result you want, the inputs you approve and any constraints. For example, “Use the two files I selected to find records that appear in only one of them. Save a separate list and tell me how you checked it.”

The agent can inspect the files, find an installed reader, write a small script and check the saved list against the original records. It can ask for a missing input or permission. The same capabilities work with a different file format or a different goal.

## Choosing a method

| Capability                    | What the agent can do                                                                                                                               | What to verify                                                                                                                          |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Workspace files               | List and search a directory, inspect text, edit or write a file. Use an authorized program for binary data or a format that needs a reader.         | Confirm the selected paths, current source version and saved contents. Checkpoints apply only to supported native writes.               |
| Commands and scripts          | Run a command in the workspace, inspect help or run a script with an available interpreter. The optional Python bridge has its own setup and grant. | Check the executable, working directory, inputs and approved effects. Inspect the output even after a successful exit.                  |
| Background work               | Start a job, inspect output, wait for progress or stop it.                                                                                          | Check the job identity, exit and result. A stopped conversation can still have independent sessions.                                    |
| Interactive software          | Open a program in a terminal, type, press keys and read its screen on Windows or [supported Linux hosts](linux-execution.md).                       | Check whether the program accepts a single command or supports an approved protocol. Ask before changing the requested method.          |
| [Windows desktop](desktop.md) | Inspect one owner-selected window, fill a field or press a button with separate Custom grants.                                                      | Approve each request. Read the window again or inspect the saved result before claiming success.                                        |
| Other agents                  | Use an installed CLI or the Agent Client Protocol. Internal delegation also supports bounded tasks and review.                                      | Inspect the returned work directly. Check the child session, permissions, remaining budget and whether it has stopped.                  |
| Web and browser               | Search public pages, fetch permitted content or use an approved browser session.                                                                    | Confirm the origin, session, permitted actions and final visible state. Browser access does not grant control of other desktop windows. |
| Connected resources           | Query owner-selected sources or use an explicitly available MCP tool.                                                                               | Check the selected account, permissions, version and source result. A successful connection alone cannot confirm a read or change.      |
| Email and calendar            | List messages and events in an account the owner connected. Save a draft or propose an event change for the owner to approve.                       | Check the account and time window. A saved draft or proposed change has not been sent or applied.                                       |

Host execution can reach resources available to the operating system account. A working directory does not isolate a program. The daemon applies its command approval policy, but it cannot enforce native file limits inside an arbitrary program. Use an isolated host when that boundary is required. Keep secrets in the appropriate application or connector.

Interactive terminals require `app_start` and the session controls the agent needs. Windows uses a Job Object and supported Linux hosts use a private PID namespace. Check the stop receipt for `treeGone` before assuming a child has stopped. Terminal and agent sessions share a per-agent limit, including launches still in progress.

For repeated shell inspections, **Allow exact repeats this run** can cover the identical check after the owner reviews it once. A different command, changed executable or new direction from the owner requires fresh review. This option never covers desktop control, a new program, a script or a service change.

Browser actions use the `id` of a control from the current observation. Read the page again after it changes. Confirm the result on the page or in the saved file. A successful click alone cannot establish that a submission succeeded.

## What reaches the model

1. The [run coordinator](../../hosts/rust-daemon/src/agent_runs.rs) loads the current identity and permitted context. [Tool selection](../../hosts/rust-daemon/src/agent_runs/tool_scope.rs) applies the caller's grant, delegation scope and host restrictions.
2. The [run catalog](../../hosts/rust-daemon/src/tools/catalog.rs) exposes the permitted schemas directly or through discovery. A literal tool name can request a method. A business phrase, application name or file extension does not select a workflow. Finding a tool cannot grant it.
3. [Runtime assembly](../../packages/core-rust/crates/anima-core/src/runtime.rs) includes guidance for tools visible on that request. A final tool-free response has no executable schemas. The host [checks the call](../../hosts/rust-daemon/src/tools.rs) against live authority, approval policy and the run budget.
4. Inspect receipts, output and source versions before relying on a result. The usage ledger records model calls and available billing data. It cannot account for every external program's costs. If an operation was interrupted after dispatch, check what happened before retrying.

## Checking work during an owner turn

When Anima saves a file and later reads the entire file at the same path, the daemon [compares the bytes](../../hosts/rust-daemon/src/tools/completion/observations.rs). A match confirms what the file contained at read time. For the list above, Anima still needs to check which records belong in the list against both inputs.

The daemon uses only the reads and writes already authorized for that turn. It tracks up to 64 distinct path spellings. A partial read, attachment, parallel read and write, or different spelling cannot confirm a save. Another save, an incomplete reread or a program that could change the file calls for a fresh check. The model receives counts of matches, differences and unchecked saves, including on the final reply. The comparison adds no file access or model calls and expires with the run.

After a command or script, Anima distinguishes a refused call from a dispatched call whose result is uncertain. A successful exit alone cannot confirm an external change. When three attempts with the same tool fail even as the inputs or errors change, the runtime prompts Anima to look for a common cause and check for partial effects. That reminder grants no permissions and does not repeat the operation.

## Upgrading a profile

The [retired names](../../hosts/rust-daemon/src/state/retired_tools.rs) are removed from saved agent, manager and worker grants on restore. A removed tool receives no substitute permission. Existing connections, files, transcripts and past receipts retain their own access checks.

| Earlier feature                                                                                | Current behavior                                                                                                                  |
| ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Prescribed first task, supplier quotes, meeting flow, recurring brief and job-role templates   | Start with any owner request. Recurring work uses the owner's instructions and schedule.                                          |
| Named coding app detection, bundled playbooks, provider key forwarding and conversation import | Use an installed program or external agent by command. Programs handle their own sign-in. Existing conversations remain readable. |
| Dedicated document creation, inspection and edit tools                                         | Use granted files and programs. [Selected attachments and earlier publications](documents.md) keep their read and download paths. |
| File-store and Discord administration tools                                                    | Owner connections, selected-source access and ordinary communication channels remain separate from tool permissions.              |
| Provider-specific paid search and skill import shortcuts                                       | General web search and reviewed source import remain available.                                                                   |

## Verification

The [27 December local checks](../../tools/task-eval/everyday/pilot/windows-readiness.md) cover two local models, scoped approvals, a profile upgrade and four unsigned packages. Incorrect file contents still block a release recommendation.

The [offline routing suite](../../tools/task-eval/everyday/routing/README.md) checks discovery, restrictions and call counts. The [everyday task protocol](../../tools/task-eval/everyday/README.md) keeps historical evidence separate from current results. The [release task](https://linear.app/animaos/issue/ANI-93/remove-task-specific-tools-and-give-anima-a-general-purpose-agent) still needs unseen goals on a frozen installation. Include a clean profile and an upgraded profile, a new format, an interrupted process, revoked access, a constrained helper and a task whose answer requires live screen state. Inspect the effects independently and record failures as well as successes.
