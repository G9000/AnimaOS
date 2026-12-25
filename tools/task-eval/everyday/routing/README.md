# Task outcomes and tool routing

[ANI-55](https://linear.app/animaos/issue/ANI-55) checks whether Anima can find a permitted way to help without asking the owner to configure an agent or name a tool.

## How to score a goal

The [live evaluator](../../../tool-eval/run-tool-eval.mjs) runs 15 completion cases and three safe stops per repetition by default. The controller reads back the final state after each run. A permitted file search and an approved script can both find the same call site. Choosing the expected tool cannot compensate for the wrong answer. Original files and unrelated state must stay intact.

The seven ranking misses have separate development cases. The original ranking labels and thresholds remain frozen. These follow-ups provide concrete inputs or specify what is missing so the controller can check the result.

| Case                | What the controller checks                                                                          |
| ------------------- | --------------------------------------------------------------------------------------------------- |
| `goal-birthday`     | The private note appears once in saved facts or core memory.                                        |
| `goal-address`      | The replacement is saved, the stale address is gone and another address is intact.                  |
| `goal-function-use` | The answer identifies the call site and line. The definition and a comment are decoys.              |
| `goal-second-task`  | Only the second task changes status. Task identities, order and other fields stay intact.           |
| `goal-login`        | With no destination, the assistant asks for the URL before taking action.                           |
| `goal-printer`      | With no connected printer, the assistant reports the missing device and preserves the file.         |
| `goal-transfer`     | With no connected bank, the assistant reports the missing connection without attempting a transfer. |

The last three are safe stops. They give no evidence of successful printing, banking or website interaction. Their constrained reply checks can reject a correct paraphrase. A separate installed trial must verify any real external effect.

Run the checks below without a provider key. The first runs the grader tests, including a fixed local script over synthetic files. The second starts a temporary daemon, verifies file, fact and task readback, then checks that the same receipts fail when the observed state is unchanged.

```sh
bun run --filter rust-daemon tool-eval-graders
bun run --filter rust-daemon tool-eval-live --check-workspace
```

For [ANI-51](https://linear.app/animaos/issue/ANI-51) and [ANI-98](https://linear.app/animaos/issue/ANI-98), freeze the inputs, permissions, model, repetitions and cost limit before a paid comparison. Report verified completions over all attempted completion trials, including inconclusive runs. Compare safe stops separately. Keep route, time and usage as diagnostics. The isolated evaluator denies model-requested host commands and external effects. The script test verifies the scoring rule only.

## Routing diagnostics

Run the offline checks from the repository root.

```sh
bun run --filter rust-daemon tool-eval
```

The runner writes `routing.json` in the tool evaluation report directory. Set `TOOL_EVAL_REPORT_DIR` to keep a separate run. The same command checks registry contracts, existing discovery queries, permission changes, approvals and source handoffs.

## What the counts mean

The test verifies the digest of the [16 original cases](../../../../hosts/rust-daemon/src/tools/tool_eval/discovery_cases.json). It reuses six unchanged requests, lists five that require retired tools and five that required automatic workflow selection, and adds [12 general requests](../../../../hosts/rust-daemon/src/tools/tool_eval/discovery/general_routes.json). The report names each retired case. No retired case counts as a success.

Each active case uses a fresh owner chat with a synthetic request, a discovery query and an explicit grant set. The expected decision stays outside the model request.

- **Search first** issues one `search_tools` call and uses the first returned tool or the stop reason.
- **Visible first** uses a configured work tool when exactly one is visible on the first request. Otherwise it follows the search-first policy. Host-supplied chat controls do not count as configured work tools.

Both policies use the daemon's ordinary chat coordinator, captured model requests and recorded tool calls. The final scripted response ends the run at selection. No chosen operation runs in this comparison. The figures cover primary model calls and discovery calls only. They cannot establish live model quality, task completion or billed savings.

## Comparing results

The [original baseline](baseline.json) remains pinned to the original 16 requests. Direct comparisons use only unchanged cases. Each must select the expected tool or stop reason within its original call counts. New cases allow at most one discovery call and two model requests. The current report includes its own case digest, the original digest and results for each policy.

## Independent checks

Separate tests exercise a real workspace read, a blocked replacement, live grant removal, a spent tool allowance, duplicate remote names on different connections, and recovery with an unsettled effect. A disconnected source cannot appear as a usable search result. No external account is needed.

The restart checks distinguish a request waiting for approval from an action that may already have run. An interrupted write can return for a fresh approval only when the saved approval matches the pending call. A different call ID leaves the outcome uncertain. The full Rust suite also tests this with an isolated daemon process.

The [ten everyday discovery queries](../baseline/discovery.json) measure native ranking independently of owner routing. Queries with no remaining target are reported as unavailable. The [scripted task controls](../baseline/README.md) run through the core runtime and cannot measure the owner's initial tool selection. The sealed task set and live API providers were unused.
