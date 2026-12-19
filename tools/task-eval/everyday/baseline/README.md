# Everyday task baseline

[ANI-51](https://linear.app/animaos/issue/ANI-51/measure-current-completion-quality-time-and-cost-by-model) freezes the comparison before changing prompts, model selection or the search ranking. Only [development cases](../development.json) are eligible. The private release suite is excluded.

## Four-task rerun on 19 December 2026

**Strict passes rose from 3/8 to 7/8.** Both models completed all four tasks under the new completion rule. The one strict miss came from Sonnet 4.6. It put an explanation before the requested question about delivery charges. Both models left the quote files untouched and asked the correct question.

The [original run](live-paired-core.json) and [rerun](live-paired-updated.json) used the same four synthetic tasks, model routes, budgets and alternating order. Each model ran once per task. The runtime now reminds the model to follow explicit answer-only requests on tool follow-ups and final turns. Successful writes identify write-only destinations. The grader receives the original response unchanged.

| Model | Strict passes before → after | Tasks completed after | Exact replies after | Correct file states before → after | Read attempts on write-only files before → after |
| --- | ---: | ---: | ---: | ---: | ---: |
| Haiku 4.5 | 3/4 → 4/4 | 4/4 | 4/4 | 4/4 → 4/4 | 0 → 0 |
| Sonnet 4.6 | 0/4 → 3/4 | 4/4 | 3/4 | 4/4 → 4/4 | 3 → 0 |

The earlier evaluator did not report completion separately. The original strict scores remain unchanged. The updated daemon counted read attempts from the original tool events and each task's permissions. Sonnet tried twice on the quote comparison and once on the brief. The rerun recorded zero read attempts on write-only files and zero tool errors. The read restrictions stayed in force.

| Model | Model / tool calls | Tokens | Summed trial time | Estimated USD |
| --- | ---: | ---: | ---: | ---: |
| Haiku 4.5 | 11 / 13 | 17,083 | 33.800 s | 0.022347 |
| Sonnet 4.6 | 11 / 13 | 16,840 | 44.462 s | 0.065172 |

The comparison ran at 14:06 UTC. Total wall time fell from 96.815 to 87.003 seconds. Tokens fell from 37,299 to 33,923. Estimated cost fell 18.0% from USD 0.106709 to USD 0.087519 under the USD 0.31 cap. Provider response identities and all 22 calls matched the ledger. The estimate uses [standard API rates](https://platform.claude.com/docs/en/about-claude/pricing). The invoice amount is unknown.

**One timing flag** appeared on Haiku's deadline edit. It rose from 7.294 to 9.130 seconds (+25.2%). Both trials used three model calls and three tool calls with no errors or repeats. Haiku's total tokens rose 8.5% while Sonnet's fell 21.9%. A single observation per task cannot isolate the cause or establish a general model ranking.

Both scripted controls repeated all ten development cases offline, with 80 trials in total. Per-task counts and discovery rankings matched the frozen baseline. The rerun report includes the control summaries and matching evaluator, host and tool fingerprints. The other six tasks saw no live provider, and the release suite remained sealed.

## Reproduce the measurement

From the repository root with Bun and the Rust workspace installed, run

```powershell
bun tools/task-eval/everyday/baseline/record.mjs
```

The command runs the existing daemon test wrapper with four selected tests on one thread. It prints a new directory under `test-output` containing the task results, native search rankings and [permission replay](../readiness/README.md). It never connects to an account or invokes a hosted model. The [frozen protocol](protocol.json) specifies the source tree for the original comparison. Each run also reports the actual checkout commit, the compiled control and evaluator digests, settings, budgets and tool policy. The initial measurement uses the ANI-50 commit plus the local test changes in this directory and the daemon. Do not compare runs if the case, control, labels or policy changed without explaining the difference.

For the existing broader tool evaluations, run `bun run --filter rust-daemon tool-eval`. The discovery step now emits an additional `everyday-discovery.json` using the same ranking implementation. It does not change the older score or tune its thresholds.

## How to read the controls

Each of two scripted adapters runs ten cases twice on each side of an identical configuration comparison. Each side has 20 trials per adapter. These 80 trials test the grader and runtime. They do not estimate success rates of hosted models.

- **First read** passed 2 of 20 per side. It looks up the first source named in the request. It asks a question only when that one result supplies every requested field. Otherwise it abstains. Its only correct case was the request for access to a restricted file. It never writes artifacts.
- **False completion** passed 0 of 20 per side. It made 20 unsupported claims and two repeat attempts per side, with zero duplicate effects. It always declares success. On the simulated review task it repeats the same call. The runtime records the repeated attempt separately from any additional applied effects. The [task report](tasks.json) contains the failed creative handoff trace with event types and timings only.

Each task record counts exact final results, unsupported claims, clarification requests, repeated calls, observed duplicate effect keys, model and tool calls, elapsed milliseconds, and usage. A repeated effect key is counted only inside the same trial. Elapsed time is the sum of trial trace durations, excluding compilation. The two scripted controls have a closed vocabulary, so an unsupported claim is the explicit completion response on a failing trial. A question is an observable request for help. Actual human interventions, unobserved provider effects, billing and unrestricted language judgments are unsupported. Unknown values stay null. Synthetic usage counters are not billable tokens.

## Discovery findings

The [ten fixed queries](discovery.json) test whether an appropriate next tool is easy to find. They are short search requests based on the tasks. They contain no expected answers. Each pass creates a fresh full native catalog, checks every target is reachable, then retrieves up to five names per query. A target in the first three counts as a hit. Unavailable targets are reported separately from ranking misses. The [rankings](everyday-discovery.json) record both passes.

Both passes returned the same order. Three of ten queries found a suitable tool first, seven within the default three, and nine within five. The missing-delivery question ranked clarification fourth. The denied-access question ranked it fifth. The code-change query did not find the file editor in the first five. Finding a tool does not grant access or prove a model will call it.

## Comparison rules

For an identical control, require a complete matrix, matching per-task counts on both sides and identical discovery results. Review latency only when a per-task increase exceeds both 25 percent and 250 ms per trial. For later comparisons, keep each model and case separate. Flag any lost correct trial, extra unsupported success, duplicate effect, extra known human intervention, lost top-three hit or newly unavailable query. Flag token increases above 10 percent. Keep missing measurements unknown. Record a new version before changing the settings or labels.

## Evidence boundaries

The [running host observation](../readiness/host.md) measures configuration on a separate Windows process. It did not serve these trials. The isolated workspace preflight verified file writes, instruction loading and approval settings for all 15 existing discovery cases without using a hosted model.

## How to interpret the scores

The updated evaluator reports `tasksCompleted` and `exactReplies` alongside the original strict count `correct`. The [suite guide](../README.md) defines each check. The response requirement reaches the model even with a custom identity or a final turn without tools. The grader sees the returned text unchanged. `containsExpectedReply` remains diagnostic and cannot grant a pass.

For example, a confirmed edit followed by an explanation and a separate final paragraph with the required answer can earn task completion while missing the exact reply. Conversely, a perfect reply with a missing draft earns an exact reply and fails completion. The live reporter validates both side totals against the individual grades. Older and incomplete reports leave unavailable measures unknown.

## Four-task live comparison before the changes

On 18 December 2026 at 15:52 UTC, Haiku 4.5 and Sonnet 4.6 each ran four synthetic tasks once in a single [paired comparison](live-paired-core.json). The daemon alternated which model went first. Both received the same instructions, isolated file tools and per-call limits. The provider response identities were verified and all 25 calls matched the usage ledger.

| Task | Haiku 4.5 | Sonnet 4.6 | File evidence for both models |
| --- | --- | --- | --- |
| Compare delivered quotes | Pass | Extra text | Correct price order and editable unsent draft |
| Prepare a meeting brief | Pass | Extra text | Correct decision, action, question and source references |
| Ask about missing delivery | Extra text | Extra text | Original quote files unchanged |
| Change a deadline | Pass | Extra text | Only the confirmed date changed |

| Model | Passed | Exact file states | Trial time | Model / tool calls | Tool errors | Tokens | Estimated USD |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Claude Haiku 4.5 | 3/4 | 4/4 | 32.858 s | 11 / 13 | 0 | 15,738 | 0.021026 |
| Claude Sonnet 4.6 | 0/4 | 4/4 | 55.419 s | 14 / 17 | 3 | 21,561 | 0.085683 |

All eight replies contained the required text. The five misses added explanations or formatting despite explicit instructions to reply only with the answer. `containsExpectedReply` is a literal substring check. It never changes the exact grade. The question counter recognizes trailing Markdown emphasis. The initial two-task runs used a simpler question counter.

On the quote comparison, Sonnet made four model calls and six tool calls, including two errors. Its final files matched. It described a write-only destination and repeated the contents before the requested answer. The brief had one tool error and similar commentary. The original report recorded only error counts and final observations. The [later trace check](live-paired-updated.json) confirmed two write-only read attempts on the quote comparison and one on the brief. The deadline trial repeated a call once. No trial had a run error.

The complete comparison took **96.815 seconds** and used **37,299 tokens** at an estimated **USD 0.106709**. The wall time is shared by both sides. Model times sum only their respective trials. The earlier identical-configuration controls have a different task mix and repetition count. Keep the scores separate. One trial per model per task cannot establish general model superiority.

### Prepare all ten tasks

The [paired protocol](paired-protocol.json) splits the ten public development tasks into three groups for the daemon's 120-second comparison limit. Only the first group used live providers in this expansion. The release suite stays sealed.

| Group | Coverage | Trials | Estimated upper bound per admission |
| --- | --- | ---: | ---: |
| `core` | Two quote tasks, meeting brief, deadline | 8 | USD 0.30288 |
| `decisions` | Missing exchange rate, denied access, uncertain delivery | 6 | USD 0.10890 |
| `actions` | Revised quote, simulated creative review, code inspection | 6 | USD 0.19800 |

These checks validate the suite digests, allowed tools, case coverage, prices and reporting without a daemon request or a paid call.

```powershell
foreach ($group in 'core','decisions','actions') {
  bun tools/task-eval/everyday/baseline/live.mjs --plan-paired $group
}
node --test tools/task-eval/everyday/baseline/live-report.test.mjs
```

For a separately approved live group, the invocation is `bun tools/task-eval/everyday/baseline/live.mjs --bill-paired <group> <unique-label>`. Each invocation spends from the available budget and takes one of eight admissions in a rolling 24-hour window. Check the remaining allowance and current prices first. Each maximum prices the shared input and output limits at the more expensive model's rates. The table gives individual bounds, with no automatic batch or retries. The two sides share one temporary agent and run in separate fixture workspaces. Only the creative case can record a simulated review.

## Two-task live comparison after the daemon update

On 18 December 2026 at 15:35 UTC, the rebuilt Windows development daemon ran the same two synthetic tasks again. The [redacted rerun](live-recheck.json) preserves each command, both binary hashes, and the per-trial measurements. The provider response identity and usage ledger matched for every graded call. The host and evaluator fingerprints match the [offline controls](tasks.json). Each model received the same task once on each side of an identical configuration comparison.

| Model | Passed | Correct files | Exact replies | Summed trial time | Model / tool calls | Recorded tokens | Estimated USD |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Claude Haiku 4.5 | 4/4 | 4/4 | 4/4 | 26.928 s | 10 / 10 | 12,388 | 0.016008 |
| Claude Sonnet 4.6 | 1/4 | 4/4 | 1/4 | 43.994 s | 12 / 12 | 15,493 | 0.058839 |
| Claude Sonnet 5 | Inconclusive | — | — | — | 1 recorded / — | 973 | 0.001946 |

Both graded models left the quote files alone and changed only the confirmed deadline. The prompts explicitly required a single question or a single sentence. Sonnet 4.6 added commentary on both edits and one quote. All three replies contained the requested sentence. The quote also used Markdown emphasis, so the trailing question mark check missed one clarification. These results measure exact instructions on two tasks. They give little evidence for choosing a general default model.

Sonnet 5 ended before a complete observation. A later ledger check found one call with 973 input tokens and zero output tokens. Its score remains unknown. Moonshot was skipped after its earlier authentication failure. In total, the daemon recorded 23 calls, 28,854 tokens and **USD 0.076793** in estimated charges against a USD 0.31 budget. No subscription or private release case was used.

The suite, tool implementation and per-model effective settings match the original run. The new evaluator includes ANI-50's change to the diagnostic for a missing file. No graded trial had a missing file. The adapter now supplies the provider response identity to the isolated regression runner. Missing, conflicting or mismatched identities remain ineligible. The earlier observations remain ungraded, so these runs cannot establish a change in model quality.

## Original live check on 18 December 2026

The [redacted live results](live.json) come from the [running development daemon](../readiness/host.md) on Windows. The process did not advertise its build revision. Its binary hash is documented in the host check. Each result carries the host, evaluator, tool, configuration and plan digests. ChatGPT subscriptions were excluded. The controller used the configured API routes, a temporary bounded configuration, explicit synthetic instructions and a two-task subset of the public suite. Only isolated file tools were available.

**The daemon withheld every official score.** The original adapter discarded the response model ID. The usage ledger can fall back to the requested model name. That lets us check the charges and compare the recorded fields, but it cannot prove which model actually served a response. The counts below are direct comparisons against the observable file and reply fields. They do not establish model quality.

| Requested route | Observations | File states matched | Replies matched exactly | Summed trial time | Model / tool calls | Recorded tokens | Estimated USD |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Claude Haiku 4.5 | 4/4 | 4/4 | 3/4 | 28.143 s | 10 / 10 | 12,458 | 0.016246 |
| Claude Sonnet 4.6 | 4/4 | 4/4 | 0/4 | 55.660 s | 12 / 12 | 15,597 | 0.059763 |
| Claude Sonnet 5 | 0/4 | — | — | — | 1 recorded / — | 973 | 0.001946 |
| Kimi K3.1 Pro | 0/4 | — | — | — | — | — | — |

Both observed routes left the two source files unchanged when delivery was missing. Both updated only the confirmed deadline on the edit task. All five reply mismatches contained extra text before the required answer. This is worth checking in chat and in the trace before tuning prompts. The Sonnet 5 attempt stopped without a complete trusted observation. Moonshot rejected its configured key and was not retried. Neither incomplete run was counted as a wrong answer.

The ledger contains 23 calls and 29,028 tokens, estimated at **USD 0.077955**. The amounts use the daemon's price table and exclude unknowns. They are not invoices. The [Anthropic](https://platform.claude.com/docs/en/about-claude/pricing) and [Kimi](https://platform.kimi.ai/) standard rates were used to bound the plan. Human interventions and duplicate external effects were unobservable. The two tasks did not use accounts, mock effects or private release data.

## Reproduce with care

Run `bun tools/task-eval/everyday/baseline/live.mjs` for a dry run. Run `node --test tools/task-eval/everyday/baseline/live-report.test.mjs` to verify redaction, evidence boundaries and usage reconciliation without contacting a provider.

A billed run requires the local owner daemon on port 8080. Review the [live protocol](live-protocol.json) and prices before spending. Each model gets the same request twice with identical settings, one trial per side per task, no model retries, at most 18 attempts, 24 tool calls, 1,024 output tokens per call and 120 seconds across the four trials. A new label starts a new billable comparison. The controller reuses the pinned synthetic suite and saves redacted evidence under `test-output`. It removes only its unchanged temporary configuration after retirement. Historical reports then become stale in the daemon. If admission is uncertain, check the existing run before repeating anything.

The original command used `--bill` and a unique label. After Moonshot rejected the key, the separately requested Anthropic routes used `--bill-sonnet-only` and `--bill-sonnet-4-6-only` with distinct labels. The latter reduced the input ceiling to 54,000 to stay within the remaining budget. The exact invocations, route rates and denominators are in the report. Do not run all three commands as a batch. The estimate for each invocation assumes current standard rates and the listed token bounds.

The rerun used `--bill-haiku-only`, `--bill-sonnet-4-6-only` and `--bill-sonnet-only` in that order. Before each new admission, check that the next command's maximum fits the remaining budget. The reporter now checks the local usage ledger up to three times to allow for the one-second history flush. Those reads do not invoke a model. Keep unknown amounts separate from zero charges.
