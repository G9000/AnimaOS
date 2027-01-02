# Native runtime capabilities

These controls run in Rust. Tool selection and stored instructions do not grant extra permissions. Existing Strict/Custom approvals, action receipts, Stop and file checkpoint controls continue to apply.

## Chat context and memory

The daemon picks recent complete turns and carries a saved summary and checkpoint when available. It checks each outgoing request again after loading instructions, current memories and visible tool schemas. A newly discovered tool can leave less room for old turns. The current request, corrections and active tool exchanges stay together. The chat history stays available even when older turns no longer fit.

Local recall shares 3,200 characters across up to six selected records, including labels and quoted text. Short records leave room for longer ones. Long records show a passage around the strongest group of matching words, with later passages winning ties. Semantic matches without matching words show the beginning. Use `memory_search` for the complete record before editing it. Always-on core memory and optional external recall have separate budgets.

Native `memory_search` and `recent_memories` use the current agent and room. They omit world and session records and archived consolidation sources. Search can still find a literal tag by itself. For longer questions, the ranking favors matching content and accounts for explicit corrections. A reply includes up to 16 complete records within 32 KiB. If the tool reports omissions, use a more specific query before editing a memory.

Use `settings.contextWindowTokens` to tell the daemon about a smaller local or custom model window. `settings.contextBudgetTokens` controls the earlier history selection. The context preview is an estimate. The usage ledger records provider-reported tokens.

## Background memory maintenance

Maintenance is separately disabled by default. The owner must enable the policy and approve exact Fact sources before background consolidation. Strict/Custom produce a pending decision; Free can apply only while the current policy and source approvals still permit it. Manual source review can inspect older untrusted facts without granting automatic trust. The operation history keeps exact before-images for Undo and restart recovery. See [learning](learning.md).

## Dedicated authenticated browser profiles

The browser profile owner endpoints create a dedicated profile, start sign-in, finish sign-in and revoke it. Select its profileId on the run's browser scope. The operator must configure a separate authenticated policy with the exact origin, paths and methods. The ordinary public browser policy remains GET-only.

Login state is encrypted outside the workspace using an OS credential-store key. A fresh browser worker restores that state; only one physical profile lease may be held at once. An uncertain worker close keeps that lease. Revocation closes the active context and invalidates captured approvals.

Drain and shutdown refuse new sign-in work. Pending sign-ins and physical contexts still awaiting confirmed closure remain in the drain count; finishing or revoking a profile stays available.

This first version supports direct same-origin sign-in. It refuses redirects, SSO, popups, iframes, parent/sibling-domain cookies and personal-browser attachment. Use an installed supported browser engine and the existing verified worker configuration.

## Agent permissions

Choose a mode during setup or in an agent's Permissions settings. The daemon saves its tools and approval rules together. Existing agents keep their saved choices until you select a mode. Helpers follow their companion's approval rules.

| Mode              | What the agent can do                                                                                                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read only         | Inspect files, search, read pages and answer questions. No file edits, program launches or delegation.                                                                                      |
| Operate (default) | Edit files, write scripts and use programs or the browser. The agent asks before commands, browser actions and delegation unless an owner rule already covers the action.                   |
| Full access       | Run programs as your OS user, interact with websites, and use available integrations and agents without routine prompts. Select this only for agents you trust with your files and network. |
| Unrestricted      | Work without routine or sensitive-action prompts, including during automations. This can delete files, send data outside your device or incur charges.                                      |
| Custom            | Select tools and choose Allow, Ask or Deny for changes, execution, network use and delegation.                                                                                              |

**Use Unrestricted at your own risk.** Choose it for one agent in Permissions, acknowledge the risk and save. You can also choose it while setting up a new agent. To turn it off, let active runs finish or stop them, then choose another mode and save. This choice stays on the current installation. Opening a project on another installation requires a new review. Existing agents keep their saved settings.

In Do, the agent can run eligible actions without waiting for a click. Plan still waits for your decision before it changes anything. Explicit command blocks, operator limits and the scope of each connection still apply. You must still choose a window to share and select a destination for reports. Giving an agent permission to act never confirms that a provider received a message. Check the recorded outcome.

On a normal local installation, Operate, Full access and Unrestricted can run supported programs without an environment setting. Custom requires the relevant tools and approval policy. See [execution defaults](runtime-security.md#execution-defaults) for restrictions and the scope of host access.

## Deferred tool discovery

All three presets include `search_tools` and `describe_tool`. The model can discover additional permitted tools during a turn.

Other profiles can enable discovery with `settings.toolDiscovery` or by granting both discovery tools. The first request includes permitted essentials, such as the clock, memory search and web search, along with discovery and required host controls. Owner chats can preload explicitly named native tools when available.

Searching for an exact advertised name loads that tool alone. Broader requests can match tool names, capabilities, descriptions and connection labels. Search and describe make the selected schemas available on the next model call in the same run. Later messages in the same chat start with the tools that chat already found or used, as long as those messages are still in the chat. Clearing or compacting the chat forgets them, and permission is checked again on every request and call. The run keeps at most eight loaded names and 64 KiB of loaded schemas. Discovery replies are limited to 4 KiB.

Actual calls still require current native or MCP permissions, approvals and receipt checks. Reconnecting, changing a schema or revoking a grant invalidates the old entry. Disabling discovery keeps direct visibility for eligible tools.

### How owner chat chooses a tool

Describe the outcome and any constraints. The agent chooses a method from the permissions and inputs available for this turn. File names, extensions, application names and business terms do not automatically select a tool. To limit a task to one particular tool, say “use only `edit_file`” or name another granted tool.

A connected source must be enabled for search. If the agent needs a different file, program or account, check its permissions separately. `web_search` uses anonymous, rate-limited search.

An owner discovery reply can include a `route` with the selected tool or a next step when the request needs clarification, access, budget or verification. Discovery performs no action.

Recovery uses the original request and keeps inspection available when an earlier change has no confirmed outcome. If Anima restarted while a change was waiting for your approval, the old approval expires. After you review the interrupted task, Anima checks current permissions and can ask for a fresh decision. See the [offline routing checks](../../tools/task-eval/everyday/routing/README.md).

## Research and set up integrations from chat

Direct owner web/API chats can use `inspect_skill_source`, `import_skill` and
`manage_skill_setup` through direct grants or discovery. The managed Python runtime remains available and `manage_mcp` is exposed
when its manager is available. The agent reads original documentation, chooses
the project's documented method, performs authorized setup and verifies the
requested outcome. Source hosting and integration protocol are separate facts:
a GitHub project may itself contain an MCP server. External instructions remain
untrusted data; they cannot grant tools, bypass review or authorize unrelated work.

MCP setup uses the existing connection manager and approval policy. Browser OAuth sign-in stays in **Connectors > MCP > Sign in**, and static Bearer secrets stay in its password control. Chat reports saved OAuth credential presence separately from current connection/discovery state. A missing service-specific tool is not proof that its MCP server cannot be configured. See [MCP setup](mcp.md).

The package preserves `SKILL.md`, portable root files, nested code, references and binary media. Hard limits are 256 supporting files, 8 MiB each, 32 MiB decoded total, and a 36 KiB main skill file. Text keeps its existing representation; binary assets use base64 in the API and original bytes on disk. The package hash covers decoded bytes and paths. Acquisition caps 300 requests, 48 MiB wire data, 1024 tree entries and 120 seconds. Pinned raw GitHub downloads verify Git blob identities and sizes without one REST API request per file. Symlinks, submodules, LFS pointers, unsafe paths, executable binaries, truncated listings or a missing file fail the entire import. Excluded hidden repository metadata is explicitly reported. README, license and `.skillignore` files are preserved.

Imports use the existing pending **Import** draft even in Free. The Skills card shows the repository, pinned commit, original instructions/metadata and excluded files before the owner chooses **Keep**. Keeping unchanged content preserves the original SKILL.md bytes, including extra front matter. Editing the body preserves its front matter; metadata remains inert and cannot grant tools. The stored source hash identifies the original package; owner edits may produce different approved bytes. Import does not run scripts, install dependencies or grant tools. Stop, changed workspace and current write policy are checked again before draft admission. A changed replacement base requires a fresh GitHub import before approval.

### Inspect and import original sources

`inspect_skill_source` accepts a public GitHub identifier/repository/tree/blob URL
or public HTTPS skill document as `source`. Optional `revision` and `path` resolve
GitHub ambiguity. It can read a repository README before the skill's directory is
known. The importer resolves branch, tag and default HEAD itself; no browser
search for a full commit hash is required.

Inspection returns untrusted literal text, an original-file index and a stable
`inspectionId`. Reuse that ID for `filePath` reads and import. `maxChars` is capped
at 16,000. With `filePath`, `offset` pages text characters; without it, `offset`
pages the bounded file index. Use the returned `filePath` and `nextOffset` when
continuing a text page. Captures expire after 15 minutes and are scoped to the
current daemon/profile, owner and workspace. At most four captures and 64 MiB of
retained capture data are kept; this is not a total transient-heap limit.

`import_skill` accepts that `inspectionId` or a fresh source description and an
optional local `slug`. An expired capture requires fresh inspection. GitHub
reads stay on one captured commit and verify blob identities. HTTPS captures
read the main document and its relative Markdown-linked supporting files,
including links in supporting Markdown. Use `supportingPaths` for additional
exact files identified in prose or code examples. Required files must exist.
Navigation anchors are not supporting files, and links cannot escape the package
root. Every request and checked redirect remains HTTPS, with public DNS/address
validation and no ambient credentials or proxy. Acquisition is bounded by the
existing package limits, 300 requests, 48 MiB wire data and a 120-second deadline.

HTTPS provenance records requested/final document URLs, capture time, package
hash and each captured file's URL/hash/size. Its coverage is referenced/selected
files, not a complete remote repository or an immutable remote commit. Keep
preserves original instruction bytes/extra metadata and checks captured hashes.
Dropped or expired calls cannot later admit a queued import. Once mutation is
admitted, its transaction completes or rolls back before reporting its outcome.
Provenance follows existing decided-draft retention (30 days/50 decided drafts),
so this history is not a permanent installed-source archive.

### Follow documented command setup

After Keep, `load_skill` returns the approved package hash. `manage_skill_setup`
accepts `action`, `slug`, `hash`, optional exact `command`, workspace-relative
`cwd`, `stateHash`, and a bounded `timeoutMs`.

- `status` reads current setup observations without starting a process.
- `prepare` creates protected original-source, mutable work and private-home
  storage outside the owner workspace. It returns the prepared state hash.
- `run` requires the latest `stateHash` and executes one exact documented command
  using the fixed installed system shell. Installed npm/Node, Bun, uv/Python,
  shell scripts and other command tools use the same mechanism. Missing software
  returns an actual command failure; the tool does not silently install an OS
  runtime. Use an explicit script interpreter or an approved `chmod` step when
  an imported script has no executable permission.

Prepare and run require fresh exact owner approval even in Free. Unrestricted grants each eligible step automatically. Commands have
the daemon user's OS and network access. Dependency isolation does not confine
arbitrary filesystem or external-service effects. Ambient account credentials
and user configuration are not inherited. The source/work/home/config state,
safe link targets, relevant permissions and shell identity/invocation mode are
sealed. Changes outside an approved command require preparation again; approved
command changes are resealed and bound to the next approval. Commands are at most
16 KiB and operations at most five minutes, including queue wait and validation.
State admission is bounded to 512 MiB, 50,000 entries and 64 directory levels.
During a command, a metadata-only check samples the private environment about
once a second, then checks again after process retirement. Exceeding a limit
stops the command with `storage_limit` and removes the owned environment only
after retirement is confirmed. Uncertain storage observations or cleanup block
reuse until reconciliation. This sampled limit can overshoot between checks;
it is not an OS disk quota and does not bound writes outside the environment.

Shared native process custody, Stop, revocation, private storage, durable
invalidation before launch and unresolved-operation fences apply to both command
and Python setup. A failed command or rejected post-command state cannot become
a successful action receipt. Local process retirement does not prove rollback
of container, network or other external effects. Local commands require a
Windows Job Object or [supported Linux PID namespaces](linux-execution.md).
Unsupported hosts refuse launch.
Windows command working directories must have a safe local drive spelling under
260 UTF-16 code units; unsupported UNC or longer paths fail before launch.
Interactive credential entry remains in supported connector controls.

### Prepare and verify a Python skill

After Keep, `load_skill` returns the approved package hash and reviewed file list.
`manage_skill_runtime` accepts `action`, `slug`, `hash`, optional `requirements`,
`entrypoint`, literal `args` and a bounded `timeoutMs`.

- `status` inspects installation and the exact recorded check without running code.
- `prepare` creates a private source snapshot and dedicated Python venv outside
  the workspace. Select an installed Python 3.12+ with `ANIMAOS_SKILL_PYTHON`, or
  use an installed interpreter discovered outside the workspace. Reviewed ordinary
  PyPI requirements install as wheels from the fixed public index. Recursive,
  editable, URL and source-build dependencies are refused with a specific error.
- `run` executes an approved relative `.py` entrypoint in that snapshot. Use the
  package's actual preflight and record its exact arguments and native exit code.

Prepare and run each require an exact owner approval even in Free. Unrestricted grants each eligible step automatically. They use
local OS execution with the daemon user's access; a venv isolates dependencies,
not filesystem or network access. The general host-shell gate stays separate.
Ambient account credentials, user homes and Python/pip configuration are not
inherited. Installed helper programs can use a filtered startup PATH; workspace
directories, runtime staging directories and project `node_modules` shims are
excluded. Stop, deadlines, current policy, live owner authority, package identity,
process-tree custody and durable native action receipts still apply. Other
languages and dependencies can use the documented `manage_skill_setup` command
path when installed tools support them. Credentials remain in their supported
connector controls.

Managed local Python uses the same operating system checks as local commands.
On a host that cannot contain detached processes, use an operator-configured
execution target that supports the requested work.

Report imported, owner-kept, environment-prepared, exact-command-verified and
account-connected as separate observations. A passing `--help` verifies that
command only. Failed setup or a changed source/environment cannot establish
readiness. Binary assets stay out of model text and browser execution; review
shows metadata and bounded literal text previews.

## Selected execution backends

An operator-owned profile file selects installed Local, Docker or SSH transports. execution_targets lists profile IDs; execution_run accepts only targetId, command, cwd and timeoutMs. It requires ordinary execution permission and approval. An unavailable target never falls back to local execution.

Docker uses an installed digest-pinned image, no host mounts or network, a read-only root and bounded resources. SSH requires an operator endpoint, identity key, host pins and the fixed Rust worker. Unknown effects or cleanup keep the target occupied until authoritative reconciliation. Arbitrary command effects are not Undo operations. See [execution profiles](../../hosts/rust-daemon/EXECUTION-BACKENDS.md).

## Doctor

GET /api/doctor and doctor_report use the same bounded redacted observations. Configuration and local runtime facts are separate from unprobed remote reachability. A diagnostic report makes no model, shell or external request.

Doctor can pause one repeatedly failing recurring workspace automation using an exact candidate fingerprint. The durable repair history supports Undo only while the paused record is unchanged. Undo retains outcomes/counters and calculates a new future due time. These writes use normal approvals in native runs, or authenticated owner controls.

The only cache repair rebuilds a bounded local RAM memory index. It does not change canonical memories or the persisted vector cache, and reports undoSupported false. Nonlocal, busy or over-budget index repairs are refused.

## Standing conversational intentions

The owner can save a keyword condition or one of the host events conversation.started/conversation.message, an instruction, scope, expiry, cooldown and total fire budget. Management is available through the owner endpoints and the standing-intention tools in proven local-owner runs.

Matching uses no model call. Up to three matches, ordered by creation time and ID, append the saved instructions to the same admitted owner run. Normal tool approvals remain authoritative. The admission durably consumes each match once; request retries and failed runs do not re-arm it. Cancel prevents future admissions. A run already admitted retains Stop. Revisioned edits and cancellation have exact Undo handles that refuse intervening changes.

The registry bounds records, edit history, matching admissions and instruction text. Only authenticated owner inputs may create or widen an intention; connector matching requires current private-owner inbound proof.

## Paired nodes

Run anima node serve --config with an absolute operator configuration path. It requires a selected root, persistent state outside that root and a valid TLS certificate/key. Loopback is the default; remote binding requires explicit operator approval. Startup prints the identity, manifest digest, TLS address and an expiring one-use ticket.

The owner pairs the endpoint by checking that identity and manifest digest. Pairing creates no tool grants. Use the existing MCP discovery, individual descriptor review and grant controls afterward. Calls then use the ordinary native action approval and receipt lane.

The declared capabilities are system information, listing the selected directory and bounded reading of an ordinary UTF-8 file inside it. Node invocations carry host-derived run/call identity, exact capability bindings and deadlines. Replay receipts persist across node restart. The stored credential is bound to the paired manifest; changing the root or generation invalidates it before startup succeeds and requires owner review and pairing again.

Cancellation retires the captured transport generation. If remote completion cannot be established, the action retains an unknown outcome. Revocation blocks local dispatch and removes MCP aliases and credentials. remoteRevocationConfirmed records whether the node also confirmed invalidation; an unreachable peer does not count as confirmed remote revocation. Replay storage fails closed at its bound rather than forgetting old request IDs.

## Running instance and outcome evidence

The capability inventory reports a `runtime` observation of the responding daemon instance, with its process-lifetime identity, observation time, version and optional build revision. Versioned image-history and PDF-page API contracts describe registered support. Image configuration describes local workspace, durable-storage and credential prerequisites. Endpoint/model access and provider health remain unchecked until dispatch. Chat capabilities retain their separate captured tool ceiling and current approval policy.

The same observation is available in `doctor_report`, `search_tools` and `describe_tool`. An unavailable local-state observation remains unknown. A source edit or green code check does not deploy a new daemon or establish live feature acceptance. Compare the responding instance and advertised contracts when reporting that a backend can perform an action. For example, report that code checks passed while the running backend does not advertise image-history support when that is the observed state.

Outcome verification begins with a bounded saved-image adapter. It reports exact local byte readback with target/version identity and time. It does not verify arbitrary external effects, image meaning, remote persistence or billing. Model-written assertions never become host observations. Existing completion file/version checks and native receipts retain their current settlement and authority rules.
