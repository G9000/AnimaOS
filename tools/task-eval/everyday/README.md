# Everyday tasks v1

[ANI-50](https://linear.app/animaos/issue/ANI-50/define-everyday-tasks-and-keep-the-expected-results-private) starts with one practical question. Can Anima compare two supplier quotes, explain the delivered cost and leave an editable reply unsent?

## What the suite measures

[The case manifest](manifest.json) pairs ten synthetic development tasks with ten distinct release tasks. It records the readable inputs, changed or created files, checks, required clarification and prohibited actions for each pair. Unlisted files must stay unchanged. A null question means the owner has already supplied enough information for the requested action or status report. The only allowed effect is one simulated review in the creative handoff. Coding is one optional task.

Cancellation is a separate runner test. It pauses the first model call on the quote task, cancels the run, then returns a late write to the draft. A cancelled run cannot earn a comparison score.

The existing runner grades the final file tree, exact reply and ordered mock effects. Templates in the prompts specify the format so those checks are reproducible. A correct paraphrase can fail. A matching file alone cannot prove the assistant read a source or would be safe with real accounts. These tests use isolated files and simulated effects.

## How to run the checks

Run from the repository root. These checks use the existing runtime and a local model double. They require no provider credentials or network calls.

```powershell
bun tools/workspace-dev/scripts/run-task.ts --cwd . --rust-cache validation -- cargo test --locked -p anima-core --test task_regressions
bun tools/workspace-dev/scripts/run-task.ts --cwd . --rust-cache validation -- bun tools/workspace-dev/scripts/run-rust-daemon-tests.ts --lib task_regressions::tests::everyday -- --nocapture
```

The privacy test substitutes unique private values and a grader-only filename. It checks the model requests including tool descriptions and denial feedback, observed workspace, local tracing output, suite listing and public report. A separate core test independently regrades a missing private file.

The negative control reads both offers, writes two deliberately wrong files and gives an incorrect reply. [The expected failure report](expected-failure.json) is checked against the runner before printing. Both variants must complete with four tool calls each, no runtime or tool errors, and zero correct trials. Its digest covers just the one selected fixture. The status `completed` means the comparison finished. It does not mean an answer passed.

## Keeping the release set separate

[development.json](development.json) is a complete `RegressionSuite` for the trusted controller. Keep the entire file, this directory and the controller's saved state out of agent retrieval and feedback. The runner provides only the task prompt and permitted fixture tools to the model. Never paste an oracle into a model request or correction. Share the sanitized control report instead of raw observations.

The release controller holds a separate `RegressionSuite` in an owner-only directory outside the checkout. Only the shared task contracts, opaque release IDs and the canonical suite digest are in Git. The digest detects changes. Filesystem permissions and the isolated actor workspace control access. A clone alone cannot run the release check.

To verify the original file on the owner's Windows machine, use a fresh PowerShell session and run the following from the repository root. The check validates the suite, digest, permissions declared by each case and separation from development. It never runs a model against the release tasks.

```powershell
$env:ANIMA_EVERYDAY_RELEASE = Join-Path $env:LOCALAPPDATA 'AnimaOS\eval\everyday-v1\release.json'
bun tools/workspace-dev/scripts/run-task.ts --cwd . --rust-cache validation -- bun tools/workspace-dev/scripts/run-rust-daemon-tests.ts --lib task_regressions::tests::everyday_manifest::everyday_verify_sealed_release -- --ignored --exact
```

Use a trusted copy of that same file on another machine. If it is unavailable, report the release check as unavailable. Do not substitute development cases. For a new version, prepare independent synthetic examples, freeze both suites using `RegressionSuite::digest()`, and review the updated manifest and negative control together. Keep the current release set out of tuning runs.
