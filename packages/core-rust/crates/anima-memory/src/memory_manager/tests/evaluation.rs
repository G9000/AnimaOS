use super::{add_memory, base, MemoryEvaluationDecision, MemoryManager, MemoryScope, MemoryType};

#[test]
fn preview_is_pure_and_a_stronger_repeat_promotes_only_the_canonical_record() {
    let mut manager = MemoryManager::new();
    let first = add_memory(
        &mut manager,
        base(|m| {
            m.content = "Léa needs an aisle seat because of her knee.".into();
            m.importance = 0.32;
            m.tags = Some(vec!["owner".into()]);
        }),
    );
    let mut snapshot = manager.snapshot();
    snapshot.memories[0].created_at = 1;
    manager.replace_snapshot(snapshot.clone());
    let later = add_memory(
        &mut manager,
        base(|m| {
            m.content = "léa needs an aisle seat because of her knee".into();
            m.importance = 0.42;
        }),
    );
    let repeat = base(|m| {
        m.content = "  LÉA  needs an aisle seat because of her knee  ".into();
        m.importance = 0.97;
        m.tags = Some(vec!["untrusted".into()]);
    });
    let preview = manager
        .evaluate_new_memory(&repeat, Default::default())
        .unwrap();
    assert_eq!(preview.decision, MemoryEvaluationDecision::Merge);
    assert_eq!(
        preview.duplicate_memory_id.as_deref(),
        Some(first.id.as_str())
    );
    assert_eq!(manager.get(&first.id).unwrap().importance, 0.32);
    let outcome = manager
        .add_evaluated(repeat.clone(), Default::default())
        .unwrap();
    assert_eq!(outcome.evaluation, preview);
    let mut expected = snapshot.memories[0].clone();
    expected.importance = 0.97;
    assert_eq!(outcome.memory, Some(expected.clone()));
    assert_eq!(manager.get(&first.id), Some(expected));
    assert_eq!(manager.get(&later.id), Some(later));
    let before = manager.snapshot();
    for importance in [0.1, 0.97] {
        let mut again = repeat.clone();
        again.importance = importance;
        assert!(manager
            .add_evaluated(again, Default::default())
            .unwrap()
            .memory
            .is_none());
    }
    assert_eq!(manager.snapshot(), before);
}

#[test]
fn merge_never_crosses_scope_or_changes_the_meaning_of_a_statement() {
    let mut manager = MemoryManager::new();
    let content = "I need 2 tickets for AZ-9.";
    add_memory(&mut manager, base(|m| m.content = content.into()));
    for candidate in [
        base(|m| {
            m.content = content.into();
            m.agent_id = "b".into();
        }),
        base(|m| {
            m.content = content.into();
            m.scope = Some(MemoryScope::Shared);
        }),
        base(|m| {
            m.content = content.into();
            m.room_id = Some("train".into());
        }),
        base(|m| {
            m.content = content.into();
            m.session_id = Some("s".into());
        }),
        base(|m| {
            m.content = content.into();
            m.world_id = Some("w".into());
        }),
        base(|m| {
            m.content = content.into();
            m.memory_type = MemoryType::Observation;
        }),
        base(|m| m.content = "I need 2 tickets for AZ-9?".into()),
        base(|m| m.content = "I need 3 tickets for AZ-9.".into()),
        base(|m| m.content = "I never need 2 tickets for AZ-9.".into()),
        base(|m| m.content = "I need 2 tickets for az-9.".into()),
    ] {
        let eval = manager
            .evaluate_new_memory(&candidate, Default::default())
            .unwrap();
        assert_eq!(
            eval.decision,
            MemoryEvaluationDecision::Store,
            "{candidate:?}"
        );
    }
}

#[test]
fn quoted_values_stay_literal_but_apostrophes_in_prose_are_ordinary() {
    for (original, distinct) in [
        ("Branch 'Night Shift'", "Branch 'night shift'"),
        ("Branch ‘Main’", "Branch ‘main’"),
        ("Name \"Abc\"", "Name \"abc\""),
        ("Use `Foo  Bar`", "Use `Foo Bar`"),
    ] {
        assert_ne!(
            crate::statement_key(original),
            crate::statement_key(distinct)
        );
    }
    for (original, repeat) in [
        ("It's Mia's   choice.", "it's Mia's choice"),
        ("Mia’s choice.", "MIA’S CHOICE"),
        ("我住在槟城。", "我住在槟城"),
    ] {
        assert_eq!(crate::statement_key(original), crate::statement_key(repeat));
    }
}

#[test]
fn ignores_low_value_observations_and_keeps_short_facts_in_any_language() {
    let manager = MemoryManager::new();
    let ephemeral = base(|m| {
        m.memory_type = MemoryType::Observation;
        m.content = "Waiting for the page to finish loading right now.".into();
        m.importance = 0.04;
    });
    let eval = manager
        .evaluate_new_memory(&ephemeral, Default::default())
        .unwrap();
    assert_eq!(eval.decision, MemoryEvaluationDecision::Ignore);
    for content in [
        "AB+",
        "不吃辣",
        "OK is the launch code",
        "Thanks, I use Linux.",
        "Use UTC.",
    ] {
        let candidate = base(|m| m.content = content.into());
        let eval = manager
            .evaluate_new_memory(&candidate, Default::default())
            .unwrap();
        assert_eq!(eval.decision, MemoryEvaluationDecision::Store, "{content}");
    }
}
