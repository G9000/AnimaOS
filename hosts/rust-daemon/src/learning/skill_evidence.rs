//! Selected procedural evidence. Arbitrary file and tool-result bodies stay out.

use crate::app::SharedDaemonState;
use crate::runs::{ActionReceipt, ActionStatus, RunRecord, RunSource};
use anima_core::skill_learning::safe_learning_excerpt;
use anima_memory::TextAnalyzer;
use serde_json::{json, Value};

pub(crate) fn owner_source(state: &crate::state::DaemonState, run: &RunRecord) -> bool {
    run.system_followup != Some(true)
        && (matches!(run.source, RunSource::Web | RunSource::Api)
            || super::owner_only_connector_chat(state, run))
}

const VERIFICATION_COMMANDS: [&str; 9] = [
    "cargo test",
    "cargo check",
    "cargo fmt",
    "cargo clippy",
    "bun x nx",
    "bun test",
    "npm test",
    "git diff",
    "git status",
];

fn verification_command(command: &str) -> bool {
    VERIFICATION_COMMANDS
        .iter()
        .any(|prefix| command == *prefix || command.starts_with(&format!("{prefix} ")))
}

/// Whether a written step, in any language, contains a known check or some
/// arithmetic. `3-5` and `1/2` are ordinary text, `12 - 1` is not.
pub(super) fn names_operation(step: &str) -> bool {
    let words: Vec<_> = step
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(str::to_lowercase)
        .collect();
    let command = VERIFICATION_COMMANDS.iter().any(|command| {
        let command: Vec<_> = command.split(' ').collect();
        words.windows(command.len()).any(|part| part == command)
    });
    let number = |c: Option<char>| c.is_some_and(|c| c.is_numeric() || "().".contains(c));
    command
        || step.char_indices().any(|(at, sign)| {
            let (before, after) = (&step[..at], &step[at + sign.len_utf8()..]);
            let spaced = before.ends_with(' ') && after.starts_with(' ');
            ("+*%^×÷".contains(sign) || (spaced && "-−/".contains(sign)))
                && number(before.trim_end().chars().last())
                && number(after.trim_start().chars().next())
        })
}

fn numeric_expression(expression: &str) -> bool {
    expression.bytes().any(|b| b.is_ascii_digit())
        && expression
            .chars()
            .all(|c| c.is_ascii_digit() || " +-*/().%^\t".contains(c))
}

pub(super) fn procedure_evidence(receipt: &ActionReceipt) -> Option<Value> {
    if receipt.arguments_truncated {
        return None;
    }
    let args: Value = serde_json::from_str(&receipt.arguments_preview).ok()?;
    fn safe_path(value: &Value) -> Option<&str> {
        value.as_str().filter(|p| {
            !p.is_empty()
                && p.len() < 300
                && !p.to_lowercase().contains(".env")
                && !p.to_lowercase().contains("auth.json")
                && safe_learning_excerpt(p, 300) == *p
        })
    }
    let data = match receipt.name.as_str() {
        "read_file" | "write_file" | "load_skill" => {
            let key = if receipt.name == "load_skill" {
                "name"
            } else {
                "path"
            };
            let arg = if key == "path" {
                args.get("file_path").unwrap_or(&args[key])
            } else {
                &args[key]
            };
            let value = safe_path(arg)?;
            json!({key:value})
        }
        "calculate" => {
            let expression = args["expression"].as_str()?;
            if expression.len() > 256 || !numeric_expression(expression) {
                return None;
            }
            json!({"expression":expression})
        }
        "bash" => {
            let command = args["command"].as_str()?;
            if !verification_command(command)
                || command.len() > 400
                || !command
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || " -_./:\\".contains(c))
                || safe_learning_excerpt(command, 400) != command
                || command.to_lowercase().contains(".env")
                || command.to_lowercase().contains("auth.json")
            {
                return None;
            }
            json!({"command":command})
        }
        _ => return None,
    };
    Some(
        json!({"anchor":format!("receipt:{}",receipt.tool_call_id),"tool":receipt.name,"arguments":data,"status":receipt.status,"meaning":"Selected arguments and tool status only; output/file bodies omitted and whole-task success unverified."}),
    )
}

pub(super) struct ReviewContext {
    pub signal: bool,
    pub skills: Vec<Value>,
    pub diagnosis: super::diagnosis::SkillDiagnosis,
    pub review_only: bool,
}

pub(super) async fn context(state: &SharedDaemonState, run: &RunRecord) -> ReviewContext {
    use super::diagnosis::DiagnosisKind;
    let (owner, root) = {
        let guard = state.read().await;
        (
            owner_source(&guard, run),
            guard.workspace.as_ref().map(|w| w.root_path.clone()),
        )
    };
    let loaded = run.effective_input().skill.is_some()
        || run
            .action_receipts
            .iter()
            .any(|r| r.name == "load_skill" && r.status == ActionStatus::Succeeded);
    let mut result = ReviewContext {
        signal: owner && loaded,
        skills: Vec::new(),
        diagnosis: DiagnosisKind::InsufficientEvidence.explain(),
        review_only: loaded
            || (run.outcome.is_some() && !crate::skills::feedback::output_met(run))
            || run
                .action_receipts
                .iter()
                .any(|r| r.status != ActionStatus::Succeeded),
    };
    let Some(root) = root.filter(|_| owner) else {
        return result;
    };
    let Ok(feedback) = crate::skills::feedback::for_review(state, root.clone(), run).await else {
        result.review_only = true;
        return result;
    };
    let mut diagnosis = feedback.diagnosis;
    result.signal |= !feedback.observations.is_empty();
    result.review_only |= result.signal || diagnosis.kind != DiagnosisKind::InsufficientEvidence;
    let mut words = TextAnalyzer::multilingual().tokenize(&run.effective_input().text);
    words.retain(|word| word.len() >= 4);
    let mut ranked = {
        let guard = state.read().await;
        guard
            .skills
            .records()
            .into_iter()
            .filter_map(|record| {
                if !record.enabled
                    || record.status != crate::skills::SkillStatus::Active
                    || !crate::community_bundles::runnable_skill(&guard, &record.slug)
                {
                    return None;
                }
                let observed: Vec<_> = feedback
                    .observations
                    .iter()
                    .filter(|o| o.skill.slug == record.slug)
                    .collect();
                let description = format!("{} {} {}", record.slug, record.name, record.description)
                    .to_lowercase();
                let score = words
                    .iter()
                    .filter(|word| description.contains(word.as_str()))
                    .count();
                (score > 0 || !observed.is_empty()).then(|| (score, record.clone(), observed))
            })
            .collect::<Vec<_>>()
    };
    // A related package is discovery context. Only a scoped load can be repaired.
    if diagnosis.kind == DiagnosisKind::RepeatableMethod && !ranked.is_empty() {
        diagnosis = DiagnosisKind::Ambiguous.explain();
    }
    ranked.sort_by(|a, b| {
        a.2.is_empty()
            .cmp(&b.2.is_empty())
            .then(b.0.cmp(&a.0))
            .then(a.1.slug.cmp(&b.1.slug))
    });
    for (_, record, observed) in ranked.into_iter().take(2) {
        let (root, slug) = (root.clone(), record.slug.clone());
        let Ok(Ok(Some(package))) = crate::skills::service::blocking(move || {
            crate::skills::package::read_package(&root, &slug)
        })
        .await
        else {
            continue;
        };
        if package.hash() != record.approved_hash {
            continue;
        }
        let Ok(file) = crate::skills::parse_skill_file(&package.bytes) else {
            continue;
        };
        let body = safe_learning_excerpt(&file.body, 1800);
        let used = observed
            .iter()
            .any(|o| !o.stale && o.skill.version == record.approved_hash);
        let versions: Vec<_> = observed.iter().map(|o| &o.skill.version).collect();
        result.skills.push(json!({
            "observedVersions":versions,"staleUse":!used && !versions.is_empty(),
            "slug":record.slug,"name":record.name,"description":record.description,
            "hash":record.approved_hash,"used":used,"body":body,"bodyShortened":body!=file.body
        }));
    }
    if diagnosis.kind == DiagnosisKind::CheckedUse
        && !result.skills.iter().any(|s| s["used"] == true)
    {
        diagnosis = DiagnosisKind::ChangedBase.explain();
    }
    result.signal |= diagnosis.proof.is_some();
    result.diagnosis = diagnosis;
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn an_operation_is_recognized_inside_a_step_in_any_language() {
        for step in [
            "Run `cargo check`.",
            "Ejecuta cargo check, luego guarda.",
            "cargo check を実行する",
            "Calculate 12 + 1.",
            "Hitung 12*3 dulu.",
            "计算 12 - 1",
        ] {
            assert!(names_operation(step), "{step}");
        }
        for step in [
            "Check the cargo before testing it.",
            "Keep 3-5 bullet points and 1/2 page.",
            "Resta los reembolsos.",
            "calculate balance_due = total_sales - refunds",
        ] {
            assert!(!names_operation(step), "{step}");
        }
    }

    fn receipt(tool: &str, args: Value) -> ActionReceipt {
        ActionReceipt {
            tool_call_id: "call-1".into(),
            name: tool.into(),
            status: ActionStatus::Succeeded,
            started_at_ms: 1,
            finished_at_ms: Some(2),
            duration_ms: Some(1),
            arguments_preview: args.to_string(),
            arguments_truncated: false,
            result_preview: Some("PRIVATE FILE BODY".into()),
            result_truncated: false,
            job_artifact: None,
            durability: crate::runs::ActionDurability::Persistent,
        }
    }

    #[test]
    fn skill_learning_selected_evidence_omits_payloads_secrets_and_shell_programs() {
        let file = receipt(
            "write_file",
            json!({"path":"reports/result.json", "content":"PRIVATE INPUT PAYLOAD"}),
        );
        let evidence = procedure_evidence(&file).unwrap().to_string();
        assert!(evidence.contains("reports/result.json"));
        assert!(!evidence.contains("PRIVATE"));
        assert!(procedure_evidence(&receipt("read_file", json!({"path":".env.local"}))).is_none());
        for command in [
            "cargo test && echo secret",
            "bun x nx test --token=private",
            "python -c private",
            "git diff\ncat auth.json",
            "git diff --name-only .env",
        ] {
            assert!(
                procedure_evidence(&receipt("bash", json!({"command":command}))).is_none(),
                "{command}"
            );
        }
        assert!(procedure_evidence(&receipt(
            "bash",
            json!({"command":"cargo test -p anima-core"})
        ))
        .is_some());
        let mut truncated = file;
        truncated.arguments_truncated = true;
        assert!(procedure_evidence(&truncated).is_none());
    }
}
