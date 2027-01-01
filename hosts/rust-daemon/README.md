# anima-daemon

See [runtime security and migration](../../docs/companion/runtime-security.md) for required owner credentials, local execution defaults, isolated targets, approval binding and platform containment limits.

The installable `anima` program wraps this daemon; see [Packaged Anima](../../apps/contributor-docs/src/content/docs/packaged-anima.md).

## Opt-in persistent profiles

Embedding hosts can install the [durable dialogue and read-only clock bridge](src/engine_bridge/README.md),
which uses the shared execution engine and canonical memory adapters. Its protected
source outbox covers private statements, corrections, forgetting and directed
relationship observations. Default startup retains the existing runtime; see the
[implementation evidence and remaining gates](../../docs/superpowers/reviews/2026-10-25-unified-engine-parity.md)
before selecting a profile.

## Connector contributions

The Rust connector contract and Telegram pilot support reviewed, trusted source
contributions compiled into this host. See [Contributing connectors](CONNECTOR-CONTRIBUTING.md)
for interfaces, authority boundaries and verification. Community adapters require
a rebuild and run with host privileges; installable modules are deferred.

Reviewed [community bundles](../../docs/companion/community-bundles.md) can save
declarative MCP configuration and inline SKILL.md drafts. Installation creates
disabled connections and pending content, followed by existing separate owner
start, descriptor grants and exact skill approval. It does not install executable
artifacts or native connector modules.

In a direct owner chat, successful `manage_mcp` connection, discovery, review,
grant, update, disconnect, and removal operations refresh permitted tools before
the next model call in the same run. The agent can continue the original request
without another owner message. `manage_mcp { "action": "refresh" }` also reloads
the current permitted tool snapshot without reconnecting or making remote calls.
With tool discovery enabled, the agent uses `search_tools` or `describe_tool` to
expose newly available schemas. Normal approvals, live revocation checks, and the
existing run budget still apply; refresh never retries an external mutation.

## Scoped browser work

M46 adds four separately granted browser tools for ordinary owner chat runs,
backed by a host-owned Playwright worker and explicit immutable startup policies.
See [Browser work](../../docs/companion/browser-work.md) for installation,
`ANIMAOS_RS_BROWSER_CONFIG_FILE`, one-use chat selection and output handling. The
initial controlled loopback/Windows boundary is narrower than general public
browsing or account automation; current acceptance status is in the
[handover](../../docs/superpowers/handover/2026-09-28-companion-console.md).

## Using apps

Agents can use installed software through commands, interactive terminals and the Agent Client Protocol (ACP). The owner controls which capabilities are available.

- **Policy.** `bash`, `bg_start`, `app_start`, `app_send`, `acp_start` and
  `acp_prompt` are Exec class. **Operate** asks before execution unless an
  applicable owner rule or approval covers it. **Full access** permits ordinary
  commands. **Read only** excludes them. Operator restrictions still apply.
  A command-prefix rule applies to matching commands in `bash`, `bg_start`, `app_start` and `acp_start`.
- **Background commands.** `bg_start` runs under process custody with the
  shell allowlist environment plus `PAGER=cat`/`GIT_PAGER=cat`. `bg_wait`
  blocks until a job exits, prints a pattern, or times out (max 120 s). A job
  that ends on its own wakes the agent in the conversation that started it,
  unless the agent already saw the exit or stopped it.
  `notify_on` (up to 4 texts or `/regex/`) also wakes it once per pattern
  when a new output line matches while the job keeps running, unless the
  agent has already read that line. Each job belongs to its launching agent.
  Output retains up to 2,000 lines and 1 MiB. The reader shortens individual
  lines after 16 KiB, reports truncation and keeps draining the stream.
- **App sessions.** `app_start` opens a program on a real terminal (ConPTY on
  Windows, a PTY elsewhere, 120×40 by default). `app_send` types text and named
  keys (multi-line text goes in as one bracketed paste when the app asks for
  it), `app_read` returns the visible screen and new output and can wait for
  text or for output to settle, `app_stop` ends the app and its tree. Opening
  one requires a host that can stop every descendant.
  The daemon answers the terminal queries full-screen apps block on
  (cursor position from the real screen, size, status, device attributes).
  Limits: a 1 MiB transcript (2,000 lines), 2,000 lines of scrollback, a
  16 KiB read.
- **External agents.** Use `acp_start` with the command for an installed ACP agent,
  then `acp_prompt`, `acp_read`, `acp_cancel` or `acp_stop`. Requests for
  `acp_edit`, `acp_execute`, `acp_fetch` and `acp_other` pass through
  the owner's write, execution or network policy. The host confines ACP file
  operations to the session folder. Programs handle their own sign-in.
- **Sessions.** The shared limit is four terminal or ACP sessions per agent.
  They can outlive a run, close after 30 idle minutes and end with the daemon.
  Live cards provide Stop and, during an ACP turn, Cancel.
- **Containment.** Windows assigns commands, terminal programs and ACP agents
  to Job Objects before they run. [Supported Linux hosts](../../docs/companion/linux-execution.md)
  launch inside a private PID namespace and track its init with a pidfd.
  Native macOS and Linux hosts without the required features refuse these
  launches. A process group or a cgroup writable by the same user lets a
  descendant escape. Removing execution permission cancels pending launches
  and retires affected jobs and sessions. Check `treeGone` on terminal and ACP
  stop receipts before assuming cleanup succeeded.

## API route inventory

This marked inventory follows `ApiDoc::openapi()`. Detailed authorization and limits
are documented below and enforced by handler tests. `/health` aliases `/api/health`;
`/docs`, `/docs/`, `/openapi.json` and `/metrics` are mounted utility endpoints outside
this generated operation table. Parameter names identify the same scoped resource
as the router placeholders. The legacy blocking `/run` remains a compatibility API;
the companion console sends to session `/runs` and consumes `/events`.

<!-- openapi-route-inventory:start -->

| Method   | Path                                                                                         |
| -------- | -------------------------------------------------------------------------------------------- |
| `DELETE` | `/api/agents/{agent_id}`                                                                     |
| `DELETE` | `/api/agents/{agent_id}/approval-rules/{rule_id}`                                            |
| `DELETE` | `/api/agents/{agent_id}/avatar`                                                              |
| `DELETE` | `/api/agents/{agent_id}/community-bundles/{bundle_id}`                                       |
| `DELETE` | `/api/agents/{agent_id}/connectors/discord/{connector_id}`                                   |
| `DELETE` | `/api/agents/{agent_id}/connectors/gcalendar/{connector_id}`                                 |
| `DELETE` | `/api/agents/{agent_id}/connectors/gdrive/{connector_id}`                                    |
| `DELETE` | `/api/agents/{agent_id}/connectors/mail/{provider}/{connector_id}`                           |
| `DELETE` | `/api/agents/{agent_id}/connectors/microsoft-files/{connector_id}`                           |
| `DELETE` | `/api/agents/{agent_id}/connectors/{connector_id}`                                           |
| `DELETE` | `/api/agents/{agent_id}/core-memory/{block}/{entry_id}`                                      |
| `DELETE` | `/api/agents/{agent_id}/mcp-connections/{connection_id}`                                     |
| `DELETE` | `/api/agents/{agent_id}/mcp-connections/{connection_id}/credential`                          |
| `DELETE` | `/api/agents/{agent_id}/mcp-connections/{connection_id}/oauth`                               |
| `DELETE` | `/api/agents/{agent_id}/schedules/{schedule_id}`                                             |
| `DELETE` | `/api/agents/{agent_id}/sessions/{session_id}`                                               |
| `DELETE` | `/api/agents/{agent_id}/sessions/{session_id}/voice/speech/{operation_id}`                   |
| `DELETE` | `/api/agents/{agent_id}/sessions/{session_id}/voice/transcriptions/{operation_id}`           |
| `DELETE` | `/api/connectors/oauth-apps/{provider}`                                                      |
| `DELETE` | `/api/memories/entities/{entity_id}`                                                         |
| `DELETE` | `/api/memories/facts/{fact_id}`                                                              |
| `DELETE` | `/api/memories/{memory_id}`                                                                  |
| `DELETE` | `/api/provider-keys/{provider}/{key_id}`                                                     |
| `DELETE` | `/api/providers/chatgpt`                                                                     |
| `DELETE` | `/api/providers/chatgpt/login`                                                               |
| `DELETE` | `/api/skills/{slug}`                                                                         |
| `DELETE` | `/api/system/drain`                                                                          |
| `DELETE` | `/api/system/session`                                                                        |
| `DELETE` | `/api/voice/kokoro/preview/{operation_id}`                                                   |
| `DELETE` | `/api/voice/ming/preview/{operation_id}`                                                     |
| `DELETE` | `/api/voice/local/preview/{operation_id}`                                                    |
| `GET`    | `/api/agents`                                                                                |
| `GET`    | `/api/agents/{agent_id}`                                                                     |
| `GET`    | `/api/agents/{agent_id}/agent-files`                                                         |
| `GET`    | `/api/agents/{agent_id}/approval-policy`                                                     |
| `GET`    | `/api/agents/{agent_id}/approval-rules`                                                      |
| `GET`    | `/api/agents/{agent_id}/attachments/{attachment_id}`                                         |
| `GET`    | `/api/agents/{agent_id}/attachments/{attachment_id}/pages/{page}`                            |
| `GET`    | `/api/agents/{agent_id}/autonomy`                                                            |
| `GET`    | `/api/agents/{agent_id}/avatar`                                                              |
| `GET`    | `/api/agents/{agent_id}/browser-policies`                                                    |
| `GET`    | `/api/agents/{agent_id}/browser-scopes`                                                      |
| `GET`    | `/api/agents/{agent_id}/browser-setup`                                                       |
| `GET`    | `/api/agents/{agent_id}/community-bundles`                                                   |
| `GET`    | `/api/agents/{agent_id}/community-bundles/{bundle_id}`                                       |
| `GET`    | `/api/agents/{agent_id}/connectors`                                                          |
| `GET`    | `/api/agents/{agent_id}/connectors/discord`                                                  |
| `GET`    | `/api/agents/{agent_id}/connectors/gcalendar`                                                |
| `GET`    | `/api/agents/{agent_id}/connectors/gcalendar/{connector_id}/writes`                          |
| `GET`    | `/api/agents/{agent_id}/connectors/gdrive`                                                   |
| `GET`    | `/api/agents/{agent_id}/connectors/mail/{provider}`                                          |
| `GET`    | `/api/agents/{agent_id}/connectors/mail/{provider}/{connector_id}/drafts`                    |
| `GET`    | `/api/agents/{agent_id}/connectors/mail/{provider}/{connector_id}/messages`                  |
| `GET`    | `/api/agents/{agent_id}/connectors/microsoft-files`                                          |
| `GET`    | `/api/agents/{agent_id}/connectors/microsoft-files/{connector_id}/files`                     |
| `GET`    | `/api/agents/{agent_id}/connectors/{connector_id}/messages`                                  |
| `GET`    | `/api/agents/{agent_id}/core-memory`                                                         |
| `GET`    | `/api/agents/{agent_id}/events`                                                              |
| `GET`    | `/api/agents/{agent_id}/jobs`                                                                |
| `GET`    | `/api/agents/{agent_id}/jobs/{job_id}/attempts/{attempt}/artifacts/{index}`                  |
| `GET`    | `/api/agents/{agent_id}/learning-policy`                                                     |
| `GET`    | `/api/agents/{agent_id}/memory-maintenance/policy`                                           |
| `GET`    | `/api/agents/{agent_id}/browser-profiles`                                                    |
| `GET`    | `/api/agents/{agent_id}/memory-maintenance/operations`                                       |
| `GET`    | `/api/agents/{agent_id}/learning-reviews`                                                    |
| `GET`    | `/api/agents/{agent_id}/learning-reviews/{review_id}`                                        |
| `GET`    | `/api/agents/{agent_id}/mcp-connections`                                                     |
| `GET`    | `/api/agents/{agent_id}/mcp-connections/{connection_id}`                                     |
| `GET`    | `/api/agents/{agent_id}/mcp-connections/{connection_id}/oauth/status`                        |
| `GET`    | `/api/agents/{agent_id}/memories/recent`                                                     |
| `GET`    | `/api/agents/{agent_id}/memory-publications`                                                 |
| `GET`    | `/api/agents/{agent_id}/memory-publications/{publication_id}`                                |
| `GET`    | `/api/agents/{agent_id}/message-search`                                                      |
| `GET`    | `/api/agents/{agent_id}/runs/{run_id}`                                                       |
| `GET`    | `/api/agents/{agent_id}/runs/{run_id}/browser-scope`                                         |
| `GET`    | `/api/agents/{agent_id}/runs/{run_id}/recovery`                                              |
| `GET`    | `/api/agents/{agent_id}/schedules`                                                           |
| `GET`    | `/api/agents/{agent_id}/schedules/{schedule_id}/history`                                     |
| `GET`    | `/api/agents/{agent_id}/schedules/{schedule_id}/status`                                      |
| `GET`    | `/api/agents/{agent_id}/sessions`                                                            |
| `GET`    | `/api/agents/{agent_id}/sessions/{session_id}`                                               |
| `GET`    | `/api/agents/{agent_id}/sessions/{session_id}/clarifications`                                |
| `GET`    | `/api/agents/{agent_id}/sessions/{session_id}/export`                                        |
| `GET`    | `/api/agents/{agent_id}/sessions/{session_id}/images`                                        |
| `GET`    | `/api/agents/{agent_id}/sessions/{session_id}/messages`                                      |
| `GET`    | `/api/agents/{agent_id}/sessions/{session_id}/runs`                                          |
| `GET`    | `/api/agents/{agent_id}/sessions/{session_id}/voice`                                         |
| `GET`    | `/api/agents/{agent_id}/sessions/{session_id}/voice/speech`                                  |
| `GET`    | `/api/agents/{agent_id}/tasks`                                                               |
| `GET`    | `/api/agents/{agent_id}/workflows`                                                           |
| `GET`    | `/api/agents/{agent_id}/workflows/{workflow_id}`                                             |
| `GET`    | `/api/agents/{agent_id}/workflows/{workflow_id}/steps/{step_id}/attempts/{job_id}`           |
| `GET`    | `/api/approvals`                                                                             |
| `GET`    | `/api/capabilities`                                                                          |
| `GET`    | `/api/connectors/gcalendar/callback`                                                         |
| `GET`    | `/api/connectors/gdrive/callback`                                                            |
| `GET`    | `/api/connectors/mail/{provider}/callback`                                                   |
| `GET`    | `/api/connectors/microsoft-files/callback`                                                   |
| `GET`    | `/api/connectors/oauth-apps/{provider}`                                                      |
| `GET`    | `/api/goals`                                                                                 |
| `GET`    | `/api/goals/{goal_id}/jobs`                                                                  |
| `GET`    | `/api/health`                                                                                |
| `GET`    | `/api/logs`                                                                                  |
| `GET`    | `/api/logs/stream`                                                                           |
| `GET`    | `/api/memories/entities`                                                                     |
| `GET`    | `/api/memories/export`                                                                       |
| `GET`    | `/api/memories/facts`                                                                        |
| `GET`    | `/api/memories/readiness`                                                                    |
| `GET`    | `/api/memories/recall`                                                                       |
| `GET`    | `/api/memories/recent`                                                                       |
| `GET`    | `/api/memories/relationships`                                                                |
| `GET`    | `/api/memories/search`                                                                       |
| `GET`    | `/api/memories/{memory_id}/trace`                                                            |
| `GET`    | `/api/provider-keys`                                                                         |
| `GET`    | `/api/providers`                                                                             |
| `GET`    | `/api/providers/catalog`                                                                     |
| `GET`    | `/api/providers/chatgpt/models`                                                              |
| `GET`    | `/api/providers/chatgpt/status`                                                              |
| `GET`    | `/api/providers/local`                                                                       |
| `GET`    | `/api/ready`                                                                                 |
| `GET`    | `/api/search`                                                                                |
| `GET`    | `/api/settings/look`                                                                         |
| `GET`    | `/api/settings/second-opinion`                                                               |
| `GET`    | `/api/settings/side-model`                                                                   |
| `GET`    | `/api/skill-drafts`                                                                          |
| `GET`    | `/api/skill-ledger`                                                                          |
| `GET`    | `/api/skills`                                                                                |
| `GET`    | `/api/skills/{slug}`                                                                         |
| `GET`    | `/api/status`                                                                                |
| `GET`    | `/api/swarms`                                                                                |
| `GET`    | `/api/swarms/{swarm_id}`                                                                     |
| `GET`    | `/api/swarms/{swarm_id}/events`                                                              |
| `GET`    | `/api/system`                                                                                |
| `GET`    | `/api/system/drain`                                                                          |
| `GET`    | `/api/usage/export.csv`                                                                      |
| `GET`    | `/api/usage/limit`                                                                           |
| `GET`    | `/api/usage/pricing`                                                                         |
| `GET`    | `/api/usage/records`                                                                         |
| `GET`    | `/api/usage/summary`                                                                         |
| `GET`    | `/api/voice/kokoro`                                                                          |
| `GET`    | `/api/voice/ming`                                                                            |
| `GET`    | `/api/voice/live/models`                                                                     |
| `GET`    | `/api/voice/local/capabilities`                                                              |
| `GET`    | `/api/voice/whisper`                                                                         |
| `GET`    | `/api/workspace`                                                                             |
| `GET`    | `/api/workspace/avatar`                                                                      |
| `GET`    | `/api/workspace/file`                                                                        |
| `GET`    | `/api/workspace/file/download`                                                               |
| `GET`    | `/api/workspace/files`                                                                       |
| `GET`    | `/api/workspace/inspect`                                                                     |
| `GET`    | `/api/skill-drafts/{draft_id}/evaluation`                                                    |
| `GET`    | `/api/skills/{slug}/evaluation-suite`                                                        |
| `PATCH`  | `/api/agents/{agent_id}`                                                                     |
| `PATCH`  | `/api/agents/{agent_id}/community-bundles/{bundle_id}`                                       |
| `PATCH`  | `/api/agents/{agent_id}/connectors/discord/{connector_id}`                                   |
| `PATCH`  | `/api/agents/{agent_id}/core-memory/{block}/{entry_id}`                                      |
| `PATCH`  | `/api/agents/{agent_id}/learning-policy`                                                     |
| `PATCH`  | `/api/agents/{agent_id}/memory-maintenance/policy`                                           |
| `PATCH`  | `/api/agents/{agent_id}/memory-maintenance/operations/{operation_id}`                        |
| `PATCH`  | `/api/agents/{agent_id}/learning-reviews/{review_id}/proposals/{proposal_id}`                |
| `PATCH`  | `/api/agents/{agent_id}/mcp-connections/{connection_id}`                                     |
| `PATCH`  | `/api/agents/{agent_id}/mcp-connections/{connection_id}/grants/{alias}`                      |
| `PATCH`  | `/api/agents/{agent_id}/schedules/{schedule_id}`                                             |
| `PATCH`  | `/api/agents/{agent_id}/sessions/{session_id}`                                               |
| `PATCH`  | `/api/memories/facts/{fact_id}`                                                              |
| `PATCH`  | `/api/memories/{memory_id}`                                                                  |
| `PATCH`  | `/api/skills/{slug}`                                                                         |
| `POST`   | `/api/agents`                                                                                |
| `POST`   | `/api/agents/generate-profile`                                                               |
| `POST`   | `/api/agents/{agent_id}/acp-sessions/{session_id}/cancel`                                    |
| `POST`   | `/api/agents/{agent_id}/acp-sessions/{session_id}/stop`                                      |
| `POST`   | `/api/agents/{agent_id}/app-sessions/{session_id}/stop`                                      |
| `POST`   | `/api/agents/{agent_id}/approval-rules`                                                      |
| `POST`   | `/api/agents/{agent_id}/automation-events`                                                   |
| `POST`   | `/api/agents/{agent_id}/community-bundles`                                                   |
| `POST`   | `/api/agents/{agent_id}/community-bundles/reviews`                                           |
| `POST`   | `/api/agents/{agent_id}/community-bundles/{bundle_id}/update`                                |
| `POST`   | `/api/agents/{agent_id}/connectors/discord`                                                  |
| `POST`   | `/api/agents/{agent_id}/connectors/discord/check`                                            |
| `POST`   | `/api/agents/{agent_id}/connectors/discord/{connector_id}/activate`                          |
| `POST`   | `/api/agents/{agent_id}/connectors/discord/{connector_id}/outbound/suppress`                 |
| `POST`   | `/api/agents/{agent_id}/connectors/discord/{connector_id}/restart`                           |
| `POST`   | `/api/agents/{agent_id}/connectors/discord/{connector_id}/retry`                             |
| `POST`   | `/api/agents/{agent_id}/connectors/gcalendar`                                                |
| `POST`   | `/api/agents/{agent_id}/connectors/gcalendar/{connector_id}/writes/{write_id}/approve`       |
| `POST`   | `/api/agents/{agent_id}/connectors/gcalendar/{connector_id}/writes/{write_id}/reject`        |
| `POST`   | `/api/agents/{agent_id}/connectors/gdrive`                                                   |
| `POST`   | `/api/agents/{agent_id}/connectors/mail/{provider}`                                          |
| `POST`   | `/api/agents/{agent_id}/connectors/mail/{provider}/{connector_id}/drafts`                    |
| `POST`   | `/api/agents/{agent_id}/connectors/mail/{provider}/{connector_id}/drafts/{draft_id}/approve` |
| `POST`   | `/api/agents/{agent_id}/connectors/mail/{provider}/{connector_id}/drafts/{draft_id}/reject`  |
| `POST`   | `/api/agents/{agent_id}/connectors/microsoft-files/connect`                                  |
| `POST`   | `/api/agents/{agent_id}/connectors/telegram`                                                 |
| `POST`   | `/api/agents/{agent_id}/connectors/{connector_id}/messages`                                  |
| `POST`   | `/api/agents/{agent_id}/connectors/{connector_id}/pairings/{chat_id}/approve`                |
| `POST`   | `/api/agents/{agent_id}/connectors/{connector_id}/restart`                                   |
| `POST`   | `/api/agents/{agent_id}/core-memory/{block}`                                                 |
| `POST`   | `/api/agents/{agent_id}/jobs`                                                                |
| `POST`   | `/api/agents/{agent_id}/jobs/{job_id}/approve`                                               |
| `POST`   | `/api/agents/{agent_id}/jobs/{job_id}/cancel`                                                |
| `POST`   | `/api/agents/{agent_id}/jobs/{job_id}/retry`                                                 |
| `POST`   | `/api/agents/{agent_id}/jobs/{job_id}/review`                                                |
| `POST`   | `/api/agents/{agent_id}/learning-reviews/{review_id}/cancel`                                 |
| `POST`   | `/api/agents/{agent_id}/memory-maintenance/sources`                                          |
| `POST`   | `/api/agents/{agent_id}/browser-profiles`                                                    |
| `GET`    | `/api/agents/{agent_id}/connected-search/sources`                                            |
| `PUT`    | `/api/agents/{agent_id}/connected-search/sources/{connector_id}`                             |
| `POST`   | `/api/agents/{agent_id}/connected-search/refresh`                                            |
| `POST`   | `/api/agents/{agent_id}/connected-search/query`                                              |
| `GET`    | `/api/agents/{agent_id}/connected-search/items/{citation_id}`                                |
| `GET`    | `/api/agents/{agent_id}/account-workflow-rules`                                              |
| `POST`   | `/api/agents/{agent_id}/account-workflow-rules`                                              |
| `PATCH`  | `/api/agents/{agent_id}/account-workflow-rules/{rule_id}`                                    |
| `DELETE` | `/api/agents/{agent_id}/account-workflow-rules/{rule_id}`                                    |
| `GET`    | `/api/agents/{agent_id}/account-workflow-rules/{rule_id}/events`                             |
| `POST`   | `/api/agents/{agent_id}/browser-destinations`                                                |
| `POST`   | `/api/agents/{agent_id}/browser-destinations/{destination_id}/revoke`                        |
| `POST`   | `/api/agents/{agent_id}/browser-profiles/{profile_id}/sign-in/start`                         |
| `POST`   | `/api/agents/{agent_id}/browser-profiles/{profile_id}/sign-in/finish`                        |
| `POST`   | `/api/agents/{agent_id}/browser-profiles/{profile_id}/revoke`                                |
| `POST`   | `/api/agents/{agent_id}/memory-maintenance/review`                                           |
| `POST`   | `/api/agents/{agent_id}/memory-publications`                                                 |
| `POST`   | `/api/agents/{agent_id}/memory-publications/{publication_id}/control`                        |
| `POST`   | `/api/agents/{agent_id}/memory-maintenance/operations/{operation_id}/undo`                   |
| `POST`   | `/api/agents/{agent_id}/learning-reviews/{review_id}/proposals/{proposal_id}/skill-draft`    |
| `POST`   | `/api/agents/{agent_id}/learning-reviews/{review_id}/proposals/{proposal_id}/undo`           |
| `POST`   | `/api/agents/{agent_id}/main-chat`                                                           |
| `POST`   | `/api/agents/{agent_id}/mcp-connections`                                                     |
| `POST`   | `/api/agents/{agent_id}/mcp-connections/{connection_id}/connect`                             |
| `POST`   | `/api/agents/{agent_id}/mcp-connections/{connection_id}/disconnect`                          |
| `POST`   | `/api/agents/{agent_id}/mcp-connections/{connection_id}/discover`                            |
| `POST`   | `/api/agents/{agent_id}/mcp-connections/{connection_id}/oauth/cancel`                        |
| `POST`   | `/api/agents/{agent_id}/mcp-connections/{connection_id}/oauth/start`                         |
| `POST`   | `/api/agents/{agent_id}/mcp-connections/{connection_id}/review`                              |
| `POST`   | `/api/agents/{agent_id}/messages`                                                            |
| `POST`   | `/api/agents/{agent_id}/run`                                                                 |
| `POST`   | `/api/agents/{agent_id}/runs/{run_id}/browser-scope/stop`                                    |
| `POST`   | `/api/agents/{agent_id}/runs/{run_id}/browser-scope/takeover`                                |
| `POST`   | `/api/agents/{agent_id}/runs/{run_id}/browser-scope/resume`                                  |
| `POST`   | `/api/agents/{agent_id}/runs/{run_id}/learning-review`                                       |
| `POST`   | `/api/agents/{agent_id}/runs/{run_id}/recovery`                                              |
| `POST`   | `/api/agents/{agent_id}/runs/{run_id}/stop`                                                  |
| `POST`   | `/api/agents/{agent_id}/schedules`                                                           |
| `POST`   | `/api/agents/{agent_id}/schedules/import`                                                    |
| `POST`   | `/api/agents/{agent_id}/schedules/{schedule_id}/done`                                        |
| `POST`   | `/api/agents/{agent_id}/schedules/{schedule_id}/resend`                                      |
| `POST`   | `/api/agents/{agent_id}/schedules/{schedule_id}/run`                                         |
| `POST`   | `/api/agents/{agent_id}/schedules/{schedule_id}/snooze`                                      |
| `POST`   | `/api/agents/{agent_id}/sessions`                                                            |
| `POST`   | `/api/agents/{agent_id}/sessions/{session_id}/attachments`                                   |
| `POST`   | `/api/agents/{agent_id}/sessions/{session_id}/clarifications/{request_id}/answer`            |
| `POST`   | `/api/agents/{agent_id}/sessions/{session_id}/clear`                                         |
| `POST`   | `/api/agents/{agent_id}/sessions/{session_id}/compact`                                       |
| `POST`   | `/api/agents/{agent_id}/sessions/{session_id}/runs`                                          |
| `POST`   | `/api/agents/{agent_id}/sessions/{session_id}/side-question`                                 |
| `POST`   | `/api/agents/{agent_id}/sessions/{session_id}/voice/dictation/{operation_id}`                |
| `POST`   | `/api/agents/{agent_id}/sessions/{session_id}/voice/kokoro`                                  |
| `POST`   | `/api/agents/{agent_id}/sessions/{session_id}/voice/live/{operation_id}`                     |
| `POST`   | `/api/agents/{agent_id}/sessions/{session_id}/voice/ming`                                    |
| `POST`   | `/api/agents/{agent_id}/sessions/{session_id}/voice/speech`                                  |
| `POST`   | `/api/agents/{agent_id}/sessions/{session_id}/voice/talk`                                    |
| `POST`   | `/api/agents/{agent_id}/sessions/{session_id}/voice/talk/warm`                               |
| `POST`   | `/api/agents/{agent_id}/sessions/{session_id}/voice/transcriptions`                          |
| `POST`   | `/api/agents/{agent_id}/welcome`                                                             |
| `POST`   | `/api/agents/{agent_id}/workflows`                                                           |
| `POST`   | `/api/agents/{agent_id}/workflows/{workflow_id}/cancel`                                      |
| `POST`   | `/api/agents/{agent_id}/workflows/{workflow_id}/resume`                                      |
| `POST`   | `/api/approvals/{approval_id}/decision`                                                      |
| `POST`   | `/api/goals`                                                                                 |
| `POST`   | `/api/goals/{goal_id}/status`                                                                |
| `POST`   | `/api/memories`                                                                              |
| `POST`   | `/api/memories/entities`                                                                     |
| `POST`   | `/api/memories/evaluated`                                                                    |
| `POST`   | `/api/memories/evaluations`                                                                  |
| `POST`   | `/api/memories/relationships`                                                                |
| `POST`   | `/api/memories/retention`                                                                    |
| `POST`   | `/api/provider-keys/{provider}`                                                              |
| `POST`   | `/api/provider-keys/{provider}/{key_id}/wake`                                                |
| `POST`   | `/api/providers/chatgpt/login`                                                               |
| `POST`   | `/api/providers/chatgpt/models/refresh`                                                      |
| `POST`   | `/api/providers/{provider}/catalog/refresh`                                                  |
| `POST`   | `/api/providers/{provider}/test`                                                             |
| `POST`   | `/api/schedules/preview`                                                                     |
| `POST`   | `/api/skill-drafts/{draft_id}/approve`                                                       |
| `POST`   | `/api/skill-drafts/{draft_id}/reject`                                                        |
| `POST`   | `/api/skills/import`                                                                         |
| `POST`   | `/api/skills/{slug}/approve`                                                                 |
| `POST`   | `/api/skills/{slug}/revert-last`                                                             |
| `POST`   | `/api/swarms`                                                                                |
| `POST`   | `/api/swarms/{swarm_id}/run`                                                                 |
| `POST`   | `/api/system/actions/{action}`                                                               |
| `POST`   | `/api/system/drain`                                                                          |
| `POST`   | `/api/system/session`                                                                        |
| `POST`   | `/api/system/shutdown`                                                                       |
| `POST`   | `/api/voice/kokoro`                                                                          |
| `POST`   | `/api/voice/kokoro/preview`                                                                  |
| `POST`   | `/api/voice/ming`                                                                            |
| `POST`   | `/api/voice/ming/preview`                                                                    |
| `POST`   | `/api/voice/local/preview/{operation_id}`                                                    |
| `POST`   | `/api/voice/local/preview/{operation_id}/check`                                              |
| `POST`   | `/api/voice/whisper`                                                                         |
| `POST`   | `/api/workspace/bootstrap`                                                                   |
| `POST`   | `/api/workspace/pick-folder`                                                                 |
| `POST`   | `/api/workspace/resume`                                                                      |
| `POST`   | `/api/skill-drafts/{draft_id}/evaluation`                                                    |
| `POST`   | `/api/skill-drafts/{draft_id}/evaluation/cancel`                                             |
| `PUT`    | `/api/agents/{agent_id}/approval-policy`                                                     |
| `PUT`    | `/api/agents/{agent_id}/autonomy`                                                            |
| `PUT`    | `/api/agents/{agent_id}/avatar`                                                              |
| `PUT`    | `/api/agents/{agent_id}/connectors/discord/{connector_id}/credential`                        |
| `PUT`    | `/api/agents/{agent_id}/connectors/discord/{connector_id}/settings`                          |
| `PUT`    | `/api/agents/{agent_id}/connectors/microsoft-files/{connector_id}/selection`                 |
| `PUT`    | `/api/agents/{agent_id}/connectors/{connector_id}/credential`                                |
| `PUT`    | `/api/agents/{agent_id}/mcp-connections/{connection_id}/credential`                          |
| `PUT`    | `/api/agents/{agent_id}/runs/{run_id}/browser-scope`                                         |
| `PUT`    | `/api/agents/{agent_id}/sessions/{session_id}/voice/live/{operation_id}`                     |
| `PUT`    | `/api/agents/{agent_id}/tasks`                                                               |
| `PUT`    | `/api/connectors/oauth-apps/{provider}`                                                      |
| `PUT`    | `/api/provider-keys/{provider}/strategy`                                                     |
| `PUT`    | `/api/settings/look`                                                                         |
| `PUT`    | `/api/settings/second-opinion`                                                               |
| `PUT`    | `/api/settings/side-model`                                                                   |
| `PUT`    | `/api/skills/{slug}`                                                                         |
| `PUT`    | `/api/system/autostart`                                                                      |
| `PUT`    | `/api/usage/limit`                                                                           |
| `PUT`    | `/api/usage/pricing`                                                                         |
| `PUT`    | `/api/workspace`                                                                             |
| `PUT`    | `/api/workspace/avatar`                                                                      |
| `PUT`    | `/api/skills/{slug}/evaluation-suite`                                                        |

| `GET` | `/api/agents/{agent_id}/workflow-templates` | List reusable workflow templates |
| `POST` | `/api/agents/{agent_id}/workflow-templates` | Save a revision-checked template |
| `GET` | `/api/agents/{agent_id}/workflow-templates/{slug}` | Read a saved template |
| `DELETE` | `/api/agents/{agent_id}/workflow-templates/{slug}` | Remove a template from the picker, retain pinned runs |
| `POST` | `/api/agents/{agent_id}/workflow-templates/{slug}/run` | Start a fresh run or recover an exact retry |
| `GET` | `/api/agents/{agent_id}/tool-results/{artifact_id}` | Read a bounded saved-result page |
| `GET` | `/api/agents/{agent_id}/tool-results/{artifact_id}/download` | Download a saved result |
| `GET` | `/api/skills/{slug}/learning` |
| `POST` | `/api/skills/{slug}/feedback` |
| `GET` | `/api/agents/{agent_id}/runs/{run_id}/skill-feedback` | List observed package versions and review requests |
| `POST` | `/api/agents/{agent_id}/runs/{run_id}/skill-feedback` | Record an owner correction with optional skill attribution |
| `GET` | `/api/doctor` |
| `GET` | `/api/doctor/memory-index` |
| `POST` | `/api/doctor/memory-index` |
| `GET` | `/api/agents/{agent_id}/doctor/repairs` |
| `POST` | `/api/agents/{agent_id}/doctor/repairs` |
| `POST` | `/api/agents/{agent_id}/doctor/undo` |
| `GET` | `/api/agents/{agent_id}/standing-intents` |
| `POST` | `/api/agents/{agent_id}/standing-intents` |
| `PUT` | `/api/agents/{agent_id}/standing-intents/{intent_id}` |
| `POST` | `/api/agents/{agent_id}/standing-intents/{intent_id}/cancel` |
| `POST` | `/api/agents/{agent_id}/standing-intents/undo` |
| `GET` | `/api/agents/{agent_id}/paired-devices` |
| `POST` | `/api/agents/{agent_id}/paired-devices` |
| `POST` | `/api/agents/{agent_id}/paired-devices/{device_id}/revoke` |

| `GET` | `/api/agents/archived` | List archived companions and unfinished local erasures |
| `GET` | `/api/agents/{agent_id}/lifecycle` | Review private memory and chat counts, reset progress and current revision |
| `PUT` | `/api/agents/{agent_id}/archive` | Archive or restore a companion and its helpers |
| `POST` | `/api/agents/{agent_id}/reset` | Resume or start a reviewed reset and open a fresh main chat |
| `GET` | `/api/agents/{agent_id}/personality` | Read the active personality source |
| `POST` | `/api/agents/{agent_id}/personality/preview` | Preview a personality without saving it |
| `PUT` | `/api/agents/{agent_id}/personality` | Save a revision-checked personality |
| `GET` | `/api/agents/{agent_id}/workspace-context` | Inspect the per-agent workspace binding |
| `PUT` | `/api/agents/{agent_id}/workspace-context` | Save or clear a revision-checked workspace binding |

| `POST` | `/api/agents/{agent_id}/sessions/{session_id}/revise` |

| `POST` | `/api/agents/{agent_id}/sessions/{session_id}/queue/{run_id}/steer` |
| `PATCH` | `/api/agents/{agent_id}/sessions/{session_id}/queue/{run_id}` |

| `GET` | `/api/agents/{agent_id}/sessions/{session_id}/model-preferences` |
| `GET` | `/api/agents/{agent_id}/goal-activity` |
| `GET` | `/api/agents/{agent_id}/sessions/{session_id}/goals` |
| `PATCH` | `/api/agents/{agent_id}/sessions/{session_id}/goals/{goal_id}` |
| `PATCH` | `/api/agents/{agent_id}/sessions/{session_id}/model-preferences` |
| `GET` | `/api/agents/{agent_id}/sessions/{session_id}/capabilities` |
| `GET` | `/api/agents/{agent_id}/sessions/{session_id}/results` |
| `POST` | `/api/agents/{agent_id}/sessions/{session_id}/results` |
| `PATCH` | `/api/agents/{agent_id}/sessions/{session_id}/results/{result_id}` |
| `GET` | `/api/agents/{agent_id}/sessions/{session_id}/reviews` |
| `POST` | `/api/agents/{agent_id}/sessions/{session_id}/reviews` |
| `POST` | `/api/agents/{agent_id}/sessions/{session_id}/reviews/{review_id}/cancel` |
| `GET` | `/api/agents/{agent_id}/sessions/{session_id}/shares` |
| `POST` | `/api/agents/{agent_id}/sessions/{session_id}/shares` |
| `DELETE` | `/api/agents/{agent_id}/sessions/{session_id}/shares/{share_id}` |
| `GET` | `/api/shared/conversations/{share_id}` |
| `GET` | `/api/shared/conversations/{share_id}/messages` |

| `GET` | `/api/projects` |
| `POST` | `/api/projects` |
| `GET` | `/api/projects/manage` |
| `GET` | `/api/projects/{project_id}` |
| `PATCH` | `/api/projects/{project_id}` |
| `DELETE` | `/api/projects/{project_id}` |
| `PUT` | `/api/projects/{project_id}/members` |
| `POST` | `/api/projects/{project_id}/resources` |
| `PATCH` | `/api/projects/{project_id}/resources/{resource_id}` |
| `DELETE` | `/api/projects/{project_id}/resources/{resource_id}` |
| `PUT` | `/api/projects/{project_id}/resource-order` |
| `GET` | `/api/projects/{project_id}/resources/{resource_id}/preview` |
| `GET` | `/api/projects/{project_id}/context` |
| `POST` | `/api/projects/{project_id}/knowledge/sources` |
| `GET` | `/api/projects/{project_id}/knowledge/connected-sources` |
| `POST` | `/api/projects/{project_id}/knowledge/connected-sources` |
| `GET` | `/api/projects/{project_id}/knowledge/status` |
| `POST` | `/api/projects/{project_id}/knowledge/refresh` |
| `GET` | `/api/projects/{project_id}/knowledge/search` |
| `GET` | `/api/projects/{project_id}/knowledge/citations/{citation_id}` |
| `GET` | `/api/projects/{project_id}/knowledge/citations/{citation_id}/page` |
| `GET` | `/api/projects/{project_id}/chats` |
| `PUT` | `/api/agents/{agent_id}/sessions/{session_id}/project` |
| `GET` | `/api/agents/{agent_id}/runs/{run_id}/outcome` |
| `POST` | `/api/agents/{agent_id}/runs/{run_id}/outcome/accept` |
| `POST` | `/api/agents/{agent_id}/runs/{run_id}/outcome/close` |
| `GET` | `/api/task-regression-suites` |
| `POST` | `/api/task-regression-suites` |
| `GET` | `/api/task-regression-configs/{agent_id}` |
| `POST` | `/api/task-regressions` |
| `GET` | `/api/task-regressions/{id}` |
| `POST` | `/api/task-regressions/{id}/cancel` |

<!-- openapi-route-inventory:end -->

### Current workspace report downloads

See [project sources](../../docs/companion/project-sources.md) for selected connected sources and freshness checks.

The owner can select a `.txt`, `.md` or `.csv` in **Files**, then click
**Download current file**. `GET /api/workspace/file/download?path=...` uses the
existing local-owner read authority and refuses malformed/duplicate/unknown query
fields. It returns the captured raw UTF-8 bytes, including empty files, BOM and
CRLF, up to 1 MiB without truncation or changing the source. This is the current
file at the click, rather than a version lock on an earlier preview.

Every path component retains Files exclusions and hidden-entry policy through
held nofollow regular-file reads. Complete captured text is checked for existing
control/credential markers; these heuristics are not a universal secrecy promise.
Symlinks/reparse points and nonregular files are refused; ordinary hard-link
semantics are unchanged. Four physical read leases are shared with document
admission, with no queued retry and a ten-second absolute deadline. Dropping or
cancelling a request retains capacity until its blocking read retires.

Success uses attachment/octet-stream, a safely encoded basename, nosniff and an
exact length; handler successes and errors use no-store. The SDK bounds the body
independently. No parser, model, upload record, artifact store or writer grant is
created by downloading. See the [M68 plan](../../docs/superpowers/plans/2026-10-16-companion-report-downloads-m68.md).

## ChatGPT subscription

In the web console, open agent settings and choose **ChatGPT subscription** as
the provider. Click **Connect ChatGPT**, follow **Continue on OpenAI**, and enter
the displayed code. Device-code login must be enabled in your ChatGPT security
settings (or allowed by your workspace administrator). Codes expire after 15
minutes. After connection, select a model available to your account and save
the agent settings. `gpt-5.5` is a suggestion; custom model IDs are supported.

The `chatgpt` provider uses subscription inference directly while Anima retains
its agent loop, conversation history, tools, and permission checks. It does not
require Codex CLI or an API key and does not fall back to API-key billing when
subscription limits are reached. Model access and quota depend on the signed-in
account. This does not provide subscription billing for the separate embedding
provider.

The daemon owns device polling, token refresh, and OS credential-store
persistence. Tokens never go to the web client or workspace files. Disconnect
removes Anima's local credential; it does not sign out of ChatGPT in your browser.
Account endpoints require local-owner access and return `Cache-Control: no-store`:

| Method | Endpoint                        | Purpose                                       |
| ------ | ------------------------------- | --------------------------------------------- |
| GET    | `/api/providers/chatgpt/status` | Redacted account and pending login status     |
| POST   | `/api/providers/chatgpt/login`  | Start or recover pending device authorization |
| DELETE | `/api/providers/chatgpt/login`  | Cancel pending sign-in                        |
| DELETE | `/api/providers/chatgpt`        | Disconnect Anima's subscription account       |

SDK callers can use `client.chatgpt.status()`, `.login()`, `.cancel()`, and
`.disconnect()`. The production host uses the OS vault; deterministic test
routers use isolated memory and cannot initiate real authorization.

Protocol references: [OpenAI device authorization](https://learn.chatgpt.com/docs/auth#preferred-device-code-authentication-beta)
and [OpenClaw's direct subscription transport](https://github.com/openclaw/openclaw/blob/main/packages/ai/src/providers/openai-chatgpt-responses.ts).

`anima-daemon` is the runnable Rust host in `hosts/rust-daemon`. It is the
current Axum HTTP/SSE boundary for animaOS, wiring the reusable crates in
`packages/core-rust` to real infrastructure such as model providers, optional
Postgres persistence, streaming clients, and Telegram. Telegram polling,
pairing, dedicated message threads, scheduled delivery, and restart recovery
run inside this daemon; there is no second connector process.

For an implementation walkthrough, see [Rust Daemon Architecture](../../docs/rust-daemon-architecture.md).

## Native memory removal

The optional `memory_remove` tool removes one obsolete or explicitly withdrawn
active Fact record belonging to the calling agent. The owner must grant it
explicitly, including through **Allow removing saved facts** in web settings.
Registration and capability inventory do not grant it; standard profiles and
existing agent configurations stay unchanged. Existing Write Allow/Ask/Deny
policy applies, so a grant does not always produce an approval prompt.

Its only arguments are `id` (at most 256 UTF-8 bytes) and `expected_content`
(the full current text, 1–8,000 characters). Search first; do not trim, paraphrase,
use an excerpt, pass a query/batch, or force removal. Own-agent/Fact/visibility and
exact text are rechecked under the same write lock as deletion and persistence.
Foreign, hidden, non-Fact, missing and stale records are refused without mutation.

The operation uses existing snapshot rollback and citation cleanup. Related
citation references change under the established deletion policy; other memory
records remain. A reported committed-but-durability-uncertain save keeps the
committed canonical state while returning an error. Embedding cleanup is best
effort with canonical absence rechecked before index removal. Inspect an error
before retrying; it does not universally prove that removal did not occur.

This is active-record hard removal. Chats, reflections, retained temporal facts,
action receipts and backups may still contain the old text. It is not the core
MemoryPort's revisioned tombstone/forget operation, complete erasure, semantic
consolidation, or a cross-store transaction. Owner API/UI deletion remains a
separate existing operation.

## Long-running work safeguards

- The scheduler keeps scanning while jobs run, admits at most eight scheduled jobs,
  and holds at most one slot per agent through completion and persistence. Jobs
  also share the daemon's global run limit. Excess due work stays unclaimed.
- Each occurrence is persisted before execution. If startup finds a claimed
  occurrence without a terminal outcome, it disables that schedule and records
  `schedule_run_interrupted`, unless its owner had stopped that run: a stopped
  occurrence records `stopped` (`schedule_run_stopped`) and keeps the schedule
  enabled, as a stop does while the daemon runs. Review the agent's actions
  before explicitly re-enabling it. Uncertain external actions are not
  automatically replayed.
  Failed and interrupted runs are reported in the agent's main chat; a one-time
  reminder posts its saved text there instead of its reply.
  If recovery cannot be persisted, schedule admission stays closed and retries.
  The same reconciliation handles orphaned runs after a storage failure while
  the daemon remains open; active jobs are excluded.
- Swarm `tokenBudget` is a per-dispatch **observed** token limit shared by manager
  and workers. The daemon checks it before each model request; the core also
  checks before agent runs. Zero blocks execution and omission is unlimited.
  Already in-flight requests may overshoot: this is not a hard billing cap.
  Completed totals include retired managers and are stable under UI polling.
- Browser disconnects and HTTP timeouts do not cancel admitted agent or swarm
  runs. Swarm workers retain global admission and per-swarm serialization through
  their final durable commit and completion event. Running intent is saved before
  model execution; failed commits keep that marker for interrupted recovery.
- Full checkpoint-based mission resume across daemon restarts is not yet
  integrated into the host. Interactive runs are not drained on daemon shutdown;
  persisted interrupted runs are reported as failed, not automatically replayed.

---

## Environment variables

| Variable                                              | Required                   | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------------------------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ANTHROPIC_API_KEY`                                   | Yes (for Anthropic models) | API key for the Anthropic provider. Aliases: `ANTHROPIC_KEY`, `ANTHROPIC_TOKEN`, `CLAUDE_API_KEY`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `OPENAI_API_KEY`                                      | Yes (for OpenAI models)    | API key for OpenAI-compatible providers. Aliases: `OPENAI_KEY`, `OPENAI_TOKEN`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `DATABASE_URL`                                        | No                         | Postgres connection string. Required when `ANIMAOS_RS_PERSISTENCE_MODE=postgres`. Postgres mode runs migrations, stores host snapshots in `host_snapshots`, and injects `SqlxPostgresAdapter` for step-log persistence plus completed-tool reuse for retried requests that repeat the same metadata retry key.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `ANIMAOS_RS_HOST`                                     | No                         | Bind host (default `127.0.0.1`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `ANIMAOS_RS_PORT`                                     | No                         | Bind port (default `8080`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `ANIMA_PUBLIC_BASE_URL`                               | No                         | Public HTTPS origin for Google Calendar/Gmail/Outlook OAuth callbacks, e.g. `https://companion.example.com`. Must be a canonical origin without credentials, a path, query, or fragment; loopback HTTP is permitted for local testing. Invalid configuration fails startup. Defaults to `http://127.0.0.1:8080` when absent. Register the exact callback URLs shown in connector settings with the provider.                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `ANIMA_ALLOWED_UI_ORIGINS`                            | No                         | Comma-separated additional exact browser origins allowed to perform local-owner connector and schedule mutations. The built-in local development origins are `http://localhost:4200` and `http://127.0.0.1:4200`, except when `ANIMA_SUPERVISOR_URL` is set (an installed copy): then only the configured origins count. Wildcards and suffix matching are not supported.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `ANIMA_SUPERVISOR_URL`, `ANIMA_SUPERVISOR_TOKEN`      | No                         | Set by the `anima` supervisor: the base URL of its control API and the bearer token for it. `ANIMA_SUPERVISOR_TOKEN_FILE`, a path to a file holding the token, wins over `ANIMA_SUPERVISOR_TOKEN`; the supervisor uses it so the token is not in the process environment, which other processes of the same user can read. The URL and a token must both be set to enable the `/api/system` relay; unset, `GET /api/system` reports `supervised: false`. Read once at startup; the token is never returned or logged.                                                                                                                                                                                                                                                                                                                                                                   |
| `ANIMA_LOCAL_ADMIN_TOKEN`                             | No                         | Owner bearer token for native clients; it also signs console sessions for every private API route. `ANIMA_LOCAL_ADMIN_TOKEN_FILE`, a path to a file holding the token, wins over it (an unreadable file means no token). Without a configured token, private API reads and mutations are disabled; an allowed Origin alone never authenticates an owner. The daemon snapshots this value at startup, compares it in constant time, and never returns or logs it.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `ANIMAOS_RS_MAX_REQUEST_BYTES`                        | No                         | Request body size limit in bytes (default `65536` / 64 KB).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `ANIMAOS_RS_REQUEST_TIMEOUT_SECS`                     | No                         | Timeout in seconds for standard API routes (default `30`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `ANIMAOS_RS_RUN_REQUEST_TIMEOUT_SECS`                 | No                         | Response timeout for agent, swarm, and connector runs (default `600`). An admitted run continues in the daemon if the HTTP response times out.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `ANIMAOS_RS_PERSISTENCE_MODE`                         | No                         | Persistence mode: `memory` (default) or `postgres`. `postgres` requires `DATABASE_URL` and fails startup if Postgres is unavailable or migrations fail.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `ANIMAOS_RS_CONTROL_PLANE_FILE`                       | No                         | Host-owned JSON snapshot file for registered agents, swarms, and their latest runtime snapshots. When omitted in Postgres mode, the daemon stores the control-plane snapshot in Postgres `host_snapshots`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `ANIMAOS_RS_HISTORY_SQLITE_FILE`                      | No                         | SQLite history store for session messages and finished runs (default `history.sqlite` beside `ANIMAOS_RS_CONTROL_PLANE_FILE`). A Postgres control plane (Postgres mode without `ANIMAOS_RS_CONTROL_PLANE_FILE`) uses Postgres history tables unless this is set. Without a control-plane file or Postgres, history stays in memory (100,000 rows per table).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `ANIMAOS_RS_MEMORY_FILE`                              | No                         | Host-owned JSON snapshot file for runtime memories, entities, relationships, and temporal records. Mutating memory routes, tools and reviews autosave the snapshot. Set only one of this and `ANIMAOS_RS_MEMORY_SQLITE_FILE`; when both are omitted in Postgres mode, memory snapshots use Postgres `host_snapshots`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `ANIMAOS_RS_MEMORY_SQLITE_FILE`                       | No                         | Host-owned SQLite snapshot file for runtime memories, entities, relationships, temporal records, and, by default, embedding vectors. Memory snapshots use the daemon `memory_store_snapshots` table; embeddings use separate `memory_embeddings` tables.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `ANIMAOS_RS_MAX_CONCURRENT_RUNS`                      | No                         | Max number of runs executing at once across the daemon (default `8`). `/api/agents/{id}/run` and `/api/swarms/{id}/run` return `503 Service Unavailable` (`too many concurrent run requests`) when none is free. An `/api/agents/{id}/run` request whose room or agent slots are busy waits for them without holding a run; up to 8 waiting requests per agent (Telegram owner sends included) are accepted, and the next `/api/agents/{id}/run` request for that agent gets the same `503` immediately, as does a waiting request that finds no free run once its room and slot are ready. An owner send beyond the 8 gets `429` (`connector_busy`); an accepted one waits for a free run instead of failing.                                                                                                                                                                          |
| `ANIMAOS_RS_MAX_RUNS_PER_AGENT`                       | No                         | Max concurrent runs of one agent across different conversation rooms (default `3`; must be `1`-`64`). Runs in the same room always wait in order; generated helpers always run one task at a time regardless of this setting. The daemon refuses to start on an invalid value: `0`, a negative, or a non-numeric value fails with `ANIMAOS_RS_MAX_RUNS_PER_AGENT must be a positive integer`, and a value above `64` fails with `ANIMAOS_RS_MAX_RUNS_PER_AGENT must be between 1 and 64`.                                                                                                                                                                                                                                                                                                                                                                                               |
| `ANIMAOS_RS_MAX_BACKGROUND_PROCESSES`                 | No                         | Max number of concurrently running `bg_start` processes allowed by the daemon tool surface (default `8`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `ANIMAOS_RS_SESSION_EVENT_BUFFER`                     | No                         | Events buffered per agent for the live event stream (`GET /api/agents/{agent_id}/events`) before a slow stream lags (default `1024`, rounded up to a power of two; must be `1`-`65536`). A stream that falls behind receives `stream.resync` and keeps going. The daemon refuses to start on an invalid value: `0`, a negative, or a non-numeric value fails with `ANIMAOS_RS_SESSION_EVENT_BUFFER must be a positive integer`, and a value above `65536` fails with `ANIMAOS_RS_SESSION_EVENT_BUFFER must be between 1 and 65536`.                                                                                                                                                                                                                                                                                                                                                     |
| `ANIMAOS_RS_MEMORY_EMBEDDINGS`                        | No                         | Runtime memory embedding mode: `fastembed` (default; earlier daemons defaulted to `local`), `local`, `ollama`, `openai`, `openai-compatible`, or `disabled`. `fastembed` runs a real local ONNX embedding model in process; the daemon starts on hashed vectors and downloads/loads the model in the background, then rebuilds vectors with it (keyword search covers memories not yet rebuilt; if loading fails it stays on hashed vectors until restart). The model leaves memory after 5 minutes without use. Opening a chat or the next search loads it again from disk, never from the network. For the default model the daemon keeps a shrunk copy (183 MB) beside the download and opens that, which needs about a third less memory and finds the same notes. `local` keeps the deterministic hashed vectors. Provider modes call an OpenAI-compatible `/embeddings` endpoint. |
| `ANIMAOS_RS_MEMORY_TEXT_ANALYZER`                     | No                         | BM25 text analyzer profile: `multilingual`/`unicode` (default, language-neutral Unicode tokenization with CJK character/bigram terms). Core search does not use language-specific stop-word removal or stemming; Arabic scriptio continua, Thai dictionary segmentation, and Indic grapheme/word-boundary handling need future segmenter work.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `ANIMAOS_RS_MEMORY_PROVIDER`                          | No                         | External memory provider that runs beside the local memory store (default `none`, which changes nothing). Only `none` is built in today; an unknown id stops boot and lists the known ids. A provider adds recall results to context (scanned, bounded and labelled untrusted), receives finished owner turns, and mirrors saved memory changes; it never reads or changes the local store. Its own settings and keys come from its own env vars.                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `ANIMAOS_RS_MEMORY_EMBEDDING_MODEL`                   | No                         | Embedding model. `fastembed` defaults to `intfloat/multilingual-e5-small` and also accepts aliases such as `multilingual-e5-base`, `multilingual-e5-large`, `bge-m3`, and `paraphrase-multilingual-minilm-l12-v2`. Provider modes default to `text-embedding-3-small` for `openai`/`openai-compatible` and `nomic-embed-text` for `ollama`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `ANIMAOS_RS_MEMORY_EMBEDDING_DIMENSIONS`              | No                         | Expected embedding vector size. `local` defaults to `96` with a minimum of `24`; `fastembed` uses the model's fixed dimension and rejects mismatches; `openai` defaults to `1536`; `ollama` defaults to `768`. Set without `ANIMAOS_RS_MEMORY_EMBEDDINGS` (a daemon configured before `fastembed` became the default), the daemon keeps `local` hashed vectors at this size and logs a warning; unset it, or set `ANIMAOS_RS_MEMORY_EMBEDDINGS=fastembed`, to switch.                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `ANIMAOS_RS_MEMORY_EMBEDDINGS_BASE_URL`               | No                         | OpenAI-compatible embedding base URL. Defaults to `https://api.openai.com/v1` for OpenAI-compatible modes and `http://127.0.0.1:11434/v1` for `ollama`. Provider-specific `OPENAI_BASE_URL` and `OLLAMA_BASE_URL` are also recognized.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `ANIMAOS_RS_MEMORY_EMBEDDINGS_API_KEY`                | No                         | API key for provider-backed memory embeddings. `openai` requires this or `OPENAI_API_KEY`; `ollama` and `openai-compatible` treat it as optional for local/private endpoints.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `ANIMAOS_RS_MEMORY_EMBEDDINGS_TIMEOUT_MS`             | No                         | HTTP timeout for provider-backed embedding calls (default `15000`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `ANIMAOS_RS_MEMORY_EMBEDDINGS_CACHE_DIR`              | No                         | Cache directory for `fastembed` model files. Defaults to a `models` subdirectory beside the memory store file; with no memory store, the per-user cache: `~/Library/Caches/animaos/models` on macOS, else `$XDG_CACHE_HOME/animaos/models` or `~/.cache/animaos/models`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `ANIMAOS_RS_MEMORY_EMBEDDINGS_SHOW_DOWNLOAD_PROGRESS` | No                         | Whether `fastembed` shows model download progress bars on first use (default `false`, so they stay out of daemon logs).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `ANIMAOS_RS_MEMORY_EMBEDDINGS_SQLITE_FILE`            | No                         | SQLite file for embedding vectors. When omitted and `ANIMAOS_RS_MEMORY_SQLITE_FILE` is set, vectors use the same SQLite file in separate `memory_embeddings` tables.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

Other provider keys follow the same pattern: `GOOGLE_API_KEY`, `GROQ_API_KEY`,
`MOONSHOT_API_KEY`, `OLLAMA_API_KEY`, and so on. Moonshot/Kimi uses the
OpenAI-compatible endpoint at `https://api.moonshot.ai/v1`. The model to use is
specified per-agent in the request body (`model`), not via a single global env
var.

The daemon emits structured logs through `tracing` and adds `x-request-id` to
HTTP responses so request logs and client-visible responses can be correlated.
The daemon also keeps the last 2,000 log lines (each at most 4 KiB) in memory
for the owner's log routes; every line is redacted at capture (API keys,
`Authorization` and `Bearer` values, OAuth and Telegram tokens, JWTs, and long
unlabeled tokens become `[redacted]`). Redaction is pattern-based, so treat
`RUST_LOG=debug` (or `trace`) with care: it lets far more detail, such as
request and provider payload fragments, into both the console and the log tail.

### Private storage for earlier publications

The daemon can still serve previously published files through authorized
downloads. `ANIMAOS_RS_DOCUMENT_EDITS_DIR` selects the existing directory.
In JSON mode the default is `document-edits` beside the control-plane file.
Keep both locations outside the effective workspace. Preserve the original
directory and metadata together. The daemon cannot create new edit plans.

Unsafe or uncertain placement refuses startup even when document metadata is
empty, before that state is restored or its producers start. Missing storage
selection with nonempty document metadata also refuses startup. No storage is
automatically relocated or deleted and no fallback storage or API grant is
created. Preserve the original storage and metadata for recovery; do not redirect
uncertain work to an empty directory or delete its evidence.

On Windows, if both the workspace and private directory are uncreated siblings
under the same existing parent, create the intended workspace folder first so
their separation can be established before startup.

---

## HTTP API

This host serves both top-level operational/docs endpoints and `/api/*`
application endpoints. The summary below matches the live router in
`hosts/rust-daemon/src/routes/mod.rs`.

### Operational and docs routes

| Method | Path            | Description                                                                                                                                                                                                |
| ------ | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/health`       | Liveness check. Always returns `200 OK` with `{"status":"ok"}`.                                                                                                                                            |
| `GET`  | `/ready`        | Readiness check. Returns `200 OK` with `{"status":"ready",...}` when the daemon can serve traffic, otherwise `503` with issues.                                                                            |
| `GET`  | `/metrics`      | Prometheus-style metrics for readiness, memory/runtime counts, persistence mode, configured limits, background-process health, and the counts under Usage, logs, and health. Unauthenticated; counts only. |
| `GET`  | `/api/health`   | Same health payload as `/health`.                                                                                                                                                                          |
| `GET`  | `/api/ready`    | Same readiness payload as `/ready`.                                                                                                                                                                        |
| `GET`  | `/openapi.json` | OpenAPI document for the live daemon routes.                                                                                                                                                               |
| `GET`  | `/docs`         | Scalar API reference for exploring the daemon API in a browser.                                                                                                                                            |
| `GET`  | `/docs/`        | Scalar API reference for exploring the daemon API in a browser.                                                                                                                                            |

### ChatGPT subscription model metadata

| Method | Path                                    | Description                                                                        |
| ------ | --------------------------------------- | ---------------------------------------------------------------------------------- |
| `GET`  | `/api/providers/chatgpt/models`         | Owner-only cached current-connection snapshot; no upstream refresh or generation.  |
| `POST` | `/api/providers/chatgpt/models/refresh` | Owner-only exact `{}` body; one fixed-origin metadata GET, no retry or generation. |

Both routes use `Cache-Control: no-store`, including errors. The direct snapshot
contains state, opaque connection/catalog revisions, nullable fetch/expiry times,
exact model ID rows and a fixed error. Cache lifetime is five minutes, memory only;
restart, disconnect or principal replacement never restores or fetches a catalog.
Refresh has a ten-second total bound, returns `409` while another refresh is active,
and reports metadata failure as unavailable/stale without changing saved agents.
Catalog presence is metadata, not proof of model/tool acceptance. New selection is
deliberate; existing/custom model strings and grants remain unchanged until Save.
The [skill feedback routes](../../docs/companion/learning.md#usage-and-outcome-evidence) keep owner corrections separate from host checks of run output. Owner-configured [skill evaluation and context quality](../../docs/companion/learning-context-quality.md) add bounded response-only previews before draft promotion.

The registered OpenAPI inventory now contains 415 operations, including second-opinion settings, Live conversations with MiniCPM, local Whisper dictation and Ming and Kokoro speech, [owner goal timelines](../../docs/companion/chat-suite.md#goal-progress), durable selected-sharing status and controls, outcome reports and owner decisions, explicit task regression runs, source-bound PDF page previews, saved image versions, selected connected project sources and file previews. See [workspace context](../../docs/workspace-context.md), [outcome tasks](../../docs/companion/outcome-tasks.md), [task regressions](../../docs/companion/task-regressions.md), [file attachments](../../docs/companion/documents.md) and [conversation controls](../../docs/companion/chat-suite.md) for authorization, limits, persistence and UI behavior. Existing operations include active personality editing, main-chat clearing, dedicated browser profiles, owner-controlled background memory maintenance, explicit owner-scoped voice operations, Discord bot checks and interaction settings, resumable workflows, reviewed recovery, saved clarifications, side questions, automation event ingress and reminder delivery status.

Project Sources also supports explicit read-only folder grants outside the workspace. The project knowledge endpoints add grants, report index coverage, refresh selected folders, search local document passages and open citations after rechecking access and current source bytes. Shared project chats retrieve relevant quoted passages within their existing context budget. The SQLite keyword index is a private, derived cache; folder grants remain in durable project records. Removal and membership changes revoke access, and stale citations refuse changed files. PDF text-layer extraction remains available. On Windows, refresh can recognize up to two PDF pages without retained text per pass, preserving OCR provenance or page-only references. Citation page previews recheck current access and source bytes. Spreadsheet recalculation is not included.

### Agents

| Method   | Path                                     | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------- | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`    | `/api/agents`                            | List all registered agent snapshots; `messages` and `messageCount` cover only the hot tail (see Sessions). `?view=summary` returns them without `messages`.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `POST`   | `/api/agents`                            | Create an agent. Body: `AgentConfig` JSON. Returns `201` with the created snapshot.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `GET`    | `/api/agents/{agent_id}`                 | Get one agent snapshot; `messages` and `messageCount` cover only the hot tail (see Sessions).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `DELETE` | `/api/agents/{agent_id}`                 | Permanently erase the agent, its helpers, private memories, local conversations and agent-owned work. Shared facts, workspace files, usage totals, exports already downloaded, backups and remote copies remain. A 503 can mean cleanup is pending. Check the archive and retry the same DELETE to resume. `409` while one of its runs is running. Its messages still waiting to start are cancelled (`run.cancelled`, `agent_deleted`, `The companion was deleted before this message ran`), and while the deletion runs a new message to it is refused with `409` (`This companion is being deleted`). |
| `POST`   | `/api/agents/{agent_id}/run`             | Run the agent with `{"text":"..."}`. Blocks until completion and returns the updated snapshot plus task result.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `GET`    | `/api/agents/{agent_id}/memories/recent` | Get recent memories for the agent. Optional `?limit=N`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

### Sessions

Every session route requires local-owner authorization, and reads answer `Cache-Control: no-store`.

Single-session GET also returns `contextUsage: { estimatedTokens, budgetTokens,
replyReserveTokens }`. This estimates selected model-visible conversation history
plus the saved summary, using native selection and session calibration. Its budget
is the context budget minus the reply reserve. System/provider context, tool
schemas, files, and draft input are excluded; it is not total model-prompt usage.
Empty history estimates zero. A summary larger than the usable budget retains its
true estimate. List/create/update responses omit this field.

`GET /api/agents/{agent_id}/message-search?q=...&limit=20` returns
`{ results, hasMore }`; each result has `sessionId`, `title`, `messageId`, `role`,
`createdAtMs`, and `snippet`. Queries contain 1–200 characters, use the existing
word-prefix matching, and return at most 20 newest individual messages, including
several from one conversation. Archived conversations and the current main chat
are included; helper/delegated sessions, hidden check-ins, system messages,
pending deletions, and other agents are excluded before the store limit. Punctuation
alone returns no matches. Scope above 500 sessions/5000 hot IDs, unavailable stores,
and a five-second lookup deadline return `503`; custom stores must implement the
filtered lookup explicitly. `hasMore` can also indicate that bounded cold results
were exhausted; narrow the query rather than walking transcript pages.

The messages route also accepts `?anchor=<messageId>` for one exact owned visible
message and its surrounding transcript, at most 20 messages (nine before and ten
after by default). It returns the normal full transcript message DTOs plus
`anchorMessageId` and `hasNewer`; `nextBefore` covers only the older side. This
window does not imply continuity to the newest messages. `anchor` cannot be combined
with `before` or `includeHidden=true`; its optional `limit` is 1–20. Missing, hidden,
deleted, or foreign anchors return `404`; required store failures return `503`.
Resolution uses one exact read and bounded neighbor reads, without page walking.

| Method   | Path                                                    | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`    | `/api/agents/{agent_id}/sessions`                       | Sessions, newest activity first. Optional `?kind=`, `?archived=`, `?q=`, `?cursor=`, `?limit=` (1–200, default 50), and `?includeHelpers=` (default `true`). Returns `{ sessions, nextCursor }`.                                                                                                                                                                                                                                                                                                                           |
| `POST`   | `/api/agents/{agent_id}/sessions`                       | Create a chat. Body `{ "title"?: string }`. Returns `201` with `{ session }`; `409` for a helper agent; `429` beyond 60 per minute per agent.                                                                                                                                                                                                                                                                                                                                                                              |
| `GET`    | `/api/agents/{agent_id}/sessions/{session_id}`          | One session with `messageCount`, `preview`, `activeRuns`, `unread`, `capabilities`, and `usage` (the session's usage totals; `null` when they cannot be read; the only session response that carries it).                                                                                                                                                                                                                                                                                                                  |
| `PATCH`  | `/api/agents/{agent_id}/sessions/{session_id}`          | Rename, archive, or mark read: `{ "title"?, "archived"?, "lastReadAtMs"? }`.                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `POST`   | `/api/agents/{agent_id}/sessions/{session_id}/clear`    | Clear the owner's main web conversation while keeping its session identity, companion configuration and saved memories. Returns `200` with `{ session }`; `409` for other sessions, an active reply, or unsettled background helpers. New input waits until durable history cleanup is acknowledged.                                                                                                                                                                                                                       |
| `POST`   | `/api/agents/{agent_id}/welcome`                        | Let a new agent greet the owner in its main chat, before the owner writes. No body. Returns `202` with `{ "status": "started", "sessionId", "runId" }` while the greeting is queued or running, and `200` with `{ "status": "done", "sessionId" }` once the main chat has begun. A failed greeting leaves no message and can be asked for again. `409` for a helper or the workspace steward.                                                                                                                              |
| `DELETE` | `/api/agents/{agent_id}/sessions/{session_id}`          | Delete a session its kind allows; `409` while a run in it is active. Memories are kept.                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `GET`    | `/api/agents/{agent_id}/sessions/{session_id}/messages` | Messages oldest to newest: `?before=<messageId>&limit=50&includeHidden=false`. Returns `{ messages, nextBefore }`. Each message's `metadata` carries only `toolCalls`, `toolCallId`, `stepId`, `runId`, `toolStatus` (`success` or `error`), `toolDurationMs`, `incomplete`, `stopped`, `revised`, `steer`, `skill`, `clientRequestId`, `communication`, `kind`, and `source`, plus public `attachmentRecords` and `attachmentInputText`; a tool result's full `taskResult` is not exposed.                                |
| `GET`    | `/api/agents/{agent_id}/sessions/{session_id}/export`   | The full transcript as `text/markdown`, including messages kept only in the history store, with silent check-in turns marked rather than hidden.                                                                                                                                                                                                                                                                                                                                                                           |
| `POST`   | `/api/agents/{agent_id}/sessions/{session_id}/compact`  | Compact a session now: every turn its summary does not cover yet except the newest, and any pruned turns it does not cover, are folded into its summary by the agent's own model. Answers `202` with `{ session }` at once; the summary arrives with `session.updated`, and no run starts in the session meanwhile. `409` for a kind that cannot be compacted (`This session cannot be compacted`), nothing to compact (`Nothing to compact yet`), or a run in the session (`A run in this session is still in progress`). |

Every committed message is mirrored to the history store (`ANIMAOS_RS_HISTORY_SQLITE_FILE`, the Postgres history tables, or bounded in-memory tables in ephemeral mode). Every 10 minutes the daemon prunes mirrored messages from the control plane down to a hot tail: each session's newest 200 visible messages (silent check-in turns among them stay too) plus anything from the last 24 hours. It never prunes in ephemeral mode, while a run in the session is active, or while a Telegram delivery still needs the message. `GET /api/agents` and `GET /api/agents/{agent_id}` then cover only this hot tail: their `messages` and `messageCount` (also with `?view=summary`) count hot messages, not the full history. The session routes still cover the full history: a session's `messageCount`, its message pages, and its export.

The daemon selects the newest complete turns within `contextBudgetTokens`. The default is 60% of the model window up to 200,000 tokens, or 32,000 when unknown. It reserves `maxTokens` (default 4,096, at most half this budget) and the current message first. The session summary replaces covered turns. The selection excludes silent check-ins, rejected evaluator drafts and revision prompts. Sessions pruned before tracking began get a pruned-through mark on the next prune pass.

When this selection would omit uncovered turns, the daemon can announce `run.progress` with phase `compacting` and merge earlier visible turns with the previous summary and checkpoint. Pruned turns come from the history store. Set `autoCompact` to `false` to disable automatic compaction. Up to four sequential calls to the agent's model share a two-minute deadline. Each uses no tools and allows up to 4,096 output tokens. The final summary (up to 8 KiB) and checkpoint are saved together and announced with `session.updated`. A failure leaves `compactionError` with `message` and `atMs` until a later success. The run continues with trimmed context. Stop during compaction leaves both the summary and error state unchanged.

Before every model call the runtime checks the actual system prompt, visible tool schemas and projected messages against the model window. Set `contextWindowTokens` to a positive integer to specify a custom window or lower a known limit. The check reserves 5% for framing and the requested reply limit, defaulting to a quarter of the window up to 4,096 tokens. It can omit older whole turns on the request copy while retaining current input, steering and tool exchanges. The active work alone can still exceed the provider's limit. `contextTrimmed` identifies the newest omitted message outside summary coverage. Session calibration compares provider-reported first-call prompt tokens to that call's input estimate and is clamped to 0.5–2.0.

Enable `toolDiscovery` or grant both `search_tools` and `describe_tool` to load optional schemas as needed. See [chat context and deferred discovery](../../docs/companion/runtime-capabilities.md) for memory selection, limits and grant checks.

### Attachments and voice

Native `generate_image` and `edit_image` require exact owner review of each OpenAI request and its possible API charge. Editing uses exactly one image attached to the accepted owner message and preserves the original. Successful outputs have immutable attachment/version identities in the conversation's Images gallery; owner-only `GET /api/agents/{agent_id}/sessions/{session_id}/images` reads their local ledger without generating again. Interrupted requests remain uncertain and are never automatically retried. See [image creation and editing](../../docs/companion/images.md) for setup, bounds and verification limits.

Selected WAV audio remains a file reference until the owner requests transcription.
With the four speech-to-text variables unset, the owner can install multilingual
Whisper Base from **Voice → Microphone**. `GET /api/voice/whisper` checks files
and progress. `POST` to that URL with `{"consent":true}` installs about 83 MB
of pinned Whisper and Silero weights in the per-user model cache. They work
offline on the CPU immediately. Manual configuration takes precedence. For a
custom faster-whisper worker, enable `ANIMAOS_STT_ENABLED=true`, select
`ANIMAOS_STT_PROVIDER=local` and configure the Python and model paths.
The owner can check configuration before starting
a chat with `GET /api/voice/local/capabilities`. Microphone dictation uses
local Whisper and returns draft text without saving an attachment or sending
a message. The optional `language` query parameter selects a spoken language.

For OpenAI attachment transcription, configure a server OpenAI Platform API
key and review the transfer before requesting transcription. ChatGPT
subscription and OAuth credentials are excluded. See
[voice configuration and limits](../../docs/companion/voice.md).

For local English speech, check `GET /api/voice/ming` or `GET /api/voice/kokoro`.
An owner can approve installation with `POST` to the corresponding URL and
`{"consent":true}`. Ming downloads about 1.8 GB including audio.cpp and can
use a GPU. Kokoro downloads 95 MB and uses the CPU. Both work offline.
Preview plays a fixed sample. The session route requires an exact saved
assistant reply in the owner's Web Chat. Cancel a preview on its model's
operation URL and a saved reply with the shared
`DELETE /api/agents/{agent_id}/sessions/{session_id}/voice/speech/{operation_id}`.

Talk is opt-in for the owner's Web Chat. A text-only run with `spoken: true`
asks the agent to lead with a brief spoken answer. The session's
`POST /voice/talk/warm` prepares local Ming. `POST /voice/talk` checks a
saved assistant message against its UTF-8 SHA-256 digest and streams an
opening, optional PCM frames and a terminal result as server-sent events.
The shared speech cancellation route stops playback generation independently
of the agent run. See [Talk and local worker isolation](../../docs/companion/speech-output.md#streaming-talk).

`GET /api/voice/live/models` lists the voice models offered by a launcher on
`127.0.0.1:19354`. Without a launcher the list is empty and Live uses the model
its server has loaded. An optional `model` in the Live request switches to a
listed, installed model first. The daemon refuses the call if that model is
missing, busy or cannot load. It never starts a different one. Models with
`tasks: false` can talk and see but cannot propose tasks or call controls.

For [Live conversations](../../docs/companion/voice.md#keep-talking-while-a-task-runs),
`POST /voice/live/{operation_id}` opens a server-sent event stream after
microphone consent. `PUT` on the same path accepts one second of 16 kHz mono
PCM16-LE audio or the outcome of a proposed task or call control. MiniCPM
can propose `endCall` or `stopSharing` with a local key and audio unit.
The console checks for recent speech before acting. Neither action starts
a chat run. A sign-off waits for farewell playback and can be interrupted.
The voice-only default rejects images. After the owner selects a display, a separate operation with
`{"consent":true,"screen":true}` requires one base64 `jpeg` per audio block
(up to 256 KiB decoded and 896 × 672 pixels). MiniCPM processes the frames
on the daemon host. The web console requires review of proposed task text
in this mode and sends only accepted text through the chat queue. The daemon
checks the saved reply against the request and session before returning a
short excerpt to MiniCPM. Cancel the voice stream with
`DELETE /voice/speech/{operation_id}`. Sent tasks continue in chat.

OpenAI speech remains off by default. Enable `ANIMAOS_TTS_ENABLED=true` with
an OpenAI Platform API key for explicit, separately billed generation using
`gpt-4o-mini-tts` and `alloy`. Ming returns 44.1 kHz WAV audio. OpenAI and Kokoro
return 24 kHz WAVs. Each clip is limited to two minutes. See
[speech output and limits](../../docs/companion/speech-output.md).

The web console uploads files with `POST /api/agents/{agent_id}/sessions/{session_id}/attachments`: multipart form data containing exactly one `file` part with a filename. The response is `201 { attachment }`, with the saved ID, name, MIME, size, kind, relative path and creation time. Both upload and `GET /api/agents/{agent_id}/attachments/{attachment_id}` require local-owner authorization; downloads return `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.

Configure the agent's workspace before uploading. Files are saved there through exclusive creation, with safe collision suffixes. Each ID belongs to its original agent and session, canonical workspace root and content digest. Moving the workspace or changing/removing the file makes that ID unavailable. Session/agent deletion removes attachment metadata; it does not delete workspace files. Failed persistence may leave an unreferenced file but never reports a successful upload.

Limits are 10 MiB per PNG/JPEG/GIF/WebP image, 1 MiB per supported UTF-8 text/source file, 25 MiB per PDF/Office document, 4 MiB/120 seconds per supported PCM16 WAV, and ten unique ordered attachment IDs per input. Client MIME declarations do not establish file type. Office ZIP envelopes are checked without extraction; legacy compound Office files receive envelope-only validation and extension-derived MIME, without Office-family parsing.

UTF-8 text and source files, including `.html`, `.htm`, `.hpp` and `.sh`, are saved as data. If `read_file` is available, the model can request the saved path. For a selected text attachment, the tool checks the session record and upload digest and returns lines from those verified bytes. Uploading a file grants no additional tools. Chat history shows the owner's original text and file references separately.

In a Windows owner chat, a new message can supply bounded quoted text from DOCX, PDF and XLSX files. Each file's note links the filename to the attachment ID used in excerpts or page evidence. The model is told when text is unavailable. Attaching a file while steering an active run does not start extraction. Known vision models receive at most four selected images, hydrated only for the model request. Unknown or non-vision models receive text references. Transcripts, snapshots and public metadata retain references rather than encoded image bytes.

Selected XLSX extraction reads stored cells and explicit hidden-sheet metadata under the existing 2 MiB document input, two extraction attempts and shared 16 KiB context bounds. It never calculates formulas: literal formulas are labeled not evaluated and cached values may be stale. Styles, formatted dates, charts, merged layout and other workbook features are outside this text view. Oversized, unsupported or malformed packages can be refused; no external link, macro or connection runs. The existing Windows-owned document worker keeps the same process/time/memory limits; other hosts remain unavailable for physical extraction. Public chat badges expose bounded sheet/cell counts and limitations, without sheet names, raw text, formulas, source hashes or private paths. Originals stay unchanged and downloadable. See [document limits](../../docs/companion/documents.md); fixture parsing does not establish answer quality.

Runs and steers accept `attachmentIds` alongside text and skill; attachment-only input is valid. Exact retries preserve raw text, ordered IDs and skill. New consumed steer keys retain that complete input even after transcript pruning. Older consumed keys can replay only while a matching scoped transcript proves equality; otherwise the daemon returns 409. Snapshot version 11 retains attachment-aware pending and consumed steers; its first upgrade writes `<control-plane-file>.pre-attachments.bak` in JSON mode or `control_plane.backup.10` in Postgres mode. For rollback to M8, stop services and restore the complete matching pre-upgrade backup generation with recorded binaries. The snapshot backup is only a component; mixing older JSON with newer history can resurrect rows. Restore history, memory, workspace/uploads and keyring consistently, retaining the original root and vault password. Changes since that backup are lost.

Browser dictation and browser voices depend on browser support and may use an external service. Choosing Ming or Kokoro keeps reply synthesis on the daemon. Changing the speech engine leaves the microphone settings unchanged.

### Live runs

Every live-run route requires local-owner authorization and answers `Cache-Control: no-store`, errors included.

| Method | Path                                                | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------ | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/api/agents/{agent_id}/events`                     | Server-Sent Events for the agent, its helpers, and sessions delegated from it (`X-Accel-Buffering: no`). The first event is `stream.snapshot`: the active runs with their current step, its text so far (up to 64 KiB), and their tool cards. Then `session.*`, `run.*`, `step.delta`, `message.created`, `tool.started`, and `tool.finished` follow. Every event carries `type`, `agentId`, optional `sessionId` and `runId`, a per-stream `seq` (also the SSE `id`), and `at`. A stream that falls behind receives `stream.resync` with `missed` and keeps going; there is no replay, so a reconnect starts from a new snapshot (`Last-Event-ID` is ignored). Keep-alive comments every 15 seconds. `404` for an unknown agent; `429` (`Too many event streams are open for this agent`) beyond 16 open streams per agent.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `POST` | `/api/agents/{agent_id}/sessions/{session_id}/runs` | Send a message to a session: `{ "text", "attachmentIds"?, "skill"?, "mode"?: "queue" \| "steer" }` with an `Idempotency-Key` header (1–128 visible ASCII characters). Answers `202` with `{ run }`, a `queued` run that starts once the session's earlier messages have finished, waiting for an agent slot and a global permit rather than failing fast. With `"mode": "steer"` while the session has a running run, the message joins that run instead and answers `202` with `{ run, steer: { status: "pending" } }`, `run` being the run it joined (see below); with no run to join it is queued like any message. The same key within 24 hours answers `200` with the original run and creates nothing, or `409` (`Idempotency-Key was already used for a different message`) for another message; a key deduplicates only while its run is still in the ledger, so at most 24 hours and, once the history store holds it, among the agent's newest 50 finished runs. A new chat still titled "New chat" takes its first message's title at once. A Telegram session's message runs the connector's owner turn (`source: telegram`, `sourceRef` = connector id). `skill` names an enabled, active skill whose instructions join that run (spec §8.3). `400` for a missing or invalid key, empty text with no attachments, text over 32 KiB, attachments (over 10, duplicated IDs, or unavailable scoped records), an unknown skill, a skill that is off or waiting for review, a skill with `"mode": "steer"` or in a Telegram session, `steer` on a kind that cannot steer, or a body over 256 KiB; `404` for an unknown agent or session; `409` for a kind that cannot receive messages (`This session cannot receive messages`) or a helper; `429` (`This companion already has 8 queued messages; wait for one to start`); `503` when the control plane cannot be saved or the daemon is shutting down. |
| `GET`  | `/api/agents/{agent_id}/sessions/{session_id}/runs` | The session's runs the ledger holds, newest first: `?limit=` (1–50, default 20). Returns `{ runs }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `GET`  | `/api/agents/{agent_id}/runs/{run_id}`              | One run as `{ run }`, from the ledger or, once pruned from it, the history store; `404` for another agent's run.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `POST` | `/api/agents/{agent_id}/runs/{run_id}/stop`         | Stop a run; answers `202` with `{ run }`. A queued run is `cancelled` at once (`stopped`, `Stopped by owner`) and never starts. A running run records `stop.requestedAtMs`, which is saved before the run is signalled, and ends `cancelled` at its next checkpoint (see below). Saved with that stop, a running Telegram turn becomes `stopped`: it finishes without a reply and is never run again. A running job attempt saves its stop marker the same way; the attempt is recorded as `stopped`, and the job moves to `needs_review` with the error `Stopped by owner; inspect effects before retrying`, so a retry must set `acknowledgeUncertain`. Stopping again changes nothing, and a finished run is answered as it is, from the history store once the ledger pruned it; stopping a finished Telegram run whose reply is not delivered yet suppresses that reply, so it is never sent. `404` for an unknown agent or run, or another agent's run (a helper's run is stopped through the helper); `503` when the stop cannot be saved, which leaves the run as it was.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

An accepted message is announced as `run.queued` once it is saved, and a new chat it retitles as `session.updated`. A queued run counts in its session's `activeRuns`; a restart ends it as `interrupted` (`restart_before_start`); one that cannot start ends as `failed`, or `cancelled` (`stopped`) when it was stopped while it waited. On a graceful shutdown the daemon first stops starting accepted runs, before it ends the event streams: a new message is refused with `503` (`The daemon is shutting down; send the message again once it restarts`), a queued message whose turn comes, or one still waiting for an agent slot or a global permit, stays queued for the restart to interrupt as never started, and the runs already going get up to 30 seconds to commit. One still going after that is logged and left to the restart, which ends it as `interrupted` (`restart_during_run`). Every run publishes its events on its agent's stream, and a helper's, delegated, or peer run also on the stream of the agent it came from: `session.created` (for a new session) and `run.started` once its start is saved; while it runs, its streamed text as `step.delta` (the first text of each step immediately, then every 50 ms or 512 bytes), `tool.started`, `tool.finished`, and `run.steered`; then, after its result is saved, `message.created` for each saved message in order, `session.updated`, and `run.completed`, `run.failed`, or `run.cancelled` for a stopped run. Creating, renaming, archiving, marking read, and deleting a session publish `session.created`, `session.updated`, and `session.deleted`. Nothing streamed is retracted, with one exception: when a run's result is refused by its source or cannot be saved, or its agent is deleted while it runs, the run's messages are discarded and `run.failed` (`commit_rejected`, `commit_failed`, or `agent_deleted`) tells clients to drop the text they were streamed, which never became a `message.created`. A message whose acceptance could not be saved, or a run whose start could not be saved, ends with `run.failed` (`commit_failed`) for any stream that already listed it in its snapshot; a new chat's title that acceptance set goes back, announced as `session.updated`.

If the model reaches its output token limit before returning any visible text or attachments, the run fails and records the reported usage. The transcript gets no empty assistant message. An ordinary partial reply still carries `modelOutputTruncated` in its metadata.

A stopped run (spec §4.6) is saved with its stop first, then signalled. The runtime stops before its next model call, while streaming (dropping the request), or before its next tool batch; tools already running finish, except that a `bash` command is killed (its direct child only: a process the command started itself keeps the output open until it exits, and background processes keep running). The streamed text so far stays as an assistant message marked `stopped`, every tool call the model asked for but that never ran gets the result `Cancelled before running (stopped by owner)`, and the run ends `cancelled` with error `stopped` (`Stopped by owner`) and `run.cancelled`; the agent goes back to idle, not failed. The runs it started (helpers, delegations, and peer requests), queued or running, are stopped with it, and so is one its tool starts after the stop. Steers the run had not read yet are not queued as new messages: each becomes an `interrupted` run (`stopped_before_start`, `The run was stopped before this message reached it; it is safe to send it again.`), announced as `run.interrupted` once saved, so a stop stops everything and nothing is lost. This is a deliberate deviation from spec §4.7, which requeues the steers a finished run left. A stopped check-in records the outcome `stopped` (`schedule_run_stopped`) and its schedule stays enabled.

A steer (spec §4.7) is saved with the run it joined before that run can read it. The run reads it before its next model call, as an owner message marked `steer` with its `clientRequestId` and the `runId`, announced as `run.steered`; a retried key answers `200` with the run it joined and, while the steer still waits there, `steer: { status: "pending" }`. A steer the run never read, because it made no further model call, becomes a queued message once the run ends, placed in the session's queue by the time it was accepted; past the 8 waiting messages it becomes an `interrupted` run instead (`queue_full_before_start`, `Eight messages were already waiting when the run this message joined ended; it is safe to send it again.`). A restart before the run's result is saved offers each steer it held again as an `interrupted` run (`restart_before_start`). When the run fails instead (its result refused or not saved, or its task crashed), each steer it held becomes an `interrupted` run at once (`failed_before_start`, `The run this message joined failed before reading it; send it again.`), announced as `run.interrupted` once saved. A retried key of such a steer answers with that run. A steer sent once the run's stop is saved, or once the run is finishing, waits as a message. Acceptance times never go backwards, even when the system clock does, so a session's messages keep their order.

Each open console tab holds one event-stream connection for as long as it is open. Through the dev proxy (HTTP/1.1), browsers allow about 6 connections per origin, so with many tabs open a tab's other requests can wait behind the streams; close the tabs you are not using. On shutdown the daemon ends every open stream first, so an open tab never blocks a graceful exit.

### Action receipts and interrupted work

Run reads include an optional `actionReceipts` array with each native tool call's
`toolCallId`, `name`, `status` (`started`, `succeeded`, `failed`), timestamps and
duration, bounded argument/result previews and their truncation flags, and
`durability` (`persistent` or `memory`). Existing snapshots without the array
remain valid. Owner authorization and run/history retention stay the same.

With a configured control-plane store, intent is saved before handler dispatch
and outcome before returning the tool result or streaming success. A receipt save
failure aborts continuation. Embedded runtimes without a store are supported, but their
receipts do not survive restart and are explicitly labelled temporary. This is
determined by the configured store, not by the memory persistence mode.

Receipts are separate from the final conversation commit. An interrupted run can
retain a reported tool outcome without committed messages. Started means outcome
unknown; the handler may never have run, or its effect may precede a crash that
prevented result storage. Failed handlers can leave partial effects. Succeeded
means handler-reported success, not whole-run completion or an exactly-once
guarantee. Previews are UTF-8-safe, capped at 2048 bytes each; runs admit at most
50 unique recorded calls. Inspect effects before explicitly retrying. No automatic
replay or historical backfill is added. See [daily use](../../docs/companion/daily-use.md).

### Using selected sources in a file

In owner chat, set `for_use` to `write_file` on the source read.
Both tools must already be granted. A file selection can use a line range.
For connected search, read the exact
`citationId` of a current, complete indexed item. A search snippet or a
pagination cursor cannot serve as a reference.

Supply `source_refs` when using selected evidence in a calculation or file write.
The returned calculation reference can also support a later write.

Pass up to eight references per call. The host checks the original bytes or
indexed revision, permissions and successful producing actions again at use.
A calculation preserves that trail. It does not prove that the supplied
expression or file accurately represents the source. Tool data is untrusted,
and the host never substitutes it into instructions, recipients or write arguments.

The selected result is bounded to 8 KiB including its envelope. The selected
text is visible to the model and follows ordinary conversation retention.
Live tool cards and action receipts show the reference trail without the
selected text or write arguments. The owner can still review the actual write.
When the database step log is enabled, it stores the tool name, retry key
and status for these steps. A retry with the same key stops for review
instead of replaying expired evidence.

Once a run requests a selection or supplies a reference, even an invalid one,
file writes in that run require valid references.
A successful or uncertain write consumes the selection, including
its original inputs. Check the existing result before retrying. If a reference
is missing or stale, re-read the source and check the new version. References
expire with the run, including on restart.

### Approvals

Every approval route requires local-owner authorization and answers `Cache-Control: no-store`, errors included. A coordinator run's tool call is judged by its agent's policy (`write`, `exec`, `network`, and `delegate` each `allow`, `ask`, or `deny`; by default only `exec` asks), then its rules and the session's allowances; read-class tools never ask, and a helper answers to its companion's policy and rules. A call that needs the owner waits up to 30 minutes (15 for a Telegram-started run) with its run `awaiting_approval`, announced as `run.awaiting_approval` and `approval.requested`. A decision or the timeout (a denial noted `Approval timed out`) settles it once, announced as `approval.resolved` and, when the run waits on nothing else, `run.started`. A Stop (and any other `stopped` settlement) is announced as `approval.resolved` and followed by the run's end instead, not `run.started`. After a denial without a note, an identical call in the same run is refused without asking again, unless the owner has sent the run a new message. Helpers never wait: a call that would ask is denied (`Needs owner approval; not available to helpers`). A restart expires every pending approval. Decided approvals move to the history store.

**Limits.** A rule for an HTTP client, interpreter, shell, package runner, or git (or an `any` exec rule) lets the companion act as the owner on this machine, including changing its own approval policy and rules through the loopback API. Workspace writes are allowed by default, so `.git/config` or `package.json` can turn "Always allow `git status`" or "`npm test`" into arbitrary code. Keep exec rules narrow. A command-prefix rule ignores the call's `cwd` argument. `web_fetch` follows redirects, so a domain rule covers only the first host. On Windows the shell may be cmd or PowerShell, where `git` can resolve a `git.bat` in the working folder.

**Runs started elsewhere wait too.** With the default `exec: ask`, check-ins, jobs, Telegram, and CLI/API runs that call `bash`, `bg_start`, or `bg_stop` wait for a decision in the web console: 30 minutes (15 for Telegram-started runs), holding that automation, job lane, or chat meanwhile. The legacy `POST /api/agents/{id}/run` answers 408 after `ANIMAOS_RS_RUN_REQUEST_TIMEOUT_SECS` (600 s by default) while the approval keeps waiting, so a later Allow runs the command with nobody watching. For unattended shell work, set that agent's `exec` to `allow` or add a narrow rule.

A decided approval can read "Allowed" for a tool that never ran (allowed, then the run was stopped before the call ran). A delegated specialist or peer is judged only by its own policy and rules: a companion with `exec: deny` can still have `bash` run by a specialist whose policy allows it, so set the specialist's policy too. After a restart during a run, a call that was waiting for approval is listed among the tools that may have started, although it did not run.

| Method   | Path                                              | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`    | `/api/approvals`                                  | `?status=pending` (the default): approvals waiting for the owner, oldest first. `?status=decided`: approvals created in the last 30 days and since decided, newest first, with `?cursor=` and `?limit=` (1–100, default 50). Optional `?agentId=`. Returns `{ approvals, nextCursor }`; each approval carries its `tool`, `class`, `arguments` (JSON text, at most 16 KiB, with `argumentsTruncated`), `suggestedMatcher`, `matcherKinds`, `createdAtMs`, `expiresAtMs`, `status` (`pending`, `allowed`, `denied`, `stopped`, or `expired`), `revision`, and `resolution`. `400` for an invalid status, cursor, or limit; `503` when the history store cannot be read.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `POST`   | `/api/approvals/{approval_id}/decision`           | Decide a pending approval: `{ "decision": "allow_once" \| "allow_session" \| "allow_always" \| "deny", "note"?, "matcher"?, "revision" }` (`note` at most 1,000 characters; `matcher` `{ "kind": "command_prefix" \| "path_glob" \| "domain" \| "any", "value" }` for `allow_session` and `allow_always`, the suggestion when absent). Saved before the waiting call goes on; returns `{ approval }`. `allow_session` adds a session allowance (at most 50); `allow_always` creates a rule. A denial answers the model `Denied by owner: <note>`. The same decision again returns the approval unchanged, from the history store once it moved there. `400` for an invalid body, note, or matcher; `404` for an unknown approval; `409` (`This approval was already resolved`) once it was resolved another way, including by the timeout, a Stop, or a restart, and (`This approval changed; reload it and decide again`) for a stale revision, (`This companion already has 100 approval rules; remove one first`) when `allow_always` would pass 100 rules, (`This session already has 50 allowances`) when `allow_session` would pass 50, and (`This approval's session no longer exists`) when its session was deleted; `503` when the decision cannot be saved. |
| `GET`    | `/api/agents/{agent_id}/approval-policy`          | `{ policy: { write, exec, network, delegate } }`, each `allow`, `ask`, or `deny`; a helper's is its companion's.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `PUT`    | `/api/agents/{agent_id}/approval-policy`          | Replace the policy (all four classes required); returns `{ policy }`. `409` for a helper; `503` when it cannot be saved (the old policy stays).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `GET`    | `/api/agents/{agent_id}/approval-rules`           | `{ rules, tools }`: the agent's rules oldest first (a helper's are its companion's), and every tool a rule can cover with its `class` and `matcherKinds`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `POST`   | `/api/agents/{agent_id}/approval-rules`           | Add a rule `{ "tool", "matcher" }`; returns `201` with `{ rule }`, or `200` with the agent's identical rule. A command-prefix rule never covers a command holding a shell operator, and a path rule never covers an absolute path or one with `..`. `400` for an unknown or read-class tool or an invalid matcher; `409` for a helper or past 100 rules; `503` when it cannot be saved.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `DELETE` | `/api/agents/{agent_id}/approval-rules/{rule_id}` | Remove a rule; returns `{ deleted: true }`. `404` for an unknown rule; `503` when it cannot be saved (the rule stays).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

### Skills

Every skill route requires local-owner authorization, answers `Cache-Control: no-store` (errors included), and answers `409` (`Skills need a configured workspace`) without a configured workspace. A skill is `<workspace>/skills/<slug>/SKILL.md` (slug `^[a-z0-9][a-z0-9-]{0,63}$`, not `import` and not a Windows device name (`con`, `prn`, `aux`, `nul`, `com0`–`com9`, `lpt0`–`lpt9`)): YAML front matter with `name` (1–64 characters) and `description` (1–300 characters), each on one line, then a Markdown body of 1 byte to 32 KiB. A name, description, or body may not contain invisible Unicode tag or direction-override characters, and a name or description may not contain any other invisible format character or line separator. The registry pins each skill to the SHA-256 of the `SKILL.md` the owner approved; a file edited afterwards reads `changed` and is never loaded until approved again, because every load rereads and rehashes the file. A skill's `status` is `active`, `changed`, `missing`, or `invalid`. The daemon rescans the folder at startup, every 60 seconds, and on every list request; a saved change, or a scan that found something new, is announced as `skill.updated` (with `slug` and `draftId`, either may be `null`) on every companion's event stream. Runs of agents with `load_skill` list up to 50 enabled, active skills in their system prompt as data. Only agents whose tools include `load_skill` get the index (the design says every workspace agent; an agent without the tool could not use the list). A session message sent with `skill` carries that skill's instructions for its one run.

**Limits.** Approved instructions are treated as instructions, so review a draft before approving it. A companion with `write_file` can create `skills/<slug>/SKILL.md` directly; that file is only a draft until the owner approves its exact hash. A `SKILL.md` whose modification time and size did not change is not rehashed by a scan, so its `status` can lag; loading always checks the hash. An exec rule that lets the companion act as the owner (see the Approvals limits above) also lets it approve its own skill drafts and changed skills through the owner routes. A draft whose source is `file` (the Skills page says “Found in the skills folder”) is a `SKILL.md` someone wrote into the workspace, which includes anything the companion wrote with `write_file`; the daemon cannot tell who wrote it.

Retrying a create whose save failed, or approving a stored draft for a new slug whose save failed, answers `409` on the retry, because the written file stays and now awaits review as a file draft: approve or reject `file:<slug>` first.

| Method   | Path                                   | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`    | `/api/skills`                          | `{ skills }` by slug, after a rescan; each `{ slug, name, description, enabled, status, approvedHash, approvedAtMs, updatedAtMs }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `GET`    | `/api/skills/{slug}`                   | `{ skill, file }`: the record (or `null`) and what `SKILL.md` holds now, `{ hash, name, description, body, problem }` (or `null`). `404` when neither exists; `503` when the file cannot be read in time.                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `PUT`    | `/api/skills/{slug}`                   | Create or replace the content `{ "name", "description", "body", "enabled"? }`, which approves it: written through the hardened workspace writer with its hash pinned. `201` when new, `200` when replaced, with `{ skill }`. `400` for an invalid slug, name, description, or body; `409` past 200 skills, or when the folder already holds a `SKILL.md` the owner has not reviewed (`A SKILL.md the owner hasn't reviewed is in this folder; review it first`; reject its file draft on the Skills page, or approve it, first); `503` when the file or the registry cannot be saved (a file already written then reads `changed`).                                                 |
| `PATCH`  | `/api/skills/{slug}`                   | `{ "enabled" }`; returns `{ skill }`. `404` for an unknown skill; `503` when it cannot be saved.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `DELETE` | `/api/skills/{slug}`                   | Moves the folder to `.anima-trash/skills/<slug>-<ms>` and drops the record; returns `{ deleted: true, trashPath }`. `404` when there is neither a record nor a folder; `503` when it cannot be saved (the record and, when possible, the folder come back).                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `POST`   | `/api/skills/{slug}/approve`           | Approve a changed skill's current file: `{ "hash" }` must be the `file.hash` the owner reviewed. Returns `{ skill }`. `400` (`hash is required: the SKILL.md you reviewed`) when `hash` is not 64 hexadecimal characters, or when the file is not a valid `SKILL.md`. `409` (`SKILL.md changed since you reviewed it; reload and review it again`) when the file moved on, and (`This skill has no changes waiting for approval`) when it is already approved; `503` when the file cannot be read or the approval saved.                                                                                                                                                            |
| `GET`    | `/api/skill-drafts`                    | `?status=pending` (the default): drafts waiting for the owner, oldest first, after a rescan: proposals (`source: agent`, with `proposedBy { agentId, sessionId, runId }`), imports (`import`), and `SKILL.md` files without a record (`file`, id `file:<slug>`, with `fileHash` and any `problem`). `?status=decided`: approved and rejected drafts of the last 30 days (at most 50), newest first. Each has `baseHash`, `currentHash`, and `stale` (the skill was approved again since). `400` (`status must be pending or decided`) for any other status.                                                                                                                         |
| `POST`   | `/api/skill-drafts/{draft_id}/approve` | Approve a draft, with an optional edited `{ "body" }`; a file draft needs `{ "hash" }`, the `fileHash` the owner reviewed. Writes `SKILL.md` through the hardened writer (an unedited file draft keeps its file) and pins its hash; returns `{ skill, draft }`. `400` for a missing hash or an invalid file; `404` for an unknown draft; `409` once decided, (`SKILL.md changed since you reviewed it; reload and review it again`) when the file moved on, or past 200 skills; `503` when it cannot be saved (the draft stays pending).                                                                                                                                            |
| `POST`   | `/api/skill-drafts/{draft_id}/reject`  | Reject a draft; returns `{ draft }`. A rejected file draft stays hidden until its file changes; the file stays in the workspace. `404` for an unknown draft; `409` once decided.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `POST`   | `/api/skills/import`                   | Multipart `file` (a `SKILL.md`, at most 64 KiB) and optional `slug` (otherwise derived from the name); returns `201` with a pending `{ draft }`. The form is read by a strict bounded parser: at most 80 KiB in all, 8 parts, 2 KiB of headers a part, 64 KiB a part, CRLF line ends, and no text before the first boundary. `400` (`Send the SKILL.md file as multipart/form-data in a field named file`) for anything that is not such a form, (`The imported file must be at most 64 KiB`) for an oversized request or file, or the file's problem or an invalid slug; `409` when 10 imports already wait. `GET /api/skills/import` answers `405` (`import` is a reserved slug). |
| `GET`    | `/api/skill-ledger`                    | `?limit=` 1–100 (default 50): skills agents in Free saved themselves, newest first (the newest 200 are kept), as `{ entries }`, each `{ id, agentId, skillSlug, action: "created" or "updated", previousContent, previousContentHash, contentHash, at, runId, revertedAt }`. Such a save approves the agent's draft at once through the same path as the owner's approval, with `decidedBy: "autonomy:free"` on the draft. `400` for an invalid limit.                                                                                                                                                                                                                              |
| `POST`   | `/api/skills/{slug}/revert-last`       | Undo the newest automatic change to the skill: its previous approved content comes back (`{ skill, removed: false }`), or a skill the agent created is deleted to the trash (`{ skill: null, removed: true }`). `404` when there is no automatic change to undo; `409` when the skill changed since the agent saved it, or its previous content was not kept; `503` when it cannot be saved. `ledger` is a reserved slug.                                                                                                                                                                                                                                                           |

### Usage and pricing

Every usage route requires local-owner authorization and answers `Cache-Control: no-store` (errors included). Each model call is one usage record: run steps, plus titles, compaction, and profile and agency generation. A call is priced when it is recorded, from the built-in price table (`tableDate`) or an owner override; `chatgpt` calls are `subscription` (no cost), local providers are `free`, and anything the table does not know is `unknown` (no cost, counted as `unpricedCalls`). Only providers that report usage before a call's last chunk keep it when the call is stopped or fails; there is no token estimation for the others. Money is micro-USD integers.

| Method | Path                                                                         | Description                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------ | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/api/usage/summary?from=&to=&agentId=&sessionId=&groupBy=&tzOffsetMinutes=` | `{ from, to, groupBy, tzOffsetMinutes, totals, groups, truncated }`. `from`/`to` are epoch ms (default: the last 30 days; at most 366 days apart); `groupBy` is `day` (in the caller's offset, ascending), `model`, `source`, or `session` (top 20), sorted by tokens; `truncated` when the scan stopped at 200,000 rows. `400` for an invalid range, group, or offset; `503` when the store cannot be read.                            |
| `GET`  | `/api/usage/records?from=&to=&agentId=&cursor=&limit=`                       | `{ records, nextCursor }`, newest first; `limit` 1–200 (default 50); `cursor` is the previous `nextCursor`. `400` for an invalid range, limit, or cursor.                                                                                                                                                                                                                                                                               |
| `GET`  | `/api/usage/export.csv?from=&to=&agentId=`                                   | The range as `text/csv` attachment (`anima-usage-<from>-<to>.csv`), oldest first; cells that start with `=`, `+`, `-`, `@`, tab, or CR get a leading `'` so spreadsheets read them as text. `400` past 100,000 calls (choose a shorter range).                                                                                                                                                                                          |
| `GET`  | `/api/usage/pricing`                                                         | `{ overrides, tableDate }`.                                                                                                                                                                                                                                                                                                                                                                                                             |
| `PUT`  | `/api/usage/pricing`                                                         | Replace all overrides with `{ overrides: [{ provider, model, inputMicrosPerMtok, outputMicrosPerMtok, cachedInputMicrosPerMtok? }] }` (at most 100; `model` is a lowercase prefix and the longest match wins; each provider, by canonical name, and model may appear once). New prices apply to calls recorded afterwards; stored rows keep their price. `400` for an invalid list; `503` when it cannot be saved (the old list stays). |

### Side-task model

Both routes require local-owner authorization and answer `Cache-Control: no-store` (errors included). The side-task model is one workspace setting that titles, compaction, the smart check and learning reviews try before the agent's own model; when it fails (a wrong name, no key), the call is made again on the agent's own model. Unset, nothing changes. It is saved in the control plane. Usage rows and the learning review name the model that answered.

| Method | Path                       | Description                                                                                                                                                                                                                                                                                  |
| ------ | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/api/settings/side-model` | `{ provider, model }`, or `null` when none is set.                                                                                                                                                                                                                                           |
| `PUT`  | `/api/settings/side-model` | Body `{ provider, model }` or `null` (clear), answered with the saved value. `provider` is trimmed, lowercased and must be one the daemon can route to; `model` is trimmed, non-empty, at most 200 characters. `400` for an invalid body; `503` when it cannot be saved (the old one stays). |

### Second opinions

Both routes require local-owner authorization and answer `Cache-Control: no-store` (errors included). Second opinions start off. While `enabled` is on, an agent in a direct owner web/API chat holds `offer_second_opinion`, which it calls before a reply worth checking. The console then shows a button under that reply. Offering one starts no model call. A spoken turn does not get the tool. `reviewer` is the workspace default and a chat's own `reviewer` in `model-preferences` wins over it. The chat routes and `/review` work whether or not the setting is on.

| Method | Path                           | Description                                                                                                                                                                                                                                                                                                                                                                       |
| ------ | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/api/settings/second-opinion` | `{ enabled, reviewer }`; `false` and `{ "kind": "same_model" }` until first saved.                                                                                                                                                                                                                                                                                                |
| `PUT`  | `/api/settings/second-opinion` | Body `{ enabled, reviewer? }`, answered with the saved value. `reviewer` is `{ "kind": "same_model" }`, `{ "kind": "model", "provider", "model" }` or `{ "kind": "agent", "agentId" }`. `400` for a provider the daemon cannot route to, an invalid model, or an enabled agent reviewer that is not one of the owner's agents. `503` when it cannot be saved (the old one stays). |

### Console look

Both routes require local-owner authorization and answer `Cache-Control: no-store` (errors included). The look is how the owner's web console appears: `theme` (`dark`, `light`, `system`), `accent` (`pink`, `lavender`, `amber`, `sage`, `coral`, `paper`, or `custom` for the owner's own `customAccent`, a `#rrggbb` colour kept while a preset is chosen), `textSize` (`small`, `default`, `large`), `density` (`comfortable`, `compact`), and the switches `reduceMotion`, `advancedInput` and `showWork`. It is saved in the control plane. The companion's `change_look` tool changes the same record from a direct owner web/API chat (`view: simple | advanced` sets `showWork` and `advancedInput` together; `accent` also takes any `#rrggbb`, which becomes the custom accent; no arguments reads it), and its result carries `{ look, previous, changed }` so the console can offer Undo.

| Method | Path                 | Description                                                                                                                                                      |
| ------ | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/api/settings/look` | The saved look, or `null` until a console or chat first saves one.                                                                                               |
| `PUT`  | `/api/settings/look` | Body: the look, answered with the saved value. A missing choice takes its default. `400` for a choice the console does not offer; `503` when it cannot be saved. |

### Provider API keys

All five routes require local-owner authorization and answer `Cache-Control: no-store` (errors included). Each provider has a pool of keys; a key that hits a limit, is rejected or runs out of credit rests for a while and the call moves on to the next ready key. The key from the provider's environment variable is always key `env`, listed first, and is never written to the key file. Keys are returned masked only (`sk-pro…abcd`); request bodies are never logged. Added keys are saved in `ANIMAOS_RS_PROVIDER_KEYS_FILE`, or `provider-keys.json` next to the control-plane file; with neither, they last until restart and the list says `persisted: false`. `GET /api/providers` reports a provider as `configured` when its pool holds a key, from the environment or the file.

| Method   | Path                                          | Description                                                                                                                                                                                                                                                                                                            |
| -------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`    | `/api/provider-keys`                          | `{ providers: [{ id, strategy, persisted, keys: [{ id, label, masked, source: "env" or "file", status: "ready" or "resting", restingUntilMs, lastError, uses }] }] }` for every provider that takes a key.                                                                                                             |
| `POST`   | `/api/provider-keys/{provider}`               | Body `{ label?, key }`; answers `201` with the key as listed. `key` and `label` are trimmed; `key` must be non-empty and at most 2,000 characters; `label` is cut to 80. `400` for an unknown provider or a bad key; `409` for a key already in the pool; `503` when the key file cannot be written (nothing changes). |
| `DELETE` | `/api/provider-keys/{provider}/{key_id}`      | Removes a file key and answers `{ deleted: true }`. `404` for an unknown key; `409` for the environment key. Removing a key never wakes a resting one.                                                                                                                                                                 |
| `PUT`    | `/api/provider-keys/{provider}/strategy`      | Body `{ strategy }`: `fill_first` (default), `round_robin`, `random` or `least_used`; answers the provider's entry. `400` for an unknown provider or strategy.                                                                                                                                                         |
| `POST`   | `/api/provider-keys/{provider}/{key_id}/wake` | "Try now": ends the key's rest at once and clears its error, the environment key (`env`) included, for example after topping up credit; answers the key as listed. `404` for an unknown key. A failure on the next call rests it again.                                                                                |

### Model discovery and provider checks

Open **Settings → Model and skills → Main model** to see the saved model, provider status and today's recorded usage. Select a provider and choose **Refresh models** to request its model list. **Test reply** sends a separate prompt that may use plan allowance or incur charges. A key or sign-in alone does not verify that a model can reply.

| Method | Path                                        | Behavior                                                                                                                                                                                                                                                           |
| ------ | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET`  | `/api/providers/catalog`                    | Returns `{ providers }` with each provider's state, models, suggestions, timestamps and recently observed limits. Discovers local servers and reads existing hosted metadata.                                                                                      |
| `POST` | `/api/providers/{provider}/catalog/refresh` | Accepts `{}` for a local or API-key provider. Requests model metadata once from the configured origin, without redirects or generation. ChatGPT uses its own account-scoped `/api/providers/chatgpt/models/refresh`.                                               |
| `GET`  | `/api/providers/local`                      | Checks both local servers for setup. Each entry has `id`, `label`, `running` and `models`. A server that rejects authorization also reports `needsKey: true`.                                                                                                      |
| `POST` | `/api/providers/{provider}/test`            | Accepts `{ model }` (1 to 200 characters). Returns `{ ok: true, latencyMs }` or `{ ok: false, latencyMs, reason, message }`. Reasons include `auth`, `unreachable`, `model`, `quota`, `timeout` and `other`. Supports ChatGPT and the deterministic test provider. |

These routes require local-owner authorization and return `Cache-Control: no-store`. The public provider directory's `configured` flag describes configuration only. A catalog row distinguishes a missing credential, a saved credential, resting keys, a ready or empty list, an expired list, and connection errors. Suggestions are unverified. The response flags partial lists with `truncated` if the server indicates another page or more than 512 chat models are available. Local discovery takes up to 1.5 seconds per server in parallel. Local results are cached for 30 seconds and API-key metadata for five minutes. The first ready key is used without advancing rotation or recording a use. An account or discovery-key change invalidates its previous list.

- Ollama uses `OLLAMA_BASE_URL` (default `http://127.0.0.1:11434/v1`) and reads `/api/tags`.
- vLLM uses `VLLM_BASE_URL` (default `http://127.0.0.1:8000/v1`) and reads `/v1/models` at the default address. Choose the exact served model ID. When the server reports a model window, Anima applies that bound to the active chat and respects any tighter configured limit.
- A protected local server can use `OLLAMA_API_KEY` or `VLLM_API_KEY`, or a key added in setup or Settings. Anima neither starts the server nor downloads models.
- ChatGPT plan sign-in is separate from OpenAI and Anthropic API keys. The owner can see the ChatGPT access credential's expiration time. The credential itself stays on the host.

The chat usage panel separates reported token totals from estimated conversation history and the next reply's reserve. Provider totals for today come from locally recorded calls across models. Some responses also report ChatGPT plan windows or the last API key's token rate limit. These observations expire at reset or after five minutes, whichever comes first. They do not measure account credit. When a provider omits usage, the console marks counts as partial or unavailable.

A test sends one short request through the adapter that runs use, with no tools and no memory, and stops at the first word. It gives up after 60 seconds; a model still thinking when it reaches the output cap passes. Tests of one provider run one at a time. A test creates no agent, session or usage record. It draws from a copy of the key pool, so a failed test never rests a key or changes the key file, and a resting key is asked again. If every key is resting and one answers the test, that key wakes, so the next run can use it.

### Drain and shutdown

A supervisor calls these before Stop, Restart, Quit or Update, so no running agent work is cut off: it begins a drain, polls until nothing is in flight (or the owner forces it), then asks for shutdown. All four answer `Cache-Control: no-store`. Without an Origin they need `Authorization: Bearer <ANIMA_LOCAL_ADMIN_TOKEN>`. Browser reads and mutations need an allowed Origin or read referrer plus matching signed console-session credentials (see below), because any local process can send an Origin header. While draining, new chat messages, legacy runs, peer messages, connector sends, swarm runs, jobs and goals are refused with `503` and `Anima is restarting; send the message again in a moment`; Telegram and Discord messages stay received, and due automations and queued jobs stay due, until the restart or a cancel. Accepted runs, queued ones included, still start and finish. `inFlight` is `{ chatRuns, queuedRuns, swarmRuns, helperRuns, jobs, backgroundProcesses, appSessions, acpSessions }`.

| Method   | Path                   | Description                                                                     |
| -------- | ---------------------- | ------------------------------------------------------------------------------- |
| `POST`   | `/api/system/drain`    | Begins draining (again is harmless); `202` with `{ draining: true, inFlight }`. |
| `GET`    | `/api/system/drain`    | `{ draining, inFlight }`.                                                       |
| `DELETE` | `/api/system/drain`    | Cancels the drain; `204`. Admission is as before.                               |
| `POST`   | `/api/system/shutdown` | `202`, then the same graceful shutdown as SIGTERM.                              |

### Supervisor relay

When the `anima` supervisor starts the daemon it sets `ANIMA_SUPERVISOR_URL` (for example `http://127.0.0.1:8788`) and `ANIMA_SUPERVISOR_TOKEN`; both must be set. The daemon reads them once at startup, and the console, which only talks to the daemon, reads the supervisor's status, starts its lifecycle actions and changes start at login through these routes. The daemon adds the supervisor's bearer token itself, so the browser never sees it, and a call to the supervisor times out after 5 seconds. All of them require the admin bearer token or matching signed console-session credentials; browser Origin and read-referrer checks also apply. All answer `Cache-Control: no-store`.

| Method | Path                           | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------ | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/api/system`                  | Under a supervisor, its `GET /v1/status` answer as it sent it. Otherwise `{ supervised: false, version }`.                                                                                                                                                                                                                                                                                                                                                            |
| `POST` | `/api/system/actions/{action}` | `action` is `start`, `stop`, `restart`, `quit`, `update`, `check-update` or `cancel`; anything else is `404`. The body `{ force }` is optional (`force` skips waiting for running work) and goes to the supervisor's `POST /v1/actions/{action}`, whose status and body pass through (`202`, `409` and so on). `409` `{ error }` when not running under the supervisor, and `400` for a malformed body.                                                               |
| `PUT`  | `/api/system/autostart`        | Body `{ enabled }`: turns start at login on or off through the supervisor's `PUT /v1/autostart` and answers `200` with its status, as `GET /api/system` does. It is not a lifecycle action, so running work is not affected. `400` for a malformed body; `409` `{ error }` when not running under the supervisor, for a profile that cannot start at login, or for a supervisor too old to change it; `500` when the system refuses, with the setting left as it was. |

A supervisor that is down or too slow answers `502` `{ "error": "The Anima supervisor is not responding" }` on every route.

### Console sessions

An allowed Origin alone doesn't let a browser read or mutate private `/api/*` routes: any local process, an agent's shell included, can send that header. Only the owner can open a session. The tray's Open Console and `anima` open the console at `/?anima-login=<code>`, where the code is a one-time launch code signed with the admin token and valid for 15 seconds. The console removes the code from the address and trades it here.

| Method   | Path                  | Description                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| -------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST`   | `/api/system/session` | Body `{ code }`, from an allowed Origin. `200` `{ token }` plus an `HttpOnly`, `SameSite=Strict` cookie `anima_console_<port>` on `Path=/api`. `403` for a missing or foreign Origin, a forwarded request, no admin token, or an invalid code; `403` `{ code: "launch_code_expired" }` for an expired one. `409` `{ code: "launch_code_spent" }` when the code was already used: someone else may have opened a session, and the console warns the owner. |
| `DELETE` | `/api/system/session` | Requires owner credentials. Returns `204` and expires this browser’s console cookie. The web client also clears its local header token and signs out its other tabs.                                                                                                                                                                                                                                                                                      |

All private API requests from the console carry the cookie and the matching `x-anima-console-session` token. An approved origin without a valid session gets `403` with `console_session_required`. Both session types survive daemon restarts. A new admin token ends every session.

By default a session lasts 12 hours and its cookie has no `Max-Age`. The web console sends `x-anima-remember-browser: 1` with the launch exchange to receive a 30-day cookie. A successful authenticated read renews that cookie once it is at least a day old. Cookies are scoped to the host, so the matching header token lives in storage restricted to the console origin, including its port. Both halves can persist in the profile. Reading browser profiles and cookie stores requires owner approval in the agent command floor.

What this doesn't stop: the launch code travels in a URL, through the program that opens the browser and into the browser's history. For its 15 seconds, a process of the same user watching at the right moment can trade it before the console does. The owner's console then says the link was already used. So an agent can't open a session through HTTP alone, but it isn't impossible for a same-user process to obtain one.

### Logs

Both log routes require local-owner authorization and answer `Cache-Control: no-store` (errors included). They serve the daemon's in-memory log tail: at most 2,000 lines captured at the subscriber's level (default `anima_daemon=info,tower_http=info`), redacted and cut to 4,096 bytes at capture. A line is `{ seq, at, level, target, message }`; `seq` rises by one per line.

| Method | Path                                | Description                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------ | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET`  | `/api/logs?level=&q=&after=&limit=` | `{ lines, newestSeq }`, oldest first. `level` is the lowest level to show (`error`, `warn`, `info`, `debug`, `trace`); `q` is case-insensitive text in the message or target (at most 200 characters); without `after`, the newest `limit` matches; with it, the first `limit` matches after that seq; `limit` 1–1,000 (default 200). `400` for an invalid `level`, `q`, `after`, or `limit`.                                                    |
| `GET`  | `/api/logs/stream?level=&q=&after=` | Server-Sent Events. `event: log` carries one line; `event: resync` carries `{ "newestSeq": n }` when the stream fell behind (refetch the list after your newest seq; the stream continues after `n`). Without `after`, only new lines are sent; with it, the buffered lines after it first, then live lines, with no gap or repeat. At most 8 streams are open at once (`429`, `Too many log streams are open`); a closed stream frees its slot. |

### Usage, logs, and health (owner)

The Usage and Logs routes above and `GET /api/status` below are the owner's view of what the companion costs, what the daemon is doing, and whether it is healthy. Every one requires local-owner authorization and answers `Cache-Control: no-store` (errors included); `/metrics` is the one exception.

| Method | Path          | Auth  | Query or body | Answers                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Errors                                                |
| ------ | ------------- | ----- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| `GET`  | `/api/status` | owner | none          | One snapshot: `version`, `buildRevision` (null unless the build set `ANIMAOS_BUILD_REVISION`), `startedAtMs`, `nowMs`, `uptimeSeconds`, `readiness`, `storage` (persistence mode, control plane, and the history store's health, queue sizes, redacted last error, and flush-error count), `providers` (whether each is configured, never a key), `connectors` (at most 50, never a credential), `automations`, `approvals` (pending), `runs`, `events`, `logs`, and `limits`. | `403` `local owner authorization required` for others |

- Pricing overrides are control-plane state (snapshot version 10), and a run's usage rows are priced when the run is first mirrored; a later override changes only calls recorded afterwards. Providers that report usage before the last chunk keep it for stopped or failed calls; nothing is estimated for the others.
- Logs are redacted at capture (bearer tokens, `sk-`, `xox`, and `ghp_` keys, `Authorization` headers, API-key query parameters, and JSON `apiKey`, `token`, and `secret` fields), then bounded: 2,000 lines of at most 4 KiB. `RUST_LOG=debug` can still surface more detail in the log tail.
- `/metrics` stays unauthenticated and carries counts only: no agent names, ids, prompts, or costs. It adds uptime, runs by status (the run ledger prunes old finished runs, so these are not lifetime totals), pending approvals, open event streams, history outbox backlog, usage rows queued, whether the history store is failing, failing automations, buffered log lines, and the counters `anima_daemon_event_lagged_total`, `anima_daemon_history_flush_errors_total`, and `anima_daemon_messages_pruned_total`.
- A steer sent while eight messages already wait for the companion (queued messages plus steers held by running runs) is refused with `429` and the daemon's message, like a ninth queued message.
- Rolling back to a daemon older than M8 needs the `.pre-usage.bak` backup; see the rolling-back notes in Operational notes.

### Automations

Every automation route requires local-owner authorization (the list too, since M6), and answers `Cache-Control: no-store` with errors as `{ code, error }`. An automation is a prompt the daemon sends its agent on a trigger: `interval { intervalMs }` (whole seconds), `daily { hour, minute, timeZone }`, `cron { expression, timeZone }` (five fields — minute, hour, day of month, month, day of week — with `*`, numbers, `JAN`–`DEC`, `SUN`–`SAT`, ranges, steps, and lists, or `@hourly`, `@daily`, `@midnight`, `@weekly`, `@monthly`, `@yearly`, `@annually`; `L`, `W`, `#`, and `?` are refused; when both day fields are restricted either may match), or `once { atMs }`, which turns itself off once it fires. Cron and daily times are wall-clock times in their IANA `timeZone`: a time a daylight-saving jump skips does not fire that day, and a repeated time fires once. `activeHours { start, end, days, timeZone }` (`HH:MM`, days 0 for Sunday to 6) keeps fires inside a window; a window whose `end` is before its `start` runs overnight from the day it starts; an interval waits for the window to open; a one-time automation takes no active hours. Each automation has a `name` (1–80 characters on one line, from the prompt when omitted), `createdBy` (`owner`, or `agent` with the session, run, and tool call that made it), `preset` (`heartbeat` or null), `counters { runs, failures, consecutiveFailures }`, and `running`. Every saved change, claim, and outcome is announced as `automation.updated` (`scheduleId`, `deleted`) on the agent's event stream. Each occurrence's outcome (`silent`, `spoke`, `failed`, or `stopped`) is kept as a fire record, saved with the outcome and mirrored to the history store's `schedule_runs` table; fire records go with their agent, not with their automation.

**Limits.** An agent has at most 20 automations (a legacy browser import is exempt). Prompts may not contain invisible Unicode tag or direction-override characters, and names may not contain any invisible format character or line break. A companion with `create_automation` (a write-class tool, allowed by default) can schedule its own future runs; each one shows in its chat with Undo and on the Automations page, must be at least 5 minutes apart over its next 10 fires, and counts toward the 20. Set the companion's write policy to `ask` to approve each one. Silent check-in pairs (`CHECKIN_OK` replies) leave the control plane's hot tail once they are mirrored and older than 24 hours, wherever they sit in their session; the history store keeps them.

**Reminder delivery evidence.** Keep the automation ID and scheduled time returned by `create_automation`. The read-class `check_automation_status { id }` tool reads the latest claimed occurrence once (including a manual occurrence); it never waits, sends, polls, or creates work. The same snapshot is available at owner-authorized `GET /api/agents/{agent_id}/schedules/{schedule_id}/status`, with `Cache-Control: no-store`. It returns `automationId`, the selected occurrence's original `scheduledAtMs`, `nextDueAtMs`, `checkedAtMs`, `status`, `explanation`, `receiptVerified`, and `deliveryEvents`. An edit to a schedule does not rewrite a past occurrence's scheduled time. Legacy occurrences may have no known original scheduled time.

| Status                 | Evidence                                                                                                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scheduled`            | Enabled, with a future first due time (or waiting for an event). No send is confirmed.                                                                                    |
| `sent`                 | Workspace assistant message saved in its reminder thread, or the channel acknowledged the complete send. Receipt cannot be verified.                                      |
| `failed`               | The run failed or the channel definitively rejected sending.                                                                                                              |
| `delivery_unconfirmed` | Overdue without conclusive evidence, still running, silent/stopped, queued/in flight, ambiguous/partial transport result, or missing receipt. `spoke` alone belongs here. |

Each automation retains its latest 100 delivery journal events in the control-plane snapshot, separately from model-run history. Events carry the occurrence key, outbound ID, original scheduled time when known, channel (`workspace`, `telegram`, `discord`, or `unknown`), attempt and completion timestamps, `sent`/`failed`/`unknown` result, and provider message IDs. Queue/run outcomes are also recorded when no send was attempted, with a null attempt time. Unknown attempts are saved before transport; an interrupted send or failed settlement save cannot leave a durable `sent` claim. Old occurrences and outbox pruning cannot substitute evidence for the selected occurrence. Deleting the automation removes this bounded journal; run history has its existing separate retention.

**Sending versus receiving.** Workspace `sent` confirms publication to its thread, not browser notification or reading. Telegram and Discord's current native adapters expose provider send acknowledgements (message IDs), not device-delivery or read receipts. Discord requires all chunks to be acknowledged; Telegram missing/malformed acknowledgements and network/time-out errors remain unconfirmed. These adapters therefore return `receiptVerified: false`, even for `sent`, and Anima must say that the message was sent but receipt cannot be verified. If a future adapter supplies device/read receipts, consume that evidence separately before claiming receipt; do not promote a send acknowledgement into one.

**Requested tests and monitoring.** `create_automation` accepts `verifyOnce: true` only for an explicitly user-requested test of a one-time reminder, from an active direct user run with `check_automation_status` available. The daemon atomically saves the reminder and one `once` status report five seconds after its due time; both count toward the 20-automation limit. Creation returns both IDs/times. The check takes one runtime status snapshot and gives it to Anima to explain through the same destination, with no tools for further checks or side effects. It reports uncertainty immediately if the original send is unresolved; it does not wait or reschedule itself. Retiming or retargeting the original moves its unclaimed check atomically; changing the original to a recurring trigger disables the pending check. A check already claimed keeps its captured snapshot. No check is created by default. The daemon must be running; an unavailable destination can also prevent the status report from being sent, and its own status remains inspectable. User-requested recurring condition monitoring uses the existing supported interval/event automations and quiet `CHECKIN_OK` behavior; do not promise background work without a saved schedule and the required tools, or create an unrequested recurring watcher.

The explicitly configured native tools `update_automation`, `resume_automation`
and `delete_automation` manage only that agent's records. Updates patch the
supplied fields; `clearActiveHours: true` removes the active-hours window.
Agent timing changes and resumes retain the five-minute cadence requirement.
These mutations recheck the live caller and its current grant inside the save
transaction; stopping a caller or revoking its tool before admission refuses
the change. Owner routes retain their existing behavior.

**Main chat delivery.** A run that speaks still runs in the automation's own
`schedule:<id>` room (its prompt never enters the main chat), and its commit
also appends an assistant message to the owner's main chat in the same save.
A `workspace` target leaves a card (`metadata.kind = "automation"`); a Telegram
target whose approved chat is the owner's private chat leaves the same card and
sends Telegram that copy (`delivery: "telegram"`); a Discord home target posts
to Discord, saves the post in that channel's session when the console has one
(`kind: "automationPost"`), and leaves a note in the main chat (`kind:
"automationNote"`, with `destinationLabel`, `destinationSessionId`, and
`destinationMessageId`). The message text names the automation's id for the
model; the console renders `metadata.body`. Silent runs leave nothing. Without a
designated main chat, output stays where it ran. One-time automations leave the
list a day after they finish (`doneAtMs`, or else their fire); the schedule
response's `removesAtMs` says when.

The write-class `complete_reminder { id }` and `snooze_reminder { id, minutes }`
tools act on a one-time reminder from its main-chat card (for example when the
owner replies "done" or "snooze 15 min"). Completing marks it done, so it leaves
the Automations list a day later; snoozing (1 to 1440 minutes) re-arms it. Both
refuse non-`once` automations and recheck the live caller's grant like the other
lifecycle tools.

`trigger_automation` is a separately granted delegate-class tool. It admits one
manual occurrence through the same scheduler and returns before that run
executes; the reply does not establish successful completion. The due time and
enabled switch remain unchanged. Only an active direct Web/API/Telegram/Discord
caller can trigger it; scheduled, delegated and helper runs cannot recursively
trigger work. Deleting an automation does not promise to cancel already claimed
work or undo its effects. Use the run's normal stop and outcome controls for it.

| Method   | Path                                                     | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET`    | `/api/agents/{agent_id}/schedules`                       | `{ schedules }`, oldest first.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `POST`   | `/api/agents/{agent_id}/schedules`                       | Create `{ prompt, trigger, target?, name?, activeHours?, enabled? }` (target defaults to `workspace`, the owner's main chat), or `{ preset: "heartbeat", timeZone, … }` (every 30 minutes from 08:00 to 22:00 in `timeZone`; any other field named replaces the preset's). `201` with `{ schedule }` (`200` when a legacy import key already made it). `400` for an invalid field (`prompt and trigger are required unless preset is heartbeat`, `timeZone is required for the heartbeat preset`, or the trigger's problem); `409` (`This companion already has 20 automations; delete one first`) or for an unavailable Telegram target; `503` when it cannot be saved. |
| `PATCH`  | `/api/agents/{agent_id}/schedules/{schedule_id}`         | Change `{ prompt?, trigger?, target?, enabled?, name?, activeHours? }` (`activeHours: null` clears them); the next fire is computed again when the trigger or the active hours change, or when it is turned back on (a one-time automation whose time passed needs a new `atMs`).                                                                                                                                                                                                                                                                                                                                                                                        |
| `DELETE` | `/api/agents/{agent_id}/schedules/{schedule_id}`         | Delete; returns `{ deleted: true }`. Its check-in session can then be deleted; its fire records stay until its agent is deleted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `POST`   | `/api/agents/{agent_id}/schedules/import`                | Import legacy browser check-ins (unchanged).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `POST`   | `/api/agents/{agent_id}/schedules/{schedule_id}/run`     | Run now: `202` with `{ schedule }`. The due time and the switch stay, and the fire is recorded as `manual`. `404`; `409` (`This automation is already running`); `429` (`Too many automations are running; try again shortly`, at eight running automations); `503`.                                                                                                                                                                                                                                                                                                                                                                                                     |
| `POST`   | `/api/agents/{agent_id}/schedules/{schedule_id}/done`    | Mark a one-time reminder done: `200` with `{ schedule }` (`doneAtMs` set, turned off; marking it again keeps the first time). `404`; `409` (`Only a one-time reminder can be marked done or snoozed`); `503`.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `POST`   | `/api/agents/{agent_id}/schedules/{schedule_id}/snooze`  | `{ minutes }` (1–1440): re-arm a one-time reminder that many minutes from now and clear `doneAtMs`. `200` with `{ schedule }`. `400` (`minutes must be between 1 and 1440`); `404`; `409` as for done; `503`.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `GET`    | `/api/agents/{agent_id}/schedules/{schedule_id}/history` | `{ runs }`, newest first, `?limit=` 1–50 (default 50): `{ id, scheduleId, agentId, firedAtMs, finishedAtMs, outcome, runId, sessionId, errorCode, manual }`. `400` (`limit must be from 1 to 50`); `404`; `503` (`automation history is unavailable`) when the history store cannot be read.                                                                                                                                                                                                                                                                                                                                                                             |
| `POST`   | `/api/schedules/preview`                                 | `{ trigger, activeHours? }` → `{ nextRuns }`, the next three fire times (one for `once`), so the browser never computes schedules. `400` with the trigger's problem.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

### Memories

The native `memory_search` and `recent_memories` tools read only visible records
owned by the active agent. Room records require the current room. World and
session records, hidden text and archived consolidation sources stay out of chat.
The same restrictions protect native chat edits, removal and consolidation.
Owner HTTP search retains its explicit filters.

Both tools default to three complete results. They return at most 16 records
within 32 KiB of text. A coverage notice and `limited: true` mark omissions.
`matchCount` counts returned records. Refine the query for omitted evidence
before using an exact ID and full current content to edit or remove a record.
Native queries accept up to 2,048 characters. The separate Mother source keeps
its own grants and coverage reporting.

Native vector recall checks the canonical record before selecting and
normalizing hits. The local hashed index also checks for a shared word or
word form, in any script, so an unrelated ID cannot match by bucket alone. Learned
embeddings can still retrieve paraphrases with no shared terms. An external `MemoryVectorIndex`
using the compatibility default can filter only its original bounded shortlist.
Local hashed-term fixtures measure specific cases only.

| Method | Path                              | Description                                                                                                                                                                                                                                                                                                                                                                  |
| ------ | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST` | `/api/memories`                   | Store a memory. Required fields: `agentId`, `agentName`, `type`, `content`, `importance` (0-1). Optional fields: `scope` (`shared`, `private`, `room`), `roomId`, `worldId`, `sessionId`, and `tags`.                                                                                                                                                                        |
| `GET`  | `/api/memories/search`            | Keyword search. Required `?q=`. Optional `?type=`, `?agentId=`, `?agentName=`, `?scope=`, `?roomId=`, `?worldId=`, `?sessionId=`, `?limit=`, `?minImportance=`.                                                                                                                                                                                                              |
| `GET`  | `/api/search`                     | Alias for `/api/memories/search` with the same query parameters and response shape.                                                                                                                                                                                                                                                                                          |
| `GET`  | `/api/memories/recent`            | Recent memories. Optional `?agentId=`, `?agentName=`, `?scope=`, `?roomId=`, `?worldId=`, `?sessionId=`, `?limit=`.                                                                                                                                                                                                                                                          |
| `POST` | `/api/memories/entities`          | Create or update a memory entity. Required fields: `kind` (`agent`, `user`, `system`, `external`), `id`, `name`. Optional fields: `aliases`, `summary`.                                                                                                                                                                                                                      |
| `GET`  | `/api/memories/entities`          | List memory entities. Optional `?entityId=`, `?kind=`, `?name=`, `?alias=`, `?limit=`.                                                                                                                                                                                                                                                                                       |
| `POST` | `/api/memories/evaluations`       | Preview a candidate with optional `minContentChars` and `minImportance`. Returns `store`, `merge` or `ignore`.                                                                                                                                                                                                                                                               |
| `POST` | `/api/memories/evaluated`         | Store new evidence or promote a repeated record when its importance increases. Returns the evaluation and the changed memory, if any.                                                                                                                                                                                                                                        |
| `GET`  | `/api/memories/recall`            | Hybrid recall. Required `?q=`. Optional memory filters plus `?entityId=`, `?recallAgentId=`, `?limit=`, `?lexicalLimit=`, `?recentLimit=`, `?relationshipLimit=`. Returns score breakdowns for lexical, vector, relationship, recency, and importance signals.                                                                                                               |
| `GET`  | `/api/memories/readiness`         | Memory readiness report. Runs the baseline memory eval harness and returns embedding provider, model, vector count, persistence status, total checks, passed checks, and failure messages.                                                                                                                                                                                   |
| `GET`  | `/api/memories/{memory_id}/trace` | Return an evidence trace for one memory, including the memory, relationships that cite it, and involved entities.                                                                                                                                                                                                                                                            |
| `POST` | `/api/memories/retention`         | Apply `maxAgeMillis`, `minImportance`, `maxMemories` or `decayHalfLifeMillis`. Optional `protectImportantFacts` (default `false`) extends fact age limits and half-lives 2× at importance 0.8 and 4× at 0.9. Core entries stay protected. Returns importance adjustments and removed memory and relationship IDs.                                                            |
| `POST` | `/api/memories/relationships`     | Create or update a directed memory relationship edge. Required fields: `sourceAgentId`, `sourceAgentName`, `targetAgentId`, `targetAgentName`, `relationshipType`. Optional fields: `sourceKind`, `targetKind` (`agent`, `user`, `system`, `external`; default `agent`), `summary`, `strength`, `confidence`, `evidenceMemoryIds`, `tags`, `roomId`, `worldId`, `sessionId`. |
| `GET`  | `/api/memories/relationships`     | List relationship edges. Optional `?entityId=`, `?agentId=`, `?sourceKind=`, `?sourceAgentId=`, `?targetKind=`, `?targetAgentId=`, `?relationshipType=`, `?roomId=`, `?worldId=`, `?sessionId=`, `?minStrength=`, `?minConfidence=`, `?limit=`.                                                                                                                              |

Set `ANIMAOS_RS_MEMORY_SQLITE_FILE=/path/to/memories.sqlite` to load the daemon-owned memory snapshot on startup and autosave runtime memory writes from HTTP routes, tools, reviews, and retention policy runs. For lightweight JSON memory persistence, set `ANIMAOS_RS_MEMORY_FILE=/path/to/memories.json` instead; embeddings remain in process unless `ANIMAOS_RS_MEMORY_EMBEDDINGS_SQLITE_FILE` is also set. Set only one memory store variable. Raw BM25 search uses the multilingual analyzer. Chat search also discounts simple English word variants and drops common question words from multiword queries. There is no per-reply memory evaluator: memories come from the agent's tools (`core_memory`, `memory_add`), conversation and task reviews, and these routes. Existing `memory-evaluator` Reflections from earlier daemons stay until the owner deletes them.

### Memory editing (owner)

These routes let the owner fix what the companion remembers. Each requires local-owner authorization (`403` `local owner authorization required` otherwise; `GET /api/memories/facts` needs owner read authorization) and answers `Cache-Control: no-store`, errors included. The older memory routes above keep their response shapes and now share the global owner-credential boundary. Every mutation runs to completion even when the client disconnects, saves the memory store, and on a failed save restores the previous state and answers `503`. The one exception is a save that reached the store but whose durability is uncertain: the change then stays in effect (as with the older memory routes), the embedding may be stale until the memory is edited again, and the answer is still `503`.

| Method   | Path                                 | Request                                      | Answers                                                                                                                                                                                                                                              |
| -------- | ------------------------------------ | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PATCH`  | `/api/memories/{memory_id}`          | `{ content?, importance?, tags? }`           | `200` the memory. `tags: null` clears the tags, an array replaces them, absent keeps them. Content is re-indexed and re-embedded. `400`, `403`, `404`, `503`.                                                                                        |
| `DELETE` | `/api/memories/{memory_id}`          | optional `{ expectedContent }`               | `200` `{ id, removedRelationships, updatedRelationships, updatedFacts }`. Exact current text is checked under the write lock when supplied; stale text returns `409`. Empty body retains legacy ID-only deletion. `400`, `403`, `404`, `409`, `503`. |
| `GET`    | `/api/memories/facts`                | `?agentId=&subject=&includeInactive=&limit=` | `200` `{ facts }`, newest first. `limit` is 1 to 500 (default 100); `includeInactive` is `true` or `false`. `400` (`limit must be from 1 to 500`, `includeInactive must be true or false`), `403`.                                                   |
| `PATCH`  | `/api/memories/facts/{fact_id}`      | `{ value }` (1 to 500 characters)            | `200` `{ fact, superseded }`: the fact is replaced by a new active one that supersedes it. `400`, `403`, `404`, `409` (`Only an active fact with a value can be edited`), `503`.                                                                     |
| `DELETE` | `/api/memories/facts/{fact_id}`      | none                                         | `200` `{ id }`. `403`, `404`, `503`.                                                                                                                                                                                                                 |
| `DELETE` | `/api/memories/entities/{entity_id}` | `?kind=agent\|user\|system\|external`        | `200` `{ kind, id, removedRelationships, removedFacts }`. `400` (`kind query parameter must be one of agent, user, system, external`), `403`, `404`, `409` (`This entity still has memories; delete them first`), `503`.                             |

Notes:

- An entity's key is its kind plus its id, so `entities/{id}` takes a required `kind` query parameter (the one addition to the path). Deleting an entity also removes the relationships and the facts that name it, because the store would otherwise recreate the entity on load. An `agent` entity that still owns memories, including the companion itself, answers `409`. Deleting the `user` entity is soft in practice: a later relationship or fact that names the user recreates it.
- Facts carry no agent of their own, so `?agentId=` keeps a fact when at least one memory in its evidence belongs to that agent; a fact with no evidence is listed only without `agentId`. `?subject=` matches the subject id, or the subject name ignoring ASCII case.
- Guarded memory deletion accepts a complete exact string, including empty or Unicode text, without trimming or edit-character limits; existing request byte limits apply. Every nonempty body requires string `expectedContent` and rejects null/missing/unknown fields. The SDK optional second string argument preserves no-body callers; the console always supplies the reviewed string and requires review/reconfirmation after409. Text equality does not detect ABA or metadata-only changes. Existing persistence uncertainty and separate embedding cleanup remain; an error does not always mean no effect.
- Deleting a memory removes it from the citations of facts and relationships. A fact or relationship left with no evidence is kept (only agent relationships left empty are removed), so the owner can forget it directly.
- Edited memory content, tags, and replacement fact values must not contain invisible tag or direction-override characters (`400`).
- Rolling back: M7 changes no control-plane snapshot and no memory store format, so an earlier daemon reads the same data.

### Core memory

Each agent has two always-on blocks, shown at the top of every run's context: **About you** (block `user`, the owner's profile, 1,500 characters) and **Agent notes** (block `notes`, what the agent learned about its work, 2,500 characters). One entry is at most 500 characters; budgets count characters, not bytes. Entries are private `Fact`s tagged `core:user` / `core:notes` in the memory store, so history, undo, export and scanning apply. A block that older data pushed over budget renders until the budget is reached and ends with `- … N more not shown`. An entry the threat scanner flags renders as `[entry hidden: flagged <ids>]`, in context and in `memory_search` / `recent_memories`, which keep its id.

- **Tool.** `core_memory { action: add | replace | remove, block: user | notes, text?, old_text? }`. `old_text` is a unique part of one entry, matched with whitespace collapsed as context shows it. A full block refuses `add`; an exact duplicate is a no-op. Flagged text is refused.
- **Owner routes** (local owner, `Cache-Control: no-store`): `GET /api/agents/{agentId}/core-memory`; `POST …/core-memory/{block}` `{ text }`; `PATCH …/core-memory/{block}/{entryId}` `{ text }`; `DELETE …/core-memory/{block}/{entryId}`. Same budgets; flagged text is saved with `warnings`. Generic memory routes refuse to edit a core entry or add a core tag.
- **File copy.** After every change and once at boot the daemon writes `<workspace>/.animaos-swarm/agent-profiles/<hex>/USER.md` and `MEMORY.md`. They are read-only copies: edits are overwritten, and agent writes to them are refused.

### Conversation reviews

Every 10 owner messages per agent (web, API, a paired private Telegram chat; not check-ins, silent replies, helpers or swarm traffic, and not Telegram groups or Discord channels other people share), the daemon reviews the recent conversation when learning is on for the agent. A review may propose up to 5 core-memory edits plus lessons. In **Free** mode the edits apply at once through the `core_memory` rules, each with Undo; in **Strict** mode they wait on the review card for the owner. An edit that breaks a rule shows as failed with the reason. Conversation reviews are limited to 8 per agent per 24 hours; task reviews keep their 2 per day.

### Swarms

| Method | Path                            | Description                                                                                                                                                 |
| ------ | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/api/swarms`                   | List all registered swarm snapshots.                                                                                                                        |
| `POST` | `/api/swarms`                   | Create a swarm. Body includes `strategy`, `manager`, `workers`, and optional runtime limits such as `maxTurns`. Returns `201` with the created swarm state. |
| `GET`  | `/api/swarms/{swarm_id}`        | Get one swarm snapshot.                                                                                                                                     |
| `POST` | `/api/swarms/{swarm_id}/run`    | Dispatch a task (`{"text":"..."}`) to the swarm. Blocks until completion and returns the updated swarm state plus task result.                              |
| `GET`  | `/api/swarms/{swarm_id}/events` | Subscribe to the swarm's server-sent event stream. Event names include lifecycle updates plus task, tool, and token events.                                 |

---

## Local development

For the normal workspace loop, run:

```bash
bun dev --host rust
```

This starts the daemon and browser surfaces. After control-plane persistence is
loaded, the daemon automatically starts every enabled Telegram connector whose
credential is available in the OS credential store. Add or replace bot tokens
through the web connector settings or daemon API; do not set a shared Telegram
token environment variable.

To run only the host process through its Bun script, use:

```bash
bun run --filter rust-daemon dev
```

If you want the raw daemon process without the development wrapper, use the `cargo run -p anima-daemon` profiles below.

### macOS keychain prompts after rebuilds

The daemon keeps the ChatGPT login and connector secrets in the login keychain.
Debug builds are ad-hoc signed, so keychain **Always Allow** is tied to one
binary and every rebuild asks again. `rust-daemon:dev`, `rust-daemon:build`,
`bun run daemon`, and `bun dev --host rust` build through
`tools/workspace-dev/src/rust-daemon-dev.ts`, which re-signs the binary with a
stable identity when `ANIMAOS_DEV_SIGNING_IDENTITY` is set. When it is unset, or
off macOS, the step is skipped. Plain `cargo run -p anima-daemon` is never re-signed.

One-time setup:

1. Open **Keychain Access** and choose **Keychain Access > Certificate
   Assistant > Create a Certificate…**.
2. Name it `AnimaOS Dev Signing`, set **Identity Type** to **Self-Signed Root**
   and **Certificate Type** to **Code Signing**, then click **Create**. Keep the
   default login keychain.
3. Open the new certificate (in **My Certificates**), expand **Trust**, set
   **Code Signing** to **Always Trust**, and close the window to save.
4. Check that it is usable: `security find-identity -v -p codesigning` lists
   `"AnimaOS Dev Signing"`.
5. Add `export ANIMAOS_DEV_SIGNING_IDENTITY="AnimaOS Dev Signing"` to
   `~/.zshrc` and open a new terminal.

On the next start, macOS asks once whether `codesign` may use the signing key.
Choose **Always Allow**. The daemon then asks once for each existing secret,
because those items still trust only the old ad-hoc build. Choose **Always
Allow** for each, or disconnect and reconnect the account so the signed build
recreates the items. After that, rebuilds and restarts should not prompt again.
`codesign -dvv target/cargo/debug/anima-daemon` shows `Identifier=dev.animaos.anima-daemon`
and `Authority=AnimaOS Dev Signing` when signing worked.

On macOS and Linux the ChatGPT login is a single keychain item
(`anima.chatgpt.subscription.v1` / `credential`). Windows keeps the chunked
layout (500-character chunks, a manifest, and a cleanup journal) because Windows
Credential Manager caps each secret at 2560 bytes. A login saved in chunks by an
older build still loads, and moves to the single item the first time it is used.

For local memory development, the simplest durable profile is:

```bash
ANIMAOS_RS_MEMORY_SQLITE_FILE=./data/runtime-memories.sqlite \
ANIMAOS_RS_MEMORY_EMBEDDINGS=local \
ANTHROPIC_API_KEY=sk-ant-... \
cargo run -p anima-daemon
```

The workspace test command automatically uses the shared absolute `target/cargo/validation` directory, so it can validate on Windows while the development daemon is running:

```bash
bun run rust:test
```

Contributor-focused local workflow docs live in `apps/contributor-docs/src/content/docs/hosts/rust-daemon/local.mdx`.

Wrapped Rust commands enforce the combined 32 GiB cache budget described in the root README. Avoid per-feature target directories. The daemon's compilation is monitored separately from its running lifetime, so another build exceeding the budget does not stop the owner's idle Anima process.

---

## Starting the daemon

```bash
# From the workspace root
ANTHROPIC_API_KEY=sk-ant-... cargo run -p anima-daemon

# With Postgres persistence for step logs, control plane, and memory snapshots
ANIMAOS_RS_PERSISTENCE_MODE=postgres \
DATABASE_URL=postgres://user:pass@localhost/anima \
  ANTHROPIC_API_KEY=sk-ant-... \
  cargo run -p anima-daemon

# With durable runtime memory in SQLite
ANIMAOS_RS_MEMORY_SQLITE_FILE=./data/runtime-memories.sqlite \
  ANTHROPIC_API_KEY=sk-ant-... \
  cargo run -p anima-daemon

# With restart recovery for the agent/swarm control plane
mkdir -p ./workspace ./data
ANIMAOS_WORKSPACE_ROOT=./workspace \
ANIMAOS_RS_CONTROL_PLANE_FILE=./data/control-plane.json \
  ANTHROPIC_API_KEY=sk-ant-... \
  cargo run -p anima-daemon

# With real local multilingual semantic memory embeddings
ANIMAOS_RS_MEMORY_SQLITE_FILE=./data/runtime-memories.sqlite \
ANIMAOS_RS_MEMORY_EMBEDDINGS=fastembed \
ANIMAOS_RS_MEMORY_EMBEDDING_MODEL=intfloat/multilingual-e5-small \
  ANTHROPIC_API_KEY=sk-ant-... \
  cargo run -p anima-daemon

# With Ollama/OpenAI-compatible semantic memory embeddings
ANIMAOS_RS_MEMORY_SQLITE_FILE=./data/runtime-memories.sqlite \
ANIMAOS_RS_MEMORY_EMBEDDINGS=ollama \
ANIMAOS_RS_MEMORY_EMBEDDING_MODEL=nomic-embed-text \
  ANTHROPIC_API_KEY=sk-ant-... \
  cargo run -p anima-daemon
```

Verify it is up:

```bash
curl http://127.0.0.1:8080/health
# {"status":"ok"}

curl http://127.0.0.1:8080/ready
# {"status":"ready","controlPlaneDurability":"postgres",...}
```

Browse the Scalar UI at `http://127.0.0.1:8080/docs`.

---

## Online staging profile

Use the Dockerfile from the repository root:

```bash
docker build -f hosts/rust-daemon/Dockerfile -t anima-daemon:staging .
```

For staging, set `ANIMAOS_RS_PERSISTENCE_MODE=postgres` and `DATABASE_URL`, leave `ANIMAOS_RS_CONTROL_PLANE_FILE`, `ANIMAOS_RS_MEMORY_FILE`, and `ANIMAOS_RS_MEMORY_SQLITE_FILE` unset, and run one daemon replica. In that profile, Postgres stores step logs plus control-plane and memory snapshots in `host_snapshots`.

The optional `memory_consolidate` tool requires an explicit agent grant and the
existing Write approval policy. Its strict request is `content` plus two to eight
`sources` objects containing `id` and exact full `expected_content`. It validates
the complete own visible durable Fact cohort, same scope/current room and tag
capacity under one memory write lock, then saves one new summary Fact and archives
sources as Reflection in one mutation. Source IDs/text/citations remain intact;
a shared group tag associates them. Historical search may still return sources;
this is active-Fact consolidation, not erasure or disk compaction. A stale source
rejects the entire batch. Existing committed-durability-uncertain errors can still
have effects; do not retry blindly. Embeddings are best effort after canonical
save. The console exposes an opt-in **Allow consolidating saved facts** checkbox;
standard profiles do not grant it. Exact duplicate default-scope Fact `memory_add`
returns the existing record without changing metadata or writing the store/index.
No extra model/summarizer request is introduced; summary accuracy is model/owner
judgment, not inferred from embedding similarity.
Automatic chat context uses the configured memory embedding backend once before
its run loop. It keeps lexical matches first and fills spare slots with eligible
semantic matches, using the same own-Fact and visibility rules. Context remains
frozen for that run and retains six-record, 800-character excerpt and
4,800-character total limits. Two process-wide worker slots and an inclusive
five-second result deadline bound blocking lookup; unavailable or late lookup
falls back to the lexical snapshot. A timed-out worker retains its slot until it
exits. Remote embedding configuration may add one embedding request per run.
The default `fastembed` backend downloads public model weights on first use
(the daemon serves on hashed vectors meanwhile); `local` stays download-free.
Declared English/Spanish retrieval cases require separate real-model acceptance;
positive similarity alone is not general quality or truth evidence.
Vectors remain process-local for v1 staging. Start with `ANIMAOS_RS_MEMORY_EMBEDDINGS=local`; if cold-start vector rebuilds become expensive and your platform has a persistent volume, set `ANIMAOS_RS_MEMORY_EMBEDDINGS_SQLITE_FILE=/var/lib/anima/memory-embeddings.sqlite`. See `.env.staging.example` for the full recommended env profile.

---

## Startup sequence

1. Read `ANIMAOS_RS_HOST`, `ANIMAOS_RS_PORT`, `ANIMAOS_RS_MAX_REQUEST_BYTES`, `ANIMAOS_RS_REQUEST_TIMEOUT_SECS`, `ANIMAOS_RS_PERSISTENCE_MODE`, `ANIMAOS_RS_CONTROL_PLANE_FILE`, `ANIMAOS_RS_MAX_CONCURRENT_RUNS`, and `ANIMAOS_RS_MAX_BACKGROUND_PROCESSES`, then bind the TCP listener.
2. Build `RuntimeModelAdapter::from_env()` to load provider API keys and base URLs.
3. Initialize `tracing` so every HTTP request is logged with method, URI, latency, and `x-request-id`, and log the daemon as an `ephemeral` control plane at startup.
4. If persistence mode is `postgres`, require `DATABASE_URL`, connect, run embedded migrations from `./migrations`, and fail startup immediately if any step fails.
5. Inject `SqlxPostgresAdapter` into shared daemon state so all new agents get step persistence automatically, including reuse of completed tool results when a caller retries with the same metadata retry key.
6. Configure memory persistence: explicit JSON/SQLite env vars win, otherwise Postgres mode stores the memory snapshot in `host_snapshots`.
7. Configure control-plane persistence: explicit `ANIMAOS_RS_CONTROL_PLANE_FILE` wins, otherwise Postgres mode stores registered agents and swarms in `host_snapshots`.
8. Start Axum with request-id propagation, tracing middleware, request timeouts for both standard and blocking `/run` routes, a semaphore-backed concurrent-run admission limit, readiness and metrics endpoints, and graceful shutdown on `Ctrl+C`.

---

## Operational notes

- Without `ANIMAOS_RS_CONTROL_PLANE_FILE` or Postgres mode, the daemon acts as an `ephemeral` control plane and agent/swarm registrations live only in memory.
- With `ANIMAOS_RS_CONTROL_PLANE_FILE` or Postgres mode, the daemon restores registered agents, registered swarms, latest snapshots, and swarm message history after process restart. Work that was marked running before the restart is restored as failed/interrupted; the daemon does not resume a model turn from the middle.
- Postgres persistence stores step logs, control-plane snapshots, and memory snapshots in the host database. Step logs also let retried runs reuse completed tool results when the request repeats the same metadata retry key.
- Rolling back to a pre-M2 daemon in JSON mode: stop the daemon, restore `<ANIMAOS_RS_CONTROL_PLANE_FILE>.pre-sessions.bak` over the control-plane file (the first M2 startup wrote this backup before upgrading the snapshot to version 5; spec §13.3), and move `history.sqlite` (or the file named by `ANIMAOS_RS_HISTORY_SQLITE_FILE`) aside before starting the older daemon. The older daemon never reads the history store, but leaving that file in place and upgrading again later would bring back the messages this rollback just discarded.
- Rolling back from M3 to an M2 daemon: M2 refuses the version-6 snapshot that the first M3 start saves (`unsupported control plane store version: 6`). Stop the daemon, then in JSON mode restore `<ANIMAOS_RS_CONTROL_PLANE_FILE>.pre-live-runs.bak` over the control-plane file, or in Postgres mode copy the `control_plane.backup.5` row of `host_snapshots` over the `control_plane` row. The first M3 start wrote this backup before upgrading the snapshot from version 5 to 6 and left the pre-M2 `.pre-sessions.bak` as it was. Keep the history store in place: M2 reads it for the messages it pruned from the control plane. Control-plane changes made since the upgrade are lost, but the messages and runs mirrored to the history store after the upgrade stay there.
- Rolling back from M4 to an M3 daemon: stop the daemon and restore `<file>.pre-approvals.bak` over the control-plane file (JSON store) or the `control_plane.backup.6` row over the current one (Postgres). Control-plane changes made since the upgrade are lost, including approval policies and rules, sessions, and runs. The history store stays in place; an M3 daemon ignores its `approvals` rows.
- Rolling back from M5 to an M4 daemon: M4 refuses the version-8 snapshot the first M5 start saves (`unsupported control plane store version: 8`). Stop the daemon, then restore `<file>.pre-skills.bak` over the control-plane file (JSON store) or the `control_plane.backup.7` row over the current one (Postgres). Control-plane changes made since the upgrade are lost, including the skills registry and skill drafts. The `skills/` folders and `.anima-trash/skills/` stay in the workspace; an M4 daemon ignores them.
- Rolling back from M6 to an M5 daemon: M5 refuses the version-9 snapshot the first M6 start saves (`unsupported control plane store version: 9`). Stop the daemon, then restore `<file>.pre-automations.bak` over the control-plane file (JSON store) or the `control_plane.backup.8` row over the current one (Postgres). Control-plane changes made since the upgrade are lost, including automation names, active hours, cron and one-time automations, counters, and fire records not yet in the history store. Rows already in the history store's `schedule_runs` table stay; an M5 daemon ignores them.
- Rolling back from M8 to an M7 daemon: M7 refuses the version-10 snapshot the first M8 start saves (`unsupported control plane store version: 10`). Stop the daemon, then restore `<file>.pre-usage.bak` over the control-plane file (JSON store) or the `control_plane.backup.9` row over the current one (Postgres). Control-plane changes made since the upgrade are lost, including the owner's pricing overrides. Usage rows already in the history store's `usage` tables stay; an M7 daemon ignores them.
- The history store's Postgres tables (migration `20260923000000_history_store.sql`: `history_messages`, `history_runs`, `history_usage`, `history_approvals`, `history_schedule_runs`, `history_attachments`) require **Postgres 12+**, because `history_messages.search` is a generated column. Rolling back to a pre-M2 daemon in Postgres mode needs more than restoring `control_plane.backup.<version>`: sqlx's migrator refuses to start when an applied migration is missing (`VersionMissing`), so also run `DELETE FROM _sqlx_migrations WHERE version = 20260923000000;` before starting the older daemon, and move the `history_*` tables aside too (rename or drop them) — the same as JSON mode's `history.sqlite`, keeping them and upgrading again later would bring back the messages this rollback just discarded.
- Readiness reports `database: "missing"` and returns `503` when `ANIMAOS_RS_PERSISTENCE_MODE=postgres` is set without a working database adapter.
- Metrics include configured limits such as `anima_daemon_max_concurrent_runs` and `anima_daemon_max_background_processes`, plus current counts like `anima_daemon_agents`, `anima_daemon_swarms`, and `anima_daemon_background_processes`.

---

## Architecture note

This host implements `ModelAdapter` (via `RuntimeModelAdapter`) and
`DatabaseAdapter` (via `SqlxPostgresAdapter`) from the reusable Rust core,
wiring those infrastructure-free crates to real provider APIs and Postgres at
the process boundary.

## Companion transport, shutdown and retention

Default provider clients have a 15-second connection timeout and 300-second
whole-request timeout, including streamed bodies. Caller-injected clients keep
their caller's policy. Ctrl+C and Unix SIGTERM close task producers before accepted
runs drain (30-second coordinator bound, 40-second overall shutdown deadline; Compose allows 45 seconds). Unsettled work after that deadline requires interruption review on restart. Cancellation
records distinguish owner Stop, helper deadline and daemon shutdown. Partial output
and usage remain accounted for; cancellation does not roll back external effects.

Telegram delivery releases the global control-plane transaction during transport.
An ephemeral scoped claim prevents duplicate in-process selection; generation and
outbound-row checks fence settlement after replacement/deletion. Delivery remains
at-least-once. A network success followed by failed save is uncertain and can be
retried; retry uses the existing outbound text instead of running the model again.

Session list views derive search/snippets from captured state outside the read
lock. Hot-tail pruning retains protected turns and full history remains in the
history store. Session records are retained until owner deletion; automatic record
expiry has no product policy yet. Archive hides a record rather than deleting it,
and retained metadata/query cost can grow with session count.

Use the console's accepted runs and SSE endpoints for new clients. SDK additions
are additive; missing `/api/status` returns an older-daemon update instruction in
the console, while auth/transport failures retain their actual meaning. Browser
voice requires no server speech endpoints. Focused Hermes provider-format reuse
is credited with its MIT notice in
[HERMES-NOTICE](../../packages/core-rust/crates/anima-model-adapters/HERMES-NOTICE).
Discord supports a verified bot invite, optional channel selection, mention and
role settings, durable channel/thread conversations and an optional automation
home channel. See [Discord conversations](../../docs/companion/discord.md) and
[Contributing connectors](CONNECTOR-CONTRIBUTING.md#selected-discord-channel)
for setup, access, recovery limits and uncertain-output review. Its
focused upstream adaptation is credited in
[Discord notice](src/connectors/discord/HERMES-NOTICE). Installable community
modules remain a follow-up. Selected Drive filename search and Google Docs/plain
text reads use native agent-bound tools; see [Selected Drive files](#selected-drive-files).

For upgrades and rollback, use a stopped complete snapshot/history/memory/uploads/
keyring/Caddy backup generation with recorded binaries and vault password. The
v13 pre-Drive snapshot backup (`.pre-drive.bak` for v12 input) is only a component;
restoring JSON alone can
leave newer history rows that reappear later. Do not edit snapshot versions or
apply historical pre-M2 SQL instructions to an M9/M10 rollback. See
[VPS backup and acceptance procedures](../../deploy/vps/README.md).

## Standalone agents

Every agent that is not a helper is standalone: there is no main agent, lead or
teammate rank. Each standalone agent may run its own short-lived helpers
(`spawn_helper`, and the background helper tools when granted); a helper belongs
to the agent that started it and only that agent can reuse, steer or stop it.

Agents talk with each other only when the owner enables it on both sides. The
grant is the tool set `list_workspace_agents`, `send_message`,
`broadcast_message` and `delegate_to_agent`; an agent counts as talking with
agents when it holds `send_message`. Without it, those tools are not offered,
its roster lists only itself and its own helpers, and peer messages or requests
to it are refused (`That agent does not take messages from other agents`).
With it, the roster and broadcasts reach only other agents that also talk with
agents. A peer or delegated run never hands the work on again.

The owner can change this from Settings or from chat: in a direct owner chat
every agent has `set_agent_talk` (`{ agent, enabled }`, where `agent` is a
name, an ID or `self`), which saves through the same path as a settings save.

An agency is temporary. An agent forms one by spawning helpers for a job and
ends it with `dissolve_helpers`, which removes its helpers that are not
working (busy ones stay; their results already in the chat stay, their own
transcripts cannot be opened afterwards). There is no persistent agency,
orchestrator or team generator.

### The workspace steward

Every workspace has one system agent, the steward (`settings.agentKind:
steward`), created with the workspace by `POST /api/workspace/bootstrap` and
by `POST /api/workspace/resume` when none exists. It cannot be deleted (`409`,
`The workspace steward cannot be deleted`), sees every standalone agent in
its roster without the talk grant, and can turn talking on or off for any
agent from its owner chat.

The steward runs on the workspace's model when there is one, with provider
`steward`, model `rules` as its last fallback; with no model it runs on the
rules alone. Any failure of its model, not only the usual fallback-worthy
ones, moves it to the rules. The rules (crate `anima-steward`) are the
pre-language-model kind: greetings, `help`, `list agents`, `let Ada talk with
other agents`, `make Ada work alone`, yes/no and thanks. They call
`list_workspace_agents` or `set_agent_talk` through the normal tool and
approval path and never guess an answer; any other question gets a plain "I
can't answer that without a language model".

### `anima.yaml`

The workspace file lists the workspace and its agents as equals:
`name`, `description`, optional `mission` and `values`, default `model` and
`provider`, and `agents` (at least one, each with `name` and `system`, and
optional `bio`, `lore`, `knowledge`, `topics`, `adjectives`, `style`,
`model`, `provider`, `tools`, `deniedActions`). The steward is separate.
`POST /api/workspace/bootstrap` takes `{ workspace, agent }` and returns
`{ workspace, agent, steward }`. The file can restrict actions. It cannot
authorize them or carry a local grant to a different installation.

Show the `agents` preview from `GET /api/workspace/inspect` before sending
`{ rootPath, reviewRevision, access }` to `POST /api/workspace/resume`.
Use the opaque revision returned by inspect. A changed review returns 409.
The local access options are `ask` (console default), `read_only` and `allow`.
Inspection-only and empty lists stay read-only. Local names keep their existing
agents. Resume returns `{ workspace, agents, steward, skipped }`.

Only an owner create, bootstrap or update can pair `permissionMode: "unrestricted"`
with `confirmUnrestricted: true`. The mode authorizes eligible sensitive actions
without prompting and leaves Plan, explicit denials and host restrictions in
place. Exact automatic decisions have `resolvedBy: "unrestricted"`.

## Standard Markdown agent files

Anima's long-running Rust agent uses standard Markdown identity and instructions.
Selected upstream helpers from revision `f3ef9db68332063a3625661f3a9b259f60abdb4e` are credited in
`HERMES-NOTICE` and the core crate notice. This supports familiar instruction files;
behavioral differences and prompt-screening limits are documented below.

Place UTF-8 `SOUL.md` in the configured workspace root to define the default
identity for standalone agents. Every agent that is not a helper is standalone;
no agent ranks above another. Helpers do not inherit that root identity. An accepted SOUL replaces
legacy bio, lore, adjectives, topics, style and `system` persona for the isolated
run. Knowledge, the caller's authority and the assigned role still apply.
Missing, empty, blocked or excluded SOUL retains the complete legacy persona.
Mandatory tool permissions and owner authority remain server policy.

The daemon supplies run instructions separately from the editable personality.
Tool guidance follows the schemas visible on each model call. A final answer
after exhausting the tool budget retains the role and project instructions
without prompts to discover tools or start helpers. A bounded helper gets its
own assignment and playbook without the parent's roster or delegation policy.

An optional boolean `settings.agentFilesProfileEnabled: true` selects only that
agent's `.animaos-swarm/agent-profiles/<hex-agent-id>/SOUL.md`. Encode each UTF-8 byte
of the server-generated agent ID as two lowercase hexadecimal digits. The fake ID
`demo` would use `.animaos-swarm/agent-profiles/64656d6f/SOUL.md`. Profile mode does
not fall back to root SOUL. Configure this through the
existing agent creation/workspace configuration flow; the existing agent PATCH
route does not edit settings, and the console preview has no profile toggle.
Enabling the setting creates no directories or files. Loading never writes or
migrates existing instructions. No ambient OS home, process cwd, Hermes profile,
caller-selected project directory or uploaded attachment is discovered.

Project instruction priority at the configured root is:

1. `.anima.md`, then `ANIMA.md`; complete initial YAML frontmatter is stripped
   from these files without granting it configuration authority.
2. `AGENTS.override.md`, then `AGENTS.md`, then `agents.md`.
3. Optional Claude instruction filenames, tried in this order:

   ```text
   CLAUDE.md
   claude.md
   ```

4. `.cursorrules`.

The loader implements a bounded root-to-project AGENTS chain for internal scoped
calls, with nearest Anima precedence, but public runs currently use the configured
root. Missing, empty, unreadable or blocked candidates fall through to a usable
candidate and appear in the manifest. This deliberately differs from upstream
blocked-source shadowing. Identical normalized AGENTS text is included once.
`.cursor/rules/*.mdc`, `USER.md` and `MEMORY.md` automatic loading are deferred;
existing durable memory remains authoritative.

The source text is read once at run admission, before final history selection.
Active runs retain that snapshot through tools, steers and compaction; queued runs
read current files when they start. Agent configuration is frozen at durable run
start, as before; later configuration edits affect later runs. Files consume a
reserved part of the context budget, with identity retained before project text.
File bodies are not copied into configuration, transcript, semantic memory or
persisted run metadata by this feature. The selected model provider receives the
accepted prompt text. The Settings preview and owner-authorized
`GET /api/agents/{agent_id}/agent-files` return relative names, states, byte/character
counts, digests and threat IDs only. `mode: current_preview` and `capturedAtMs`
explicitly describe a current load, which can differ from an active run's snapshot.
Refresh does not reload an active run.

Settings › You and Anima › In its own words edits the active personality through owner-only, no-store
`GET /api/agents/{agent_id}/personality` and `PUT` at the same path. Reads return
`{ source, path, content, revision, maxChars }`; saves accept `{ content, revision }`.
The source is the admitted workspace/profile SOUL file, or the shared rendering of
the saved agent personality when no SOUL is active. The guided fields and raw
Markdown view edit one document. Saves accept up to 16,000 Unicode scalar values,
reject unsafe or empty content, and return `409` when the source or configuration
changed. SOUL writes atomically replace the existing file without widening its
access; configuration writes require durable control-plane storage. New turns
admitted after a successful save use the saved instructions, subject to the runtime
context budget. Already admitted turns retain their snapshot. This dedicated
endpoint returns editable content; the file preview above remains metadata only.

Reads are capability-relative, reject linked/reparse/nonregular files and stay
within the configured workspace. Bounds are 262,144 bytes per file, 1,048,576
aggregate bytes, 96 candidates, 16 directory levels, 65,536 normalized scan
characters, 20,000 rendered characters and a five-second total loading deadline.
Two retained worker permits bound blocking reads; cancellation returns without
waiting for the worker, and late results cannot install instructions. An OS-stuck
read can retain a permit until it returns; this does not promise thread termination
or an atomic multi-file filesystem transaction. Head/tail truncation is Unicode
scalar safe, uses a bounded 70/30 allocation after reserving its marker, and counts
markers and headings within the render budget.

All sources, including SOUL, undergo bounded suspicious-instruction screening
before truncation. A filename does not attest authorship; this Rust port has no
upstream owner-authored SOUL exemption or trust database. Invalid UTF-8, NUL,
hidden controls, oversized input and scanner-limit excess are excluded. The
focused regex filter can miss attacks or reject benign prose; passing it grants
no permissions and does not establish injection immunity. Full Unicode NFKC is
not implemented; full-width ASCII folding is the documented bounded adaptation.

Agent `write_file`, `edit_file` and `multi_edit` calls targeting instruction names
require an exact owner decision even under reusable allow rules. Explicit denies
still apply. Targets and revisions/absence are checked before waiting and again
before dispatch; drift refuses the write. Such decisions create no reusable grants.
Direct/swarm calls without an approval gate refuse these writes. Protected names
also cover deferred USER/MEMORY/cursor rules, with case-insensitive matching.
Ordinary uploads retain their existing sanitized display/collision names under `uploads/<date>/...`; root
instruction discovery never promotes them. Authenticated owner file editing keeps
its existing authority. Approved shell/background process execution retains full
OS access and can change instructions: file-tool protection is not a sandbox.

Validation uses fake workspaces, provider captures and in-process owner requests.
It does not exercise live providers, real daemons, deployment restart, containers
or Postgres. M12 connector preparation follows this milestone; no new connector
provider or dynamic community loader is introduced here.

## Selected Drive files

Configure the existing Google OAuth application in Connectors → Google OAuth app, enable the Google
Drive API for that project, and register the exact redirect URI displayed there:
`/api/connectors/gdrive/callback` under the configured `ANIMA_PUBLIC_BASE_URL`.
The local default is `http://127.0.0.1:8080`. In the agent's Connectors view, paste
1–16 Google Drive/Docs links or file IDs, review the extracted IDs, then open Google
consent. Links are parsed locally; they do not discover files or grant access.

Google grants `https://www.googleapis.com/auth/drive.readonly`, which permits
read/download access across the account. Anima separately restricts this agent to
its chosen IDs. Enable search for this source to let the agent use the
shared `connected_search` tool. Connection alone grants no additional tools.
Change the selection by disconnecting and connecting again.

Google Docs export as plain text; stored `text/plain` requires valid UTF-8. Other
formats, folders and shortcuts return unsupported metadata. Reads reject trashed
or download-denied files, stream at most 1 MiB, and return at most 32,768 Unicode
scalars with explicit truncation, source link, timestamps and source/returned-text
digests. Metadata changes observed around a read discard its content; this does
not guarantee an atomic provider revision. File contents remain untrusted tool
evidence and are never automatically instructions or memory writes.

Disconnect removes local agent access and generation-specific credentials. It
never calls Google's project-wide revocation endpoint. Pending private key cleanup
is shown explicitly. Google's account app-access page can revoke the broader
permission, but that can also disconnect Gmail and Calendar. Drive tokens remain
separate from those integrations. A restart invalidates unfinished consent; start
a fresh attempt. Live account consent, access and refresh lifetime require separate
acceptance. The selected Rust port retains [source attribution](src/connectors/drive/HERMES-NOTICE).

## Autonomous runtime

The runtime owns task progress, execution, approvals, budgets, cancellation and
recovery. Service data and workflows stay behind separately configured MCP/API
adapters. Start the configured host with `bun dev --host rust`; none of the
settings below automatically grants tools or connects a service.

### Progress and completion review

Grant `todo_list` explicitly for durable ID-aware tasks. Omit `todos` to read
the saved list and observed revision. A full replacement must preserve complete
objects; `merge: true` changes only supplied fields by exact task ID. Stale
revisions save nothing. Active tasks and their ancestors are included as advisory
context after compression.

Set the selected agent's `settings.additional.completionReview` to boolean
`true` for one advisory corrective pass before finishing when task or settled
verification evidence is missing. Changed files need a later read-back; code
changes also need a recognized successful verification command. This setting
grants no tool, runs no check automatically and does not prove task correctness.
Stop and the ordinary run budget remain authoritative.

### Bounded background helpers

Explicit grants for `spawn_helper_async`, `list_helper_runs`, `steer_helper`
and `stop_helper` enable bounded background assignments. A launch returns a
saved run handle; inspect the settled result before claiming completion. Four
starts/helpers are shared with synchronous delegation. Assignments have at most
eight tool turns, two minutes of execution and eight accepted steer operations.
Chat completion can continue its original conversation after settlement; other
callers can collect results manually, and ordinary Jobs can await origin-bound
results. Continuations recheck current authority and require their own approvals.
Stop does not undo completed effects. Restart closes uncertain work for review
instead of replaying it automatically.

#### Helper worktrees

`spawn_helper` and `spawn_helper_async` accept `worktree: true` (and an
optional workspace-relative `repo`, default `.`). The daemon then creates a git
worktree at `<repo top level>/.worktrees/anima-helper-<id>` on branch
`anima-helper/<id>` from the current `HEAD`, and the helper's file tools work
there instead of the shared checkout. Agent files, memory and attachments keep
the global workspace, and the helper loses the shared task-list tools. Helpers
still cannot run git; the daemon does every git call itself, with hooks,
fsmonitor, filters, pagers, credential helpers and global config disabled and a
30-second limit per call. `.worktrees/` is added to `.git/info/exclude`; no
tracked file is changed.

Outside a git repository with at least one commit the spawn is refused; it never
falls back to the shared checkout. When the helper's run ends the daemon inspects
the worktree. If nothing changed it removes the worktree and branch; otherwise it
keeps them. The parent gets a `worktree` object (in the synchronous result, the
async completion envelope and `list_helper_runs`) with the path, branch, base
commit, changed files, diff stat and how to review, merge or remove the work.
On start the daemon sweeps clean helper worktrees with no unmerged commits from
the workspace repository and from the repositories it remembers.

### Explicit local Python execution

On Windows, set `ANIMAOS_RS_TOOL_RPC_PYTHON_PATH` to an existing absolute
trusted Python 3.10+ executable before host startup. Grant an ordinary agent both
`execute_code` and `bash`, plus any native tools its program needs. There is no
PATH discovery, interpreter installation or automatic setup. Programs can import
their captured native tool intersection from `anima_tools`; every native call
retains its own validation, approval and durable receipt.

Each execution starts fresh. Four physical cells are shared by the host, with
one per exact agent/session scope, bounded output and a five-minute maximum
deadline. Helpers, recursive execution, browser/MCP calls and background-process
tools are excluded from the bridge. Timeout and caller loss retain cleanup
ownership until process-tree and transport retirement are proven. This is
approved arbitrary local execution with the user's OS access, not a sandbox.

### Selected native-file recovery

On Windows, set `ANIMAOS_RS_CHECKPOINT_ROOT` to an absolute private directory
outside the selected workspace before startup. A fresh directory receives
private access controls; its existing parent must already be private to the
owner and trusted system administrators. Existing insecure directories are
refused; the daemon does not repair their permissions. With this
opt-in, `write_file`, `edit_file` and `multi_edit` save an exact preimage
before changing one ordinary workspace file and acknowledge its postimage and
original native receipt. Existing parent directories are required. Tool replies
include `filesystemCheckpointId`. Disabled mode keeps existing tool behavior.

Grant `checkpoint_list` and `checkpoint_restore` separately. Listing takes no
arguments; restore accepts only `{"checkpoint_id":"returned id"}`. Normal
read/write policy and approvals apply. Recovery requires a direct ordinary run
of the original owner; helpers, delegated runs and parent-linked continuations
cannot recover. IDs grant no scope authority. Current grants, Stop, configuration
and the physical workspace binding are rechecked before effects. Protected
instruction writes also retain the exact owner-approved preimage.

Restore verifies retained bytes, requires the current file to match its
acknowledged postimage, saves a safety checkpoint and restores prior bytes or
absence. Concurrent edits and protected instruction restoration are refused. An
admitted restore attempt is single use, including a refused attempt. One
checkpoint covers one native action, not a turn, directory tree, shell command
or service transaction. An older checkpoint can conflict after a later write.

The profile preserves ordinary content/absence and the basic read-only bit;
timestamps, ACL history, alternate streams and other platforms are outside its
contract. Limits are 10 MiB per file, 64 MiB capture content, 500 MiB physical
store and 20 capture records per namespace. A safety slot is reserved before
mutation, permitting at most 19 mutations before that reserve is exhausted;
safety captures also consume records. New writes refuse when full. No automatic
pruning, aging or forced overwrite is performed.

Missing/corrupt evidence or an interrupted checkpoint transaction reports
`Filesystem checkpoint RecoveryRequired`. Unknown effects stop further native
effects in that run and require explicit review. Restoring daemon state does
not replay effects or mark unfinished tasks complete.

### Turn recovery and durable secondary usage

See [Turn recovery and trace evaluation](../../docs/companion/turn-recovery.md) for host-bound ordinary chat progress, conservative startup adoption, reviewed continuation, durable usage custody and the crash/trace acceptance boundaries. Snapshot format 28 retains shared execution accounting and preserves an exact pre-upgrade backup.

### Isolated durable conversation startup

Durable execution is off by default. The real executable accepts
`ANIMAOS_RS_DURABLE_PROFILE_FILE`, an absolute path to a strict version-1 JSON
configuration. It has `storage` paths (execution, memory, owner, key),
an `outbox` SQLite path, and `profiles` entries with `agent_id`,
`definition_version`, and `mode` (active or draining). All paths must be
absolute, distinct regular-file locations without path aliases. Provision a
non-nil UUID owner file and a separate raw 32-byte random seal key before boot;
Rust never replaces missing or corrupt authority material.

Only explicitly selected, restored conversation agents are admitted. Tools,
plugins, fallback models, and helper profiles remain unsupported. Existing
registered profiles omitted from the file remain available in draining mode.
Draining rejects new dialogue admissions while preserving exact accepted request
replay, controls, reconciliation and the current canonical memory reader.
A selected profile's existing provider, model and authored persona are retained;
a definition change requires a newer definition version. Startup takes the same
OS profile lease as other daemon resources and uses its guarded model adapter.
Detached workers retain custody through HTTP disconnects. Shutdown closes the
worker gate and drains them before closing startup-owned stores; an expired
shutdown deadline leaves accepted work for restart review. Embedded bridges do
not close injected shared execution or memory stores.

For fixture-only acceptance, first build the daemon in the validation target, then
prepare a fresh directory:

`bun tools/workspace-dev/scripts/isolated-engine.ts prepare --root C:/anima-fixtures/example --source-control-plane C:/path/to/existing/data/control-plane.json --source-profile C:/path/to/existing`

Add `--keychain-namespace installed` only when selecting that existing credential
namespace; omit it for the historical default namespace. Preparation reads only
the selected provider/model, creates a fresh UUID conversation agent with an
authored fixture persona and empty histories/jobs/connectors, and exclusively
creates and flushes fresh owner, seal-key and local administrator-token files.
It refuses an existing root and never copies existing instructions, memories,
or vault entries. Keep that directory for restart acceptance.

Use the same script with `daemon --root <absolute-root>`. The default executable
is `target/cargo/validation/debug/anima-daemon` (with `.exe` on Windows). Use
`--binary <absolute-path>` to select a different prebuilt daemon.
The launcher clears inherited application paths, supplies fixture-owned storage,
a fresh working directory and fresh administrator authentication, and disables
embedding-model downloads. The default fixture port is 29341.
Provider requests can refresh the selected shared credential vault. Starting
the fixture alone does not verify live provider behavior.

The fixture launcher currently targets the existing ChatGPT connection. Other API
providers require their existing standard credential environment variables; stored
provider-key files are not forwarded or copied. Only selected HTTP conversation
admissions use this opt-in bridge. Connector, schedule, coding, helper and other
entrypoints retain their existing runner; this is not whole-agent cutover.
