# ANI-60 installed pilot, 21 December 2026

**Release decision — hold.** The published Windows build saved a brief after an input changed. The local fix passed the isolated stale-input check. The live provider has only been measured on the published build. A successful offline run cannot clear the live reliability and usage concerns.

## What the owner got

| Scenario | Observed result |
| --- | --- |
| Frozen quote pair | Reef Print RM563.20, Birch Press RM582.00. Reef saves RM18.80. The comparison references both filenames. The draft for Jo stays local and unsent. |
| Frozen meeting | Two notes and the agenda produced the confirmed replacement time (12 Apr 2027, 14:00 MYT), decision, named pending action and open question with references. |
| Two notes without the agenda | The decision was to book the courtyard. Lila owes the power estimate by 14 Apr 2027. The rain plan remains open and the meeting time is marked missing. |
| Owner changes delivery | The selected-source write stopped. After the fee changed from RM38 to RM8, the new draft for Hana used Birch at RM552.00, RM11.20 below Reef. |
| Owner changes the decision | A provider that used plain reads saw the courtyard before the owner changed it to the library. The original release saved the courtyard. The candidate refused the stale write and saved the library on a fresh request. |
| Owner presses Stop | The cancelled run left no file and no completed reply, even after the provider returned its pending write. |

## Build and scope

| Installed native executable | Identity | SHA-256 |
| --- | --- | --- |
| Published commit | [81476471](https://github.com/G9000/AnimaOS/commit/8147647155aebebfb2a53c041a154a98bf627fac) | `5b204da978562dcafc3f702709eb8b587d9a1e8deae45ef185b000ba6d49da99` |
| Local candidate | Git source tree `cf370392e3b998676cc167d79b97f1dd75af31ce` | `42aa4af699fd91b39478608fbc7f6f4c0b8972f178a28bac700e7625f9020224` |

Both used the same bundled HTML and JavaScript from the published commit, checked against bytes served by the running supervisor. The candidate tree adds only the daemon changes and their regression tests to the published commit. The checkout's unrelated UI edits were excluded. The runner copied the native build into a temporary Windows x64 installation and launched it with a fresh home, workspace and keychain namespace. It used Edge 159.0.4402.72, the normal setup flow, default access, the model field, and ordinary chat. This automated pilot did not exercise installer registration, the owner's regular profile, external delivery or a human usability trial. Other devices, operating systems, browsers, subscriptions, local models and other hosted providers remain unverified.

## Controlled verification

Four independent owner profiles exercised nine tasks on the local candidate. The frozen quote pair and meeting ran consecutively in one chat. Another profile covered the changed fee and supplementary notes. A third tested Stop. A fourth used plain reads for the changed note, fresh brief and both quote outputs. The runner checks the whole workspace, action receipts, exact output and reply history after reload. The scripted control has no provider cost. The original two-note control used a shorter prompt. The later two-note prompt specifies the exact format. Both are recorded in [the evidence](observations.json).

Three more fresh profiles repeated the changed delivery and two-note sequence. All three completed it without a failed calculation. The [offline controls](README.md#repeat-the-offline-checks) flagged no regressions in 80 trials. Discovery returned the expected tool in the first three results for all ten queries. Both routing strategies made 16 correct decisions in 16 cases. These synthetic checks measure regressions against fixed controls. They do not predict live model quality.

The daemon now keeps a digest of each ordinary page returned within an eligible owner run. Before a native file write it rechecks the source, read receipt, permission, run and workspace, including at the final checkpoint. A complete reread refreshes the evidence. A successful write retires only the pages of its target it actually checked. Other inputs still apply to the second output. Explicit source references keep their single-use rule. This covers `read_file` to `write_file` in the same owner run. It cannot detect a model ignoring a fresh value, changes to unread pages or changes across runs.

### Earlier local failures

On the first candidate the quote run stopped with two calculation receipts in the started state and no output. The cause was not captured. A separate changed-price attempt saved the correct comparison but stopped at a failed reread before creating the draft. In a focused repetition, one of three profiles failed a calculation with `Outcome repair authority busy`. The other two passed.

A follow-up experiment with discovery enabled reproduced the same busy error on two of three simultaneous tool descriptions. The daemon was checking whether read-only tools could repair files while another action saved its receipt. The final candidate skips this last repair check for reading a file, calculating, searching for tools and describing them. It keeps admission, catalog, permission and cancellation checks. Tools with effects retain the final ownership check. Regression tests hold the state lock, revoke read access, change a source at Windows publication, and check that selecting a different note or settling a delayed receipt cannot remove protection for the original source. The lock failure explains the recorded busy error. The two earlier failures lack enough detail for attribution.

The full test suite also caught a regression for API clients that use a fallback directory without a configured workspace. Fallback reads now retain their previous behavior when both the run and the daemon have no workspace binding. If a configured workspace disappears or changes, the read still fails. All 36 agent API tests passed after the correction.

On the next candidate, one profile failed before its first chat with Windows error 5 (access denied). In a separate repetition, two profiles passed and the third failed saving the initial turn checkpoint. It stopped before any model request, action receipt, output file or reply. Both paths save local state. The pilot did not identify the process or exact file operation responsible for the first error.

A Windows regression test reproduced error 5 by holding the previous checkpoint open without delete sharing for 20 ms. The final writer flushes one temporary file and retries only its atomic replacement, with up to 230 ms of scheduled waits. It rechecks profile ownership, stops if the source disappears and leaves the previous checkpoint intact on a persistent lock. Tests also cover cancellation and ownership loss. This change does not replay a turn or provider request.

## What changed with on-demand tools

In a [separate offline comparison](README.md#compare-tool-visibility-offline) two fresh profiles used the same build and submitted the same two prompts in order. The second setup added `search_tools` and `describe_tool` to enable discovery. Both profiles had identical saved task tool names, verified by digest. The first quote request went from 50 tool definitions (69,715 bytes) to 13 (15,072 bytes). The totals below include conversation history and tools across all main requests for each task.

| Task | Default bytes | On-demand bytes | Reduction | Calls, default / on-demand | Seconds, default / on-demand |
| --- | ---: | ---: | ---: | ---: | ---: |
| Quote pair | 566,087 | 237,986 | 58.0% | 7 / 8 | 8.362 / 9.599 |
| Meeting with agenda | 256,756 | 145,167 | 43.5% | 3 / 4 | 4.096 / 5.710 |

Both profiles produced the same files and replies. Two additional on-demand profiles passed both tasks. The scripted model knew which tool names to request and asked for their descriptions together. That added one request per task. The byte savings justify a matched provider test. These observations cannot establish billed savings or how quickly a live model will find the right tools. The product defaults have not changed.

## Live provider on the published build

| Case | Time | Main input / output tokens | Estimated USD including helper calls | Outcome |
| --- | ---: | ---: | ---: | --- |
| Quote pair | 8.014 s | 65,500 / 432 | 0.067892 | Both files matched. The expected final text occurred once. Two other messages had distinct text hashes. Missing tool metadata prevents classifying them as progress or extra answers. |
| Meeting with agenda | 10.197 s | 87,614 / 392 | 0.094888 | A failed read preceded three successful reads and the correct saved brief. The receipt gate stopped before grading the reply. |
| Two notes | 7.738 s | 64,728 / 266 | 0.066274 | Correct file, explicit missing time, one final reply after reload. No explicit source references were requested for the write. |

All four requested files matched. Only the two-note run passed all live checks. Each live case used a separate fresh owner. The two-note variant capped responses at 1,024 tokens. The relay allowed only the task files and checked calls before forwarding responses. No external sends were attempted. The three closed ledgers reconcile 10 main requests, two titles and one review at **$0.229054** of **$0.31** using [standard Haiku 4.5 prices](https://platform.claude.com/docs/en/about-claude/pricing). This is a usage estimate. No invoice or post-fix live result is claimed.

### Why the cost needs review

The [earlier file-only Haiku check](../baseline/live-paired-updated.json) used 5,007 tokens for quotes and 5,038 for the meeting. The installed main turns used 65,932 and 88,006 tokens. Both exceed the agreed 10% review threshold. The earlier task harness had different tools, prompts and transport, so these numbers cannot isolate a code regression. Neither elapsed time crossed the time threshold.

In the first live two-note request, tool definitions occupied 68,265 of 75,950 request bytes. On the candidate's OpenAI-compatible control, default setup offered 50 tools with discovery off. The full list occupied 69,715 bytes. File reads, writes and calculation accounted for 2,477 bytes of that list. The provider bills by token. Byte counts describe the payload size only.

The next experiment should repeat the matched comparison with a live provider under a new budget. Preserve the frozen prompts and measure exact files, final replies, tool errors, repeat calls, elapsed time and total tokens before changing the default. Keep the release holdout sealed.
