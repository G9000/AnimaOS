//! Lightweight lexical recall for natural-language questions. Exact owner
//! searches keep the raw index semantics, including metadata and literal terms.
use std::collections::{BTreeMap, BTreeSet};

use super::{SearchResult, BM25};

pub(crate) fn conversation_stop_word(term: &str) -> bool {
    // Grammar and question framing only. Do not throw away short technical
    // terms, negate a query or assume every language uses English word breaks.
    const WORDS: &[&str] = &[
        "a", "about", "an", "and", "are", "as", "at", "be", "been", "being", "by", "can", "could",
        "did", "do", "does", "for", "from", "had", "has", "have", "he", "her", "him", "his", "how",
        "i", "in", "is", "it", "its", "me", "my", "of", "on", "or", "our", "please", "she",
        "should", "tell", "that", "the", "their", "them", "they", "this", "to", "was", "we",
        "were", "what", "when", "where", "which", "who", "whose", "why", "will", "with", "would",
        "you", "your",
    ];
    WORDS.contains(&term)
}

// In "what is ... called", the object of the question is the useful
// cue. The naming verb applies equally to every named person or object.
pub(crate) fn remove_question_framing(terms: &mut BTreeSet<String>, query: &str) {
    if terms.len() > 1
        && query.split_whitespace().next().is_some_and(|word| {
            word.eq_ignore_ascii_case("what") || word.eq_ignore_ascii_case("who")
        })
    {
        terms.remove("called");
        terms.remove("named");
    }
}

impl BM25 {
    // A name repeated throughout a profile should not fill every slot for
    // an unknown topic. Only suppress a single ubiquitous cue in a multi-
    // term query. Count visible content in this chat, never other agents.
    pub(crate) fn remove_common_cue(
        &self,
        terms: &mut BTreeSet<String>,
        eligible: impl Fn(&str) -> bool,
    ) {
        const MIN_HITS: usize = 8;
        if terms.len() <= 1 {
            return;
        }
        let mut counts: Vec<_> = terms
            .iter()
            .filter(|term| self.doc_freq.get(*term).is_some_and(|&df| df >= MIN_HITS))
            .map(|term| (term, 0usize))
            .collect();
        if counts.is_empty() {
            return;
        }
        let mut total = 0;
        for doc in self.docs.values().filter(|d| eligible(&d.id)) {
            total += 1;
            for (term, hits) in &mut counts {
                if doc
                    .term_freqs
                    .get(*term)
                    .is_some_and(|freq| freq.content > 0)
                {
                    *hits += 1;
                }
            }
        }
        let mut frequent = counts
            .into_iter()
            .filter(|(_, hits)| *hits >= MIN_HITS && hits * 3 >= total * 2);
        if let (Some((term, _)), None) = (frequent.next(), frequent.next()) {
            let term = term.clone();
            terms.remove(&term);
        }
    }

    pub(crate) fn search_chat_filtered(
        &self,
        query: &str,
        limit: usize,
        eligible: impl Fn(&str) -> bool,
    ) -> Vec<SearchResult> {
        let mut terms = self.text_analyzer.tokenize(query);
        // A literal identifier, tag or single keyword remains searchable.
        if terms.len() <= 1 {
            return self.search_filtered(query, limit, eligible);
        }
        self.query_expander
            .expand_terms(&mut terms, &self.text_analyzer);
        let mut cues: BTreeSet<_> = terms
            .into_iter()
            .filter(|term| !conversation_stop_word(term))
            .collect();
        remove_question_framing(&mut cues, query);
        // Time selectors influence ordering, not which topics qualify.
        if cues.len() > 1 {
            cues.remove("latest");
            cues.remove("newest");
            if cues.contains("most") && cues.contains("recent") {
                cues.remove("most");
                cues.remove("recent");
            }
        }
        self.remove_common_cue(&mut cues, &eligible);
        let mut weighted = BTreeMap::new();
        for term in cues {
            if term.len() >= 3 && term.len() <= 48 && term.bytes().all(|b| b.is_ascii_lowercase()) {
                for variant in inflections(&term) {
                    if self.doc_freq.contains_key(&variant) && !conversation_stop_word(&variant) {
                        weighted.entry(variant).or_insert(0.65);
                    }
                }
            }
            weighted.insert(term, 1.0);
        }
        self.rank(weighted, limit, true, eligible)
    }
}

// Expand complete words, never substrings. Keep the original with full weight.
// Restrict these rules to simple English inflections with a usable root.
fn inflections(term: &str) -> Vec<String> {
    let mut forms = Vec::new();
    if matches!(term, "news" | "species" | "series") {
        return forms;
    }
    // Longer roots also admit common noun/adjective and noun/verb
    // alternations (strategy / strategic, collection / collected).
    for family in [
        &["ies", "y", "ical", "ic"][..],
        &["ions", "ion", "ed", "ing", "ings"][..],
    ] {
        if let Some(root) = family
            .iter()
            .find_map(|suffix| term.strip_suffix(suffix))
            .filter(|root| root.len() >= 5)
        {
            forms.extend(family.iter().map(|suffix| format!("{root}{suffix}")));
            forms.push(root.to_owned());
        }
    }
    if let Some(root) = term.strip_suffix("ies").filter(|root| root.len() >= 3) {
        forms.push(format!("{root}y"));
    } else if let Some(root) = term
        .strip_suffix('s')
        .filter(|root| root.len() >= 3 && !root.ends_with(['s', 'i', 'u']))
    {
        forms.push(root.to_owned());
    } else if let Some(root) = term.strip_suffix('y').filter(|root| root.len() >= 3) {
        forms.push(format!("{root}ies"));
    } else {
        forms.push(format!("{term}s"));
    }
    if let Some(root) = term
        .strip_suffix("ing")
        .or_else(|| term.strip_suffix("ed"))
        .filter(|root| root.len() >= 3)
    {
        forms.push(root.to_owned());
        forms.push(format!("{root}e"));
        if root.len() > 3 && root.as_bytes()[root.len() - 1] == root.as_bytes()[root.len() - 2] {
            forms.push(root[..root.len() - 1].to_owned());
        }
    } else {
        let stem = term.strip_suffix('e').unwrap_or(term);
        forms.push(format!("{stem}ed"));
        forms.push(format!("{stem}ing"));
    }
    forms
}
