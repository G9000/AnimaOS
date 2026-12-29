//! A short spoken opening for Talk. The original reply stays in chat.
use std::sync::LazyLock;

use regex::Regex;
use unicode_segmentation::UnicodeSegmentation;

const IN_CHAT: &str = "The details are in the chat.";
const MAX_WORDS: usize = 50;
const MAX_CHARS: usize = 320;
const MAX_PREFIX_BYTES: usize = 4096;

static LINK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\[([^\[\]]+)\]\((?:[^()\s]|\([^()\s]*\))+\)").expect("valid Markdown link pattern")
});
static EMPHASIS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\B\*{1,3}([^*\s](?:[^*]*[^*\s])?)\*{1,3}\B|\b_{1,3}([^_]+)_{1,3}\b")
        .expect("valid Markdown emphasis pattern")
});
static BLOCK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?ix)^(?:diff\s+--|[-+*]\s|\d{1,3}[.)]\s|---|@@|>
        |[*_]{0,3}(?:system|developer|assistant|tool(?:[\s_-]?(?:call|result|output))?)[*_]{0,3}\s*:)",
    )
    .expect("valid non-prose block pattern")
});
static TECHNICAL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?ix)
        [\[\]{}<>|~`@\\/=*_]|[a-z0-9-]{28,}|[0-9a-f]{12,}|[0-9]{8,}|\w\(\)
        |\b[\w-]+\.[a-z]{2,}\b|\b(?:\d{1,3}\.){3}\d{1,3}\b
        |\b(?:password|passcode|api\s*key|secret|token)\s*(?:is\b|:)",
    )
    .expect("valid non-prose pattern")
});

/// Select whole, contiguous sentences so removing inline code never reverses a claim.
pub(super) fn reply(text: &str) -> String {
    let (opening, interrupted) = opening_prose(text);
    if opening.chars().any(char::is_control) {
        return IN_CHAT.to_owned();
    }
    let linked = LINK.replace_all(&opening, "$1");
    let plain = EMPHASIS.replace_all(&linked, "$1$2");
    let mut answer = String::new();
    let mut words = 0;
    for sentence in plain.split_sentence_bounds().take(2).map(str::trim) {
        words += sentence.unicode_words().count();
        if words > MAX_WORDS
            || answer.chars().count() + sentence.chars().count() + usize::from(!answer.is_empty())
                > MAX_CHARS
            || !sentence.chars().any(char::is_alphanumeric)
            || sentence.ends_with([':', '：', ',', '，'])
            || (interrupted && !sentence.ends_with(['.', '!', '?', '。', '！', '？']))
            || TECHNICAL.is_match(sentence)
            || crate::logs::redact::redact_secrets(sentence) != sentence
        {
            break;
        }
        if !answer.is_empty() {
            answer.push(' ');
        }
        answer.push_str(sentence);
    }
    if answer.is_empty() {
        IN_CHAT.to_owned()
    } else {
        answer
    }
}

fn opening_prose(text: &str) -> (String, bool) {
    let mut opening = String::new();
    let mut fence = None;
    let prefix = &text[..text.floor_char_boundary(MAX_PREFIX_BYTES)];
    for raw in prefix.lines() {
        let line = raw.trim();
        if let Some(marker) = fence {
            if line == marker {
                fence = None;
            }
            continue;
        }
        if line.is_empty() {
            // Preserve a sentence boundary even when the next paragraph starts lowercase.
            if opening.ends_with(['.', '!', '?', '。', '！', '？']) {
                opening.push('\u{2029}');
            }
            continue;
        }
        if opening.is_empty() && line.starts_with('#') {
            continue;
        }
        if let Some(marker) = ["```", "~~~"].into_iter().find(|m| line.starts_with(m)) {
            let width = line
                .bytes()
                .take_while(|&b| b == marker.as_bytes()[0])
                .count();
            fence = Some(&line[..width]);
            if opening.is_empty() {
                continue;
            }
        }
        if fence.is_some()
            || raw.starts_with("    ")
            || raw.starts_with('\t')
            || line.starts_with('#')
            || line.contains('|')
            || line.contains("![")
            || BLOCK.is_match(line)
        {
            return (opening, true);
        }
        for word in line.split_whitespace() {
            if !opening.is_empty() {
                opening.push(' ');
            }
            opening.push_str(word);
        }
    }
    (opening, prefix.len() < text.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gives_a_short_answer_without_reading_the_rest_of_the_chat() {
        assert_eq!(
            reply("## Status\n\n**No**, the [release](https://example.org/v1) is\n_not_ live. I checked twice. Full log follows."),
            "No, the release is not live. I checked twice."
        );
        assert_eq!(reply("Yes, that works"), "Yes, that works");
        assert_eq!(reply("No.\n\nIt didn’t pass."), "No. It didn’t pass.");
        assert_eq!(
            reply("It works. Review the changes in chat.\n\nprivate details appear here."),
            "It works. Review the changes in chat."
        );
        assert_eq!(reply("No.\n\nit didn’t pass."), "No. it didn’t pass.");
        assert_eq!(reply("It is\n\nnot ready."), "It is not ready.");
        assert_eq!(reply("Done.\n- One\n- Two"), "Done.");
        assert_eq!(
            reply("Read [the guide](https://example.org/a_(b))."),
            "Read the guide."
        );
        assert_eq!(
            reply("It costs $3.50. Is that okay? More."),
            "It costs $3.50. Is that okay?"
        );
        assert_eq!(reply("没有完成。请稍等！继续。"), "没有完成。 请稍等！");
    }

    #[test]
    fn never_cuts_a_claim_down_to_fit_or_deletes_its_negation() {
        let long = format!("We can {}only after approval.", "proceed ".repeat(60));
        assert_eq!(reply(&long), IN_CHAT);
        assert_eq!(reply(&format!("Wait. {long}")), "Wait.");
        assert_eq!(reply(&"語".repeat(400)), IN_CHAT);
        assert_eq!(reply("It is `not` available."), IN_CHAT);
        assert_eq!(reply("It was ~~approved~~ rejected."), IN_CHAT);
        assert_eq!(reply("All tests passed\n    except one."), IN_CHAT);
        assert_eq!(reply("The result is 2 * 4 * 6."), IN_CHAT);
        assert_eq!(reply("The result is x*y*z."), IN_CHAT);
        assert_eq!(
            reply("The job failed. Run `cargo test`. More."),
            "The job failed."
        );
    }

    #[test]
    fn keeps_structured_outputs_and_sensitive_text_in_chat() {
        for text in [
            "",
            "Here are the results:\n\n| Name | Result |",
            "| Project | Status |\n| A | Done |",
            "```sh\nprivate code.\n```",
            "````md\n```\nExample output.\n```\n````",
            "~~~js\nunfinished code",
            "diff --git a/file b/file\n+ New",
            "<tool_call>Raw output. More data.</tool_call>",
            "System: hidden details.",
            "**Tool output:** hidden details.",
            "![Image description](https://example.org/image)",
            "See https://example.com or example.net.",
            "Visit 127.0.0.1.",
            "Visit example.org.",
            "Read /tmp/test and C:\\Users\\file.",
            "Version 6f4c12de9bffc244cf38.",
            "The password is hello.",
            "Bearer abcdefghijklmnop",
            "No.\0",
        ] {
            assert_eq!(reply(text), IN_CHAT, "{text:?}");
        }
        assert_eq!(reply("```rust\nlet x = 1;\n```\nIt works."), "It works.");
        assert_eq!(reply("It works.\n\n| File | Result |"), "It works.");
    }
}
