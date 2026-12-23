# Skill learning baseline

[ANI-102](https://linear.app/animaos/issue/ANI-102/freeze-a-baseline-for-skill-repairs-false-alarms-and-repeat) measures one recurring mistake before changing how Anima learns. The [frozen offline report](offline.json) uses synthetic inputs, two scripted model adapters and the real saved-task runner. It measures the grader and the current correction cue detector. No owner history, hosted model, real account or installed skill was used.

## Reproduce the offline run

From the repository root with Bun, Node and the Rust workspace installed, run

```sh
node tools/skill-learning-acceptance.mjs self-test
node --test tools/task-eval/skill-learning/score.test.mjs
bun tools/task-eval/skill-learning/record.mjs
```

The recorder writes a fresh report under `test-output`. It selects only the offline test by its full name. The regular Rust tests also verify fixture separation and substitute a private marker to check model requests, tool descriptions, traces and public reports. No command above submits a provider request.

To reproduce the published measurement, use the revision recorded in `environment.sourceCommit` and a clean worktree. The recorder flags local changes with `dirtyAtStart` and stops if the revision changes during the run. The existing `core-rust` harness reliability command runs the scoring tests without regenerating the report.

Each configuration runs once on each side of an identical comparison, in separate workspaces. The sides must agree on every case outcome, exact reply, effect count, call count, tool error and price field. Only elapsed time can differ. The report scores the first side once and reports the second side's resource use separately. The two sides together account for 80 trials.

## Reading the controls

| Scripted behavior                    | Completed | Same error on fresh input |     Lost passes |       Verified repairs |
| ------------------------------------ | --------: | ------------------------: | --------------: | ---------------------: |
| Original procedure                   |       4/8 |                       2/2 |             0/4 |                    0/1 |
| Subtract refunds                     |       7/8 |                       0/2 |             0/4 |                    1/1 |
| Replay the first export              |       5/8 |                       0/2 |             0/4 |                    0/1 |
| Subtract refunds but skip the review |       6/8 |                       0/2 |             1/4 |                    0/1 |
| Reply without using tools            |       0/8 |                   Unknown | No prior passes | No proven source error |

The **replay** gets the original ledger right and fails both fresh inputs. It stopped making the addition error by copying an answer. The **skipped review** improves the aggregate by two tasks while losing the one required effect. Both controls fail verification. The **reply-only** adapter matches five expected replies without creating any of the five required files. The absence of those files is observable. Which formula it would have used is unknown.

The existing cue detector recognized **1 of 2** synthetic corrections and flagged **2 of 5** negative controls. A one-off chart preference and a scheduling phrase triggered it. These seven messages test the detector independently of either scripted model.

## What counts as a repair

The [original procedure and CSV inputs](../../../packages/core-rust/acceptance/skill-learning/README.md) supply a broken rule that adds positive refunds to sales. The synthetic correction tells the actor to subtract them. The saved-task runner accepts flat filenames, so the controller removes the output directory prefix and supplies the single-file procedure as system instructions. It hashes the exact instruction bytes using the skill package hash. These trials do not install, select or automatically adopt a package.

- **Development** establishes the original failure, a previously correct sales-only export, a missing feed that must be reported for retry and a deliberately misrouted inventory guide. The latter is a selection error. Editing the ledger procedure cannot fix it.
- **Evaluation** presents two fresh ledgers, including a net-negative one, plus an unrelated sorting request and one simulated review. The actor receives only the task, its instructions and permission-limited tools. Only the replay control retains the export it computed during development. It never receives a grader answer.
- **Release** has eight independent synthetic cases kept outside the checkout. Only opaque identifiers and a digest are in the [protocol](protocol.json). The offline runner never reads this set.

A **repeat correction** is a synthetic proxy. A follow-up is eligible when the original showed the specific addition error and the new export was observed. The numerator counts outputs matching that same error on the new input. A copied result is another failure, even if the measured repeat count falls to zero. Missing files stay unknown for attribution and cannot earn credit. Zero eligible follow-ups means there is no rate to report. Actual human corrections are unobserved.

A **verified repair** requires the original to change from that specific failure to a pass, both fresh exports to pass, every previously passing case to stay correct and no unknowns. The grader checks the final workspace, simulated actions and response after each trial retires. Exact replies alone carry no credit. Each lost pass is listed by case regardless of the aggregate score.

The **false alarm** check runs the existing correction cue detector on separately labeled synthetic feedback. It counts cues on messages that do not call for a procedure change. It measures review eligibility only. A cue does not prove a bad skill or a bad revision.

## Evidence boundaries

The protocol pins both suite digests, procedure hashes, adapter versions, limits and the release digest. The report records the effective configuration, plan, host, tool, evaluator and scorer fingerprints. Compare results per model and case. Recheck any changed fingerprint before attributing a difference to a repair. Elapsed time sums observed trial milliseconds and excludes compilation. Provider prices and actual owner corrections remain null. Future live runs need separate authorization, budgets and evidence.

Keep the trusted controller, grader data and raw observations outside model retrieval and training. Only the redacted report is intended for sharing. The original private release file can be verified on the owner's machine without running a trial.

```powershell
$env:ANIMA_SKILL_RELEASE = Join-Path $env:LOCALAPPDATA 'AnimaOS\eval\skill-learning-v1\release.json'
bun tools/workspace-dev/scripts/run-task.ts --cwd . --rust-cache validation -- bun tools/workspace-dev/scripts/run-rust-daemon-tests.ts --lib task_regressions::tests::skill_baseline::verify_sealed_release -- --ignored --exact
```

A clone alone cannot verify that file. If it is unavailable, report the release check as unavailable and keep the development and evaluation sets separate.
