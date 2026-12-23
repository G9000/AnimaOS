//! The reviewer selects a candidate. Only the daemon can establish its evidence.
use super::{invalid, normalize, SkillCandidate, SkillError};
use crate::learning::diagnosis::{operation, temporary};
use crate::learning::skill_evidence::{numeric_expression, verification_command};
use crate::learning::{LearningProposal, LearningReviewRecord};

#[cfg(test)]
mod tests;

pub(in crate::learning) fn screen_proposals(proposals: &mut [LearningProposal], brief: &str) {
    let brief: serde_json::Value = serde_json::from_str(brief).unwrap_or_default();
    let multiple = proposals
        .iter()
        .filter(|p| p.skill_candidate.is_some())
        .count()
        > 1;
    for proposal in proposals {
        let Some(value) = proposal.skill_candidate.as_ref() else {
            continue;
        };
        let check = if multiple {
            Err(invalid(
                "Multiple suggested changes require review before drafting",
            ))
        } else {
            serde_json::from_value::<SkillCandidate>(value.clone())
                .map_err(|_| invalid("Invalid skill candidate"))
                .and_then(|candidate| supported(&brief, &candidate, &proposal.anchors))
        };
        if let Err(reason) = check {
            proposal.skill_error = Some(crate::learning::evidence::bounded_text(
                &reason.message(),
                512,
            ));
            proposal.skill_candidate = None;
        }
    }
}

pub(in crate::learning) fn still_supported(
    review: &LearningReviewRecord,
    proposal: &LearningProposal,
    fresh: &str,
) -> Result<(), SkillError> {
    let Some(value) = &proposal.skill_candidate else {
        return Ok(());
    };
    let captured: serde_json::Value =
        serde_json::from_str(&review.evidence_brief).unwrap_or_default();
    let current: serde_json::Value = serde_json::from_str(fresh).unwrap_or_default();
    if captured["skillDiagnosis"] != current["skillDiagnosis"] || proposal.skill_error.is_some() {
        return Err(SkillError::conflict(
            "Skill evidence or owner feedback changed. Review again.",
        ));
    }
    let candidate = serde_json::from_value::<SkillCandidate>(value.clone())
        .map_err(|_| invalid("Invalid skill candidate"))?;
    supported(&captured, &candidate, &proposal.anchors)?;
    supported(&current, &candidate, &proposal.anchors)
}

/// Keep the historical parser permissive enough to restore old reviews. Only
/// freshly diagnosed evidence can authorize a new handoff.
fn supported(
    brief: &serde_json::Value,
    candidate: &SkillCandidate,
    anchors: &[String],
) -> Result<(), SkillError> {
    let diagnosis = &brief["skillDiagnosis"];
    let proof = &diagnosis["proof"];
    if brief["skillLearningAllowed"] != true || !proof.is_object() {
        return Err(SkillError::conflict(
            diagnosis["reason"]
                .as_str()
                .unwrap_or("No current diagnosis supports a skill change"),
        ));
    }
    if !anchors.iter().any(|a| a == "input")
        || !proof["anchors"].as_array().is_some_and(|expected| {
            !expected.is_empty()
                && expected
                    .iter()
                    .all(|anchor| anchors.iter().any(|a| anchor.as_str() == Some(a.as_str())))
        })
    {
        return Err(invalid(
            "Cite the owner input and the demonstrated procedure's receipts",
        ));
    }
    let input = brief["input"]["text"].as_str().unwrap_or_default();
    if brief["input"]["shortened"] == true || temporary(input) {
        return Err(invalid(
            "Review the complete owner instruction before drafting",
        ));
    }
    if let Some(hash) = &candidate.expected_hash {
        if diagnosis["kind"] != "procedural_error"
            || proof["target"]["slug"] != candidate.slug
            || proof["target"]["version"] != *hash
        {
            return Err(SkillError::conflict(
                "Repair requires the exact observed skill version",
            ));
        }
        let supplied = brief["skills"]
            .as_array()
            .and_then(|skills| {
                skills.iter().find(|s| {
                    s["used"] == true && s["slug"] == candidate.slug && s["hash"] == *hash
                })
            })
            .and_then(|s| s["body"].as_str())
            .ok_or_else(|| invalid("The observed procedure was not supplied for this review"))?;
        let [patch] = candidate.patches.as_slice() else {
            return Err(invalid(
                "A repair must quote one unique faulty step for review",
            ));
        };
        if candidate.name.is_some()
            || candidate.description.is_some()
            || patch.file_path.is_some()
            || !whole_step(supplied, &patch.old_text)
            || supplied.find(&patch.old_text) != supplied.rfind(&patch.old_text)
            || !simple_step(&patch.new_text)
            || patch.new_text.contains(&patch.old_text)
        {
            return Err(invalid(
                "Replace one complete step, preserving all other instructions and files",
            ));
        }
        let (prefix, old) = instruction(&patch.old_text);
        let (new_prefix, new) = instruction(&patch.new_text);
        if prefix != new_prefix
            || normalize(old) == normalize(new)
            || !corrects_step(input, old, new)
        {
            return Err(invalid(
                "The replacement must quote the owner's correction and preserve list markers",
            ));
        }
        if let Some([anchor]) = proof["anchors"].as_array().map(Vec::as_slice) {
            let command = brief["procedureEvidence"]
                .as_array()
                .and_then(|actions| {
                    actions
                        .iter()
                        .find(|a| a["anchor"] == *anchor && a["status"] == "succeeded")
                })
                .and_then(operation);
            let action = new.strip_suffix('.').unwrap_or(new);
            if !command.is_some_and(|text| {
                action.strip_suffix(text).is_some_and(|prefix| {
                    matches!(
                        prefix.to_ascii_lowercase().as_str(),
                        "" | "run " | "calculate " | "execute "
                    )
                })
            }) {
                return Err(invalid(
                    "The quoted correction does not include the demonstrated operation",
                ));
            }
        } else if requires_operation(new) {
            return Err(invalid(
                "Checking a file does not demonstrate a command or calculation",
            ));
        }
    } else {
        if diagnosis["kind"] != "repeatable_method"
            || !proof["target"].is_null()
            || !brief["skills"].as_array().is_some_and(Vec::is_empty)
            || candidate
                .files
                .as_ref()
                .is_some_and(|files| !files.is_empty())
        {
            return Err(invalid(
                "A new draft requires a repeated, checked method with no fitting skill",
            ));
        }
        let body = candidate.body.as_deref().unwrap_or_default();
        if !owner_instruction(input, body)
            || body.lines().any(requires_operation)
            || temporary(&candidate.slug)
            || candidate.name.as_deref().is_some_and(temporary)
            || candidate.description.as_deref().is_some_and(temporary)
        {
            return Err(invalid(
                "A new procedure must be grounded in the demonstrated owner instructions",
            ));
        }
    }
    Ok(())
}

fn requires_operation(step: &str) -> bool {
    let step = instruction(step.trim())
        .1
        .trim()
        .trim_end_matches('.')
        .trim_matches('`')
        .to_ascii_lowercase();
    let expression = step
        .strip_prefix("calculate ")
        .or_else(|| step.strip_prefix("compute "))
        .unwrap_or(&step);
    step.starts_with("run ")
        || step.starts_with("execute ")
        || verification_command(&step)
        || numeric_expression(expression.trim_matches('`'))
}

fn simple_step(text: &str) -> bool {
    !text.trim().is_empty()
        && text == text.trim()
        && !text.contains(['\n', '\r'])
        && !text.starts_with('#')
        && text.len() <= 512
        && anima_core::skill_learning::safe_learning_excerpt(text, 512) == text
}

fn instruction(step: &str) -> (&str, &str) {
    if let Some((marker, text)) = step.split_once(' ') {
        if matches!(marker, "-" | "*" | "+")
            || marker
                .strip_suffix(['.', ')'])
                .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
        {
            return (marker, text);
        }
    }
    ("", step)
}

fn owner_instruction(input: &str, procedure: &str) -> bool {
    let procedure = procedure.trim().trim_end_matches('.');
    if procedure.is_empty() || procedure.contains("[redacted sensitive line]") {
        return false;
    }
    let matches = |phrase: &str| {
        phrase
            .strip_prefix("Correction: ")
            .unwrap_or(phrase)
            .trim()
            .trim_end_matches('.')
            == procedure
    };
    input.lines().any(|line| {
        matches(line)
            || line
                .split(". ")
                .any(|sentence| matches(sentence) || sentence.split(", ").any(matches))
    })
}

fn corrects_step(input: &str, old: &str, new: &str) -> bool {
    if input.contains('?') || new.contains("[redacted sensitive line]") {
        return false;
    }
    // Two quotations alone do not specify which instruction the owner wants.
    let directive = input.trim_start();
    let directive = directive
        .strip_prefix("Correction:")
        .unwrap_or(directive)
        .trim_start();
    if let Some(pair) = directive
        .strip_prefix("replace ")
        .or_else(|| directive.strip_prefix("Replace "))
    {
        return ['\'', '"', '`'].iter().any(|q| {
            pair.strip_prefix(&format!("{q}{old}{q} with {q}{new}{q}"))
                .is_some_and(|tail| tail.is_empty() || tail.starts_with(['.', ' ', '\n']))
        });
    }
    // An explicit assignment can also identify the field being corrected.
    // A field mentioned elsewhere (for example in the output schema) cannot.
    let Some((lhs, rhs)) = new.split_once(" = ") else {
        return false;
    };
    let mut words = lhs.split_whitespace();
    let (Some(verb), Some(field), None) = (words.next(), words.next(), words.next()) else {
        return false;
    };
    let assignment = |word: &str| {
        matches!(
            word.to_ascii_lowercase().as_str(),
            "compute" | "calculate" | "set"
        )
    };
    let mut existing = old.split_whitespace();
    assignment(verb)
        && !rhs.trim().is_empty()
        && existing.next().is_some_and(assignment)
        && existing.next() == Some(field)
        && owner_instruction(input, new)
}

pub(super) fn whole_step(body: &str, old: &str) -> bool {
    simple_step(old)
        && body.lines().any(|line| {
            let line = line.trim();
            old == line || instruction(line).1 == old
        })
}
