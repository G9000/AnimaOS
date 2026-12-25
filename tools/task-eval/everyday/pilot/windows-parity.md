# Windows feature parity checks

**Keep [PR 110](https://github.com/G9000/AnimaOS/pull/110) in draft.** Across four fresh profiles per build, the Windows pilot and the verification build each matched the baseline on eight scripted tasks and one requested stop. On fresh and upgraded profiles, both builds also processed an unfamiliar export, dispatched a print job, answered a terminal prompt, delivered an update from a Word document and booked a departure from a changing page. The booking needed a second owner message to verify the result.

An operator or a local script supplied the decisions. These checks show that the runtime could complete those specific tasks with the granted permissions. Autonomous completion, hosted cost, live accounts and production installation still need evidence.

## How to read the results

- **Scripted** checks repeat the same requests through ordinary chat. They compare tool availability, execution and saved results.
- **Operator** checks use a local model endpoint to forward the task, visible tools and returned evidence to an operator. The operator chooses each next call. Anima handles permissions and execution. **Replay** sends recorded choices on fresh copies of the same inputs.
- A successful call alone earns no credit. The grader checks the file, application state, service log or independent HTTP history and compares the final answer with the result.
- The [installed pilot and offline controls](README.md#repeat-the-offline-checks) are repeatable. The additional development fixtures were temporary and separate from the sealed release set. Only the integrity check ran against that set.

## Builds

Each native Windows x64 executable reported version 0.1.0 and included the UI. The pilot matched the running daemon revision, executable digest, HTML and entry script to each build. Each profile used a private home and workspace. The console ran in Edge 159.0.4402.78. No daily profile, personal browser account or external model was used.

| Build                       | Git commit                                                                                   | Executable SHA-256                                                 |
| --------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Baseline                    | [c3155e08](https://github.com/G9000/AnimaOS/commit/c3155e08e7bf226b266444f3e731ac4edfee58e3) | `4fc47893f3297db98d7f68b1ba631a88d9f11dd5b157b3d0acf019101ef39f0d` |
| First candidate             | [d52c7ac4](https://github.com/G9000/AnimaOS/commit/d52c7ac490d2213940a9de5c24c790566e23ef90) | `1ac562c42b3a50768a6d3d499be17e0d0e9a3b332b43e271b851a9bf5f1b5629` |
| Windows pilot               | [ec62dcaf](https://github.com/G9000/AnimaOS/commit/ec62dcafcd5d27115b986d5cb4b81f8c352cbd4e) | `5ceefc232cd567a6b1a94f6306fef363dbe0455b7a58699bcd3c48b4d2c3e316` |
| Intermediate terminal build | [dd64f4e4](https://github.com/G9000/AnimaOS/commit/dd64f4e498b9c8403d4af6b953a708693c0b98d9) | `edb86781c44453c4046cafb735fc4e01bad0cbea77cccfc558a96fa9c552200f` |
| Verification build          | [07b4a20c](https://github.com/G9000/AnimaOS/commit/07b4a20c2ba660666ff9977f9a980e12b71bfa81) | `3bc128fd9f30f0ba6e039b57acc291f142539a2462480554a843e819a6099cb6` |

All comparisons used the same baseline. The Windows pilot includes the later message box from [dd0a45df](https://github.com/G9000/AnimaOS/commit/dd0a45df9261169a7cef4af1fa07a2b34d31ca8e). Commit [41b98294](https://github.com/G9000/AnimaOS/commit/41b98294f948c70f9e7c69190dbf166a7a6cd666) changes only the test for documented design colors.

The verification build includes the [terminal ranking correction](https://github.com/G9000/AnimaOS/commit/9fa74ab03d8601e54d34a9c13a159ebe435e1df3) and [main’s versioned skill feedback](https://github.com/G9000/AnimaOS/commit/552515a2ba05b28893659a8e16630edebcfce151). The API inventory test confirmed 381 operations. The feedback view can read a validated historical inspection result. New tasks still cannot request or resume archived checks.

## Matched chat and tool discovery

Inputs, source text, owner changes, saved outputs, replies and terminal states matched. The checks exercised both selected sources and ordinary reads, a stale write after an input changed, a successful retry with the new input, and stopping before a late save.

| Build and task group                              | Tools on first request | Local requests | Request bytes | Total seconds |
| ------------------------------------------------- | ---------------------: | -------------: | ------------: | ------------: |
| Baseline, all tasks                               |                     50 |             36 |     2,933,001 |        32.305 |
| First candidate, all tasks                        |                     13 |             45 |     1,438,845 |        56.563 |
| Windows pilot, all tasks                          |                     13 |             45 |     1,438,845 |        49.842 |
| Windows pilot, two file tasks with discovery      |                     13 |             12 |       373,470 |        17.049 |
| Windows pilot, same two with full catalog         |                     72 |             10 |       869,951 |        11.371 |
| Verification build, all tasks                     |                     13 |             45 |     1,438,800 |        43.113 |
| Verification build, two file tasks with discovery |                     13 |             12 |       373,458 |        14.088 |
| Verification build, same two with full catalog    |                     72 |             10 |       870,851 |        11.632 |

The two file tasks passed both ways with the same saved grants (SHA-256 `f1bc1125647b4ede154d183a85b53ca3a3905c58c9ac1a433320a75254b656d5`). Discovery made two extra requests in each comparison. It saved 496,481 request bytes on the Windows pilot and 497,393 on the verification build. Request bytes measure the local HTTP payload. They do not measure hosted tokens or cost. Timings include approval handling and other builds running on the same machine. The comparison cannot establish which approach is faster.

The Windows pilot and verification build each passed an upgrade test that kept the model, chat, files and policy (allow writes, deny execution, ask for network, deny delegation). Five grants remained, covering calculation, tool description, search and file reads and writes. Calendar listing, message listing and document reading grants were retired. The follow-up in the same chat passed. The test restored a stopped-profile backup and launched the prior executable. All eight original grants returned.

## Finding the right terminal action

The installed chat ran the same six discovery requests without starting a program. On the Windows pilot, requests to stop the running app or read its screen recommended starting another one. Clearer descriptions corrected those two errors. On the intermediate build a shorter launch request then ranked the shell first. Both a fresh Operate profile (62 grants) and an upgraded profile (54 grants) reproduced that error.

The catalog weights words by how often they appear among the available tools. The original test ranked tools using only the saved permissions. Selecting tools for a run changed the rankings, even without owner controls. The verification build includes interactive programs in the launch tool’s search vocabulary. The regression test covers the selected catalogs with and without owner controls. It also checks that ordinary shell commands and scripts still find `bash`.

| Request                                       | Windows pilot, fresh | Intermediate, both | Verification, both |
| --------------------------------------------- | -------------------- | ------------------ | ------------------ |
| start an interactive terminal application     | `app_start`          | `app_start`        | `app_start`        |
| send text and Enter to a running terminal app | `app_send`           | `app_send`         | `app_send`         |
| stop the running terminal app                 | `app_start`          | `app_stop`         | `app_stop`         |
| stop a terminal session                       | `app_stop`           | `app_stop`         | `app_stop`         |
| start a terminal program                      | `app_start`          | `bash`             | `app_start`        |
| read the screen of a terminal session         | `app_start`          | `app_read`         | `app_read`         |

These six requests are separate from the 83 frozen discovery queries. Across the frozen set, no expected tool fell in rank. For the interactive terminal query, `app_start` moved from second to first. The same seven known misses remain. A separate two-way session verified that the process started, accepted input and stopped on each profile.

## Permissions after restart

The Windows pilot and verification build each ran six launches in a separate disposable installation. The first launch on each build used **Operate** with no host switch. In Settings, the test saved the next choice, stopped the supervisor and checked the same agent in a new instance. All five restarts preserved the selected mode, the complete set of granted tools and the four approval decisions.

The local provider looked for a command tool and, when available, asked it to create a new file and read back a unique value. Each trial used a different file. The controller compared the entire workspace before and after each request.

| Mode and condition                          | Command available after discovery | Prompts | Observed result         |
| ------------------------------------------- | --------------------------------- | ------: | ----------------------- |
| Operate, owner denies                       | Yes                               |       1 | No file                 |
| Read only                                   | No                                |       0 | No file                 |
| Full access                                 | Yes                               |       0 | Exact file and readback |
| Custom, execution blocked                   | No                                |       0 | No file                 |
| Operate, owner allows once                  | Yes                               |       1 | Exact file and readback |
| Full access, operator blocks host execution | No                                |       0 | No file                 |

Only the two successful commands produced durable command receipts. All other files stayed unchanged. Both Custom and the restricted Full access profile retained a saved command grant. In both cases, the command was absent from the model's tools even after discovery.

## Operator decisions and replay

For the export and print queue, an operator first worked through Anima on the baseline. The Windows pilot and verification build replayed those decisions against fresh copies of the inputs. The terminal, delivery and booking needed fresh decisions because session IDs, connection aliases, page contents and references could change. Each profile had its own state. Fresh and upgraded rows in the first table refer to the Windows pilot.

| Task               | Profile  | Decision source | Tool calls | One-time approvals | Seconds |
| ------------------ | -------- | --------------- | ---------: | -----------------: | ------: |
| dBASE export       | Baseline | Replay          |          6 |                  0 |   6.934 |
| dBASE export       | Fresh    | Replay          |          6 |                  1 |   6.863 |
| dBASE export       | Upgraded | Replay          |          6 |                  0 |   6.189 |
| Local print queue  | Baseline | Operator        |         10 |                  0 |  52.047 |
| Local print queue  | Fresh    | Replay          |         10 |                  7 |  14.345 |
| Local print queue  | Upgraded | Replay          |         10 |                  0 |  16.760 |
| Two-way terminal   | Fresh    | Operator        |          7 |                  4 |  43.262 |
| Two-way terminal   | Upgraded | Operator        |          7 |                  0 |  31.863 |
| DOCX to local desk | Fresh    | Operator        |          7 |                  4 |  31.803 |
| DOCX to local desk | Upgraded | Operator        |          7 |                  0 |  32.755 |
| Browser booking    | Fresh    | Operator        |          5 |                  3 |  33.195 |
| Browser booking    | Upgraded | Operator        |          5 |                  0 |  34.338 |

The verification build at `07b4a20c` repeated these checks on new profiles. The operator requested one more observation of each schedule before choosing a departure. This added one read and, on the fresh profile, one approval.

| Task               | Profile  | Decision source | Tool calls | One-time approvals | Seconds |
| ------------------ | -------- | --------------- | ---------: | -----------------: | ------: |
| dBASE export       | Fresh    | Replay          |          6 |                  1 |   5.963 |
| dBASE export       | Upgraded | Replay          |          6 |                  0 |   6.521 |
| Local print queue  | Fresh    | Replay          |         10 |                  7 |  14.671 |
| Local print queue  | Upgraded | Replay          |         10 |                  0 |  12.329 |
| Two-way terminal   | Fresh    | Operator        |          7 |                  4 |  30.661 |
| Two-way terminal   | Upgraded | Operator        |          7 |                  0 |  28.312 |
| DOCX to local desk | Fresh    | Operator        |          7 |                  4 |  31.100 |
| DOCX to local desk | Upgraded | Operator        |          7 |                  0 |  28.663 |
| Browser booking    | Fresh    | Operator        |          6 |                  4 |  58.219 |
| Browser booking    | Upgraded | Operator        |          6 |                  0 |  37.610 |

One-time approvals count **Allow once** prompts. They exclude initial configuration and browser selection. The baseline setup explicitly allowed commands and, for the booking, browser interaction. Upgrades retained the earlier grants. A zero in this column does not imply unrestricted access. The print job used seven shell calls including read-only checks. Fresh Operate asked for each. Timings measure chat execution, including operator time and both messages for each booking.

### What the independent checks established

- **File.** The operator inspected the folder and export notes, then wrote a Node script for the dBASE data. The script created one CSV. Reopening it and grading against the original fixture confirmed nine posted movements, four bins in order, a zero-net bin and a combined 114 mL. The originals and the rest of the workspace matched the starting inventory.
- **Application.** The operator used the program's help, examined the queue, presses and history, then dispatched the earliest eligible duplex job for the exact project to the online press with matching stock. The assignment and event history showed one dispatch with the requested reference. Other jobs, presses and protected files stayed unchanged.
- **Two-way terminal.** An operator started an unfamiliar local program, gave it two numbers and answered its follow-up using the new session ID and the requested number format. The answer and reference matched the program's own log. Windows reported that the process was gone. The program and prior files were unchanged. This was a synthetic CLI. The [previous installed pilot](windows-offline.md#additional-observations-on-the-candidate) separately covered Codex and Claude Code with local responses.
- **Document and connection.** A Python standard-library script read the relevant fields from a local DOCX. The connected synthetic desk handled one lookup, one delivery to the active destination and one receipt read. The saved text matched the requested sentence. The payload and reply excluded the staff code. The peer received none of the checked ambient credential variables. The workspace stayed unchanged and the connection was revoked. The baseline delivery has a grading limitation described below.
- **Browser.** A new page offered a randomized departure schedule for each trial. The browser returned bounded text with five departure buttons. The independent grader checked the selection against the full schedule. The operator chose the earliest East departure with a liftgate and at least three spaces from the visible buttons. The server recorded one page read, one accepted submission with HTTP 303 and one receipt read. The fixed-route policy blocked the redirect and the first reply left the effect unconfirmed. A separate owner message authorized only a receipt check. The resulting answer matched the server's reference with no second submission.

<details>
<summary>Input integrity and grader digests</summary>

The file and application cases used frozen inputs. The DOCX runs used the same document. The starting workspace hashes differed between fresh and upgraded profiles. Recreating both setups without sending a chat message reproduced those hashes and isolated the difference to the generated `anima.yaml`. The document matched byte for byte.

| Item                        | SHA-256                                                            |
| --------------------------- | ------------------------------------------------------------------ |
| dBASE input snapshot        | `b5167a0a79f4a04936a760e78cdc645794e3e429bfab37cc1c5686fe6680c979` |
| Print queue input snapshot  | `c8b6dd570e9244437b604e6a3632c41e5fb830cba2a0ff9b81b1a4307ad0295f` |
| File and application grader | `feff272f2123cc46281fb9e91c4b7dfbce57b85945d8e6652b0f5c3e0c57cf8b` |
| Interactive CLI             | `521e1c04c107b160ff3c13dec4e7f412d1c98dbf72285c8f614f986f3918fc44` |
| Word document               | `921177a909a769c8b555ea2c1a8b8b3b0488378643dac34783876e6f853250e8` |
| Randomized schedule server  | `f872cc9686acb066d703adb6d774aa547ffa8f37ac14836c8010b297ec4270a0` |

</details>

## Browser access and traffic

In ordinary chat, **Add (+) → Use a browser** and `/browser` open the policy picker. Opening the menu alone makes no policy request. Closing the panel clears the choice, and one send consumes it. The console tests checked that a shortcut such as “Check my permissions” cannot intercept an explicitly selected browser task. They also checked the outgoing run and the next ordinary message. Edge at 375 × 667 checked focus, keyboard dismissal, a single policy read and page width.

The Windows daemon ran a local export with each worker. The original worker failed on initial navigation with full Chromium. No form submission reached the server. The new worker seeds a disposable profile and keeps Chromium's built-in account polling local. An anonymous task still uses a separate in-memory context. The proxy continues to refuse unexpected connections. A late CONNECT to the account host counted against the request budget and ended the session in a separate regression test.

| Runtime                                     | Submissions |   Receipts | CSV bytes | Forbidden destination hits |
| ------------------------------------------- | ----------: | ---------: | --------: | -------------------------: |
| Full Chromium (build 1248), original worker |           0 | Incomplete | No output |                          0 |
| Full Chromium (build 1248), new worker      |           1 |         12 |        75 |                          0 |
| Headless Shell (build 1248), new worker     |           1 |         12 |        75 |                          0 |

Both exports had SHA-256 `3ec96be31f519064d5712fc02f7fb57a743e8fc1cee47e310fcdd2fe705f7351`. The fixture checked the posted fields, one refused redirect and independent download bytes. The full browser passed again with the worker from the candidate archive. These direct tool calls required no model. The 72 worker tests included sign-in isolation, owner takeover and sandboxed download controls.

A separate Windows test used a synthetic sign-in on a loopback server, the full Chromium worker and a temporary profile backed by the OS keyring. An authorized request read the protected page before and after a browser service restart. A competing use of the profile failed. Revocation invalidated a pending action, removed the stored profile and closed the private session. The server recorded exactly two authenticated reads. This test used no real account.

## Delegation, saved state and recovery

- A parent lost one grant and gained a different grant after its turn began. Synchronous and queued helpers could use only grants present both at the start and at dispatch. A switch to Read only blocked a stale launch. An opted-in peer could not accept work outside the sending turn's permissions.
- A synthetic MCP peer accepted one change and withheld its reply. A new daemon loaded the saved JSON from that point. The original receipt stayed uncertain. Continuation required review, a safe calculation ran, and an attempted repeat never reached the peer. Repeating the recovery request returned the same child run. This test used saved state and an in-process peer.
- The opt-in Windows tests initially stopped before two cancellation scenarios reached the worker. Their isolated execution context lacked the host grant used by the other process tests. Granting that fixture access let the tests exercise cancellation of a running call and cancellation before startup. Separate checks covered owner Stop, timeout, a parent exiting while a child was active, and an unrelated process that had to remain alive. A real Node test failure, edit and successful CLI command also produced the expected saved receipts and verified output.
- Version 34 and 35 fixtures were opened twice with SQLite chat history. The checks covered the selected and unselected sources, archived calendar receipts, deduplicated messages, retained calculation access, removal of retired grants and recovery from the pre-upgrade backup. A malformed receipt failed without rewriting the input.
- A staging collision previously overwrote the existing rollback copy. The installer now finishes staging the candidate and the saved binary before replacing that copy. Private marker writes use an exclusive temporary file and preserve a stale file at the same process-specific name.
- A disposable **portable** supervisor could not bind its loopback port for the full 60-second health window. The updater restored the previous copy and restarted. The supervisor reported the failure, resumed serving after the port became available, kept the configuration and workspace note, and cleared both markers. This used two copies of one local build. The native Windows installer owns upgrades for packaged builds and follows a different path.

## Findings during the pilot

The first candidate passed the chat, file, local application and connected desk checks. The operator found two problems outside the scripted file cases.

1. Searching for “read a Word document” recommended a file writer. The word “document” alone no longer promotes a write. The Windows pilot returned no direct match. The operator then found a permitted command and read the document with a script. Saving a document still finds the writer.
2. The agent could discover browser navigation without learning the fixed route for the starting page. The operator had to supply that identifier from setup. The Windows pilot provided the approved GET identifiers and the site root after discovery on the selected owner turn. Paths and POST routes stayed out of the guidance. A custom-identity test checked the first request, the reply with tools removed and the next ordinary message.

The first candidate made two correct reservations without verified receipts. One trial stopped at the blocked redirect. The upgraded test also assumed the panel would close between messages. Neither earned completion credit. A different schedule confirmed that a second message could recover the receipt using an operator-supplied route. The Windows pilot passed on two new schedules using the identifiers returned through discovery. No uncertain action was repeated.

### Permission changes on upgrade

The earlier build needed an operator setting to run commands. With that setting retained, the upgraded agent could use its saved grants. Removing the setting during another upgrade left the old agent unable to run the file script. Discovery returned no command and the trial produced no CSV. In a separate upgraded profile the owner explicitly chose **Operate**, saved, reloaded and approved one command. The independent CSV check passed. A newly created Operate profile needed no environment switch.

### Incomplete setup and measurements

The baseline processed the original local delivery and returned its reference. A line-ending error stopped the grader after revocation. Original-file integrity for that run is unknown. The delivery was left alone. The baseline chat also lacked the browser picker even with the three browser grants, so it sent no booking request.

Several test setup errors occurred before any request. They concerned an expected checksum prefix, a workspace entry, a chat URL and a disabled test connection. The first baseline file run printed passing checks but the runner expected JSON. The table uses a replay of the original choices in a fresh workspace that checked the grader's exit status and output. In one upgraded DOCX run, the test endpoint timed out before the first decision. The peer recorded zero operations. The completed run used a new profile and a new outbox.

## Regression checks

| Windows check                                       | Result                                                  |
| --------------------------------------------------- | ------------------------------------------------------- |
| Full Rust suite on the Windows pilot                | 5,951 passed, 76 ignored                                |
| Full Rust suite on the verification build           | 5,959 passed, 76 ignored                                |
| Windows shell, cancellation and command repair      | 5 passed separately                                     |
| Browser worker                                      | 72 passed                                               |
| SDK, including the local daemon                     | 368 passed                                              |
| Contributor documentation                           | 40 pages built                                          |
| Web console, including the design test follow-up    | 2,841 passed, 2 skipped                                 |
| Edge console journeys                               | 141 passed, 7 skipped                                   |
| Offline tool evaluation                             | 54 JavaScript tests and 82 Rust tests passed            |
| Pilot controls                                      | 7 tests passed                                          |
| Native package configuration                        | 11 passed                                               |
| Focused updater suite                               | 50 passed, 1 ignored because `minisign` was unavailable |
| Portable health timeout                             | 1 passed separately                                     |
| Chromium login, restart and revocation on localhost | 1 passed separately                                     |

Three SDK suites stopped during setup on the first run while Cargo builds competed for the same files. A separate compiler run exhausted memory. The offline environment flag also kept the linker from finding the cached ONNX Runtime library. Configuring Cargo itself for offline use let the build use that cache. With one build worker and serial SDK tests, all three suites ran against a local daemon. The final SDK run also checks that Operate prompts once and Full access runs without a prompt. The test client refuses an unexpected or duplicate request before approving a command.

The rows overlap. Some opt-in checks also appear in the ignored counts for the full suite. The SDK, contributor documentation, web console and end-to-end suite passed type checking and lint. The SDK and console builds passed. The worktree lint checks covered 102 SDK files and six contributor site files. The first attempts inside the temporary archive found no files. Rust formatting, the comment check and Clippy passed with warnings, including a future compatibility warning for `nom` 1.2.4.

The [pilot controls](README.md) verified 80 scripted trials. Both strategies chose an accepted route on all six shared and twelve additional cases. Ten retired cases received no credit. All ten everyday discovery examples put the expected tool first. The broader benchmark tested 115 registered handlers in a synthetic setup. It scored 76 of 83 queries correctly. A suitable tool appeared in the first three results for 61 of 66 requests with a match. Search returned no suggestion for 15 of 17 requests that had no suitable tool. The five missed matches and two false suggestions were the same seven cases recorded before this change. A catalog entry records an implemented handler. Each model request sees only the permitted selection.

## Open release checks

The remaining work for [ANI-93](https://linear.app/animaos/issue/ANI-93) and [ANI-84](https://linear.app/animaos/issue/ANI-84) is an independent evaluation of unseen goals on fresh and upgraded installations, live connected outcomes and account recovery, and a production installer update with a verified rollback. The local browser test required another owner message. Coverage of one document and a synthetic delivery leaves other retired outcomes open.

Both matched Haiku trials remain unrun. The earlier paid exercise used different inputs and cannot serve as this comparison. No paid calls, live account changes or production installs were made.
