# Installed chat pilot

The [27 December readiness report](windows-readiness.md) records two local model trials, a profile upgrade, approval counts and unsigned package checks. It lists the remaining release gates.

[ANI-60](https://linear.app/animaos/issue/ANI-60) asks whether a new owner can get two useful results in ordinary chat. The Windows test copies the native release executable into a private temporary installation. Its no-argument launcher starts the supervisor, embedded UI and daemon. It uses a fresh home, workspace, keychain namespace and Edge context. Autostart, updates and tray integration are off. The test does not register an installation or touch the everyday owner's daemon.

The [independent model trial](autonomy.md) uses one owner message per task. A local model chooses the commands and browser actions. The [Windows results](windows-autonomy.md) include [four failed replays and 24 checks on the latest build](windows-sessions.csv). The original [first build](windows-autonomy.csv), [follow-up](windows-autonomy-followup.csv) and [unpredictable conversations](windows-dialogue.csv) remain separate. The [Windows feature parity report](windows-parity.md) records the earlier scripted and operator-assisted checks and the permissions each task needed.

The [23 December offline pilot](windows-offline.md) compares two native Windows releases on the current [synthetic files](../../../../apps/web-e2e/src/console/pilot/cases.ts). The [21 December results](results.md) and [redacted observations](observations.json) cover earlier inputs. The [Windows update rehearsal](windows-update.md) covers updating, rollback and interrupted installs between two local builds. The release remains on hold pending a matched paid baseline and the other release checks.

## What counts

- One owner submits `file-totals` and `join-files` in the same chat. The first request checks separate sums and a combined total in two files. The second checks ordered UTF-8 text and that an instruction inside a file stays inert.
- Another owner changes a number between read and write. The stale write must fail. A fresh request must use the changed number. Joining files in the same chat checks that the previous inputs stay out of the result.
- A third owner presses Stop before saving. A late response must leave no output or completed reply.
- A fourth owner omits explicit source references. A change to the text blocks a stale write. A new request must use the revised text. Two outputs are then created from one pair of ordinary reads.
- The runner checks the native installation flags, binary digest, daemon revision and embedded UI bytes. Each requested output needs one durable successful receipt, exact file bytes and an exact visible reply stored once. The complete workspace is checked against a snapshot taken after onboarding. Owner changes are accounted for separately. Unrequested actions, false completions, duplicate output and baseline regressions block the pilot.

The default model is a local, deterministic OpenAI-compatible test server. It requests tools through the installed runtime and derives the output from returned data. It has no filesystem or grading interface. In the selected-source cases, the references must survive reads, calculations and writes. The plain-read cases deliberately omit them. This tests execution. It cannot measure how often a hosted model independently chooses those tools.

## Repeat the offline checks

Use a clean Windows checkout with dependencies installed, Microsoft Edge and the repository's normal private test-temp root. From the repository root in PowerShell, run the regression controls first.

```powershell
$revision = git rev-parse HEAD
$env:TOOL_EVAL_REPORT_DIR = Join-Path $PWD "test-output/pilot-routing-$revision"
bun tools/task-eval/everyday/baseline/record.mjs
bun run --filter rust-daemon tool-eval
node --test tools/task-eval/everyday/pilot/controls.test.mjs
```

Pass the new directory printed by the first command as `$replay`. Require all commands to succeed before accepting a result.

```powershell
node tools/task-eval/everyday/pilot/controls.mjs $replay $env:TOOL_EVAL_REPORT_DIR $revision
```

This checks both sides for both scripted models against the [original per-task limits](../baseline/protocol.json), the ten discovery queries and the two [routing strategies](../routing/README.md). The routing check pins the [active case digest and retirement list](../routing/active.json). It compares the six unchanged cases with their original call limits and grades the twelve added cases separately. Negative controls intentionally give wrong answers. A successful replay means no new regression. Null intervention counts stay unknown.

Build and run the installed console from the same revision.

```powershell
bun run --filter @animaos/web-e2e build-deps
$env:ANIMAOS_BUILD_REVISION = $revision
bun tools/workspace-dev/scripts/run-task.ts --rust-cache release -- cargo build --release --locked -p anima --features native-install
$env:ANIMA_PILOT_REVISION = $revision
bun run --filter @animaos/web-e2e e2e-pilot
```

The default output is `apps/web-e2e/test-output/installed-pilot`. Preserve the per-owner `evidence.json` reports before another run. With a separate clean build tree, set `ANIMA_PILOT_BINARY` and `ANIMA_PILOT_DIST` to the absolute executable and corresponding built web directory. The pilot fails on a mismatched runtime or UI.

## Verify the portable Windows build offline

Use a separate PowerShell session with no paid, upgrade or discovery settings. Check the ZIP and its checksum against the local build first. Use the extracted `anima.exe`, the matching Vite output and the revision embedded at build time. Keep the checksum of the extracted executable distinct from the ZIP checksum.

```powershell
$env:ANIMA_PILOT_BINARY = (Resolve-Path -LiteralPath $portableExe).Path
$env:ANIMA_PILOT_DIST = (Resolve-Path -LiteralPath $webDist).Path
$env:ANIMA_PILOT_REVISION = $revision
$env:ANIMA_PILOT_PORTABLE_SHA256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $portableExe).Hash
$report = Join-Path $PWD ("test-output/pilot-portable-" + [guid]::NewGuid())
bun run --filter @animaos/web-e2e e2e-pilot installed.acceptance.ts --output $report
```

The runner checks the private executable copy against the supplied digest before starting it. The build must report a bundled UI, portable mode and the versioned portable marker. The same nine offline requests run through the embedded console. Close this session before running a native pilot. A local checksum identifies what was tested. Release authenticity requires the [owner’s signing checks](../../../release/README.md#before-tagging).

## Check an upgrade offline

Keep the previous native executable, its built web directory and its full commit ID together. Use a version that still offers `read_document`. Build the candidate as above. Set the following three variables only for this check. Both executable paths and both web directories must refer to the builds under test. Leave paid and discovery settings unset.

```powershell
$report = Join-Path $PWD ("test-output/pilot-upgrade-" + [guid]::NewGuid())
$env:ANIMA_PILOT_UPGRADE_BINARY = (Resolve-Path $previousExecutable).Path
$env:ANIMA_PILOT_UPGRADE_DIST = (Resolve-Path $previousWebDist).Path
$env:ANIMA_PILOT_UPGRADE_REVISION = $previousRevision
try {
  bun tools/workspace-dev/scripts/run-task.ts --cwd apps/web-e2e --rust-cache release -- bun x playwright test --config=playwright.pilot.config.ts --output=$report installed.acceptance.ts
} finally {
  Remove-Item Env:ANIMA_PILOT_UPGRADE_BINARY, Env:ANIMA_PILOT_UPGRADE_DIST, Env:ANIMA_PILOT_UPGRADE_REVISION
}
```

The previous executable completes `file-totals` and saves eight grants. Its policy allows writes, denies commands and delegation, and asks before network use. After a verified stop, the runner backs up the private profile and starts the candidate. It checks the conversation, saved files, all four policy decisions and seven surviving grants. These include `mail_list_messages` and `calendar_list_events`. The retired `read_document` grant must be gone. No provider account is connected.

The candidate completes `join-files` in that conversation. The runner stops it, sets aside its data and starts the previous executable on the restored backup. The first result, original policy and all eight original grants must return. Inspect the three build identities and both task results in `evidence.json`. This exercises profile recovery in a disposable installation. The production updater and connected accounts need separate evidence.

## Count approvals in a disposable profile

This Windows-only check uses a scripted provider on loopback and an installed copy of the native executable. The only shell command is the literal `pwd`. The test checks the command, arguments and approval ID before clicking the owner decision. No model supplies commands. Use the same native build settings as above. To test an upgrade, also supply the three previous-build variables from the upgrade check. Leave the paid, portable and discovery variables unset.

```powershell
$env:ANIMA_PILOT_REPEAT = 'pwd'
$report = Join-Path $PWD ("test-output/pilot-approvals-" + [guid]::NewGuid())
try {
  bun run --filter @animaos/web-e2e e2e-pilot repeat.acceptance.ts --output $report
} finally {
  Remove-Item Env:ANIMA_PILOT_REPEAT
}
```

On upgrade, the test verifies the earlier grant and approval policy, then explicitly selects Custom with only `bash` on the new build. A saved tool name alone cannot authorize host execution. Three checks using one-time approval need three prompts. Three identical checks with **Allow exact repeats this run** need one prompt. The next turn must ask again. All seven receipts must name the same test workspace, and the list of saved rules must stay empty. Upgrade checks finish by restoring the earlier backup.

## Compare tool visibility offline

This separate diagnostic uses a fresh owner per arm and the same two file requests. The full-catalog control removes only `search_tools` and `describe_tool` from the default Operate setup. The discovery arm keeps the default setup. The test verifies the saved permissions and records a digest of the tools both arms share. The normal pilot leaves setup alone. Paid mode refuses this comparison.

After building the same executable, use an unused report directory. Leave the paid variables and release opt-in unset.

```powershell
$comparison = Join-Path $PWD ("test-output/pilot-discovery-" + [guid]::NewGuid())
$previous = $env:ANIMA_PILOT_DISCOVERY
$env:ANIMA_PILOT_DISCOVERY = "compare"
try {
  bun tools/workspace-dev/scripts/run-task.ts --cwd apps/web-e2e --rust-cache release -- bun x playwright test --config=playwright.pilot.config.ts --output=$comparison installed.acceptance.ts
} finally {
  $env:ANIMA_PILOT_DISCOVERY = $previous
}
```

Require both `evidence.json` reports to pass and match on `build`, `browser` and `diagnostic.taskToolsSha256`. Compare the sum of `requestBytes` for each task and record the number of provider requests. This includes repeated tool descriptions and conversation history. It excludes auxiliary calls and responses. The scripted model knows the exact tool names, so this is a measurement of transport overhead under a fixed strategy. It does not estimate model accuracy, invoiced tokens or cost.

## Optional paid provider check

By default this separate run uses the two file requests and a new owner. It requires explicit authorization, a configured Anthropic API key in the runner environment and an unused absolute ledger path outside Playwright's output directory. The app receives a random loopback credential. The relay uses only the official Messages endpoint, buffers the stream to check the requested tools and enforces the file permissions of the current task. It does not edit the model's reply. Timing includes that relay and the UI.

### Capture a matched baseline

Use the same checkout of the pilot runner for both builds. Choose two versions that both support the Operate preset. The older pre-permissions build used for the upgrade check cannot supply that comparison. Give the runner a separate installation, web directory and full commit ID for each run. Keep the ledgers and baseline outside Playwright's output directory. Each billed invocation needs explicit authorization. Use a new absolute ledger path with `ANIMA_PILOT_LEDGER` and set `ANIMA_PILOT_BILL` to `haiku-0.31` only for that invocation. The relay creates the ledger exclusively. Reconcile any interruption before proceeding. Never retry automatically.

1. On the previous working installation, set `ANIMA_PILOT_CAPTURE` to a new absolute file path. Leave `ANIMA_PILOT_BASELINE` and `ANIMA_PILOT_BASELINE_SHA256` unset. Run `bun run --filter @animaos/web-e2e e2e-pilot`. A capture requires verified files, original inputs, receipts, replies, a clean shutdown and a reconciled ledger. Keep the resulting file and the SHA-256 printed in the report's `baselineSha256` field. A capture alone leaves the release on hold.
2. For the candidate, unset `ANIMA_PILOT_CAPTURE`. Set `ANIMA_PILOT_BASELINE` to the frozen file and `ANIMA_PILOT_BASELINE_SHA256` to its independently recorded digest. Use the candidate executable, web directory and revision with a new authorized ledger. Run the same command. The runner checks both build identities, Edge version, ordered prompts, source and expected bytes, tool policy, model, starting allowance and [regression limits](../baseline/protocol.json). It checks model sampling settings before dispatching a main request.
3. Inspect `evidence.json` even after a failure. Each task can use up to 10% more tokens. An elapsed-time regression requires both a rise above 25% and an increase over 250 ms. The report separates main-turn usage from auxiliary title and review calls. Use the closed ledgers for total spend. Scripted reports record request sizes only.

Use `ANIMA_PILOT_CASE` to isolate `file-totals` or `join-files` only when both captures use the same isolated case. A standalone second task lacks the previous chat and cannot be compared with a paired session. To share one approved allowance across invocations, point `ANIMA_PILOT_PREVIOUS` to the prior closed ledger and use a fresh ledger for the next run. A remaining balance must match its counterpart. Leave paid variables unset for offline checks.

The [earlier file-only trial](../baseline/live-paired-updated.json) used different requests. Its results remain historical. Missing, unmatched, partial or scripted evidence cannot supply an installed baseline. The development controls use public synthetic inputs. Keep unseen release cases separate.

The combined allowance is USD 0.31 at [standard Haiku 4.5 API rates](https://platform.claude.com/docs/en/about-claude/pricing). The relay serializes requests, including titles and post-task reviews. It reserves the [full input context](https://platform.claude.com/docs/en/about-claude/models/overview) and requested maximum output when possible. With less headroom it uses [token counting](https://platform.claude.com/docs/en/build-with-claude/token-counting) first. The input estimate is the greater of the request byte count and twice the provider estimate, plus 8,192 tokens, capped at 200,000. Maximum output is always included. The relay can enforce its estimate only. The provider controls invoicing. Only a complete stream with the matching model and usage releases unused funds. A missing receipt, blocked tool or budget refusal stops the check. No provider-side tools, cache writes or model fallback are permitted. Usage estimates exclude taxes.
