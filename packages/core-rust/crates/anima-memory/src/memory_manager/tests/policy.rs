use super::*;

fn note(text: &str, importance: f64) -> NewMemory {
    base(|m| {
        m.content = text.into();
        m.importance = importance;
    })
}

#[test]
fn priority_adds_a_finite_grace_period_only_for_facts() {
    let mut manager = MemoryManager::new();
    let important = add_memory(&mut manager, note("I work as a translator.", 0.85));
    let ordinary = add_memory(&mut manager, note("My museum ticket is for Sunday.", 0.6));
    let mut status = note("An urgent upload finished.", 1.0);
    status.memory_type = MemoryType::TaskResult;
    let finished = add_memory(&mut manager, status);
    let age = MemoryRetentionPolicy {
        max_age_millis: Some(10000),
        ..Default::default()
    };
    let now = finished.created_at;
    manager
        .apply_retention_at(age.clone(), now + 15000)
        .unwrap();
    assert!(manager.get_ref(&important.id).is_some());
    assert!(manager.get_ref(&ordinary.id).is_none());
    assert!(manager.get_ref(&finished.id).is_none());
    manager.apply_retention_at(age, now + 50000).unwrap();
    assert!(manager.get_ref(&important.id).is_none());
}

#[test]
fn priority_slows_decay_without_overriding_a_hard_floor_or_capacity() {
    let mut manager = MemoryManager::new();
    let critical = add_memory(&mut manager, note("Never use fluorescent lighting.", 0.98));
    let policy = MemoryRetentionPolicy {
        decay_half_life_millis: Some(10000),
        min_importance: Some(0.2),
        ..Default::default()
    };
    let now = critical.created_at + 60000;
    let report = manager.apply_retention_at(policy, now).unwrap();
    assert_eq!(report.decayed_memories.len(), 1);
    assert!(manager.get_ref(&critical.id).is_some());
    let floor = MemoryRetentionPolicy {
        min_importance: Some(0.9),
        ..Default::default()
    };
    manager.apply_retention_at(floor, now).unwrap();
    assert!(manager.get_ref(&critical.id).is_none());
    add_memory(&mut manager, note("I live abroad.", 1.0));
    add_memory(&mut manager, note("I always pay by card.", 0.95));
    let cap = MemoryRetentionPolicy {
        max_memories: Some(1),
        ..Default::default()
    };
    manager.apply_retention(cap).unwrap();
    assert_eq!(manager.size(), 1);
}
