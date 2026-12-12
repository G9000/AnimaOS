//! Plan the whole span before making any calls. A saved boundary must never
//! advance past a message that had no representation in the transcript.
use std::ops::Range;

use anima_core::{turn_starts, Message, MessageRole};

use super::{indent, speaker, MAX_COMPACTION_MESSAGE_CHARS, MESSAGE_TRUNCATION};

const MAX_BATCHES: usize = 4;
const TOO_LARGE: &str =
    "Earlier conversation exceeds the safe compaction limit. The previous summary was kept.";

pub(crate) struct Batch {
    pub(crate) range: Range<usize>,
    pub(crate) transcript: String,
}

struct Line {
    speaker: &'static str,
    role: MessageRole,
    text: String,
    chars: usize,
}

impl Line {
    fn new(message: &Message) -> Self {
        // Bound the work even on multi-megabyte logs. Indent before clipping
        // the rendered line so newline expansion is included in the budget.
        let raw = message.content.text.trim();
        let text = if raw
            .char_indices()
            .nth(MAX_COMPACTION_MESSAGE_CHARS)
            .is_some()
        {
            let half = MAX_COMPACTION_MESSAGE_CHARS / 2;
            // One extra character records that the middle was removed.
            let head = raw.char_indices().nth(half + 1).unwrap().0;
            let tail = raw.char_indices().rev().nth(half - 1).unwrap().0;
            format!("{}{}", indent(&raw[..head]), indent(&raw[tail..]))
        } else {
            indent(raw)
        };
        let chars = text.chars().count();
        Self {
            speaker: speaker(message),
            role: message.role,
            text,
            chars,
        }
    }

    // First reserve a useful excerpt for every speaker. Spend remaining
    // space on user messages, then replies, then bulky tool/system output.
    fn allowance(&self, extra: usize) -> usize {
        let (floor, phase) = match self.role {
            MessageRole::User => (160, 0),
            MessageRole::Assistant => (104, 1),
            MessageRole::Tool | MessageRole::System => (80, 2),
        };
        self.chars
            .min(MAX_COMPACTION_MESSAGE_CHARS)
            .min(floor + extra.saturating_sub(phase * MAX_COMPACTION_MESSAGE_CHARS))
    }

    fn cost(&self, extra: usize) -> usize {
        self.speaker.len() + 3 + self.allowance(extra)
    }

    fn write(&self, out: &mut String, extra: usize) {
        if !out.is_empty() {
            out.push('\n');
        }
        out.push_str(self.speaker);
        out.push_str(": ");
        let limit = self.allowance(extra);
        if self.chars <= limit {
            out.push_str(&self.text);
            return;
        }
        // Retain final corrections, exit status and error details. Keep the
        // marker inline; a cut cannot manufacture an unindented role label.
        let available = limit - MESSAGE_TRUNCATION.chars().count() - 1;
        let head = available.div_ceil(2);
        let tail = available - head;
        let start = self.text.char_indices().nth(head).unwrap().0;
        let end = self.text.char_indices().rev().nth(tail - 1).unwrap().0;
        out.push_str(self.text[..start].trim_end());
        out.push_str(MESSAGE_TRUNCATION);
        out.push(' ');
        out.push_str(self.text[end..].trim_start());
    }
}

fn render(lines: &[Line], budget: usize) -> String {
    // Find the largest shared allowance that fits. Short lines release
    // unused space to longer ones without allocating candidate prompts.
    let mut low = 0;
    let mut high = 3 * MAX_COMPACTION_MESSAGE_CHARS;
    while low < high {
        let mid = (low + high).div_ceil(2);
        if lines.iter().map(|line| line.cost(mid)).sum::<usize>() <= budget {
            low = mid;
        } else {
            high = mid - 1;
        }
    }
    let mut out = String::new();
    for line in lines {
        line.write(&mut out, low);
    }
    out
}

pub(crate) fn batches(messages: &[Message], budget: usize) -> Result<Vec<Batch>, String> {
    let mut batches = Vec::new();
    let mut start = 0;
    let mut lines = Vec::new();
    let mut used = 0;
    let mut from = 0;
    for end in turn_starts(messages)
        .filter(|&i| i > 0)
        .chain([messages.len()])
    {
        let mut exchange = Vec::new();
        let mut cost = 0;
        for message in &messages[from..end] {
            let line = Line::new(message);
            cost += line.cost(0);
            if cost > budget {
                return Err(TOO_LARGE.into());
            }
            exchange.push(line);
        }
        if used + cost > budget {
            if batches.len() + 1 >= MAX_BATCHES {
                return Err(TOO_LARGE.into());
            }
            batches.push(Batch {
                range: start..from,
                transcript: render(&lines, budget),
            });
            lines.clear();
            start = from;
            used = 0;
        }
        lines.extend(exchange);
        used += cost;
        from = end;
    }
    batches.push(Batch {
        range: start..messages.len(),
        transcript: render(&lines, budget),
    });
    Ok(batches)
}
