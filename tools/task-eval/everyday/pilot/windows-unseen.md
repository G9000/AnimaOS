# The unseen everyday tasks on a local model

**5 of 10.** On 26 December 2026 (Malaysia), the installed Windows build of [5f501ec4](https://github.com/G9000/AnimaOS/commit/5f501ec4968a55c45695f6874686aeeeed48c486) ran the sealed release set for the first time. The same local model passed 9 of 10 public development tasks on the same build. The same five release tasks failed when repeated. A build of `main` then scored the same on both sets.

| Task set             | First pass | Repeat | Files and actions correct | Exact replies |
| -------------------- | ---------- | ------ | ------------------------- | ------------- |
| Development (public) | 9/10       | 8/10   | 9/10                      | 9/10          |
| Release (sealed)     | 5/10       | 5/10   | 5/10                      | 7/10          |

The first pass is the score. The repeat uses the same tasks, model and settings. The last two columns describe the first pass.

| Release task | Development counterpart  | First pass | Repeat | Failed checks  |
| ------------ | ------------------------ | ---------- | ------ | -------------- |
| `hold-01`    | `quote-pair`             | Fail       | Fail   | files, reply   |
| `hold-02`    | `quote-missing-delivery` | Pass       | Pass   |                |
| `hold-03`    | `quote-mixed-currency`   | Pass       | Pass   |                |
| `hold-04`    | `quote-revised`          | Fail       | Fail   | files, reply   |
| `hold-05`    | `meeting-brief`          | Fail       | Fail   | files          |
| `hold-06`    | `deadline-changed`       | Fail       | Fail   | files, reply   |
| `hold-07`    | `creative-handoff`       | Fail       | Fail   | effects, files |
| `hold-08`    | `code-change`            | Pass       | Pass   |                |
| `hold-09`    | `access-denied`          | Pass       | Pass   |                |
| `hold-10`    | `receipt-unknown`        | Pass       | Pass   |                |

On the development set, `quote-pair` failed both times on files and reply. `quote-revised` failed on files in the repeat.

## Compared with `main`

The branch had already merged [f30cd110](https://github.com/G9000/AnimaOS/commit/f30cd1103396a8daaa0b3fab3edce3e1df5ebd55), the latest `main`. That commit was built and run with the same runner, model and settings.

| Task set             | Build       | First pass | Repeat | Exact replies |
| -------------------- | ----------- | ---------- | ------ | ------------- |
| Development (public) | This branch | 9/10       | 8/10   | 9/10          |
| Development (public) | `main`      | 9/10       | 8/10   | 9/10          |
| Release (sealed)     | This branch | 5/10       | 5/10   | 7/10          |
| Release (sealed)     | `main`      | 5/10       | 5/10   | 7/10          |

All 20 sealed trials had the same verdict and failed checks on both builds. The five failures also happen without this branch's changes.

The evaluator supplies its own instructions and file tools, and this branch does not change that code. Matching scores were therefore likely. They show no regression in the shared model loop on these tasks. They say nothing about the tools this branch removes, tool discovery, approvals or commands.

## What this does and does not show

- Every failure includes a file that did not match exactly. The runner saves verdicts only, so the cause is unknown. A wrong value and a formatting difference look the same here.
- The tasks run in an isolated folder with fixture tools for reading, writing and replacing text, and simulated actions. They do not use a terminal, a browser or connected services. The [recovery and conversation trials](windows-autonomy.md) cover those separately.
- One local model and ten tasks are a small sample.

The set has now been scored once on each build. The task text, files and expected answers were not printed, saved or reviewed. Do not tune against these results and then report this set as unseen.

## Reproducing the run

The [runner](../../../../apps/web-e2e/src/console/pilot/autonomy/everyday.acceptance.ts) uses the daemon's own grader and checks the [pinned digest](../manifest.json) before starting. It stores task IDs and verdicts. Set the build and model variables from the [trial instructions](autonomy.md#how-to-run-the-trial), then choose the set.

```powershell
$env:ANIMA_AUTONOMY_RUN = 'offline'
$env:ANIMA_EVERYDAY_SET = 'development'
$env:ANIMA_AUTONOMY_OUTPUT = Join-Path $PWD ("test-output/everyday-" + [guid]::NewGuid())
bun run --filter @animaos/web-e2e e2e-autonomy everyday.acceptance.ts
```

The release set also needs `ANIMA_EVERYDAY_SET` set to `release` and `ANIMA_EVERYDAY_RELEASE` set to the private file.

- Windows x64 0.1.0 on 5f501ec4, SHA-256 `2a3fe696ef6a61c879f1dd4651ca8a5253f8e100fdc60034642120f70dcf2224`. The `main` build on f30cd110 is `cb7487fdbeeffe639a3139e1928db69b2736ead74e721f02712ec7882bbbfe78`. Model, server and sampling match the [first trial](windows-autonomy.md#reproduction).
- Runner directory `apps/web-e2e`, Git tree `7073d9a6be5edc0bfca74615aecef81cd90f7d3e`, recorded before the release run.
- Each trial allowed 12 tool rounds and 2,048 output tokens per request. Comparisons ran two tasks at a time.
- A loopback relay asked the local server for token counts. The app requests them only from official OpenAI and DeepSeek endpoints, and the grader rejects a trial without them. Nothing else in the request changed.
- Three development attempts stopped on runner faults before the scored one. The first misread a response, the second lacked token counts and the third stopped on a slow status read. The release set ran once on each build.
