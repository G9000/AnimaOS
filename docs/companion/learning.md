# Learning and skill refinement

The Rust daemon reviews useful task evidence and can turn a correction or working procedure into a reusable skill. This changes saved procedures and context; it does not train model weights. A completed reply, a skill load and a saved revision are separate observations from verified task success.

## Task reviews

Free autonomy reviews eligible completed tasks automatically. Strict and Custom require the existing automatic-review opt-in, or an explicit **Look back** request. Task reviews share a limit of two reservations per rolling 24 hours. Ordinary tasks need five settled durable tool calls. A skill load or a demonstrated repeatable method can make a shorter task eligible within the same budget. A correction in a shorter task is picked up by the conversation review below. Success on a different tool after a failure does not qualify a short task.

Conversation review becomes due after ten eligible owner messages. A model reads
them in whatever language you write and decides what will still matter later. It
leaves out passing requests, jokes, quotations and anything you asked it not to
keep. Each suggestion must quote your exact words from one message, and the
daemon checks the quote. Replies do not establish facts about you. A recognized
opt-out or credential disclosure is never sent for review.

Strict and Custom leave core suggestions for the owner to decide. Free saves an
addition at once, with Undo. It replaces or removes an entry only when you said
the old one is wrong or asked for the change. An inferred change waits for
confirmation. A repeated suggestion has no separate Undo target.

Task evidence contains bounded owner input/reply excerpts, settled tool names/statuses, selected paths or arithmetic/verification arguments, and up to two freshly read approved skill excerpts. Arbitrary file bodies and tool output remain omitted. Secret-line filtering is heuristic, not an exhaustive secret detector. Source material remains untrusted data. Automatic procedural learning is limited to direct owner web/API work and proven owner-only connector chats; shared/external senders gain no skill-writing authority.

### Corrections and stopgaps

The reviewer reads by meaning, in whatever language you write, and says two things about each lesson: whether you were correcting earlier work, and whether it should last. The daemon has no phrase lists for this. Free saves a task lesson only when the reviewer says that it lasts and was not a correction. Otherwise, or when the reviewer leaves either answer out, the lesson waits for you and is marked `needsOwner`. In a conversation review, only a lesson that may not last waits.

## Skills

The daemon records `skillDiagnosis` in the task review's evidence brief. It includes a reason and a recommended action. A supported change also identifies the observed package, the receipt anchors and the applicable output report. The proposal records the suggested change and the review links back to the source run. A failed or interrupted run can explain a problem but cannot demonstrate a repair.

A patch needs one observed skill and version, a demonstrated procedure, and a reviewer who read a lasting correction in your message. For a file workflow, the daemon matches a completed write to a later read of the same path. It compares the written bytes with the digest from a passing content check. A file-exists check alone cannot establish this. Without an output report, an owner attestation can support a pending proposal for a write and read-back pair or a successful verification command or calculation named in the correction.

The reviewer must cite the owner input and the relevant receipts. A repair replaces one complete, unique step and preserves every supporting file. The daemon checks that you wrote the new step word for word, as a sentence, clause, line or quotation of its own. It refuses a change to one step when you wrote out another. For example, you might say `Replace 'Write the notes.' with 'Write the notes and read the file back.'`, in any language. A skill found only through search cannot be patched. Conflicting feedback, changed bytes, ambiguous steps, truncated instructions or runs exceeding the eight-receipt evidence limit withhold the change.

When no skill fits, two checked write and read-back sequences on distinct outputs can support a new reusable draft. New procedures and repairs supported only by owner attestation wait for owner approval. Strict and Custom also leave checked repairs pending. Free can activate a checked repair through the existing approval path with its previous package and undo entry, but only when your message makes the step clear: you wrote out the old step, or the new one sets a field that the old one is about. A message with a question mark always leaves a draft. Whether you meant the change, or its opposite, is the reviewer's judgement, so check the change in **Skills** and undo it if it is wrong. The daemon rechecks source eligibility, evidence, feedback, workspace, bundle restrictions and the complete package hash. A blocked change is visible as `skillError`. The review grants no tools, retries no action and never modifies a running task. Free mode skips automatic reflection saves for these skill reviews and failures.

Completed reviews with an unfinished handoff are reconciled after restart. A linked pending Free draft can resume through the same fresh checks; a rejected/approved draft is never recreated. Keeping or discarding a linked draft settles the lesson it came from in the same save: a kept skill acknowledges it, a discarded one dismisses it. Loading a control plane settles lessons whose linked draft was already decided. Review dismissal and version changes continue to fence installation.

The owner can inspect and approve/reject drafts in **Skills** and use the existing undo action for automatic changes. Skill observations never delete, archive, disable or change permissions automatically.

## Managing skills from chat

Agents use propose_skill to add a skill or update an existing slug. Free mode
activates the change immediately and records its complete previous package.
Strict and Custom leave a draft for owner approval in Skills. Approving an
agent draft also records history and supports undo.

remove_skill moves an approved skill package to the existing workspace trash.
skill_history reads recent changes, including removed skills and undo
timestamps. undo_skill restores the previous instructions, supporting files
and enabled state, or removes a skill the agent created. Removal and undo run
directly in Free mode and require the existing write approval in Strict mode.
Custom follows the configured write policy. Helpers cannot mutate shared skills.

History and its file/registry change share one control-plane save. Undo checks
the latest live package inside the same transaction and refuses later edits or
same-slug replacements. History is bounded to 200 changes; reads return at most
100 entries. These tools preserve existing package limits, path checks and
community-bundle ownership restrictions. A persistence error is reported as an
error rather than a successful change; an uncertain acknowledgement retains the
recoverable snapshot candidate.

The owner APIs remain GET /api/skill-ledger,
POST /api/skills/{slug}/revert-last and DELETE /api/skills/{slug}.

## Background memory maintenance

Memory maintenance has a separate default-off policy, including in Free autonomy. It reviews one bounded group of two to eight same-scope Facts, with at most two attempts per rolling 24 hours and a six-hour automatic cadence. Failed, cancelled and interrupted attempts still consume their reservation. One physical model slot is shared with learning reviews. The reviewer has no tools, receives at most 12 KiB of source evidence, and may return no change. Later eligible groups take priority over groups already reviewed.

Only the authenticated owner can approve exact source records for background use. Model tags, imported and legacy records establish no provenance. Editing an approved record changes its semantic fingerprint and removes its eligibility until the owner approves that version. Core-tagged memories, world/session records, hidden or flagged text, and oversized metadata are excluded. An explicit manual preview can select legacy sources without granting them automatic trust.

Strict and Custom leave a proposal pending. Free applies only when its separately enabled policy, source provenance and current autonomy still permit it. Applying adds one summary Fact and retains the source IDs and text as Reflections. This is a model-generated summary, not independently verified truth. The owner can dismiss a pending review or undo an applied consolidation, including after restarting the daemon.

The owner API is rooted at `/api/agents/{agent_id}/memory-maintenance`:

| Operation                        | Request                                                                                  |
| -------------------------------- | ---------------------------------------------------------------------------------------- |
| Inspect or change opt-in         | `GET /policy`; `PATCH /policy` with `enabled` and `expectedRevision`                     |
| Approve current source records   | `POST /sources` with `memoryIds` (one to eight IDs)                                      |
| Inspect review and Undo history  | `GET /operations`                                                                        |
| Request a bounded review         | `POST /review` with `{}` or `sourceIds` for a manual legacy preview                      |
| Accept or dismiss a proposal     | `PATCH /operations/{id}` with `expectedRevision` and `decision: "accept"` or `"dismiss"` |
| Reverse an applied consolidation | `POST /operations/{id}/undo` with `expectedRevision`                                     |

Use each returned operation's current revision for the next decision. Disabling the policy dismisses running and pending reviews and prevents late results from applying. It does not discard Undo records. All these routes require local owner authorization and return `Cache-Control: no-store`.

The control plane saves exact before/after images before either apply or Undo writes the memory store. Restart compares only that operation's records and never replays an uncertain mutation: unchanged records become interrupted, exact applied records are finalized, and changed records require review. Undo preserves unrelated memories and recall statistics, and refuses intervening edits or new graph citations to the summary. Persistence errors return an unavailable result; inspect the journal before retrying. Version 26 backs up a version-25 JSON control plane as `.pre-memory-maintenance.bak` before upgrading it.

## Explicit learning and packages

Send /learn with a workflow, sources and requirements, or bare /learn for the current conversation. The ordinary agent uses its current tools and propose_skill; source text grants no authority. SKILL.md contains the reusable steps, prerequisites, pitfalls and verification. Supporting references, templates, scripts, examples and assets use the existing bounded files array. Scripts stay inert until existing execution permissions allow them.

## Usage and outcome evidence

Successful native load_skill calls and explicit skill context loads record the exact package hash, agent, session and run. Repeated supporting-file loads in the same run/version count once. At most 64 observations per skill are retained; they survive package edits and restart. Terminal usage settles with the run snapshot; interruption recovery never turns an unfinished load into success.

The local owner can inspect `GET /api/agents/{agent_id}/runs/{run_id}/skill-feedback` after a run finishes. The response lists observations by slug and loaded package hash. A load alone says nothing about whether a skill helped or caused a mistake. The optional `outputCheck` summarizes host checks for files or inspected artifacts on that run.

To record a correction, POST to the same URL with `sessionId` and `skill`. Choose one observed `{ slug, version }` pair or send `skill: null` for unknown attribution. A later owner turn in that chat can be named with `sourceRunId`. Keep the original run in the URL. Each later source can identify one correction. Identical retries return the existing request.

The optional `reason` distinguishes other problems. Use `wrong_skill` for discovery feedback, `missing_prerequisite` to request a setup explanation, `transient_outage` to report a temporary failure, `denied` to honor a refusal or `unknown_outcome` to require reconciliation first. These reports leave the procedure correction count alone. The response's `diagnosis` explains the recommended action. A retry recommendation covers only a safe read within the existing budget.

The daemon saves references and reason codes with the chat. It keeps at most 64 requests per chat and rejects overflow while all references remain live. A request never dispatches a model or edits a package. If the approved hash or the files on disk differ from the observed version, `stale` and `requiresComparison` flag the need to compare against the current package before repair. Feedback requires the original owner profile, workspace, companion, session generation and permissions. Older observations without a scope binding remain in storage and cannot receive feedback.

`POST /api/skills/{slug}/feedback` still accepts `agentId`, `sessionId`, `runId` and `version`. Use `corrected: true` for any terminal use or `ownerAttested: true` for a completed use. The two events can coexist. Legacy `verifiedEvidence` is treated as an owner attestation and its text is discarded.

`GET /api/skills/{slug}/learning` reports per-version `wrongSkill`, `corrected` and `ownerAttested` counts separately. Repeated discovery feedback counts once per observed use. The `verified` count tracks runs with passing host output checks and makes no claim about which skill produced the output. The maintenance suggestion for 30 days without approval or use is independent of version staleness.

## Acceptance

The reproducible harness is tools/skill-learning-acceptance.mjs, with fixtures under packages/core-rust/acceptance/skill-learning. It compares a deliberately incorrect baseline, a corrected task, an automatic source-linked skill revision and an independent fresh fixture. The fresh agent/session has empty canonical/core memory, the same primary configuration, and no foreground skill-writing or memory tools. Passing requires an actual revised-hash load and independently checked output bytes, followed by persistence and undo checks. Offline fixture checks and scripted-adapter tests are reported separately from real-provider acceptance.
