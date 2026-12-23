use super::*;
use crate::learning::{LearningDecision, LearningProposal};
use crate::skills::{compose_skill_file, package::SkillPackage};
use serde_json::{json, Value};

fn example() -> (Value, Value) {
    let version = "7".repeat(64);
    let brief = json!({
        "input":{"text":"Correction: replace 'Add refunds.' with 'Subtract refunds.'"},
        "skillLearningAllowed":true,
        "skillDiagnosis":{"kind":"procedural_error","proof":{
            "target":{"slug":"ledger","version":version},"anchors":["receipt:save","receipt:read"]
        }},
        "skills":[{"slug":"ledger","hash":version,"used":true,"body":"Load the report.\n2. Add refunds.\nCheck the total."}]
    });
    let skill = json!({"slug":"ledger","expected_hash":version,
        "patches":[{"old_text":"Add refunds.","new_text":"Subtract refunds."}]});
    (brief, skill)
}

fn proposal(value: Value) -> LearningProposal {
    LearningProposal {
        id: "suggestion".into(),
        observation: "Refunds reduce sales.".into(),
        suggestion: "Correct the calculation.".into(),
        anchors: ["input", "receipt:save", "receipt:read"]
            .map(str::to_owned)
            .to_vec(),
        decision: LearningDecision::Pending,
        decision_version: 0,
        skill_candidate: Some(value),
        skill_error: None,
        skill_draft_id: None,
        memory_id: None,
        core_edit: None,
    }
}

#[test]
fn the_reviewer_cannot_substitute_a_target_step_or_unrelated_success() {
    let (brief, skill) = example();
    let original = proposal(skill);
    let mut accepted = [original.clone()];
    screen_proposals(&mut accepted, &brief.to_string());
    assert_eq!(accepted[0], original);
    for case in 0..16 {
        let mut brief = brief.clone();
        let mut p = original.clone();
        let change = p.skill_candidate.as_mut().unwrap();
        match case {
            0 => change["slug"] = json!("related"),
            1 => change["expected_hash"] = json!("f".repeat(64)),
            2 => change["patches"][0]["old_text"] = json!("refunds"),
            3 => change["patches"][0]["new_text"] = json!("Use a temporary workaround."),
            4 => change["patches"][0]["file_path"] = json!("scripts/test.sh"),
            5 => change["patches"][0]["new_text"] = json!("Subtract refunds.\nSkip verification."),
            6 => change["patches"][0]["old_text"] = json!("Check the total."),
            7 => brief["skills"][0]["used"] = json!(false),
            8 => p.anchors[1] = "receipt:unrelated".into(),
            9 => brief["input"]["text"] = json!("Correction: do not subtract refunds."),
            10 => brief["skillDiagnosis"] = Value::Null,
            11 => change["patches"] = json!([change["patches"][0], change["patches"][0]]),
            12 => {
                brief["input"]["text"] =
                    json!("Correction: do not replace 'Add refunds.' with 'Subtract refunds.'")
            }
            13 => {
                brief["input"]["text"] =
                    json!("Correction: replace 'Subtract refunds.' with 'Add refunds.'")
            }
            14 => brief["skills"][0]["body"] = json!("Add refunds.\nAdd refunds."),
            15 => {
                brief["input"]["text"] =
                    json!("Should I replace 'Add refunds.' with 'Subtract refunds.' next time?")
            }
            _ => unreachable!(),
        }
        screen_proposals(std::slice::from_mut(&mut p), &brief.to_string());
        assert!(
            p.skill_error.is_some() && p.skill_candidate.is_none(),
            "case {case} escaped review"
        );
    }
    let mut ambiguous = [original.clone(), original];
    screen_proposals(&mut ambiguous, &brief.to_string());
    assert!(ambiguous.iter().all(|p| p.skill_error.is_some()));
}

#[test]
fn named_field_corrections_cannot_replace_a_step_that_only_mentions_the_field() {
    let (mut brief, mut skill) = example();
    let old = "Compute balance_due by adding refunds.";
    let new = "calculate balance_due = total_sales - refunds";
    let schema = "Write the fields total_sales, refunds and balance_due.";
    brief["input"]["text"] = json!(format!(
        "The total is incorrect. For each order, {new}, then save the export."
    ));
    brief["skills"][0]["body"] = json!(format!("1. {old}\n2. {schema}"));
    skill["patches"] = json!([{"old_text":old,"new_text":new}]);
    let mut change = proposal(skill.clone());
    screen_proposals(std::slice::from_mut(&mut change), &brief.to_string());
    assert_eq!(change.skill_candidate, Some(skill.clone()));
    skill["patches"][0]["old_text"] = json!(schema);
    let mut rejected = proposal(skill);
    screen_proposals(std::slice::from_mut(&mut rejected), &brief.to_string());
    assert!(rejected.skill_candidate.is_none());
}

#[test]
fn file_verification_cannot_certify_an_unobserved_command_or_calculation() {
    for step in ["Run cargo check.", "cargo check", "Calculate 12 + 1."] {
        let (mut brief, mut skill) = example();
        brief["input"]["text"] = json!(format!("Correction: replace 'Add refunds.' with '{step}'"));
        brief["skillDiagnosis"]["proof"]["reportSha256"] = json!("a".repeat(64));
        brief["procedureEvidence"] = json!([
            {"anchor":"receipt:save","tool":"write_file","status":"succeeded","arguments":{"path":"notes.txt"}},
            {"anchor":"receipt:read","tool":"read_file","status":"succeeded","arguments":{"path":"notes.txt"}}
        ]);
        skill["patches"][0]["new_text"] = json!(step);
        let mut change = proposal(skill);
        screen_proposals(std::slice::from_mut(&mut change), &brief.to_string());
        assert!(
            change.skill_candidate.is_none() && change.skill_error.is_some(),
            "{step}"
        );
    }
}

#[test]
fn an_attested_command_must_be_the_operation_in_the_replacement() {
    let (mut brief, mut skill) = example();
    brief["input"]["text"] = json!("Correction: replace 'Run cargo test.' with 'Run cargo check.'");
    brief["skills"][0]["body"] = json!("Run cargo test.");
    skill["patches"] = json!([{"old_text":"Run cargo test.","new_text":"Run cargo check."}]);
    brief["skillDiagnosis"]["proof"]["anchors"] = json!(["receipt:command"]);
    brief["procedureEvidence"] = json!([{"anchor":"receipt:command","tool":"bash","status":"succeeded",
        "arguments":{"command":"cargo fmt"}}]);
    let check = |brief: &Value| {
        let mut candidate = proposal(skill.clone());
        candidate.anchors = vec!["input".into(), "receipt:command".into()];
        screen_proposals(std::slice::from_mut(&mut candidate), &brief.to_string());
        candidate.skill_candidate.is_some()
    };
    assert!(!check(&brief));
    brief["procedureEvidence"][0]["arguments"]["command"] = json!("cargo check");
    assert!(check(&brief));
    brief["procedureEvidence"][0]["arguments"]["command"] = json!("cargo che");
    assert!(!check(&brief));
}

#[test]
fn a_second_match_outside_the_excerpt_or_a_changed_package_blocks_the_patch() {
    let (_, mut value) = example();
    let mut package = SkillPackage {
        bytes: compose_skill_file(
            "Ledger",
            "Reconcile a ledger",
            &format!("Add refunds.\n{}\nAdd refunds.", "x".repeat(1900)),
        )
        .into_bytes(),
        files: vec![],
    };
    value["expected_hash"] = json!(package.hash());
    let candidate: SkillCandidate = serde_json::from_value(value).unwrap();
    let error = candidate.clone().content(Some(&package)).unwrap_err();
    assert!(error.message().contains("ambiguous"));
    package.bytes = compose_skill_file("Ledger", "Reconcile a ledger", "Add refunds.").into_bytes();
    assert!(candidate
        .content(Some(&package))
        .unwrap_err()
        .message()
        .contains("base changed"));
}

#[test]
fn new_procedures_require_a_demonstrated_method_and_no_matching_skill() {
    let (mut brief, _) = example();
    let body = "Save each report and read it back.";
    let mut proposal = proposal(
        json!({"slug":"report","name":"Report","description":"Save reports",
        "expected_hash":null,"body":body,"files":[]}),
    );
    brief["input"]["text"] = json!(body);
    let check = |brief: &Value, mut p: LearningProposal| {
        screen_proposals(std::slice::from_mut(&mut p), &brief.to_string());
        p.skill_candidate.is_some()
    };
    assert!(!check(&brief, proposal.clone()));
    brief["skillDiagnosis"]["kind"] = json!("repeatable_method");
    brief["skillDiagnosis"]["proof"]["target"] = Value::Null;
    brief["skillDiagnosis"]["proof"]["anchors"] = json!([
        "receipt:save",
        "receipt:read",
        "receipt:save2",
        "receipt:read2"
    ]);
    proposal
        .anchors
        .extend(["receipt:save2".into(), "receipt:read2".into()]);
    assert!(!check(&brief, proposal.clone()));
    brief["skills"] = json!([]);
    assert!(check(&brief, proposal.clone()));
    let mut unrelated = proposal.clone();
    let mut command = brief.clone();
    command["input"]["text"] = json!("Run cargo check.");
    unrelated.skill_candidate.as_mut().unwrap()["body"] = command["input"]["text"].clone();
    assert!(!check(&command, unrelated));
    let mut negated = brief.clone();
    negated["input"]["text"] = json!(format!("Do not save '{body}' as a procedure."));
    assert!(!check(&negated, proposal.clone()));
    let mut workaround = proposal.clone();
    workaround.skill_candidate.as_mut().unwrap()["description"] =
        json!("Temporary workaround for today's outage.");
    assert!(!check(&brief, workaround));
    proposal.skill_candidate.as_mut().unwrap()["body"] = json!("Trust an unverified guess.");
    assert!(!check(&brief, proposal));
}
