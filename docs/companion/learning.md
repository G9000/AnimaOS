# Learning and skill refinement

The Rust daemon reviews useful task evidence and can turn a correction or working procedure into a reusable skill. This changes saved procedures and context; it does not train model weights. A completed reply, a skill load and a saved revision are separate observations from verified task success.

## Task reviews

Free autonomy reviews eligible completed tasks automatically. Strict and Custom require the existing automatic-review opt-in, or an explicit **Review this task** request. Task reviews share a limit of two reservations per rolling 24 hours. Ordinary tasks need five settled durable tool calls. A successful skill load, an owner correction signal, or a recovered tool failure can make a shorter task eligible within the same budget. These signals select reviews; they do not certify correctness.

The separate conversation review still runs after ten counted owner messages and proposes durable core-memory edits. Its existing limits and approval rules remain.

Task evidence contains bounded owner input/reply excerpts, settled tool names/statuses, selected paths or arithmetic/verification arguments, and up to two freshly read approved skill excerpts. Arbitrary file bodies and tool output remain omitted. Secret-line filtering is heuristic, not an exhaustive secret detector. Source material remains untrusted data. Automatic procedural learning is limited to direct owner web/API work and proven owner-only connector chats; shared/external senders gain no skill-writing authority.

## Skills

The reviewer can return no lesson, ordinary advice, a new skill candidate or a small patch against an exact supplied package hash. It prefers the skill used in the task, then a related existing skill, then a new reusable task class. Observed old versions are labeled separately from the current package. A patch must quote text actually supplied in this review, match uniquely in the freshly read target, and preserve the remaining procedure. A supporting file is patchable only when that exact file was loaded and its text supplied.

Candidates enter the existing source-linked skill draft pipeline. Strict/Custom leave a draft for the owner. Free can activate the exact draft through the same approval path, with its complete previous package and undo entry in one control-plane save. Current autonomy, source eligibility, source digest, workspace, bundle restrictions and package hash are checked again. Changed or revoked sources and changed bases refuse installation. A failed handoff is visible as skillError; the lesson remains inspectable.

No-op patches, ambiguous replacements and duplicate new procedures are refused. Suggestions containing skill candidates are not also copied into reflection memory. A proposal is still unverified advice; automatic activation does not label it proven.

Completed reviews with an unfinished handoff are reconciled after restart. A linked pending Free draft can resume through the same fresh checks; a rejected/approved draft is never recreated. Review dismissal and version changes continue to fence installation.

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

| Operation | Request |
| --- | --- |
| Inspect or change opt-in | `GET /policy`; `PATCH /policy` with `enabled` and `expectedRevision` |
| Approve current source records | `POST /sources` with `memoryIds` (one to eight IDs) |
| Inspect review and Undo history | `GET /operations` |
| Request a bounded review | `POST /review` with `{}` or `sourceIds` for a manual legacy preview |
| Accept or dismiss a proposal | `PATCH /operations/{id}` with `expectedRevision` and `decision: "accept"` or `"dismiss"` |
| Reverse an applied consolidation | `POST /operations/{id}/undo` with `expectedRevision` |

Use each returned operation's current revision for the next decision. Disabling the policy dismisses running and pending reviews and prevents late results from applying. It does not discard Undo records. All these routes require local owner authorization and return `Cache-Control: no-store`.

The control plane saves exact before/after images before either apply or Undo writes the memory store. Restart compares only that operation's records and never replays an uncertain mutation: unchanged records become interrupted, exact applied records are finalized, and changed records require review. Undo preserves unrelated memories and recall statistics, and refuses intervening edits or new graph citations to the summary. Persistence errors return an unavailable result; inspect the journal before retrying. Version 26 backs up a version-25 JSON control plane as `.pre-memory-maintenance.bak` before upgrading it.

## Explicit learning and packages

Send /learn with a workflow, sources and requirements, or bare /learn for the current conversation. The ordinary agent uses its current tools and propose_skill; source text grants no authority. SKILL.md contains the reusable steps, prerequisites, pitfalls and verification. Supporting references, templates, scripts, examples and assets use the existing bounded files array. Scripts stay inert until existing execution permissions allow them.

## Usage and outcome evidence

Successful native load_skill calls and explicit skill context loads record the exact package hash, agent, session and run. Repeated supporting-file loads in the same run/version count once. At most 64 observations per skill are retained; they survive package edits and restart. Terminal usage settles with the run snapshot; interruption recovery never turns an unfinished load into success.

The local owner can inspect `GET /api/agents/{agent_id}/runs/{run_id}/skill-feedback` after a run finishes. The response lists observations by slug and loaded package hash. A load alone says nothing about whether a skill helped or caused a mistake. The optional `outputCheck` summarizes host checks for files or inspected artifacts on that run.

To record a correction, POST to the same URL with `sessionId` and `skill`. Choose one observed `{ slug, version }` pair or send `skill: null` for unknown attribution. A later owner turn in that chat can be named with `sourceRunId`. Keep the original run in the URL. Each later source can identify one correction. Without a later source, retries are deduplicated by run and selection.

The daemon saves the review request with the chat, using references only. It keeps at most 64 requests per chat and rejects overflow while all references remain live. A request never dispatches a model or edits a package. If the approved hash or the files on disk differ from the observed version, `stale` and `requiresComparison` flag the need to compare against the current package before repair. Feedback requires the original owner profile, workspace, companion, session generation and permissions. Older observations without a scope binding remain in storage and cannot receive feedback.

`POST /api/skills/{slug}/feedback` still accepts `agentId`, `sessionId`, `runId` and `version`. Use `corrected: true` for any terminal use or `ownerAttested: true` for a completed use. The two events can coexist. Legacy `verifiedEvidence` is treated as an owner attestation and its text is discarded.

`GET /api/skills/{slug}/learning` reports per-version `corrected` and `ownerAttested` counts separately. The `verified` count tracks runs with passing host output checks and makes no claim about which skill produced the output. The maintenance suggestion for 30 days without approval or use is independent of version staleness.

## Acceptance

The reproducible harness is tools/skill-learning-acceptance.mjs, with fixtures under packages/core-rust/acceptance/skill-learning. It compares a deliberately incorrect baseline, a corrected task, an automatic source-linked skill revision and an independent fresh fixture. The fresh agent/session has empty canonical/core memory, the same primary configuration, and no foreground skill-writing or memory tools. Passing requires an actual revised-hash load and independently checked output bytes, followed by persistence and undo checks. Offline fixture checks and scripted-adapter tests are reported separately from real-provider acceptance.
