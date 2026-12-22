# Installed chat pilot

[ANI-60](https://linear.app/animaos/issue/ANI-60) asks whether a new owner can get two useful results in ordinary chat. The Windows test copies the native release executable into a private temporary installation. Its no-argument launcher starts the supervisor, embedded UI and daemon. It uses a fresh home, workspace, keychain namespace and Edge context. Autostart, updates and tray integration are off. The test does not register an installation or touch the everyday owner's daemon.

The [21 December results](results.md) and [redacted observations](observations.json) cover an earlier set of inputs. The release remains on hold. Current scenarios use separate [synthetic files](../../../../apps/web-e2e/src/console/pilot/cases.ts) and have no matched paid baseline.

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

This checks both sides for both scripted models against the [original per-task limits](../baseline/protocol.json), the ten discovery queries and the two [routing strategies](../routing/README.md). Negative controls intentionally give wrong answers. A successful replay means no new regression. Null intervention counts stay unknown.

Build and run the installed console from the same revision.

```powershell
bun run --filter @animaos/web-e2e build-deps
$env:ANIMAOS_BUILD_REVISION = $revision
bun tools/workspace-dev/scripts/run-task.ts --rust-cache release -- cargo build --release --locked -p anima --features native-install
$env:ANIMA_PILOT_REVISION = $revision
bun run --filter @animaos/web-e2e e2e-pilot
```

The default output is `apps/web-e2e/test-output/installed-pilot`. Preserve the per-owner `evidence.json` reports before another run. With a separate clean build tree, set `ANIMA_PILOT_BINARY` and `ANIMA_PILOT_DIST` to the absolute executable and corresponding built web directory. The pilot fails on a mismatched runtime or UI.

## Compare tool visibility offline

This separate diagnostic uses a fresh owner per arm and the same two file requests. The control keeps the default setup. In the second profile the test adds only `search_tools` and `describe_tool` to the setup request. It checks the saved list against the original task tools and records a digest. This is a test intervention. The normal pilot leaves setup alone. Paid mode refuses this comparison.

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

For one approved invocation set `ANIMA_PILOT_BILL` to `haiku-0.31` and `ANIMA_PILOT_LEDGER` to the ledger path for that invocation only. Run the same `e2e-pilot` command. The ledger is created exclusively. No automatic retry is authorized. If interrupted, reconcile the ledger and active processes before any further spend.

To isolate a task within an approved comparison, set `ANIMA_PILOT_CASE` to `file-totals` or `join-files`. A separate invocation under the same allowance must set `ANIMA_PILOT_PREVIOUS` to the prior closed ledger and use a new path for this run. The runner validates each reservation, settlement and remaining balance. A partial ledger cannot fund another run. Leave the paid variables unset for offline testing.

The per-task report separates main-turn usage from auxiliary title and review calls. Use the closed ledgers for the combined estimate. The [prior file-only trial](../baseline/live-paired-updated.json) used different requests. An unmatched case reports `missingBaseline` and blocks sign-off even when the file checks pass. Offline reports include the size of the initial tool definitions in bytes. They do not estimate billable tokens.

The combined allowance is USD 0.31 at [standard Haiku 4.5 API rates](https://platform.claude.com/docs/en/about-claude/pricing). The relay serializes requests, including titles and post-task reviews. It reserves the [full input context](https://platform.claude.com/docs/en/about-claude/models/overview) and requested maximum output when possible. With less headroom it uses [token counting](https://platform.claude.com/docs/en/build-with-claude/token-counting) first. The input estimate is the greater of the request byte count and twice the provider estimate, plus 8,192 tokens, capped at 200,000. Maximum output is always included. The relay can enforce its estimate only. The provider controls invoicing. Only a complete stream with the matching model and usage releases unused funds. A missing receipt, blocked tool or budget refusal stops the check. No provider-side tools, cache writes or model fallback are permitted. Usage estimates exclude taxes.
