# Outcome checks for a chat task

When you ask Anima to create a named file such as `reports/budget.xlsx`, ordinary owner chat offers **Suggested checks**. Choose **Review** to edit paths, add or remove checks, set a correction limit or require your acceptance. Choose **Use checks** to attach them, then send the message. You can dismiss the offer, remove the checks or send without selecting them. Suggestions run locally and perform no file reads, model requests or inspections.

Checked tasks need a daemon with durable task storage. An in-memory daemon declines a checked request before running the model. Remove the checks to send an ordinary message.

The composer recognizes a narrow set of single-line requests in English, including named workspace outputs, explicit requirements such as `Reply with "Ready"`, and requests about project sources in a project chat. Editing the request resets a suggested selection. Advanced input still allows manual checks when there is no suggestion. Selected document edits, dedicated browser tasks, side questions and connector chats use their own flows.

The report shows each result, its supporting evidence and changes between attempts. These checks answer different questions.

| Check | Evidence |
| --- | --- |
| File exists | A bounded, permitted read of the current workspace file, including empty and binary files up to 4 MiB. The daemon records a digest of the bytes. |
| Document renders fully | Native inspection of every page of the exported DOCX, PPTX or XLSX view. |
| Spreadsheet recalculates | Native coverage of the original XLSX formulas, with no calculation errors. |
| Project sources included | The current run's admitted context contains every selected project source in full. Missing or shortened sources cannot pass. A missing selection leaves coverage unverified. This check cannot establish accuracy or citation quality. |
| Required text | The exact public text appears in the reply or a UTF-8 workspace file. |
| Owner acceptance | Only an explicit owner action can accept the displayed revision of a passing report. |

The API also supports an exact file hash, a JSON value at a JSON Pointer, a pinned inspection and a quality rubric. Text and JSON expectations are public criteria and can guide corrections. Private regression expected answers remain inside the separate regression runner and never enter actor prompts, workspace files, quality judge input or correction feedback.

Suggested checks default to zero automatic corrections. Manual checks and API requests without an explicit limit retain the two-correction default. The existing run owns all checks and uses its existing permissions, approvals, Stop control and execution budget. During correction, native controls allow only reads and version-bound repairs of the declared files. Arbitrary commands, sends, browser actions, delegation and unrelated writes are denied. File repair requires native checkpoint custody. A changed preimage is refused. A criterion is data and does not grant a tool or approve an action.

Rendering and calculation for the same path share one native inspection per attempt. Refresh checks the pinned report and the current bytes without starting a fresh render. Complete rendering does not establish that text is unclipped or that a design looks good. Missing engines, incomplete evidence, denied access and unsupported inputs remain inconclusive.

An independent model quality rubric is represented separately and remains inconclusive when no owner-authorized quality verifier is configured. The producer's own statement that an output looks good cannot satisfy it.

Pinned inspection references also need a path-based document check for the same current bytes. A stored report alone cannot establish current source freshness.

The outcome line beside the task's reply distinguishes criteria met, owner acceptance, unmet criteria, unavailable evidence, budget exhaustion and Stop. Its disclosure contains the checked criteria and immutable evidence identities. Owner-required acceptance names the displayed revision and report digest and rechecks current evidence. File, source, model, criteria or report changes invalidate an older pass. Report-only success never creates owner acceptance.

You can move a checked message in the queue. To change its instructions, cancel it and send a newly reviewed request. Checked messages cannot steer another run or receive steering. A recovered send keeps its original key only with the same message, attachments and criteria. Changing or declining checks makes a new request. Stop clears pending repair permissions without repeating actions.

Close task releases a retained terminal review without rerunning work or resetting accounting. Generic conversation retry, connector delivery and generic recovery cannot replay an outcome task. Restart retains evidence and charges, interrupts active work and keeps earlier passes for review. Inspection reports are historical after restart until independently checked again. The producer is never replayed automatically.

The first implementation admits outcomes only on original ordinary owner chat runs through the existing run-admission route. It does not add job or workflow criteria admission, a scheduler or background automatic retries. Selected project revisions, workspace sources and explicitly selected chat evidence are rechecked. Connected or indexed knowledge sources whose exact versions cannot be revalidated leave the outcome in review. No source access is inferred from a criterion.

Owner API operations are an optional `outcome` on session run creation, GET `/api/agents/{agent_id}/runs/{run_id}/outcome`, POST its `/accept` suffix with `{revision, reportSha256}`, and POST its `/close` suffix with `{revision}`. There are at most 16 unresolved outcome roots per profile, 16 criteria per definition and two correction admissions per run. SDK methods are `outcomes.get`, `outcomes.accept` and `outcomes.close`.

Native validation and physical document rendering/calculation acceptance must use the actual current implementation and available engines. Synthetic fact tests, saved hashes and metadata do not establish a successful physical render.
