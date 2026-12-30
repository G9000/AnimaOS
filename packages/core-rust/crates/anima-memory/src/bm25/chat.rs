//! Word evidence for chat recall in any language. There are no word lists: a
//! word counts by how rare it is among the notes visible to this chat, so
//! grammar fades by itself and a name or a code stands out.
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use super::{is_unspaced, DocEntry, BM25};

const RELATED_FORM: f64 = 0.65;
/// Characters at which a word counts in full.
const FULL_WORD: f64 = 6.0;

/// Languages shorten the words they use most (Zipf's law of abbreviation).
/// With few notes, length shows what rarity cannot yet: "is" and "por" say
/// less than a longer word. Numbers and unspaced scripts are exempt.
fn brevity(word: &str) -> f64 {
    if word.chars().any(|c| is_unspaced(c) || c.is_numeric()) {
        return 1.0;
    }
    (word.chars().count() as f64 / FULL_WORD).min(1.0)
}

/// Inflected forms usually keep their beginning, in most languages that
/// inflect. Require a long shared start instead of listing suffixes.
pub(super) fn same_root(a: &str, b: &str) -> bool {
    let shared = a.chars().zip(b.chars()).take_while(|(x, y)| x == y).count();
    shared >= 4
        && shared * 3 >= a.chars().count().max(b.chars().count()) * 2
        && !a.chars().any(is_unspaced)
}

impl BM25 {
    /// Scores from 0 to 1 for visible notes that share a word with the query.
    /// `linked` holds what recorded facts and relationships say about a note.
    /// Hidden notes cannot affect the result.
    pub(crate) fn chat_scores(
        &self,
        query: &str,
        linked: &HashMap<&str, String>,
        eligible: impl Fn(&str) -> bool,
    ) -> BTreeMap<String, f64> {
        let mut found = self.text_analyzer.tokenize(query);
        self.query_expander
            .expand_terms(&mut found, &self.text_analyzer);
        let mut terms: BTreeSet<_> = found.into_iter().collect();
        // Pairs of characters already carry the meaning of unspaced text.
        let unspaced =
            |term: &str, len| term.chars().count() == len && term.chars().all(is_unspaced);
        if terms.iter().any(|term| unspaced(term, 2)) {
            terms.retain(|term| !unspaced(term, 1));
        }
        let docs: Vec<&DocEntry> = self.docs.values().filter(|d| eligible(&d.id)).collect();
        let length: usize = docs.iter().map(|doc| doc.content_len).sum();
        if terms.is_empty() || length == 0 {
            return BTreeMap::new();
        }
        let linked: HashMap<&str, HashSet<String>> = linked
            .iter()
            .map(|(id, text)| (*id, self.text_analyzer.tokenize(text).into_iter().collect()))
            .collect();
        let vocabulary: BTreeSet<&String> = self
            .doc_freq
            .keys()
            .chain(linked.values().flatten())
            .collect();
        let count = docs.len() as f64;
        let average = length as f64 / count;
        // Every form of a word shares its rarity, so "travelled" is no rarer
        // evidence than "travel".
        let families: Vec<Vec<(&str, f64)>> = terms
            .iter()
            .map(|term| {
                let mut forms = vec![(term.as_str(), 1.0)];
                forms.extend(
                    vocabulary
                        .iter()
                        .filter(|word| !terms.contains(**word) && same_root(term, word))
                        .map(|word| (word.as_str(), RELATED_FORM)),
                );
                forms
            })
            .collect();
        let frequency = |doc: &DocEntry, forms: &[(&str, f64)]| {
            let linked = linked.get(doc.id.as_str());
            forms
                .iter()
                .map(|(word, weight)| {
                    let written = doc.term_freqs.get(*word).map_or(0, |freq| freq.content);
                    let recorded = linked.is_some_and(|words| words.contains(*word));
                    (written as f64).max(f64::from(recorded)) * weight
                })
                .fold(0.0, f64::max)
        };
        let weights: Vec<_> = families
            .into_iter()
            .map(|forms| {
                let df = docs
                    .iter()
                    .filter(|doc| frequency(doc, &forms) > 0.0)
                    .count() as f64;
                let rarity = (1.0 + (count - df + 0.5) / (df + 0.5)).ln();
                let weight = rarity * brevity(forms[0].0);
                (forms, weight)
            })
            .collect();
        let total: f64 = weights.iter().map(|(_, weight)| weight).sum();
        let mut scores = BTreeMap::new();
        for doc in docs {
            let norm = self.k1 * (1.0 - self.b + self.b * (doc.content_len as f64 / average));
            let (mut score, mut covered) = (0.0, 0.0);
            for (forms, weight) in &weights {
                let tf = frequency(doc, forms);
                if tf > 0.0 {
                    score += weight * (1.0 + (tf * (self.k1 + 1.0)) / (tf + norm));
                    covered += weight;
                }
            }
            if score > 0.0 {
                // One incidental word is weak evidence for a longer question.
                scores.insert(doc.id.clone(), score * (covered / total).sqrt());
            }
        }
        if scores.is_empty() && terms.len() == 1 {
            // A single word can also name a tag.
            scores = self
                .search_filtered(query, usize::MAX, eligible)
                .into_iter()
                .map(|hit| (hit.id, hit.score))
                .collect();
        }
        let best = scores.values().copied().fold(0.0, f64::max);
        // Relative to the best note, less when even that one shares little of
        // the question: a lone "is" must not outweigh the same meaning.
        let strength = (best / (2.0 * total)).min(1.0).sqrt();
        scores
            .values_mut()
            .for_each(|score| *score = *score / best * strength);
        scores
    }
}
