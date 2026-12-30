use std::cmp::Reverse;
use std::collections::{HashMap, VecDeque};

use super::{
    context_words,
    identifiers::{identifier_spans, identifiers},
};

/// A contiguous, verbatim passage from a selected record. Rank windows by the
/// query words they contain, then proximity, then the later occurrence (often a
/// correction). A word repeated through the record counts for less, so grammar
/// does not decide. Semantic-only hits retain their leading text. Offsets are
/// Unicode characters.
pub fn context_excerpt<'a>(text: &'a str, query: &str, max_chars: usize) -> &'a str {
    let Some((prefix_end, _)) = text.char_indices().nth(max_chars) else {
        return text;
    };
    if max_chars == 0 {
        return "";
    }
    if query.contains(['-', '_']) {
        let bounded = query
            .char_indices()
            .nth(512)
            .map_or(query, |(end, _)| &query[..end]);
        let codes: Vec<_> = identifiers(bounded)
            .filter(|code| code.chars().count() <= max_chars)
            .collect();
        if !codes.is_empty() {
            if let Some((byte, code)) = identifier_spans(text)
                .filter(|(_, word)| codes.iter().any(|id| word.eq_ignore_ascii_case(id)))
                .last()
            {
                return centered(
                    text,
                    text[..byte].chars().count(),
                    code.chars().count(),
                    max_chars,
                );
            }
        }
    }
    let bounded: String = query.chars().take(512).collect();
    let mut terms: HashMap<String, u64> = context_words(&bounded)
        .map(|(_, _, word)| (word.to_lowercase(), 0))
        .collect();
    let found: Vec<(usize, usize, String)> = context_words(text)
        .filter(|(start, end, _)| end - start <= max_chars)
        .map(|(start, end, word)| (start, end, word.to_lowercase()))
        .filter(|(_, _, word)| terms.contains_key(word))
        .collect();
    for (_, _, word) in &found {
        *terms.entry(word.clone()).or_default() += 1;
    }

    let mut hits: VecDeque<(&str, usize)> = VecDeque::new();
    let mut best = (0, Reverse(0), 0);
    for (start, end, word) in &found {
        hits.retain(|&(previous, pos)| previous != word && end - pos <= max_chars);
        hits.push_back((word, *start));
        let span = end - hits[0].1;
        let weight: u64 = hits.iter().map(|(word, _)| 1_000_000 / terms[*word]).sum();
        best = best.max((weight, Reverse(span), *end));
    }
    let (count, Reverse(span), end) = best;
    if count == 0 {
        return &text[..prefix_end];
    }
    centered(text, end - span, span, max_chars)
}

fn centered(text: &str, first: usize, span: usize, max_chars: usize) -> &str {
    let total = text.chars().count();
    let start = first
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
    fn exact_identifier_wins_over_another_codes_nearby_words() {
        let text = format!(
            "开工 --PrJ-41--: Wednesday. {} PRJ-410 release moved to week 41.",
            "🪴 ".repeat(90)
        );
        let passage = context_excerpt(&text, "When is the PRJ-41 release?", 36);
        assert!(passage.contains("PrJ-41--: Wednesday"), "{passage}");
        assert_eq!(passage.chars().count(), 36);
        assert!(text.contains(passage));
    }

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
