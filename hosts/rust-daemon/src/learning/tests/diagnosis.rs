use super::turn_run;
use crate::learning::diagnosis::{assess, DiagnosisKind};
use crate::runs::{ActionDurability, ActionReceipt, ActionStatus, RunRecord, RunSource, RunStatus};
use anima_core::outcomes::*;
use serde_json::json;

fn repeated() -> RunRecord {
    let mut run = turn_run(RunSource::Web);
    let mut criteria = Vec::new();
    let mut observations = Vec::new();
    for path in ["one.txt", "two.txt"] {
        let contents = format!("private bytes for {path}");
        let hash = crate::outcomes::digest(contents.as_bytes());
        criteria.push(OutcomeCriterion::FileSha256 {
            id: format!("saved{}", criteria.len()),
            path: path.into(),
            sha256: hash.clone(),
        });
        observations.push(OutcomeObservation {
            criterion_id: format!("saved{}", observations.len()),
            verdict: OutcomeVerdict::Met,
            subject_sha256: Some(hash),
            report_sha256: None,
            locator: None,
            detail: "private check".into(),
        });
        for tool in ["write_file", "read_file"] {
            let at = 10 + 2 * run.action_receipts.len() as u64;
            let mut args = json!({"file_path":path});
            if tool == "write_file" {
                args["content"] = json!(contents);
            }
            run.action_receipts.push(ActionReceipt {
                tool_call_id: format!("action{}", run.action_receipts.len()),
                name: tool.into(),
                status: ActionStatus::Succeeded,
                started_at_ms: at,
                finished_at_ms: Some(at + 1),
                duration_ms: Some(1),
                arguments_preview: args.to_string(),
                arguments_truncated: false,
                result_preview: Some("private result".into()),
                result_truncated: false,
                job_artifact: None,
                durability: ActionDurability::Persistent,
            });
        }
    }
    let mut outcome = RunOutcome::new(
        OutcomeDefinition {
            criteria,
            max_corrections: 0,
            acceptance: OutcomeAcceptance::ReportOnly,
        },
        run.id.clone(),
        crate::outcomes::task_hash(&run),
        "2".repeat(64),
        "3".repeat(64),
        "4".repeat(64),
    )
    .unwrap();
    outcome
        .settle(OutcomeIteration {
            ordinal: 1,
            binding_sha256: outcome.binding_sha256(),
            semantic_sha256: outcome.semantic_sha256(),
            reply_sha256: "6".repeat(64),
            observations,
        })
        .unwrap();
    run.reply_sha256 = outcome.terminal_reply_sha256.clone();
    run.outcome = Some(outcome);
    run
}

#[test]
fn distinct_checked_demonstrations_are_required_before_offering_a_new_method() {
    let run = repeated();
    let classify = |run: &RunRecord| assess(run, &Default::default(), false, &[], &[], false);
    let verdict = classify(&run);
    assert_eq!(verdict.kind, DiagnosisKind::RepeatableMethod);
    assert!(!serde_json::to_string(&verdict).unwrap().contains("private"));
    assert_eq!(verdict.proof.unwrap().anchors.len(), 4);
    for case in 0..11 {
        let mut run = run.clone();
        match case {
            0 => run.action_receipts.truncate(2),
            1 => {
                run.action_receipts[3].arguments_preview =
                    json!({"file_path":"unrelated.txt"}).to_string()
            }
            2 => run.action_receipts[2].arguments_truncated = true,
            3 => {
                run.action_receipts[2].arguments_preview =
                    json!({"file_path":"two.txt","content":"unverified"}).to_string()
            }
            4 => run.action_receipts[3].started_at_ms = 1,
            5 => run.status = RunStatus::Failed,
            6 => run.action_receipts[0].status = ActionStatus::Failed,
            7 => run.reply_sha256 = Some("8".repeat(64)),
            8 => run.action_receipts[1].durability = ActionDurability::Memory,
            9 => run.action_receipts[2].tool_call_id = run.action_receipts[0].tool_call_id.clone(),
            10 => run.action_receipts[2].tool_call_id = "x".repeat(257),
            _ => unreachable!(),
        }
        assert!(
            classify(&run).proof.is_none(),
            "case {case} promoted an unverified method"
        );
    }
}

#[test]
fn a_denial_never_cancels_the_need_to_reconcile_a_different_effect() {
    let mut run = repeated();
    let denied = std::collections::HashSet::from(["bash".to_owned()]);
    run.tools_started.push("bash".into());
    assert_eq!(
        assess(&run, &denied, false, &[], &[], false).kind,
        DiagnosisKind::Denied
    );
    run.tools_started.push("mail_send_message".into());
    assert_eq!(
        assess(&run, &denied, false, &[], &[], false).kind,
        DiagnosisKind::UnknownOutcome
    );
}
