# Outcome checks for a chat task

When you ask Anima to create a named file such as `reports/summary.txt`, ordinary owner chat offers **Suggested checks**. Choose **Review** to edit paths, add or remove checks, set a correction limit or require your acceptance. Choose **Use checks** to attach them, then send the message. You can dismiss the offer, remove the checks or send without selecting them. Suggestions run locally and perform no file reads or model requests.

Checked tasks need a daemon with durable task storage. An in-memory daemon declines a checked request before running the model. Remove the checks to send an ordinary message.

The composer recognizes a narrow set of single-line requests in English, including named workspace outputs, explicit requirements such as `Reply with "Ready"`, and requests about project sources in a project chat. Editing the request resets a suggested selection. Dedicated browser tasks, side questions and connector chats use their own flows.

With advanced input on, choose **Add (+) → Success criteria** to set up a check when there’s no suggestion. Select **Check this result** and enter your requirements. Opening the editor alone leaves checks off.

The report shows each result, its supporting evidence and changes between attempts. These checks answer different questions.

| Check                    | Evidence                                                                                                                                                                                                                               |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| File exists              | A bounded, permitted read of the current workspace file, including empty and binary files up to 4 MiB. The daemon records a digest of the bytes.                                                                                       |
| Project sources included | The current run's admitted context contains every selected project source in full. Missing or shortened sources cannot pass. A missing selection leaves coverage unverified. This check cannot establish accuracy or citation quality. |
| Required text            | The exact public text appears in the reply or a UTF-8 workspace file.                                                                                                                                                                  |
| Owner acceptance         | Only an explicit owner action can accept the displayed revision of a passing report.                                                                                                                                                   |

The API also supports an exact file hash, a JSON value at a JSON Pointer and a quality rubric. Text and JSON expectations are public criteria and can guide corrections. Private regression expected answers remain inside the separate regression runner and never enter actor prompts, workspace files, quality judge input or correction feedback.

Suggested checks default to zero automatic corrections. Manual checks and API requests without an explicit limit retain the two-correction default. The existing run owns all checks and uses its existing permissions, approvals, Stop control and execution budget. During correction, native controls allow only reads and version-bound repairs of the declared files. Arbitrary commands, sends, browser actions, delegation and unrelated writes are denied. File repair requires native checkpoint custody. A changed preimage is refused. A criterion is data and does not grant a tool or approve an action.

Older reports can include checks that are no longer available. Their saved results remain visible. You can close the task without rerunning it. Start a new task to request a current check.

An independent model quality rubric is represented separately and remains inconclusive when no owner-authorized quality verifier is configured. The producer's own statement that an output looks good cannot satisfy it.

The outcome line beside the task's reply distinguishes criteria met, owner acceptance, unmet criteria, unavailable evidence, budget exhaustion and Stop. Its disclosure contains the checked criteria and immutable evidence identities. Owner-required acceptance names the displayed revision and report digest and rechecks current evidence. File, source, model, criteria or report changes invalidate an older pass. Report-only success never creates owner acceptance.

You can move a checked message in the queue. To change its instructions, cancel it and send a newly reviewed request. Checked messages cannot steer another run or receive steering. A recovered send keeps its original key only with the same message, attachments and criteria. Changing or declining checks makes a new request. Stop clears pending repair permissions without repeating actions.

Close task releases a retained terminal review without rerunning work or resetting accounting. Generic conversation retry, connector delivery and generic recovery cannot replay an outcome task. Restart retains evidence and charges, interrupts active work and keeps earlier passes for review. The producer is never replayed automatically.

The first implementation admits outcomes only on original ordinary owner chat runs through the existing run-admission route. It does not add job or workflow criteria admission, a scheduler or background automatic retries. Selected project revisions, workspace sources and explicitly selected chat evidence are rechecked. Connected or indexed knowledge sources whose exact versions cannot be revalidated leave the outcome in review. No source access is inferred from a criterion.

Owner API operations are an optional `outcome` on session run creation, GET `/api/agents/{agent_id}/runs/{run_id}/outcome`, POST its `/accept` suffix with `{revision, reportSha256}`, and POST its `/close` suffix with `{revision}`. There are at most 16 unresolved outcome roots per profile, 16 criteria per definition and two correction admissions per run. SDK methods are `outcomes.get`, `outcomes.accept` and `outcomes.close`.
