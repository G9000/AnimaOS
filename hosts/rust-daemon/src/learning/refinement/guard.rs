//! The reviewer reads what the owner meant. The daemon checks what it can prove
//! in any language: exact words, the named step and the recorded work.
use super::{invalid, normalize, SkillCandidate, SkillError};
use crate::learning::diagnosis::operation;
use crate::learning::skill_evidence::names_operation;
use crate::learning::{LearningProposal, LearningReviewRecord};

#[cfg(test)]
mod tests;

/// The reviewer's reading of the owner. An answer it left out counts as no.
pub(in crate::learning) fn judged(
    skill: &serde_json::Value,
    correction: Option<bool>,
    lasting: Option<bool>,
) -> Result<(), &'static str> {
    if lasting != Some(true) {
        return Err("The reviewer did not read this as a lasting change");
    }
    if !skill["expected_hash"].is_null() && correction != Some(true) {
        return Err("The reviewer did not read a correction from the owner");
    }
    Ok(())
}

/// Free mode applies a repair by itself only for work with a checked output,
/// when the owner made clear which one step to change and asked no question.
/// Anything else stays a draft for the owner.
pub(in crate::learning) fn can_activate(brief: &str, proposal: &LearningProposal) -> bool {
    let brief: serde_json::Value = serde_json::from_str(brief).unwrap_or_default();
    let Some(candidate) = proposal
        .skill_candidate
        .as_ref()
        .and_then(|value| serde_json::from_value::<SkillCandidate>(value.clone()).ok())
    else {
        return false;
    };
    let ([patch], Some(body)) = (
        candidate.patches.as_slice(),
        observed_body(&brief, &candidate),
    ) else {
        return false;
    };
    let input = brief["input"]["text"].as_str().unwrap_or_default();
    brief["skillDiagnosis"]["kind"] == "checked_use"
        && brief["skillDiagnosis"]["proof"]["reportSha256"].is_string()
        && !input.contains(QUESTION_MARKS)
        && named_steps(input, body, instruction(&patch.new_text).1)
            == [instruction(&patch.old_text).1]
}

/// The skill text the reviewed run used, as shown to the reviewer.
fn observed_body<'a>(brief: &'a serde_json::Value, candidate: &SkillCandidate) -> Option<&'a str> {
    let hash = candidate.expected_hash.as_ref()?;
    brief["skills"]
        .as_array()?
        .iter()
        .find(|s| s["used"] == true && s["slug"] == candidate.slug && s["hash"] == *hash)?["body"]
        .as_str()
}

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
    if brief["input"]["shortened"] == true {
        return Err(invalid(
            "Review the complete owner instruction before drafting",
        ));
    }
    if let Some(hash) = &candidate.expected_hash {
        if diagnosis["kind"] != "checked_use"
            || proof["target"]["slug"] != candidate.slug
            || proof["target"]["version"] != *hash
        {
            return Err(SkillError::conflict(
                "Repair requires the exact observed skill version",
            ));
        }
        let supplied = observed_body(brief, candidate)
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
            || !owner_wrote(input, new, true)
        {
            return Err(invalid(
                "The replacement must quote the owner's correction and preserve list markers",
            ));
        }
        let named = named_steps(input, supplied, new);
        if !named.is_empty() && !named.contains(&old) {
            return Err(invalid("The owner named a different step"));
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
            if !command.is_some_and(|text| asks_only_for(new, text)) {
                return Err(invalid(
                    "The quoted correction does not include the demonstrated operation",
                ));
            }
        } else if names_operation(new) {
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
        if !owner_wrote(input, body, false) || body.lines().any(names_operation) {
            return Err(invalid(
                "A new procedure must be grounded in the demonstrated owner instructions",
            ));
        }
    }
    Ok(())
}

/// Whether a step contains exactly this command or calculation. No other
/// operation, number or option may sit beside it.
fn asks_only_for(step: &str, operation: &str) -> bool {
    let part = |c: char| c.is_ascii_alphanumeric() || "_-/\\".contains(c);
    step.match_indices(operation).any(|(at, _)| {
        let (before, after) = (&step[..at], &step[at + operation.len()..]);
        let mut next = after.chars();
        let joined = match next.next() {
            Some('.') => next.next().is_some_and(part),
            Some(c) => part(c),
            None => false,
        };
        !joined
            && !before.ends_with(|c| part(c) || c == '.')
            && [before, after].into_iter().all(|rest| {
                !names_operation(rest)
                    && !rest.contains(char::is_numeric)
                    && !rest.split_whitespace().any(|word| word.starts_with('-'))
            })
    })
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

const QUESTION_MARKS: [char; 7] = [
    '?', '\u{37e}', '\u{55e}', '\u{61f}', '\u{1367}', '\u{2e2e}', '\u{ff1f}',
];
const QUOTES: &str = "'\"`‘’‚“”„«»‹›「」『』《》";
/// Marks that end a clause when a space, a quote or the end of the line follows.
const CLAUSE_MARKS: &str = ".,:;!?…।؟،؛";
/// The same for scripts that put no space after them.
const WIDE_MARKS: &str = "。、，：；！？｡､．";

/// Whether the owner wrote this step as a clause of its own, word for word.
/// Part of a longer clause proves nothing: it may be negated or conditional.
fn owner_wrote(input: &str, step: &str, quoted: bool) -> bool {
    let end = |c: char| CLAUSE_MARKS.contains(c) || WIDE_MARKS.contains(c);
    let step = step.trim().trim_end_matches(end);
    if step.is_empty() || step.contains("[redacted sensitive line]") {
        return false;
    }
    let quote = |c: char| quoted && QUOTES.contains(c);
    let blank = |c: char| c == ' ' || c == '\t';
    input.match_indices(step).any(|(at, _)| {
        let (before, after) = (&input[..at], &input[at + step.len()..]);
        let lead = before.trim_end_matches(blank);
        let line = lead.rsplit('\n').next().unwrap_or_default().trim_start();
        let opens = matches!(line, "" | "-" | "*" | "+" | "•")
            || lead.ends_with(|c| {
                quote(c)
                    || WIDE_MARKS.contains(c)
                    || (CLAUSE_MARKS.contains(c) && lead.len() < before.len())
            });
        let mut next = after.chars();
        let closes = after
            .trim_start_matches(blank)
            .chars()
            .next()
            .is_none_or(|c| c == '\n' || c == '\r')
            || next.next().is_some_and(|c| {
                quote(c)
                    || WIDE_MARKS.contains(c)
                    || (CLAUSE_MARKS.contains(c)
                        && next
                            .next()
                            .is_none_or(|c| c.is_whitespace() || QUOTES.contains(c)))
            });
        opens && closes
    })
}

/// The steps of the skill the owner pointed at: those written out in the
/// message or, when the new step sets a field, the one that is about that
/// field. Empty when the message leaves the choice open.
fn named_steps<'a>(input: &str, body: &'a str, new: &str) -> Vec<&'a str> {
    let steps = || {
        body.lines()
            .map(|line| instruction(line.trim()).1)
            .filter(|step| !step.is_empty() && *step != new)
    };
    let written: Vec<_> = steps()
        .filter(|step| owner_wrote(input, step, true))
        .collect();
    if !written.is_empty() {
        return written;
    }
    let field = new
        .split_once(" = ")
        .and_then(|(target, _)| target.split_whitespace().last());
    // Steps that only list the field mention it later than the one that sets it.
    let mut mentions: Vec<_> = steps()
        .filter_map(|step| {
            let word = |c: char| !c.is_alphanumeric() && c != '_';
            let at = step.split(word).position(|word| Some(word) == field)?;
            Some((at, step))
        })
        .collect();
    mentions.sort_by_key(|(at, _)| *at);
    match mentions.as_slice() {
        [(first, _), (second, _), ..] if first == second => Vec::new(),
        [(_, step), ..] => vec![step],
        [] => Vec::new(),
    }
}

pub(super) fn whole_step(body: &str, old: &str) -> bool {
    simple_step(old)
        && body.lines().any(|line| {
            let line = line.trim();
            old == line || instruction(line).1 == old
        })
}
