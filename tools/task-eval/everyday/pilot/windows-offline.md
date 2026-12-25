# Windows offline pilot · 23 December 2026

**Release remains on hold.** These controls used synthetic data and local scripted responses. No paid requests ran. They establish what the installed runtime executed. Model choice, quality, cost and time regressions remain open.

## Build identity

Both Windows x64 native releases reported version 0.1.0. Each launch checked the executable digest, running daemon revision, bundled HTML and entry script against the corresponding build. The [pilot](README.md) used Edge 159.0.4402.78 and a fresh private owner profile per case group.

| Build                                                                                                  | Native executable SHA-256                                          |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| [Main c3155e08](https://github.com/G9000/AnimaOS/commit/c3155e08e7bf226b266444f3e731ac4edfee58e3)      | `f12de1de85236121cac6750086adbcbf66f59605e01a86ee15dc72fb22dbf42e` |
| [Candidate bf8c6037](https://github.com/G9000/AnimaOS/commit/bf8c60379e4191083b8b746f75b151ec5279d91b) | `f8ba0c9b0793de963f9341dc92340d29c56ed2c0ede0b2ef88ebd1dfef2feb40` |

## Matched scripted cases

Each build passed eight tasks and one requested cancellation across four profiles. The runner checked saved bytes, receipts, stored replies, source changes and unexpected files. Both builds rejected stale writes and completed the refreshed requests. Stop left no saved output or success reply.

| Build     | Initial tools | Requests | Total request bytes |
| --------- | ------------: | -------: | ------------------: |
| Main      |            50 |       36 |           2,933,001 |
| Candidate |            13 |       45 |           1,438,845 |

The scripted discovery step added one request per task. The candidate sent fewer bytes across the run. These counts include tool definitions and conversation history. They cannot establish token usage or billing.

A second comparison used only the candidate with `file-totals` followed by `join-files`. Both arms completed both tasks. The saved task-tool name digest matched across arms at `f1bc1125647b4ede154d183a85b53ca3a3905c58c9ac1a433320a75254b656d5`.

| Configuration | Initial tools | Requests | Total request bytes |
| ------------- | ------------: | -------: | ------------------: |
| Full catalog  |            72 |       10 |             869,951 |
| Discovery     |            13 |       12 |             373,470 |

The first launch attempts on main failed before any model request because the temporary directory inherited broad Windows permissions. The runner now restricts the empty pilot directory to its owner and SYSTEM, avoids inheriting launcher output pipes and preserves protected permissions in backups. One discovery attempt timed out during shutdown. We excluded that attempt, verified the supervisor had exited and reran both arms on new profiles. Both passed together.

## Offline regression controls

The [regression checker](controls.mjs) accepted 80 scripted trials and all ten everyday search queries within the frozen limits. Each routing strategy selected the correct result in all six unchanged cases and all twelve added cases. Ten retired cases received no credit. The previous checker incorrectly compared the digest of the active set with the digest of the original sixteen. Both sets are now checked independently.

The separate registry test found 115 handlers across all contexts. The model received only the permitted initial set shown above. The broader search ranking check still missed seven of 83 queries, with no new misses. The [routing guide](../routing/README.md) lists their separate outcome checks.

## Upgrade and rollback

Main saved two totals files and eight tool grants. It allowed writes, blocked commands and delegation, and required approval for network use. After shutdown and backup, the candidate kept the model, files, agent, conversation and all four policy decisions. It retained `read_file`, `write_file`, `calculate`, `search_tools` and `describe_tool`. It removed `read_document`, `calendar_list_events` and `mail_list_messages`. The second task wrote the expected joined file in that chat. Restoring the backup on main recovered the original files, chat, policy and eight grants. The production updater was outside this test.

## Additional observations on the candidate

The following manual checks supplement the standard pilot. The native trials used disposable installations and a scripted model. The separate browser test ran directly through the daemon.

- The same local command required one approval in Operate and none in Full access. Read only and Custom with execution blocked left no marker file. Returning to Operate after restart restored the prompt. A separate owner denial and an operator host block under Full access also prevented execution.
- A script written during the run read six synthetic records from an unfamiliar binary layout. An independent read verified all three group totals and the unchanged source. This exercises execution of a supplied solution. The format was not a sealed challenge.
- A local MCP server received no calls during setup and exactly one approved read in Operate. Its reading matched the private fixture. The source stayed intact, the peer received no ambient credential variables and revocation removed the grant.
- The installed Codex and Claude Code CLIs each passed an answer check, an in-flight cancellation and a supervisor restart with a pending request. Operate refused a compound shell setup command. Temporary scripts then isolated the profiles and provided piped input for stream mode. Anima used ordinary shell and terminal tools, including paged reads of the longer help output. Each run contacted its own local server once. The answer matched the generated input, Stop closed the connection, and independent process checks found the launcher and CLI gone after restart. The original chat reported no running sessions or replay.
- A separate daemon test used Chromium Headless Shell build 1248. It uploaded a synthetic file, submitted once and exported an exact 75-byte CSV with 12 receipts, zero requests to the forbidden destination and zero model calls. Full Chromium attempted background traffic, triggering the deny proxy. That path stays open.

Remaining work includes unseen tasks, real connected accounts, production update recovery, reconciliation after uncertain external effects and matched hosted-model trials. The [earlier paid trial](results.md) used different inputs. Neither its numbers nor the scripted measurements above qualify as a matched paid baseline.
