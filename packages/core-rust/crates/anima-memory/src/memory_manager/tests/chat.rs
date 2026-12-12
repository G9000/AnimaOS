use super::{add_memory, base, base_relationship, base_temporal_fact, context_options};
use crate::{
    MemoryManager, MemoryPatch, MemoryRecallOptions, MemoryRecallWeights, MemorySearchOptions,
};

fn chat(manager: &MemoryManager, query: &str) -> Vec<String> {
    manager
        .recall_for_chat(
            query,
            "agent-1",
            Some("room-1"),
            MemoryRecallOptions::default(),
            None,
            |_| true,
        )
        .into_iter()
        .map(|result| result.memory.id)
        .collect()
}

#[test]
fn chat_search_uses_content_for_questions_and_preserves_literal_metadata_lookup() {
    let mut manager = MemoryManager::new();
    let note = add_memory(
        &mut manager,
        base(|m| {
            m.content = "The committee recommended the recycling strategy.".into();
            m.tags = Some(vec!["bluebird".into()]);
        }),
    );
    let unrelated = "What are the private researcher notes about cornfields?";
    assert!(!manager
        .search(unrelated, MemorySearchOptions::default())
        .is_empty());
    assert!(chat(&manager, unrelated).is_empty());
    assert!(chat(&manager, "  ").is_empty());
    for query in [
        "bluebird",
        "What did they recommend?",
        "Which strategic priorities?",
    ] {
        assert_eq!(
            chat(&manager, query),
            std::slice::from_ref(&note.id),
            "{query}"
        );
    }
    manager
        .update_memory(
            &note.id,
            MemoryPatch {
                content: Some("The committee adjourned.".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert!(chat(&manager, "What did they recommend?").is_empty());
    assert_eq!(chat(&manager, "bluebird"), [note.id]);
}

#[test]
fn repeated_names_do_not_crowd_out_topic_matches_or_hide_literal_searches() {
    let mut manager = MemoryManager::new();
    for n in 0..12 {
        add_memory(
            &mut manager,
            base(|m| m.content = format!("Robin visited port {n}")),
        );
    }
    let best = add_memory(
        &mut manager,
        base(|m| m.content = "Robin's navigator was Jules".into()),
    );
    for n in 0..30 {
        add_memory(
            &mut manager,
            base(|m| {
                m.agent_id = "foreign".into();
                m.content = format!("other content {n}");
            }),
        );
    }
    for (question, ids) in [
        ("What is Robin's navigator called?", vec![best.id.clone()]),
        ("What is Robin’s mechanic called?", vec![]),
    ] {
        assert_eq!(chat(&manager, question), ids, "{question}");
        let context = manager.select_context(context_options(question, 6), |_| true);
        assert_eq!(context.into_iter().map(|m| m.id).collect::<Vec<_>>(), ids);
    }
    assert_eq!(chat(&manager, "Robin").len(), 10);
}

#[test]
fn latest_prioritizes_matching_updates_and_respects_explicit_weights() {
    let mut manager = MemoryManager::new();
    let earlier = add_memory(&mut manager, base(|m| m.content = "Orchard update".into()));
    let later = add_memory(
        &mut manager,
        base(|m| m.content = "A longer orchard update on the harvest and pruning".into()),
    );
    let unrelated = add_memory(&mut manager, base(|m| m.content = "Latest calendar".into()));
    for (note, day) in [(&earlier, 1), (&later, 15), (&unrelated, 16)] {
        manager.memories.get_mut(&note.id).unwrap().created_at = day * 86_400_000;
    }
    let query = "latest orchard update";
    assert_eq!(
        chat(&manager, query),
        [later.id.clone(), earlier.id.clone()]
    );
    assert_eq!(chat(&manager, "previous orchard update")[0], earlier.id);
    let explicit = manager.recall_for_chat(
        query,
        "agent-1",
        None,
        MemoryRecallOptions {
            weights: Some(MemoryRecallWeights {
                recency: 0.0,
                ..Default::default()
            }),
            ..Default::default()
        },
        None,
        |_| true,
    );
    assert_eq!(explicit[0].memory.id, earlier.id);
}

#[test]
fn chat_search_checks_the_links_scope_before_relationship_or_time_limits() {
    let mut manager = MemoryManager::new();
    let visible = add_memory(
        &mut manager,
        base(|m| m.content = "Follow the purple route".into()),
    );
    let other = add_memory(
        &mut manager,
        base(|m| m.content = "Follow the yellow route".into()),
    );
    for (id, same_room) in [(&visible.id, true), (&other.id, false)] {
        manager
            .upsert_agent_relationship(base_relationship(|link| {
                link.source_agent_id = "agent-1".into();
                link.target_agent_id = format!("critic-{id}");
                link.evidence_memory_ids = vec![id.clone()];
                link.strength = if same_room { 0.25 } else { 1.0 };
                link.world_id = None;
                link.session_id = None;
                if !same_room {
                    link.room_id = Some("room-2".into());
                }
            }))
            .unwrap();
        manager
            .add_temporal_fact(base_temporal_fact(|fact| {
                fact.evidence_memory_ids = vec![id.clone()];
                fact.confidence = if same_room { 0.25 } else { 1.0 };
                if same_room {
                    fact.world_id = None;
                    fact.session_id = None;
                }
            }))
            .unwrap();
    }
    for query in ["Where is the critic?", "What drink does Leo prefer?"] {
        let opts = MemoryRecallOptions {
            temporal_limit: Some(1),
            relationship_limit: Some(1),
            ..Default::default()
        };
        let results =
            manager.recall_for_chat(query, "agent-1", Some("room-1"), opts.clone(), None, |_| {
                true
            });
        assert_eq!(results.len(), 1, "{query}");
        assert_eq!(results[0].memory.id, visible.id);
        assert!(manager
            .recall_for_chat(query, "agent-1", None, opts, None, |_| true)
            .is_empty());
    }
    assert!(chat(&manager, "unrelated astronomy").is_empty());
}
