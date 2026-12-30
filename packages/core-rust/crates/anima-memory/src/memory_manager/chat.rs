//! Recall for a conversation, in any language. Notes are ranked by meaning
//! and by shared rare words. Nothing here reads grammar, topics or question
//! types: the agent's model sees the notes and decides what answers.
use std::collections::{BTreeSet, HashMap, HashSet};

use anima_core::primitives::now_millis;

use super::{
    identifiers::identifiers, statement_key, temporal_record_valid_at, Memory, MemoryManager,
    MemoryRecallResult, MemoryType, MemoryVectorIndex, TemporalFact, TemporalFactOptions,
    TemporalRecordStatus,
};

/// Bound on the earlier versions followed from one recorded change.
const MAX_VERSIONS: usize = 32;
/// Age and importance only separate notes that match about equally well.
const NUDGE: f64 = 0.01;
const DAY_MS: f64 = 86_400_000.0;

struct Ranked<'a> {
    memory: &'a Memory,
    words: f64,
    meaning: f64,
    recency: f64,
    replaced: bool,
    score: f64,
}

impl<'a> Ranked<'a> {
    fn new(memory: &'a Memory) -> Self {
        Self {
            memory,
            words: 0.0,
            meaning: 0.0,
            recency: 0.0,
            replaced: false,
            score: 0.0,
        }
    }
}

impl MemoryManager {
    /// Best matches first, without repeats. `visible` is the authority check
    /// and applies before anything is compared.
    pub(super) fn rank_for_chat(
        &self,
        query: &str,
        room: Option<&str>,
        limit: usize,
        vector_index: Option<&dyn MemoryVectorIndex>,
        visible: impl Fn(&Memory) -> bool,
    ) -> Vec<MemoryRecallResult> {
        let query = query.trim();
        if query.is_empty() || limit == 0 {
            return Vec::new();
        }
        let codes: Vec<&str> = identifiers(query).collect();
        let eligible = |id: &str| self.memories.get(id).is_some_and(&visible);
        let mut found: HashMap<&str, Ranked<'_>> = HashMap::new();
        let linked = self.linked_text(room);
        for (id, score) in self.index.chat_scores(query, &linked, eligible) {
            if let Some(memory) = self.memories.get(&id) {
                let entry = found.entry(&memory.id).or_insert(Ranked::new(memory));
                entry.words = score;
            }
        }
        if !codes.is_empty() {
            // PRJ-41 names one thing. Its parts also occur in PRJ-410.
            let named = |memory: &Memory| {
                identifiers(&memory.content)
                    .any(|word| codes.iter().any(|code| code.eq_ignore_ascii_case(word)))
            };
            for memory in self.memories.values().filter(|m| visible(m) && named(m)) {
                let entry = found.entry(&memory.id).or_insert(Ranked::new(memory));
                entry.words += 1.0;
            }
        }
        if let Some(index) = vector_index {
            // Compare every visible note. The weaker half shows how similar
            // unrelated notes look to this model, so it needs no threshold.
            let mut hits = index.search_filtered(query, self.memories.len(), &eligible);
            hits.retain(|h| h.score.is_finite() && h.score > 0.0 && eligible(&h.memory_id));
            hits.sort_by(|a, b| b.score.total_cmp(&a.score));
            let mut seen = HashSet::new();
            hits.retain(|hit| seen.insert(hit.memory_id.clone()));
            let weaker = &hits[hits.len() / 2..];
            let usual = weaker.iter().map(|h| h.score).sum::<f64>() / weaker.len().max(1) as f64;
            let lead = hits.first().map_or(0.0, |best| best.score - usual);
            for hit in &hits {
                let Some(memory) = self.memories.get(&hit.memory_id) else {
                    continue;
                };
                let entry = found.entry(&memory.id).or_insert(Ranked::new(memory));
                entry.meaning = if lead > 0.0 {
                    ((hit.score - usual) / lead).clamp(0.0, 1.0)
                } else {
                    1.0
                };
            }
        }
        let newest = found.values().map(|r| r.memory.created_at).max();
        for ranked in found.values_mut() {
            let age = newest.unwrap_or(0).abs_diff(ranked.memory.created_at) as f64;
            ranked.recency = DAY_MS / (DAY_MS + age);
            ranked.score = ranked.words
                + ranked.meaning
                + NUDGE * (ranked.recency + ranked.memory.importance.clamp(0.0, 1.0));
        }
        self.prefer_current(&mut found, room, &visible);

        let mut ranked: Vec<_> = found.into_values().collect();
        ranked.sort_by(|a, b| {
            b.score
                .total_cmp(&a.score)
                .then_with(|| b.memory.created_at.cmp(&a.memory.created_at))
                .then_with(|| a.memory.id.cmp(&b.memory.id))
        });
        // Imports can repeat a fact. Two observations with the same words can
        // still be separate events.
        let mut facts = BTreeSet::new();
        ranked
            .into_iter()
            .filter(|r| {
                r.memory.memory_type != MemoryType::Fact
                    || facts.insert(statement_key(&r.memory.content))
            })
            .take(limit)
            .map(|r| MemoryRecallResult {
                memory: r.memory.clone(),
                score: r.score,
                lexical_score: r.words,
                vector_score: r.meaning,
                relationship_score: 0.0,
                temporal_score: 0.0,
                recency_score: r.recency,
                importance_score: r.memory.importance.clamp(0.0, 1.0),
                superseded_confidence: if r.replaced { 0.5 } else { 0.0 },
            })
            .collect()
    }

    /// What current recorded facts and relationships say, under the notes they
    /// cite. The words can find a note that puts it differently.
    fn linked_text(&self, room: Option<&str>) -> HashMap<&str, String> {
        let now = now_millis();
        let here = |room_id: &Option<String>, world: &Option<String>, session: &Option<String>| {
            world.is_none()
                && session.is_none()
                && room_id.as_deref().is_none_or(|id| room == Some(id))
        };
        let mut linked: HashMap<&str, String> = HashMap::new();
        for fact in self.temporal_facts.values() {
            if fact.status == TemporalRecordStatus::Active
                && temporal_record_valid_at(fact.valid_from, fact.valid_to, now)
                && here(&fact.room_id, &fact.world_id, &fact.session_id)
            {
                let text = [
                    Some(&fact.subject_name),
                    Some(&fact.predicate),
                    fact.object_name.as_ref(),
                    fact.value.as_ref(),
                ];
                add_link(&mut linked, &fact.evidence_memory_ids, text);
            }
        }
        for link in self.agent_relationships.values() {
            if here(&link.room_id, &link.world_id, &link.session_id) {
                let text = [
                    Some(&link.source_agent_name),
                    Some(&link.relationship_type),
                    Some(&link.target_agent_name),
                    link.summary.as_ref(),
                ];
                add_link(&mut linked, &link.evidence_memory_ids, text);
            }
        }
        linked
    }

    /// Place a recorded replacement directly above the note it replaced. Both
    /// stay available, since the question may be about either.
    fn prefer_current<'a>(
        &'a self,
        found: &mut HashMap<&'a str, Ranked<'a>>,
        room: Option<&str>,
        visible: &impl Fn(&Memory) -> bool,
    ) {
        let replacements: Vec<&TemporalFact> = self.facts_matching(
            TemporalFactOptions {
                status: Some(TemporalRecordStatus::Active),
                valid_at: Some(now_millis()),
                ..Default::default()
            },
            |fact| {
                !fact.supersedes_fact_ids.is_empty()
                    && fact.confidence >= 0.5
                    && fact.world_id.is_none()
                    && fact.session_id.is_none()
                    && fact.room_id.as_deref().is_none_or(|id| room == Some(id))
            },
        );
        for fact in replacements {
            let cited = |fact: &'a TemporalFact| {
                fact.evidence_memory_ids
                    .iter()
                    .filter_map(|id| self.memories.get(id))
                    .filter(|memory| visible(memory))
            };
            let Some(current) = cited(fact).max_by_key(|m| (m.created_at, &m.id)) else {
                continue;
            };
            let mut best: Option<f64> = None;
            for prior in self.replaced_by(fact) {
                for old in cited(prior).filter(|old| same_scope(old, current)) {
                    if let Some(entry) = found.get_mut(old.id.as_str()) {
                        entry.replaced = true;
                        best = Some(best.unwrap_or(0.0).max(entry.score));
                    }
                }
            }
            if let Some(best) = best {
                let entry = found.entry(&current.id).or_insert(Ranked::new(current));
                entry.score = entry.score.max(best + NUDGE);
            }
        }
    }

    /// Every earlier version of the same property. Imported records can fork
    /// or contain cycles.
    fn replaced_by<'a>(&'a self, current: &'a TemporalFact) -> Vec<&'a TemporalFact> {
        let mut seen = HashSet::from([current.id.as_str()]);
        let mut frontier = vec![current];
        let mut earlier = Vec::new();
        while let Some(step) = frontier.pop() {
            for prior in step
                .supersedes_fact_ids
                .iter()
                .filter_map(|id| self.temporal_facts.get(id))
                .filter(|prior| {
                    prior.status == TemporalRecordStatus::Superseded
                        && prior.world_id == step.world_id
                        && prior.session_id == step.session_id
                        && prior.room_id == step.room_id
                        && prior.subject_kind == step.subject_kind
                        && prior.subject_id == step.subject_id
                        && prior.predicate == step.predicate
                })
            {
                if earlier.len() < MAX_VERSIONS && seen.insert(&prior.id) {
                    earlier.push(prior);
                    frontier.push(prior);
                }
            }
        }
        earlier
    }
}

fn add_link<'a>(
    linked: &mut HashMap<&'a str, String>,
    cited: &'a [String],
    text: [Option<&String>; 4],
) {
    for id in cited {
        let entry = linked.entry(id).or_default();
        for part in text.into_iter().flatten() {
            entry.push(' ');
            entry.push_str(part);
        }
    }
}

fn same_scope(old: &Memory, new: &Memory) -> bool {
    old.id != new.id
        && old.agent_id == new.agent_id
        && old.scope == new.scope
        && old.room_id == new.room_id
        && old.session_id == new.session_id
        && old.world_id == new.world_id
}
