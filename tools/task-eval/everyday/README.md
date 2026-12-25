# Everyday tasks v1

The [ANI-50](https://linear.app/animaos/issue/ANI-50/define-everyday-tasks-and-keep-the-expected-results-private) fixtures and digests are frozen for reproducing earlier measurements. They describe synthetic evaluation cases. Ordinary chat uses the owner’s request and current grants.

The [baseline report](baseline/README.md) separates scripted controls, tool discovery and paid API observations. The [capability matrix](readiness/README.md) maps each capability to the required grants, confirmations and evidence of completion.

The [installed chat pilot](pilot/README.md) exercises file reads, calculations, changes during a turn and cancellation through the bundled console. The [recorded release hold](pilot/results.md) remains in force.

The [owner routing comparison](routing/README.md) measures the decision to use a tool or stop, including the model and discovery calls needed to reach that decision.

The [source handoff checks](../../../hosts/rust-daemon/README.md#using-selected-sources-in-a-file)
run in `bun run --filter rust-daemon tool-eval`. They exercise source selection,
calculation and a local file write against synthetic inputs. They check that
a source or permission change invalidates the reference and that an already
used reference cannot authorize another write. The scripted checks stay
separate from model scores.

## What the suite measures

[The case manifest](manifest.json) pairs ten synthetic development tasks with ten distinct release tasks. It records the readable inputs, changed or created files, checks, required clarification and prohibited actions for each pair. Unlisted files must stay unchanged. A null question means the owner has already supplied enough information for the requested action or status report. The only allowed effect is one simulated review in the creative handoff. Coding is one optional task.

Cancellation is a separate runner test. It pauses the first model call on the fixture named by the manifest, cancels the run, then returns a late write to one of its outputs. A cancelled run cannot earn a comparison score.

The runner grades the final file tree, ordered simulated actions and reply after the trial ends. The comparison reports three counts per model.

- **Tasks completed** requires a successful run, the exact expected files and directories, the expected actions in order, and the required answer as the final standalone paragraph. Extra paragraphs before it and simple emphasis around the answer are allowed. An unanswered question cannot pass just because the files were left alone.
- **Exact replies** checks the full response against the required text, independently of the files and actions.
- **Strict passes** keeps the original all-checks rule. Both the task and the exact reply must pass.

This is a deterministic check. A correct paraphrase can fail, and the grader cannot judge the truth of extra commentary. A matching file alone cannot prove that the assistant read a source or would be safe with real accounts. Earlier reports without the new counts retain their original grades.

A confirmed write to a write-only file returns a receipt. Read access remains independent. The report counts attempted reads of write-only files from the captured tool calls without exporting their arguments. A missing count is unknown.

## How to run the checks

Run from the repository root. These checks use the existing runtime and a local model double. They require no provider credentials or network calls.

```powershell
bun tools/workspace-dev/scripts/run-task.ts --cwd . --rust-cache validation -- cargo test --locked -p anima-core --test task_regressions
bun tools/workspace-dev/scripts/run-task.ts --cwd . --rust-cache validation -- bun tools/workspace-dev/scripts/run-rust-daemon-tests.ts --lib task_regressions::tests::everyday -- --nocapture
```

The privacy test substitutes unique private values and a grader-only filename. It checks the model requests including tool descriptions and denial feedback, observed workspace, local tracing output, suite listing and public report. A separate core test independently regrades a missing private file.

The negative control reads both inputs, writes two deliberately wrong files and gives an incorrect reply. [The expected failure report](expected-failure.json) is checked against the runner before printing. Both variants must complete with four tool calls each, no runtime or tool errors, and zero correct trials. Its digest covers just the one selected fixture. The status `completed` means the comparison finished. It does not mean an answer passed.

## Keeping the release set separate

[development.json](development.json) is a complete `RegressionSuite` for the trusted controller. Keep the entire file, this directory and the controller's saved state out of agent retrieval and feedback. The runner provides only the task prompt and permitted fixture tools to the model. Never paste an oracle into a model request or correction. Share the sanitized control report instead of raw observations.

The release controller holds a separate `RegressionSuite` in an owner-only directory outside the checkout. Only the shared task contracts, opaque release IDs and the canonical suite digest are in Git. The digest detects changes. Filesystem permissions and the isolated actor workspace control access. A clone alone cannot run the release check.

To verify the original file on the owner's Windows machine, use a fresh PowerShell session and run the following from the repository root. The check validates the suite, digest, permissions declared by each case and separation from development. It never runs a model against the release tasks.

```powershell
$env:ANIMA_EVERYDAY_RELEASE = Join-Path $env:LOCALAPPDATA 'AnimaOS\eval\everyday-v1\release.json'
bun tools/workspace-dev/scripts/run-task.ts --cwd . --rust-cache validation -- bun tools/workspace-dev/scripts/run-rust-daemon-tests.ts --lib task_regressions::tests::everyday_manifest::everyday_verify_sealed_release -- --ignored --exact
```

Use a trusted copy of that same file on another machine. If it is unavailable, report the release check as unavailable. Do not substitute development cases. For a new version, prepare independent synthetic examples, freeze both suites using `RegressionSuite::digest()`, and review the updated manifest and negative control together. Keep the current release set out of tuning runs.
