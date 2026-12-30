use super::{add_memory, base, base_temporal_fact, context_options};
use crate::{
    Memory, MemoryManager, MemoryRecallOptions, MemoryScope, MemoryType, MemoryVectorIndex,
    VectorMemoryHit,
};

fn fact(manager: &mut MemoryManager, text: &str, day: u64) -> Memory {
    let entry = add_memory(manager, base(|memory| memory.content = text.into()));
    let stored = manager.memories.get_mut(&entry.id).unwrap();
    stored.created_at = day * 86_400_000;
    stored.clone()
}

fn tool(manager: &MemoryManager, query: &str) -> Vec<String> {
    manager
        .recall_for_chat(
            query,
            "agent-1",
            Some("room-current"),
            MemoryRecallOptions::default(),
            None,
            |_| true,
        )
        .into_iter()
        .map(|hit| hit.memory.id)
        .collect()
}

fn prompt(manager: &MemoryManager, query: &str) -> Vec<String> {
    manager
        .select_context(context_options(query, 6), |_| true)
        .into_iter()
        .map(|hit| hit.id)
        .collect()
}

struct Similar(String);

impl MemoryVectorIndex for Similar {
    fn search(&self, _: &str, _: usize) -> Vec<VectorMemoryHit> {
        vec![VectorMemoryHit {
            memory_id: self.0.clone(),
            score: 1.0,
        }]
    }
}

#[test]
fn a_project_code_leads_its_own_note_past_near_copies_and_similar_meaning() {
    let mut manager = MemoryManager::new();
    let correct = fact(&mut manager, "prj-41 is due on Friday.", 1);
    let mut distractors = Vec::new();
    for text in [
        "PRJ-410 release date",
        "PRJ-14 release date",
        "PRJ-41-B release date",
        "XPRJ-41 release date",
    ] {
        distractors.push(add_memory(
            &mut manager,
            base(|m| {
                m.content = text.into();
                m.importance = 1.0;
            }),
        ));
    }
    let index = Similar(distractors[0].id.clone());
    for query in [
        "What is the release date for PRJ-41?",
        "PRJ-41",
        "请查PRJ-41进度",
    ] {
        let results = manager.recall_for_chat(
            query,
            "agent-1",
            None,
            MemoryRecallOptions::default(),
            Some(&index),
            |_| true,
        );
        assert_eq!(results[0].memory, correct);
        let context = manager.select_context_with_vector_index(
            context_options(query, 6),
            Some(&index),
            |_| true,
        );
        assert_eq!(context[0], correct, "{query}");
    }
    for search in [tool, prompt] {
        let compared = search(&manager, "Compare PRJ-41 and PRJ-14");
        for wanted in [&correct.id, &distractors[1].id] {
            assert!(compared[..2].contains(wanted), "{compared:?}");
        }
    }
}

#[test]
fn short_codes_survive_single_character_token_filtering() {
    let mut manager = MemoryManager::new();
    let wanted = fact(&mut manager, "Q-2 arrived on Tuesday.", 1);
    fact(&mut manager, "Q-20 arrives on Wednesday.", 2);
    fact(&mut manager, "Q_2 arrives on Thursday.", 3);
    for search in [tool, prompt] {
        for query in ["Q-2", "Where is Q-2?", "Q-2的记录"] {
            assert_eq!(
                search(&manager, query),
                std::slice::from_ref(&wanted.id),
                "{query}"
            );
        }
        assert!(search(&manager, "Q-3").is_empty());
    }
}

#[test]
fn measurements_and_ordinary_numbered_phrases_do_not_become_project_codes() {
    let mut manager = MemoryManager::new();
    let note = fact(
        &mut manager,
        "The course includes a navigation workshop.",
        1,
    );
    for query in ["12-week course", "3-day workshop", "part-2 navigation"] {
        for search in [tool, prompt] {
            assert_eq!(
                search(&manager, query),
                std::slice::from_ref(&note.id),
                "{query}"
            );
        }
    }
}

#[test]
fn repeated_facts_leave_a_result_slot_for_distinct_evidence_without_hiding_events() {
    let mut manager = MemoryManager::new();
    let detail = fact(&mut manager, "Aster ships on Mondays.", 1);
    fact(&mut manager, "Aster opens early.", 2);
    let latest = fact(&mut manager, "ASTER   opens early", 3);
    let hits = manager.recall_for_chat(
        "Aster",
        "agent-1",
        None,
        MemoryRecallOptions {
            limit: Some(2),
            ..Default::default()
        },
        None,
        |_| true,
    );
    assert_eq!(hits.len(), 2);
    assert_eq!(hits[0].memory.id, latest.id);
    assert_eq!(hits[1].memory.id, detail.id);
    assert_eq!(manager.search("Aster", Default::default()).len(), 3);

    for _ in 0..2 {
        add_memory(
            &mut manager,
            base(|m| {
                m.memory_type = MemoryType::Observation;
                m.content = "Aster arrived.".into();
            }),
        );
    }
    assert_eq!(tool(&manager, "arrived").len(), 2);
}

#[test]
fn narrowing_to_a_topic_cannot_turn_a_common_owner_into_the_rarest_word() {
    let mut manager = MemoryManager::new();
    for n in 0..12 {
        fact(&mut manager, &format!("Inez visited site {n}."), 1);
    }
    fact(&mut manager, "Inez plays cello.", 2);
    let specific = fact(
        &mut manager,
        "The cello ensemble rehearses at the conservatory every Monday morning.",
        2,
    );
    for search in [tool, prompt] {
        assert_eq!(
            search(&manager, "When does Inez’s cello ensemble meet?")[0],
            specific.id
        );
    }
}

#[test]
fn cjk_place_name_matches_the_pair_not_an_isolated_shared_character() {
    let mut manager = MemoryManager::new();
    let wanted = fact(&mut manager, "京都の研修は三月です", 1);
    fact(&mut manager, "東京の会議は五月です", 2);
    for search in [tool, prompt] {
        assert_eq!(search(&manager, "京都"), std::slice::from_ref(&wanted.id));
    }
}

fn record_preference(
    manager: &mut MemoryManager,
    memory: &Memory,
    previous: Option<&str>,
) -> String {
    manager
        .add_temporal_fact(base_temporal_fact(|fact| {
            fact.value = Some(memory.content.clone());
            fact.room_id = None;
            fact.world_id = None;
            fact.session_id = None;
            fact.evidence_memory_ids = vec![memory.id.clone()];
            fact.supersedes_fact_ids = previous.into_iter().map(str::to_owned).collect();
        }))
        .unwrap()
        .id
}

#[test]
fn other_agents_and_metadata_cannot_change_chat_order_or_scores() {
    let mut manager = MemoryManager::new();
    let alpine = fact(&mut manager, "Alpine routes", 1);
    fact(&mut manager, "Forest trails", 1);
    let rank = |manager: &MemoryManager| {
        manager.recall_for_chat(
            "Compare alpine and forest",
            "agent-1",
            None,
            MemoryRecallOptions::default(),
            None,
            |_| true,
        )
    };
    let before = rank(&manager);
    assert_eq!(before.len(), 2);
    for _ in 0..20 {
        add_memory(
            &mut manager,
            base(|m| {
                m.agent_id = "another".into();
                m.content = "Alpine".repeat(40) + " alpine";
            }),
        );
    }
    assert_eq!(rank(&manager), before);
    let note = manager.memories.get_mut(&alpine.id).unwrap();
    note.tags = Some(vec!["forest ".repeat(50)]);
    let note = note.clone();
    manager.index_memory(&note);
    let after = rank(&manager);
    assert_eq!(after[0].memory.id, before[0].memory.id);
    assert_eq!(after[0].score, before[0].score);
    assert_eq!(after[1].score, before[1].score);
}

#[test]
fn repeating_inflections_of_one_word_is_not_multiple_evidence() {
    let mut manager = MemoryManager::new();
    fact(&mut manager, "Trail route opens today.", 1);
    fact(&mut manager, "Trail trails open today.", 1);
    let hits = manager.recall_for_chat(
        "Where is the trail?",
        "agent-1",
        None,
        MemoryRecallOptions::default(),
        None,
        |_| true,
    );
    assert_eq!(hits.len(), 2);
    assert_eq!(hits[0].lexical_score, hits[1].lexical_score);
}

#[test]
fn a_recorded_replacement_comes_first_and_the_earlier_note_stays_available() {
    let mut manager = MemoryManager::new();
    let old = fact(&mut manager, "I order oolong.", 1);
    let new = fact(&mut manager, "Rooibos now.", 4);
    fact(&mut manager, "Blue kettle.", 5);
    let prior = record_preference(&mut manager, &old, None);
    record_preference(&mut manager, &new, Some(&prior));
    // Neither route sees the new note itself, only the one it replaced.
    let similar = Similar(old.id.clone());
    for (query, index) in [
        ("oolong", None),
        (
            "Something for the guests?",
            Some(&similar as &dyn MemoryVectorIndex),
        ),
    ] {
        let select = |hidden: &str| {
            manager
                .select_context_with_vector_index(context_options(query, 2), index, |m| {
                    m.id != hidden
                })
                .into_iter()
                .map(|m| m.id)
                .collect::<Vec<_>>()
        };
        assert_eq!(select(""), [new.id.clone(), old.id.clone()]);
        assert_eq!(select(&new.id), std::slice::from_ref(&old.id));
        assert!(select(&old.id).is_empty());
        let hits = manager.recall_for_chat(
            query,
            "agent-1",
            None,
            MemoryRecallOptions::default(),
            index,
            |_| true,
        );
        assert_eq!(hits[0].memory, new);
        assert_eq!(hits[0].superseded_confidence, 0.0);
        assert!(hits[1].superseded_confidence >= 0.5);
    }
    // A shared note cannot replace a private one.
    manager.memories.get_mut(&new.id).unwrap().scope = MemoryScope::Shared;
    assert_eq!(prompt(&manager, "oolong"), std::slice::from_ref(&old.id));
}

#[test]
fn a_chain_of_corrections_leads_to_the_latest_available_note() {
    let mut manager = MemoryManager::new();
    let first = fact(&mut manager, "Oolong, please.", 1);
    let second = fact(&mut manager, "Rose instead.", 3);
    let last = fact(&mut manager, "Rooibos now.", 4);
    let start = record_preference(&mut manager, &first, None);
    let middle = record_preference(&mut manager, &second, Some(&start));
    record_preference(&mut manager, &last, Some(&middle));
    for search in [tool, prompt] {
        assert_eq!(search(&manager, "oolong")[0], last.id);
    }
}
