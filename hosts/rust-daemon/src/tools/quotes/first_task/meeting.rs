use std::{fmt::Write, sync::LazyLock};

use chrono::NaiveDate;
use regex::Regex;

use super::{Findings, Selected};

#[derive(Clone, Copy)]
enum Kind {
    Decision,
    Action,
    Question,
}

fn kind(label: &str) -> Option<Kind> {
    match label.trim().to_ascii_lowercase().as_str() {
        "decision" | "decisions" | "decided" | "agreed" | "agreement" | "agreements" => {
            Some(Kind::Decision)
        }
        "action" | "actions" | "action item" | "action items" | "task" | "tasks" | "next steps"
        | "next step" | "todo" | "to do" | "follow-up" | "follow-ups" => Some(Kind::Action),
        "question" | "questions" | "q" | "open" | "open question" | "open questions"
        | "pending" | "unresolved" => Some(Kind::Question),
        _ => None,
    }
}

fn classify<'a>(raw: &'a str, section: &mut Option<Kind>) -> Option<(Kind, &'a str)> {
    static BULLET: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^(?:[-*+•]|\d+[.)])\s+").unwrap());
    static AGREED: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^(?:(?:we|the team)\s+)?(?:decided|agreed|approved)\s+").unwrap()
    });
    static ACTION: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)^[\p{L}'-]+(?:\s+[\p{L}'-]+)?\s+will\s+").unwrap());
    let raw = raw.trim();
    let line = BULLET.find(raw).map_or(raw, |bullet| &raw[bullet.end()..]);
    let title = line
        .trim_start_matches('#')
        .trim()
        .trim_matches('*')
        .trim_end_matches(':')
        .trim_matches('*');
    if let Some(category) = kind(title) {
        *section = Some(category);
        return None;
    }
    if line.starts_with('#') || line.ends_with(':') {
        *section = None;
        return None;
    }
    if let Some((tag, text)) = line.split_once([':', ',']) {
        if let Some(category) = kind(tag.trim_matches('*')) {
            let text = text.trim_start_matches('*').trim();
            return (!text.is_empty()).then_some((category, text));
        }
    }
    let category = if line.ends_with('?') {
        Kind::Question
    } else if AGREED.is_match(line) {
        Kind::Decision
    } else if line.starts_with("[ ] ") || ACTION.is_match(line) {
        Kind::Action
    } else if line.len() != raw.len() {
        (*section)?
    } else {
        return None;
    };
    Some((category, line))
}

// Keep excerpts literal, including GFM auto-links, images and raw HTML.
fn literal(text: &str) -> String {
    let mut out = String::new();
    for c in text.chars() {
        if c.is_ascii_punctuation() && !".,!?'-()".contains(c) {
            let _ = write!(out, "&#{};", c as u32);
        } else {
            out.push(c);
        }
    }
    super::prevent_autolinks(&out)
}

pub(super) fn brief(topic: &str, files: &[Selected], today: NaiveDate) -> Findings {
    let mut markdown = "## Meeting brief".to_owned();
    if !topic.is_empty() {
        let _ = write!(markdown, " for {}", literal(topic));
    }
    let _ = write!(markdown, "\n\nPrepared {today} from explicit statements in the selected notes. Check the original wording for context.");
    let mut groups: [Vec<String>; 3] = Default::default();
    let mut missing = Vec::new();
    for file in files {
        let mut section = None;
        let mut cited = false;
        let mut omitted = file.source.partial;
        for (at, text) in &file.source.lines {
            let Some((category, item)) = classify(text, &mut section) else {
                continue;
            };
            let group = &mut groups[category as usize];
            if group.len() >= 12 || item.len() > 768 {
                omitted = true;
                continue;
            }
            let reference = format!("{} · {at}", file.name);
            if matches!(category, Kind::Question) {
                group.push(format!("{item} ({reference})"));
            } else {
                group.push(format!("- {} ({})", literal(item), literal(&reference)));
            }
            cited = true;
        }
        if omitted {
            missing.push(format!("Some content from {} was omitted. Can you supply a shorter, complete text version?", file.name));
        } else if !cited {
            missing.push(format!(
                "Which lines in {} record a decision, action or open question?",
                file.name
            ));
        }
    }
    if groups[0].is_empty() {
        missing.push("What decisions, if any, were agreed?".into());
    }
    if groups[1].is_empty() {
        missing.push("What are the next steps and who owns them?".into());
    }
    let checked = missing.is_empty();
    missing.append(&mut groups[Kind::Question as usize]);
    for (label, items) in ["Decisions", "Actions"].into_iter().zip(groups) {
        let _ = write!(markdown, "\n\n### {label}\n\n");
        if items.is_empty() {
            markdown.push_str("None identified in the selected notes.");
        } else {
            markdown.push_str(&items.join("\n"));
        }
    }
    Findings {
        markdown,
        checked,
        questions: missing,
        reply: None,
    }
}
