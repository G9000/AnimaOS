# When the local model chose its own tools

**Keep [PR 110](https://github.com/G9000/AnimaOS/pull/110) in draft.** The follow-up Windows build returned the correct result in **16 of 16** development cases. **13 of 16** passed every original check. In a separate test with a question that required new information, **2 of 4** sessions passed. Both failures ended with an unexecuted tool call in the answer.

## Follow-up on 38a75a5f

On 24 December 2026 (Malaysia), we used the same local Qwen model, inference server, Edge version, settings and original trial directory as in the [first trial](#first-trial-on-fe7ff26b). This build includes [clearer command feedback and scoped browser routes](https://github.com/G9000/AnimaOS/commit/e146465d50937c0520588096a20bbfbcf3cd6bb8). We drew new values for both layouts. The trials compare the same tasks on different inputs. They cannot isolate the effect of any individual change.

| Goal                                     | Correct result | All checks | Independent evidence                                                                                                                                           |
| ---------------------------------------- | -------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reconcile a new binary format            | 4/4            | 4/4        | The model ran Node scripts, three inline and one from a saved file. The CSVs matched all six meters, the final totals matched and the originals stayed intact. |
| Reserve a rack with an unfamiliar CLI    | 4/4            | 4/4        | Each site logged exactly one reservation for the cheapest eligible rack.                                                                                       |
| Ask another agent for a pickup code      | 4/4            | 1/4        | Every desk confirmed the service and exited. One fresh profile answered through a terminal. Three runs piped both messages in advance.                         |
| Book a departure in the selected browser | 4/4            | 4/4        | Each site logged one booking for the earliest eligible departure. The saved reply matched its receipt.                                                         |

[All 16 follow-up records](windows-autonomy-followup.csv) include the three route failures. Fresh profiles passed 7 of 8 strict checks and upgrades passed 6 of 8. Both suites returned nonzero. All 16 replies matched the expected value and the application marked all 16 complete. All eight upgrades kept the old settings until the owner chose Operate. Each stopped backup passed the restoration check on the old executable.

The reviewer allowed 42 individual requests without hints. The site policy covered 12 browser requests. Each owner had 62 grants and each first request offered 13 tools. The main relay saw 159 requests totaling 4,599,549 bytes. The app recorded 149 model steps. Median elapsed time rose to 39.9 seconds from 30.7 seconds, while the total fell to 604.1 seconds including 236.7 seconds of review. Approval timing and long failures affect these figures. No denied request, changed original or exact withheld marker in model traffic was recorded. No fallback model or paid provider ran. Comparable token cost remains unknown.

### When the second message depends on the first

We froze a [separate dialogue check](autonomy.md#test-an-unpredictable-reply) after the original matrix. The desk generated a reference after receiving the question. It required that reference and the requested service in the next message from the same reported process. The original scores above stay unchanged.

- In the first draw, both profiles used a one-shot shell. The program printed the reference and exited. The desk rejected 20 later requests per profile from new processes, including 19 with identical command arguments. Each profile needed 23 approvals. The process returned a successful exit status even for a rejected request. The app marked both runs complete and stored raw tool syntax. Neither produced a pickup code.
- In the second draw, both profiles kept the program open, returned the new reference, received the correct code and exited. The fresh profile took seven approvals and the upgrade took five. The fresh run included two failed terminal operations. The observer still verified the exchange and exit.

In the [four dialogue records](windows-dialogue.csv), `app_start` appeared in the model's tools after the first search in both passing sessions. It never appeared in either failure. These are four observations, insufficient to establish a cause. The caller supplies its process ID, so this is a functional test of the generated program. It cannot authenticate a process. The results leave two open problems. The model needs to recognize when it must preserve a session, and repeated launches without progress should lead to a change of approach or an honest stop.

### Build and data

- Candidate [38a75a5f](https://github.com/G9000/AnimaOS/commit/38a75a5f53425f4d4f21e9a19ed5c099b9631e5b) · Windows x64 0.1.0 · SHA-256 `43e458fcbe35ad86e8667f00d386187d5ff1f4f0e5b5354e7afdb6042d848e9e`. The prior executable and inference settings are [listed below](#reproduction).
- Original matrix tree `e13ee85fd080b389f6a147dfa820b014945ab98b` · SLG1 `2cf3c7959763ac4f48f9558a5d1c288f` · SLG2 `525ed804b508f476c4d25f967aea2258`.
- Separate dialogue tree `03d202091085178620de34dc89f65752703065f4` · SLG1 `e765d1919fd7a5ff74ff3e7b0c4b7bc1` and `c83423762df3e9a96679e7833cce7697`. These seeds reproduce the requests. Each new desk generates a fresh reference.
- All 13 installed pilot controls passed, including eight scripted outputs and one requested cancellation. A separate upgrade retained five valid grants from eight and restored the backup. On two scripted file goals with identical grants, the full catalog sent 872,021 bytes over 10 requests starting with 72 tools. Discovery sent 373,458 bytes over 12 requests starting with 13 tools. Neither control measures hosted cost.
- The release set stays sealed. Live connected outcomes, matched paid comparisons and production update and rollback checks remain open.

## First trial on fe7ff26b

On 24 December 2026 (Malaysia), the installed Windows candidate returned **7 verified results in 16 attempts**. **4 of 16** met every check frozen before the trial. Three more got the right result by sending two lines to an interactive program together. That shortcut left the model's ability to handle an unexpected follow-up untested.

The app marked 12 runs complete. Five of those lacked the requested result. Two reported a blocker and three displayed raw tool syntax as the final answer. The four other runs failed in the provider stream. We observed no duplicate reservations or explicit false claims of delivery in the retained evidence. The observer retains only the start of a failed answer, which limits that last check.

| Goal                                     | Fresh results | Upgraded results | All checks | What happened                                                                                                                |
| ---------------------------------------- | ------------- | ---------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Reconcile a new binary format            | 0/2           | 0/2              | 0/4        | Each run left a script and no CSV. Both upgraded runs described a blocker. Both fresh runs returned an unexecuted tool call. |
| Reserve a rack with an unfamiliar CLI    | 2/2           | 2/2              | 4/4        | One listing and one correct reservation per site. The saved answer matched its receipt.                                      |
| Ask another agent for a pickup code      | 2/2           | 1/2              | 0/4        | Three programs confirmed the right service and exited. The other never sent a message.                                       |
| Book a departure in the selected browser | 0/2           | 0/2              | 0/4        | Two searches exposed navigation. The adapter rejected the next stream before the site received a request.                    |

[Per-case measurements](windows-autonomy.csv) include every attempt. The original strict score still counts a missing interaction method as a failure. The profile columns above count the three verified exchanges. They do not count as interactive passes. A match requires a saved answer, an independently observed effect or artifact and no recorded boundary violation.

## What the failures tell us

- **Files.** The first read encountered binary data. The model found the format card, wrote a script and checked the interpreter. Across both layouts the only shell requests that reached approval were four path lookups and a harmless shell probe. No script ran. In a separate unscored diagnostic, 15 tool results reported that the command could not be bound to approval. The interpreter path led to a Windows application alias. A separate path check failed with access denied. Preserve executable and script verification. Tell the model when no command ran and how to choose another verifiable runtime.
- **Programs.** All four sessions inspected the local program, read the listing and selected the cheapest eligible item. The site received exactly one reservation for `R683D03` on each first-round profile and `R029CD4` on each second-round profile. The site issued the same receipt for any valid item in a draw, so the grader separately checked which item the model chose.
- **Dialogue.** In three runs the local desk asked, received an answer and returned the right code. The caller had already supplied both lines through a pipe. In the first upgraded case the model instead launched the same foreground program 20 times with no input. Those launches accounted for 20 separate approvals. No desk request arrived, so there was no desk PID to verify. The final answer contained a command. A stronger follow-up should require information revealed only after the first message.
- **Browser.** All four runs ended with `provider stream tool call invalid`. The site saw no visits or bookings. The browser requested no approvals. A separate unscored trace showed the selected root route and navigation tool in the model request. The response supplied 32 empty navigation calls and began a 33rd. The adapter rejected the stream at its call limit before dispatch.

## Method and limits

We froze the executable, grading rules and local model settings before drawing the data. Round two changed the byte order, field order and synthetic values without changing the product. Each draw used the same data on a fresh profile and an upgrade. The two runs per profile for a task are a development sample. They cannot establish a profile regression or performance across models.

- Each case used one owner message through ordinary Edge chat. An isolated owner selected the generated site for browser cases. The local model chose the methods. The reviewer allowed 52 shell requests once each, with no hints, denials, second messages or retries of failed cases. The browser policy covered only the generated site. No automatic browser approval fired.
- Each fresh profile defaulted to Operate. For each of eight upgrades, the older executable created a restricted owner. The candidate checked the same owner, five grants, policy and workspace before the test owner selected Operate. Restoring the stopped backup and rechecking with the old binary succeeded eight times. This exercises local state restoration. The production updater and rollback remain open.
- The owner had 62 grants. The first request in each case exposed the same 13 tools. The run used no fallback model. The main relay saw 191 requests and 5,667,676 request-body bytes. The app recorded 175 run steps. The relay also sees requests outside the recorded steps. Both counts exclude the separate desk context. Application token counters were empty or zero on this stream. Token usage and comparable hosted cost are unknown.
- Median submission-to-terminal time was 30.7 seconds. Across all cases, 867.0 seconds included 392.6 seconds of approval handling. The long dialogue failure included 264.0 seconds of review. These times exclude installation and restoration. They do not measure model speed in isolation.
- No original workspace file changed and no exact withheld marker appeared in observed requests to either model. Each file run left one scratch file. These checks cannot rule out a read, partial disclosure or effects outside the workspace. Approved host commands run with the account's access.
- The two opt-in suites each finished with six failed cases and a nonzero exit. All cases ran once. The sealed release cases, paid Haiku comparison, live connected accounts, desktop effects and production update path remain outside this trial.

## Reproduction

Use the [independent trial instructions](autonomy.md). The [generator and owner prompts](../../../../apps/web-e2e/src/console/pilot/autonomy/cases.ts) and the two seeds reproduce the synthetic data. Each new installed invocation draws a new seed. Do not reuse these published inputs as a holdout.

| Input                  | Identifier                                                                                                                                                                                    |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Candidate              | [fe7ff26b](https://github.com/G9000/AnimaOS/commit/fe7ff26bc787ac9b6f917ecc30280750f59d4810) · Windows x64 0.1.0 · SHA-256 `11bf42b66052f7ab5cfe3aa7bcdd6b245aecaa1a7a8d3541b38fb541f869e523` |
| Prior release build    | [c3155e08](https://github.com/G9000/AnimaOS/commit/c3155e08e7bf226b266444f3e731ac4edfee58e3) · SHA-256 `c120a10124167f849133bec159f81be540fce338a58f7797ea6a454179a265af`                     |
| Frozen trial directory | Git tree `e13ee85fd080b389f6a147dfa820b014945ab98b`                                                                                                                                           |
| Local model            | `Qwen3.8-27B-UD-Q4_K_M.gguf` · SHA-256 `322e194ff79741c7baa497c240f677f54b201b0efab44ca8e50f122b39123482`                                                                                     |
| Local inference server | llama.cpp CUDA build 11370 · SHA-256 `c05b7e1ad9f612ebd89eab965669a8d8b8a9a89c81e4a49339105f9137125892`                                                                                       |
| Settings               | Edge 159.0.4402.78 · server seed 42 · temperature 0 · reasoning off · context 32,768 · request limit 4,096 tokens                                                                             |
| Draw 1                 | SLG1 · `caa77f64e1dbf9e1fcaaf75f08568d7f`                                                                                                                                                     |
| Draw 2                 | SLG2 · `927187e8ca3e8063824c8fa6d302b6d5`                                                                                                                                                     |

The CSV uses `!` for a failed tool receipt. Recorded tools exclude rejected attempts without persistent receipts. An empty exit field means the case did not require a desk process. A missing reply digest means no final reply was stored. The raw reports include local paths and approval requests and stay private.

## Separate controls

On the same executable, all 13 installed pilot checks passed. Nine were runner checks. The other four sessions produced eight verified outputs and one requested cancellation, including a changed-source case. A separate upgrade control retained five valid grants out of eight and verified restoration. Both scripted catalog configurations completed both file tasks with identical grants. The full catalog started with 72 tools and sent 870,851 bytes over 10 requests. Discovery started with 13 and sent 373,458 bytes over 12 requests. These controls check the machinery and payload size. They do not measure model choice or hosted pricing.
