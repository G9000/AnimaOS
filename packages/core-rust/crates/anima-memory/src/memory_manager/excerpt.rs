use std::cmp::Reverse;
use std::collections::VecDeque;

use super::{context_query_terms, context_words, matched_term};

/// A contiguous, verbatim passage from a selected record. Rank windows by distinct
/// query terms, then proximity, then the later occurrence (often a correction).
/// Semantic-only hits retain their leading text. Offsets are Unicode characters.
pub fn context_excerpt<'a>(text: &'a str, query: &str, max_chars: usize) -> &'a str {
    let Some((prefix_end, _)) = text.char_indices().nth(max_chars) else {
        return text;
    };
    if max_chars == 0 {
        return "";
    }
    let terms = context_query_terms(query);
    if terms.is_empty() {
        return &text[..prefix_end];
    }

    // Keeping only the latest occurrence of each term bounds state to the
    // query size, even for a multi-page record full of repeated keywords.
    let mut hits = VecDeque::new();
    let mut best = (0, Reverse(0), 0);
    for (start, end, word) in context_words(text) {
        if end - start > max_chars {
            continue;
        }
        let Some(term) = matched_term(&terms, word) else {
            continue;
        };
        hits.retain(|&(previous, pos)| previous != term && end - pos <= max_chars);
        hits.push_back((term, start));
        let span = end - hits[0].1;
        best = best.max((hits.len(), Reverse(span), end));
    }
    let (count, Reverse(span), end) = best;
    if count == 0 {
        return &text[..prefix_end];
    }
    let total = text.chars().count();
    let start = (end - span)
        .saturating_sub((max_chars - span) / 2)
        .min(total - max_chars);
    let byte_start = text.char_indices().nth(start).unwrap().0;
    let window = &text[byte_start..];
    let byte_end = window
        .char_indices()
        .nth(max_chars)
        .map_or(window.len(), |(pos, _)| pos);
    &window[..byte_end]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prioritizes_concentrated_distinct_evidence_over_repetition_and_honors_corrections() {
        let text = format!(
            "{} atlas release is Thursday. {} Correction: Atlas release is Friday. {}",
            "atlas ".repeat(150),
            "x ".repeat(50),
            "x ".repeat(50)
        );
        let passage = context_excerpt(&text, "When is the Atlas release?", 64);
        assert!(passage.contains("Correction: Atlas release is Friday."));
        assert!(!passage.contains("Thursday"));
        assert!(text.contains(passage));
        assert_eq!(passage.chars().count(), 64);
    }

    #[test]
    fn keeps_unicode_character_boundaries_and_both_edges_of_the_record() {
        let text = format!("First 忘れない {} Café 茶 🫖 42", "é🦋 ".repeat(80));
        assert_eq!(context_excerpt(&text, "café 茶", 18).chars().count(), 18);
        assert!(context_excerpt(&text, "café 茶", 18).ends_with("Café 茶 🫖 42"));
        assert!(context_excerpt(&text, "忘れない", 18).starts_with("First 忘れない"));
    }

    #[test]
    fn returns_complete_short_facts_or_a_bounded_prefix_without_a_lexical_match() {
        assert_eq!(context_excerpt("abc", "what", 3), "abc");
        assert_eq!(context_excerpt("abc", "absent", 2), "ab");
        assert_eq!(context_excerpt("abc", "abc", 0), "");
        assert_eq!(context_excerpt("", "a", 5), "");
        assert_eq!(context_excerpt("abc defg", "abc defg", 3), "abc");
    }
}
