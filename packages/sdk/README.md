# @animaos/sdk

Public TypeScript client for the animaOS Rust daemon.

This package exports `createDaemonClient`, `AgentsClient`, `ConnectorsClient`, `MemoriesClient`, `SwarmsClient`, and the `agent()` and `swarm()` helpers. It also exports the shared TypeScript types (`AgentConfig`, `Content`, `TaskResult`, `SwarmConfig`, memory types) and the daemon-health helpers. It talks to the daemon over HTTP and SSE and does not embed the execution runtime.

Current SDK coverage includes:

- daemon health checks via `client.health()`
- agent create, list, get, update, remove, run, peer messages, and recent-memory reads
- memory create, search, recent-memory reads, entities, evaluated writes, hybrid recall, evidence trace, retention, readiness/eval reporting, and relationships
- swarm create, get, run, and live SSE event subscriptions
- Google Calendar connection management and write approvals; Gmail and Outlook connection management, inbox reads, local drafts, and owner-approved sending
- daemon-specific error surfaces for HTTP failures and connection failures

## Quick Example

```ts
import { createDaemonClient } from '@animaos/sdk';

const client = createDaemonClient({
  baseUrl: process.env.ANIMA_DAEMON_URL ?? 'http://127.0.0.1:8080',
});

const health = await client.health();
const agents = await client.agents.list();
const memories = await client.memories.search('launch warning', { limit: 5 });
const recalled = await client.memories.recall('rollback rehearsal', {
  entityId: 'user-1',
  recentLimit: 0,
});
const trace = recalled[0]
  ? await client.memories.trace(recalled[0].memory.id)
  : null;
const memoryReadiness = await client.memories.readiness();

console.log({
  daemon: health.status,
  agents: agents.length,
  matchingMemories: memories.length,
  tracedRelationships: trace?.relationships.length ?? 0,
  memoryReady: memoryReadiness.passed,
});
```

## A first task without an agent

With an owner-authenticated client, call `client.workspace.firstTask` once the
owner submits the request. An optional second argument accepts an `AbortSignal`.

```ts
const comparison = await client.workspace.firstTask({
  task: 'quotes',
  prompt: 'Compare supplier quotes',
  example: true,
  files: [],
});
```

For a meeting brief, use `task: 'meeting'` and `prompt: 'Prepare a meeting brief'`.
With `example: false`, supply the [selected files](../../hosts/rust-daemon/README.md#trying-a-first-task)
as `{ name, dataBase64 }` using bare filenames and standard base64. A local example
requires an empty list. Keep `example` visible when displaying the result.
Use `checked` to distinguish incomplete evidence from a completed comparison
or brief. Show `markdown`, `sources` and `questions` in either case. Each source
includes the SHA-256 version of the original bytes and extracted text. Any
`reply` is an unsent draft. The daemon does not save the result to a chat.

## Agent conversations

Pass a stable `roomId` to keep subsequent direct turns in the same conversation:

```ts
await client.agents.run(
  agentId,
  { text: 'Plan the release' },
  { roomId: 'release-planning' },
);
await client.agents.run(
  agentId,
  { text: 'Expand the testing steps' },
  { roomId: 'release-planning' },
);
const peer = await client.agents.sendMessage(
  agentId,
  reviewerId,
  'Review the release plan',
);
console.log(peer.agent.state.id, peer.result.data?.text);
```

The two-argument `run(agentId, content)` call remains supported. `sendMessage(senderId, toAgentId, message)` requests one bounded recipient run and returns the recipient's `{ agent, result }` envelope, including nullable daemon result fields. It does not start an automatic message loop.

`update(agentId, patch)` supports `name`, `model`, `provider`, `system`, and JSON tool descriptors. Empty `provider` or `system` strings restore defaults; an empty `tools` array clears tools. It returns the updated snapshot. `remove(agentId)` deletes the agent and resolves without a value.

## Check tools for one chat

Use the owner client with an existing direct web or API chat. The same local check appears in **Settings → Tools**. It does not open connections, start a helper or call a model.

```ts
const view = await client.chatCapabilities.get(agentId, sessionId);
if (view.readiness && !view.preparing) {
  const checked = new Date(view.readiness.checkedAtMs);
  const mail = view.readiness.tools.find((tool) => tool.name === 'mail_list_messages');
  console.log(checked, view.basis, mail?.available, mail?.reason, mail?.repair);
}
```

`view.tools` contains the turn's tool list. `view.readiness.tools` also includes installed tools outside the chat's grants. Never use the inventory to construct model tool lists. Older daemons may omit `readiness`. While `preparing` is true, the active turn has yet to capture its tools.

Each row names the local check. A saved grant can remain permitted while its server is disconnected. A stale binding is unavailable even when a replacement server advertises the same tool name. Local verification cannot prove that an external request will succeed. An available tool can still require approval. Fetch a fresh snapshot after a setup or permission change. Execution always rechecks authority.

## Connectors

In a browser with same-origin daemon routing, use `createDaemonClient({ baseUrl: '' })`. A relative prefix such as `/daemon` is also supported. Node's default fetch requires an absolute base URL. Authentication can be supplied through the existing custom `fetch` option.

Configure Google and Microsoft OAuth apps through the daemon's owner-facing UI when possible. The SDK also exposes the same settings for trusted local administration code. Keep client secrets out of logs, errors, analytics, and agent-visible messages.

```ts
const status = await client.connectors.oauthAppStatus('google');

if (!status.configured) {
  await client.connectors.configureOauthApp('google', {
    clientId: process.env.GOOGLE_CLIENT_ID!,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
  });
}

// Remove credentials from the daemon vault when the OAuth app is retired.
await client.connectors.removeOauthApp('google');
```

Microsoft configuration also accepts an optional `tenant`. OAuth app status returns only configuration metadata and a masked client ID hint; it never returns the stored secret.

```ts
const client = createDaemonClient({ baseUrl: '' });
const status = await client.connectors.mailStatus(agentId, 'gmail');
if (status.connector?.status === 'active') {
  const messages = await client.connectors.mailMessages(
    agentId,
    'gmail',
    status.connector.id,
  );
  const drafts = await client.connectors.mailDrafts(
    agentId,
    'gmail',
    status.connector.id,
  );
}
```

`connectMail` and `connectCalendar` return `{ connector, consentUrl }` for the owner to authorize. Status methods return `{ configured, connector }`; list methods return arrays; draft/write actions return the updated record. Disconnect methods resolve without a value. Mail arguments are ordered `agentId, provider, connectorId, draftId` as applicable; Calendar omits `provider`.

`createMailDraft` stores `{ to, subject, body }` locally without sending. Call `approveMailDraft` only after explicit owner review; an ambiguous send must not be retried automatically. Calendar writes similarly require `approveCalendarWrite` or `rejectCalendarWrite` after review. These owner-facing approval methods must not be exposed as agent-callable tools.

### Reviewing a supplier reply

Use `client.quoteComparisons.get(agentId, runId)` to read a local proposed
reply. Editing it requires no connector. After the owner chooses a sender,
`client.quoteComparisons.createDraft(agentId, runId, input)` saves a local
review. Pass the comparison's `messageId`, both current `sourceVersions` in
display order, the selected `provider`, `connectorId`, `accountLabel`, and the
edited `to`, `subject` and `body`. It returns a pending `MailDraft`.

Show the saved fields and `quoteReview.sources` before asking the owner to
send. A separate confirmation calls `approveMailDraft` with the displayed
`quoteReview.version` as the fifth argument. Never populate that argument
from a newly fetched version the owner has not seen. For an edit, reject the
pending draft and create another review. After a lost response, read the
comparison's `mailDraft` to check status. Do not retry delivery automatically.

## Build

Run `bun run build:cli-sdk` to build the SDK and CLI together, or `bun run --filter @animaos/sdk build` to build only this package.

## Test

Run `bun run --filter @animaos/sdk test`.

Integration tests build the Rust daemon with a separate compilation deadline, then run its binary on a temporary local port and workspace. They use an isolated environment and a local model stub; no developer credentials or persisted workspace data are inherited. The workspace test script holds a cache lease through the complete service-test lifetime and shares `target/cargo/validation` with Rust validation. `CARGO_TARGET_DIR` can explicitly select another build directory; the wrapper makes relative values absolute against the repository so package working directories cannot create extra caches.

## Wire contracts

Agent snapshots use the exported `DaemonAgentState` / `DaemonAgentConfig` types, not executable TypeScript runtime objects. Returned tools have JSON `parameters` and no callable `handler`; returned custom settings are under `settings.additional`. Optional response values are explicitly nullable. Create requests still use `AgentConfig` with flat custom settings: do not pass a returned snapshot config back as a create request unchanged.

Provider credentials and base URLs are configured on the daemon host, not in agent settings. For authenticated deployments, supply a custom `fetch` wrapper that adds `X-Api-Key` while forwarding the request options (including the SSE abort signal).

### Agent profiles and avatars

Use `client.agents.update(id, { name, system })` to edit an agent without replacing its conversation. The system instructions apply on its next run. Use `client.agents.recentMemories(id, { limit: 100 })` to inspect its recorded memory.

`client.agents.setAvatar(id, imageBlob)` stores a PNG, JPEG, or WebP image up to 5 MiB in the configured workspace. `client.agents.removeAvatar(id)` restores the UI fallback. Retrieve image bytes from `GET /api/agents/{agent_id}/avatar` on the daemon origin. Images are served with `Cache-Control: no-store`; they are separate from the workspace avatar and agent configuration JSON.

### Per-agent tasks and proactive schedules

`client.agents.tasks(id)` reads an agent's task list and revision. Pass both to `updateTasks(id, { tasks, revision })`; stale edits return HTTP 409, and UI task saves are rejected while the agent is running. The daemon's `todo_read` and `todo_write` tools use the same per-agent list. Existing shared `todos.json` files remain untouched; they are not copied to every agent.

Use `schedules(id)`, `createSchedule(id, input)`, `updateSchedule(id, scheduleId, { enabled: false })`, and `removeSchedule(id, scheduleId)` to control that agent's proactive work. Schedules persist in the daemon and require it to remain running. Adding a task does not enable a schedule.
