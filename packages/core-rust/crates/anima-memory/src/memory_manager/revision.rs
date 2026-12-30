//! Earlier builds retired a changed preference by tagging it. Keep those
//! records out of chat. New corrections edit or remove the old note instead.

use super::{Memory, MemoryType};

const SUPERSEDED: &str = "superseded-by:";

impl Memory {
    pub fn is_superseded(&self) -> bool {
        self.memory_type == MemoryType::Reflection
            && self.tags.as_deref().is_some_and(|tags| {
                tags.iter().any(|tag| {
                    tag.strip_prefix(SUPERSEDED)
                        .and_then(|id| id.strip_prefix("mem-"))
                        .and_then(|tail| tail.split_once('-'))
                        .is_some_and(|(when, seq)| {
                            when.parse::<u64>().is_ok() && seq.parse::<u64>().is_ok()
                        })
                })
            })
    }
}
