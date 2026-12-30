use std::collections::BTreeSet;

use anima_core::primitives::now_millis;

use super::{
    validate_importance, Memory, MemoryError, MemoryImportanceAdjustment, MemoryManager,
    MemoryRetentionPolicy, MemoryRetentionReport, MemoryType,
};

#[derive(Clone, Copy)]
enum Aging {
    Priority,
    Strict,
}

impl Aging {
    fn lifetime(self, memory: &Memory) -> u64 {
        if matches!(self, Self::Strict) || memory.memory_type != MemoryType::Fact {
            return 1;
        }
        if memory.importance >= 0.9 {
            4
        } else if memory.importance >= 0.8 {
            2
        } else {
            1
        }
    }
}

impl MemoryManager {
    /// High-priority facts get a finite extension to age and half-life. Explicit
    /// importance floors and capacity limits still apply after decay.
    pub fn apply_retention(
        &mut self,
        policy: MemoryRetentionPolicy,
    ) -> Result<MemoryRetentionReport, MemoryError> {
        self.apply_retention_at(policy, now_millis())
    }

    pub fn apply_retention_at(
        &mut self,
        policy: MemoryRetentionPolicy,
        now: u64,
    ) -> Result<MemoryRetentionReport, MemoryError> {
        self.apply_retention_protecting_at(policy, now, |_| false)
    }

    /// Protected records are untouched and do not count toward capacity.
    pub fn apply_retention_protecting(
        &mut self,
        policy: MemoryRetentionPolicy,
        protected: impl Fn(&Memory) -> bool,
    ) -> Result<MemoryRetentionReport, MemoryError> {
        self.apply_retention_protecting_at(policy, now_millis(), protected)
    }

    pub fn apply_retention_protecting_at(
        &mut self,
        policy: MemoryRetentionPolicy,
        now: u64,
        protected: impl Fn(&Memory) -> bool,
    ) -> Result<MemoryRetentionReport, MemoryError> {
        self.retain_at(policy, now, protected, Aging::Priority)
    }

    /// For an explicit expiry contract, apply the same lifetime to every
    /// unprotected record, regardless of priority.
    pub fn apply_strict_retention_at(
        &mut self,
        policy: MemoryRetentionPolicy,
        now: u64,
        protected: impl Fn(&Memory) -> bool,
    ) -> Result<MemoryRetentionReport, MemoryError> {
        self.retain_at(policy, now, protected, Aging::Strict)
    }

    fn retain_at(
        &mut self,
        policy: MemoryRetentionPolicy,
        now: u64,
        protected: impl Fn(&Memory) -> bool,
        aging: Aging,
    ) -> Result<MemoryRetentionReport, MemoryError> {
        if let Some(minimum) = policy.min_importance {
            validate_importance(minimum)?;
        }
        let mut report = MemoryRetentionReport::default();
        let mut removed = BTreeSet::new();
        let mut ranked = Vec::new();
        let half_life = policy.decay_half_life_millis.filter(|&v| v > 0);
        for memory in self.memories.values_mut().filter(|m| !protected(m)) {
            let age = now.saturating_sub(memory.created_at);
            let lifetime = aging.lifetime(memory);
            if let Some(half_life) = half_life.filter(|_| age > 0) {
                let previous_importance = memory.importance;
                let elapsed = age as f64 / (half_life as f64 * lifetime as f64);
                let new_importance = (previous_importance * 0.5_f64.powf(elapsed)).clamp(0.0, 1.0);
                if new_importance < previous_importance {
                    memory.importance = new_importance;
                    report.decayed_memories.push(MemoryImportanceAdjustment {
                        memory_id: memory.id.clone(),
                        previous_importance,
                        new_importance,
                    });
                }
            }

            if policy
                .max_age_millis
                .is_some_and(|max| age > max.saturating_mul(lifetime))
                || policy
                    .min_importance
                    .is_some_and(|floor| memory.importance < floor)
            {
                removed.insert(memory.id.clone());
            } else if policy.max_memories.is_some() {
                ranked.push(&*memory);
            }
        }
        if let Some(cap) = policy.max_memories {
            if ranked.len() > cap {
                ranked.select_nth_unstable_by(cap, |left, right| {
                    right
                        .importance
                        .total_cmp(&left.importance)
                        .then_with(|| right.created_at.cmp(&left.created_at))
                        .then_with(|| right.id.cmp(&left.id))
                });
                removed.extend(ranked[cap..].iter().map(|memory| memory.id.clone()));
            }
        }

        for id in &removed {
            self.memories.remove(id);
            self.index.remove_document(id);
        }
        if !removed.is_empty() {
            report.removed_relationship_ids = self
                .remove_citations(|id| removed.contains(id))
                .removed_relationship_ids;
        }
        report.removed_memory_ids = removed.into_iter().collect();
        Ok(report)
    }
}
