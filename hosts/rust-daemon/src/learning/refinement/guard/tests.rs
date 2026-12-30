use super::*;
use crate::learning::{LearningDecision, LearningProposal};
use crate::skills::{compose_skill_file, package::SkillPackage};
use serde_json::{json, Value};

fn example() -> (Value, Value) {
    let version = "7".repeat(64);
    let brief = json!({
        "input":{"text":"Correction: replace 'Add refunds.' with 'Subtract refunds.'"},
        "skillLearningAllowed":true,
        "skillDiagnosis":{"kind":"checked_use","proof":{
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
        needs_owner: true,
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
    for case in 0..13 {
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
            12 => brief["skills"][0]["body"] = json!("Add refunds.\nAdd refunds."),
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

/// Only the reviewer can tell a correction from a question, a refusal or the
/// opposite change. The daemon never fills in an answer it left out.
#[test]
fn a_change_needs_the_reviewer_to_read_a_lasting_correction() {
    let (_, repair) = example();
    let new = json!({"slug":"report","expected_hash":null});
    for (skill, correction, lasting, accepted) in [
        (&repair, Some(true), Some(true), true),
        (&repair, Some(false), Some(true), false),
        (&repair, None, Some(true), false),
        (&repair, Some(true), Some(false), false),
        (&repair, Some(true), None, false),
        (&new, Some(false), Some(true), true),
        (&new, None, Some(true), true),
        (&new, Some(false), None, false),
    ] {
        assert_eq!(
            judged(skill, correction, lasting).is_ok(),
            accepted,
            "{correction:?} {lasting:?}"
        );
    }
}

#[test]
fn a_correction_in_any_language_must_quote_the_step_word_for_word() {
    // (message, drafted, clear enough for Free mode to apply)
    for (input, drafted, clear) in [
        (
            "Use 'Subtract refunds.' instead of 'Add refunds.'",
            true,
            true,
        ),
        (
            "Ganti “Add refunds.” dengan “Subtract refunds.”",
            true,
            true,
        ),
        (
            "「Add refunds.」を「Subtract refunds.」に直してください。",
            true,
            true,
        ),
        ("把“Add refunds.”改成“Subtract refunds.”。", true, true),
        ("استبدل «Add refunds.» بـ «Subtract refunds.»", true, true),
        ("That total was wrong. Subtract refunds.", true, false),
        ("Mali iyon:\n- Subtract refunds.\nSalamat", true, false),
        (
            "¿Cambio 'Add refunds.' por 'Subtract refunds.'?",
            true,
            false,
        ),
        (
            "「Add refunds.」を「Subtract refunds.」にしますか？",
            true,
            false,
        ),
        ("Please Subtract refunds. only on Mondays", false, false),
        ("Subtract refunds weekly.", false, false),
        ("Open Subtract refunds.txt", false, false),
        ("Resta los reembolsos.", false, false),
        (
            "'Check the total.' should be 'Subtract refunds.'",
            false,
            false,
        ),
    ] {
        let (mut brief, skill) = example();
        brief["input"]["text"] = json!(input);
        brief["skillDiagnosis"]["proof"]["reportSha256"] = json!("a".repeat(64));
        let mut change = [proposal(skill)];
        screen_proposals(&mut change, &brief.to_string());
        assert_eq!(change[0].skill_candidate.is_some(), drafted, "{input}");
        assert_eq!(
            can_activate(&brief.to_string(), &change[0]),
            clear,
            "{input}"
        );
        // The owner's own word without a checked output waits too.
        brief["skillDiagnosis"]["proof"]["reportSha256"] = Value::Null;
        assert!(!can_activate(&brief.to_string(), &change[0]), "{input}");
    }
    // A skill written in another language works the same way.
    for (old, new, input) in [
        (
            "返金を足す。",
            "返金を引く。",
            "「返金を足す。」ではなく「返金を引く。」が正しいです。",
        ),
        (
            "Suma los reembolsos.",
            "Resta los reembolsos.",
            "Cambia \"Suma los reembolsos\" por \"Resta los reembolsos\".",
        ),
        (
            "Прибавь возвраты.",
            "Вычти возвраты.",
            "Вместо «Прибавь возвраты» пиши «Вычти возвраты».",
        ),
    ] {
        let (mut brief, mut skill) = example();
        brief["input"]["text"] = json!(input);
        brief["skills"][0]["body"] = json!(format!("1. {old}\n2. Check the total."));
        brief["skillDiagnosis"]["proof"]["reportSha256"] = json!("a".repeat(64));
        skill["patches"] = json!([{"old_text":old,"new_text":new}]);
        let mut change = [proposal(skill)];
        screen_proposals(&mut change, &brief.to_string());
        assert_eq!(change[0].skill_error, None, "{input}");
        assert!(can_activate(&brief.to_string(), &change[0]), "{input}");
    }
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
    brief["skillDiagnosis"]["proof"]["reportSha256"] = json!("a".repeat(64));
    assert!(can_activate(&brief.to_string(), &change));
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
    brief["procedureEvidence"][0]["arguments"]["command"] = json!("cargo check");
    for (input, supported) in [
        (
            "Ganti 'Run cargo test.' dengan 'Jalankan cargo check.'",
            true,
        ),
        ("「Run cargo test.」を「cargo checkを実行する」に", true),
        (
            "Replace 'Run cargo test.' with 'Run cargo check --release.'",
            false,
        ),
        (
            "Replace 'Run cargo test.' with 'Run cargo check, then git status.'",
            false,
        ),
        ("Replace 'Run cargo test.' with 'Run cargo checks.'", false),
    ] {
        let step = input
            .rsplit(['\'', '「'])
            .find(|part| part.contains("cargo"))
            .unwrap();
        let step = step.split('」').next().unwrap();
        let (mut brief, mut candidate) = (brief.clone(), skill.clone());
        brief["input"]["text"] = json!(input);
        candidate["patches"][0]["new_text"] = json!(step);
        let mut change = proposal(candidate);
        change.anchors = vec!["input".into(), "receipt:command".into()];
        screen_proposals(std::slice::from_mut(&mut change), &brief.to_string());
        assert_eq!(change.skill_candidate.is_some(), supported, "{step}");
    }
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
    proposal.skill_candidate.as_mut().unwrap()["body"] = json!("Trust an unverified guess.");
    assert!(!check(&brief, proposal));
}
