use super::{add_memory, base, base_relationship, base_temporal_fact, context_options};
use crate::{MemoryManager, MemoryPatch, MemoryRecallOptions, MemorySearchOptions};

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
fn chat_search_uses_content_and_a_single_word_can_name_a_tag() {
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
    assert!(chat(&manager, "private cornfields").is_empty());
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
    assert!(chat(&manager, "Did they recommend?").is_empty());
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
    for question in [
        "What is Robin's navigator called?",
        "Robin, navigator",
        "Wie heißt Robins Navigator?",
    ] {
        assert_eq!(chat(&manager, question)[0], best.id, "{question}");
        let context = manager.select_context(context_options(question, 1), |_| true);
        assert_eq!(context[0].id, best.id);
    }
    assert_eq!(chat(&manager, "Robin").len(), 10);
}

#[test]
fn the_newer_or_more_important_of_two_equal_matches_comes_first() {
    let mut manager = MemoryManager::new();
    let earlier = add_memory(&mut manager, base(|m| m.content = "Orchard is open".into()));
    let later = add_memory(&mut manager, base(|m| m.content = "Orchard is shut".into()));
    for (note, day) in [(&earlier, 1), (&later, 15)] {
        manager.memories.get_mut(&note.id).unwrap().created_at = day * 86_400_000;
    }
    assert_eq!(
        chat(&manager, "orchard"),
        [later.id.clone(), earlier.id.clone()]
    );
    for (id, importance, day) in [(&earlier.id, 1.0, 15), (&later.id, 0.1, 15)] {
        let note = manager.memories.get_mut(id).unwrap();
        note.importance = importance;
        note.created_at = day * 86_400_000;
    }
    assert_eq!(chat(&manager, "orchard"), [earlier.id, later.id]);
}

#[test]
fn recorded_facts_and_relationships_find_their_note_only_inside_their_scope() {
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
    for query in ["critic", "What drink does Leo prefer?"] {
        assert_eq!(
            chat(&manager, query),
            std::slice::from_ref(&visible.id),
            "{query}"
        );
        assert!(manager
            .recall_for_chat(query, "agent-1", None, Default::default(), None, |_| true)
            .is_empty());
    }
    assert!(chat(&manager, "unrelated astronomy").is_empty());
}
