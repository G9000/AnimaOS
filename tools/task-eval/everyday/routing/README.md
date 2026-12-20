# Owner tool routing

[ANI-55](https://linear.app/animaos/issue/ANI-55) checks whether Anima can find a permitted way to help without asking the owner to configure an agent or name a tool.

Run the offline checks from the repository root.

```sh
bun run --filter rust-daemon tool-eval
```

The runner writes `routing.json` in the tool evaluation report directory. Set `TOOL_EVAL_REPORT_DIR` to keep a separate run. The same command checks registry contracts, existing discovery queries, permission changes, approvals and source handoffs.

## What the counts mean

Each of the [16 routing cases](../../../../hosts/rust-daemon/src/tools/tool_eval/discovery_cases.json) gives a fresh owner chat a synthetic request, a discovery query and a configured grant set. A correct decision is the expected tool, a necessary clarification or a stop because no route is available. The label stays outside the assistant request.

- **Search first** issues one `search_tools` call and uses the first returned tool or the stop reason.
- **Visible first** uses a configured work tool when exactly one is visible on the first request. Otherwise it follows the search-first policy. Host-supplied chat controls do not count as configured work tools.

Both policies use the daemon's ordinary chat coordinator, captured model requests and recorded tool calls. The final scripted response ends the run at selection. No chosen operation runs in this comparison. The figures cover primary model calls and discovery calls only. They cannot establish live model quality, task completion or billed savings.

## Results

The [baseline](baseline.json) was captured on [ca486e29](https://github.com/G9000/AnimaOS/commit/ca486e29db2e367b78b2bd9857e55d6f53617737) with the test harness and labels added before the production change. Both runs used the same ordered labels. The test checks their digest and requires the expected decision without increasing either call count on any case.

| Scripted policy | Correct before | Correct after | Model calls before | Model calls after | Lookups before | Lookups after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Search first | 6/16 | 16/16 | 32 | 32 | 16 | 16 |
| Visible first | 6/16 | 16/16 | 30 | 24 | 14 | 8 |

On the baseline, asking to read a local file with no file reader could return a skill importer. A request for one search provider could return the API-backed alternative. Both now stop with a next step. Public-page search and a local PDF read can start with the relevant schema already visible.

## Independent checks

Separate tests exercise a real workspace read, a blocked replacement, live grant removal, a spent tool allowance, duplicate remote names on different connections, and recovery with an unsettled effect. A recording mail transport checks which synthetic inbox was reached. No external account is needed.

The restart checks distinguish a request waiting for approval from an action that may already have run. An interrupted write can return for a fresh approval only when the saved approval matches the pending call. A different call ID leaves the outcome uncertain. The full Rust suite also tests this with an isolated daemon process.

The [ten everyday discovery queries](../baseline/discovery.json) measure native ranking independently of owner routing. Their top-three hit count rose from 7 to 10. The [scripted task controls](../baseline/README.md) run through the core runtime and cannot measure the owner's initial tool selection. The sealed task set and live API providers were unused.
