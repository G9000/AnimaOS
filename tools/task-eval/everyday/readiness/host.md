# What the running Windows host can confirm

Observed on 18 December 2026 at 13:46 UTC through the local owner SDK. Four agent summaries were visible. The process listening on the local console port was a development daemon (0.1.0), with no advertised build revision. Its executable SHA-256 was `be981df12fe45d6f2e12c252e2de2945f678b33d1514f89daae2ff33206e6fd1`. The installed launcher was present. This check does not certify its packaged runtime or a live model.

## Inventory and readiness

The [Capabilities component](../../../../apps/web/src/components/WorkspaceCapabilities.tsx) rendered **150 of 150** distinct host tool names with matching descriptions and requirements, including its registration warning. The comparison used the real host catalog and a local component render. The UI lists registered handlers across the daemon. It cannot establish that the active agent can use a source.

The counts below describe configured tool descriptors out of four agent summaries. Effective permissions can be narrower at execution time. Connector observations are separate. A 404 is an unknown result, excluded from that endpoint’s denominator.

| Task area | Configured descriptors | What was observed | What still needs proof |
| --- | --- | --- | --- |
| Workspace | Read, write and edit each 4/4 | The isolated replay checks a real synthetic file and saves a draft only when authorized. | No personal workspace files were opened on the live host. |
| Documents | Inspect, write and apply edit each 2/4 | The owner setup flag for Drive was true in 4/4 responses, with 0/4 attached connectors. | A selected file read and exact edit approval remain untested. |
| Mail | List and create local draft each 1/4 | Gmail had one connector requiring reauthorization. Outlook and generic email had none. | No authorized message read, provider draft or send was attempted. A text file is sufficient for the quote task. |
| Calendar | List, create and update each 1/4 | One active connector across four status responses. | No event was read or changed. Use the supplied agenda for the brief. |
| Browser | Observe and navigate each 3/4, act 2/4 | Runtime available on 3/3 responding scopes, zero stored profiles, one unavailable scope. | No signed-in destination or successful page read established. |
| MCP | Separate connection policy | 3/4 agent lookups succeeded. Four enabled connections reported disconnected, with 15 reviewed descriptors in total. | No fresh discovery, provider read or effect tested. |
| Helpers | Async and batch each 2/4, single synchronous helper and delegation each 0/4 | Tool search and description configured on 2/4 agents. | No helper dispatched. Inheritance and the final action still need separate checks. |
| Coding bundles | Shell, app start and ACP start each 3/4 | All four bundles were present. Claude Code and Codex answered version checks. OpenCode and Gemini CLI were undetected. | No coding worker was launched or authenticated and no repository was edited by this probe. |

### Where the page needs interpretation

- The host describes the dedicated external coding adapter as planned. The separate coding-app inventory already exposes four bundles and two detected executables. The label alone understates what can be attempted through the existing app and ACP routes.
- The helper and terminal rows omit some runtime restrictions described in the [matrix](README.md). For example, an explicit grant on the parent does not guarantee a helper inherits browser or MCP access.
- An active calendar status, available browser runtime and reviewed MCP descriptors all fall short of an authorized content read. The status checks used no external content, no approval actions and no paid provider calls.

## Repeat the check

Run from the repository root in PowerShell while the intended local daemon is running. The script uses the normal CLI owner's loopback client. The optional page snapshot holds public descriptors for the component test. A fresh path prevents a stale capture from being silently reused.

```powershell
[void](New-Item -ItemType Directory -Path test-output -Force)
$env:ANIMA_CAPABILITY_SNAPSHOT = Join-Path (Get-Location) ("test-output/capabilities-" + [guid]::NewGuid() + ".json")
bun tools/task-eval/everyday/readiness/observe-host.mjs
if ($LASTEXITCODE -eq 0) { bun run --filter @animaos/web test WorkspaceCapabilities.test.tsx }
```

The snapshot comparison checks names, descriptions, prerequisites and the authority notice. It does not exercise a browser session or transfer a connection. Share only aggregate counts. Delete the task-owned snapshot after recording the result.
