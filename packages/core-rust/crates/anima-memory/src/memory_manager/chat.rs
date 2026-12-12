//! Chat recall uses the message's provenance and questions about current
//! state. Explicit owner searches can still inspect the complete history.
use std::collections::{BTreeSet, HashMap};

use super::{
    context_query_terms, context_term_overlap, AgentRelationship, MemoryRecallWeights,
    RecallCandidate, TemporalFact, TemporalRecordStatus,
};

pub(super) struct ChatRecall<'a> {
    room: Option<&'a str>,
    terms: BTreeSet<String>,
    historical: bool,
    latest: bool,
}

impl<'a> ChatRecall<'a> {
    pub(super) fn new(query: &str, room: Option<&'a str>) -> Self {
        let terms = context_query_terms(query);
        let historical = [
            "formerly",
            "previous",
            "previously",
            "past",
            "old",
            "before",
            "history",
            "historical",
            "original",
            "originally",
            "first",
            "earliest",
        ]
        .iter()
        .any(|term| terms.contains(*term));
        let latest = !historical
            && (terms.contains("latest")
                || terms.contains("newest")
                || (terms.contains("most") && terms.contains("recent")));
        Self {
            room,
            terms,
            historical,
            latest,
        }
    }

    pub(super) fn default_weights(&self) -> MemoryRecallWeights {
        let mut weights = MemoryRecallWeights::default();
        if self.latest {
            // Share the existing weight between topicality and time. This
            // changes ordering among hits, never admission or the result cap.
            let half = (weights.lexical + weights.recency) / 2.0;
            weights.lexical = half;
            weights.recency = half;
        }
        weights
    }

    fn allows_link(&self, room: Option<&str>, world: Option<&str>, session: Option<&str>) -> bool {
        world.is_none()
            && session.is_none()
            && room.is_none_or(|id| !id.trim().is_empty() && self.room == Some(id))
    }

    pub(super) fn allows_fact(&self, fact: &TemporalFact) -> bool {
        self.allows_link(
            fact.room_id.as_deref(),
            fact.world_id.as_deref(),
            fact.session_id.as_deref(),
        )
    }

    // Merely having a relationship with the agent is not a match for an
    // unrelated question. Honor explicit entity queries and matching evidence.
    pub(super) fn matches_relationship(
        &self,
        link: &AgentRelationship,
        entity: Option<&str>,
        candidates: &HashMap<String, RecallCandidate>,
    ) -> bool {
        self.allows_link(
            link.room_id.as_deref(),
            link.world_id.as_deref(),
            link.session_id.as_deref(),
        ) && (entity.is_some()
            || link
                .evidence_memory_ids
                .iter()
                .any(|id| candidates.contains_key(id))
            || [
                &link.source_agent_name,
                &link.target_agent_name,
                &link.relationship_type,
            ]
            .iter()
            .any(|text| context_term_overlap(text, &self.terms) > 0))
    }

    pub(super) fn rank_evidence(
        &self,
        candidates: &mut HashMap<String, RecallCandidate>,
        facts: &HashMap<String, TemporalFact>,
        active: &[&TemporalFact],
    ) {
        if self.historical || candidates.len() < 2 {
            return;
        }
        // This is a small tie breaker among already matched records. Never
        // admit a memory just because it was written recently. Measure age
        // against the newest hit, so old and replayed chats rank consistently.
        let require_lexical = self.latest && candidates.values().any(|c| c.lexical_score > 0.0);
        let newest = candidates
            .values()
            .filter(|c| !require_lexical || c.lexical_score > 0.0)
            .map(|c| c.memory.created_at)
            .max()
            .unwrap_or(0);
        const DAY_MS: f64 = 86_400_000.0;
        for candidate in candidates.values_mut() {
            if require_lexical && candidate.lexical_score == 0.0 {
                continue;
            }
            let age = newest.saturating_sub(candidate.memory.created_at) as f64;
            candidate.recency_score = candidate.recency_score.max(DAY_MS / (DAY_MS + age));
        }

        // Apply an explicit supersession only to competing evidence for the
        // same subject and predicate. Keep both records retrievable. A link
        // to a hidden, unbound or absent replacement cannot suppress a hit.
        for current in active {
            let cited = current
                .evidence_memory_ids
                .iter()
                .any(|id| candidates.contains_key(id));
            if !cited {
                continue;
            }
            for prior in current
                .supersedes_fact_ids
                .iter()
                .filter_map(|id| facts.get(id))
            {
                if prior.status != TemporalRecordStatus::Superseded
                    || !self.allows_fact(prior)
                    || prior.subject_kind != current.subject_kind
                    || prior.subject_id != current.subject_id
                    || prior.predicate != current.predicate
                    || prior.room_id != current.room_id
                {
                    continue;
                }
                for id in &prior.evidence_memory_ids {
                    if let Some(candidate) = candidates.get_mut(id) {
                        if candidate.temporal_score == 0.0 {
                            candidate.superseded_confidence = candidate
                                .superseded_confidence
                                .max(current.confidence.clamp(0.0, 1.0));
                        }
                    }
                }
            }
        }
    }
}
