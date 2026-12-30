mod any_language;
mod chat;
mod evaluation;
mod policy;
mod relevance;

use std::thread::sleep;
use std::time::Duration;

use super::{
    AgentRelationshipOptions, MemoryContextOptions, MemoryEntityOptions, MemoryError,
    MemoryEvaluationDecision, MemoryEvaluationOptions, MemoryManager, MemoryRecallOptions,
    MemoryRetentionPolicy, MemoryScope, MemorySearchOptions, MemoryType, MemoryVectorIndex,
    NewAgentRelationship, NewMemory, NewMemoryEntity, NewTemporalFact, NewTemporalRelationship,
    RecentMemoryOptions, RelationshipEndpointKind, TemporalFactOptions, TemporalRecordStatus,
    TemporalRelationshipOptions, VectorMemoryHit,
};

fn base(overrides: impl FnOnce(&mut NewMemory)) -> NewMemory {
    let mut memory = NewMemory {
        agent_id: "agent-1".into(),
        agent_name: "researcher".into(),
        memory_type: MemoryType::Fact,
        content: "TypeScript is a statically typed language".into(),
        importance: 0.5,
        tags: None,
        scope: None,
        room_id: None,
        world_id: None,
        session_id: None,
    };
    overrides(&mut memory);
    memory
}

fn add_memory(manager: &mut MemoryManager, memory: NewMemory) -> super::Memory {
    manager.add(memory).expect("memory should be added")
}

fn retrieval_crowdout_fixture(excluded: impl Fn(&mut NewMemory)) -> (MemoryManager, super::Memory) {
    let mut manager = MemoryManager::new();
    let own = add_memory(
        &mut manager,
        base(|memory| {
            memory.content = format!(
                "needle eligible fact {}",
                "durable supporting detail ".repeat(80)
            );
            memory.importance = 0.8;
            memory.scope = Some(MemoryScope::Room);
            memory.room_id = Some("room-eligible".into());
            memory.world_id = Some("world-eligible".into());
            memory.session_id = Some("session-eligible".into());
        }),
    );
    for index in 0..8 {
        add_memory(
            &mut manager,
            base(|memory| {
                memory.content = format!("needle needle stronger {index}");
                memory.importance = 0.9;
                memory.scope = Some(MemoryScope::Room);
                memory.room_id = Some("room-eligible".into());
                memory.world_id = Some("world-eligible".into());
                memory.session_id = Some("session-eligible".into());
                excluded(memory);
            }),
        );
    }
    assert!(
        manager
            .index
            .search("needle", 3)
            .iter()
            .all(|result| result.id != own.id),
        "fixture must crowd the eligible fact out of the old global candidate pool"
    );
    (manager, own)
}

fn assert_retrieval_returns_eligible(
    manager: &MemoryManager,
    own: &super::Memory,
    options: MemorySearchOptions,
) {
    let results = manager.search("needle", options);
    assert_eq!(
        results.len(),
        1,
        "eligible records must not lose their slot to excluded matches"
    );
    assert_eq!(results[0].id, own.id);
    assert_eq!(results[0].content, own.content);
}

#[test]
fn retrieval_filter_owner_precedes_global_lexical_limit() {
    let (manager, own) =
        retrieval_crowdout_fixture(|memory| memory.agent_id = "foreign-owner".into());
    assert_retrieval_returns_eligible(
        &manager,
        &own,
        MemorySearchOptions {
            agent_id: Some("agent-1".into()),
            limit: Some(1),
            ..MemorySearchOptions::default()
        },
    );
}

#[test]
fn retrieval_filter_type_precedes_global_lexical_limit() {
    let (manager, own) =
        retrieval_crowdout_fixture(|memory| memory.memory_type = MemoryType::Reflection);
    assert_retrieval_returns_eligible(
        &manager,
        &own,
        MemorySearchOptions {
            memory_type: Some(MemoryType::Fact),
            limit: Some(1),
            ..MemorySearchOptions::default()
        },
    );
}

#[test]
fn retrieval_filter_scope_precedes_global_lexical_limit() {
    let (manager, own) =
        retrieval_crowdout_fixture(|memory| memory.scope = Some(MemoryScope::Private));
    assert_retrieval_returns_eligible(
        &manager,
        &own,
        MemorySearchOptions {
            scope: Some(MemoryScope::Room),
            room_id: Some("room-eligible".into()),
            world_id: Some("world-eligible".into()),
            session_id: Some("session-eligible".into()),
            limit: Some(1),
            ..MemorySearchOptions::default()
        },
    );
}

#[test]
fn retrieval_filter_minimum_importance_precedes_global_lexical_limit() {
    let (manager, own) = retrieval_crowdout_fixture(|memory| memory.importance = 0.1);
    assert_retrieval_returns_eligible(
        &manager,
        &own,
        MemorySearchOptions {
            min_importance: Some(0.7),
            limit: Some(1),
            ..MemorySearchOptions::default()
        },
    );
}

#[test]
fn retrieval_filter_existing_apis_return_no_records_at_zero_limit() {
    let mut manager = MemoryManager::new();
    add_memory(
        &mut manager,
        base(|memory| memory.content = "needle fact".into()),
    );
    assert!(manager.index.search("needle", 0).is_empty());
    assert!(manager
        .search(
            "needle",
            MemorySearchOptions {
                limit: Some(0),
                ..MemorySearchOptions::default()
            }
        )
        .is_empty());
    assert!(manager
        .recall(
            "needle",
            MemoryRecallOptions {
                limit: Some(0),
                ..MemoryRecallOptions::default()
            }
        )
        .is_empty());
    assert!(manager
        .get_recent(RecentMemoryOptions {
            limit: Some(0),
            ..RecentMemoryOptions::default()
        })
        .is_empty());
}

#[test]
fn retrieval_filter_preserves_bm25_corpus_scores_and_weighted_recall() {
    let (manager, own) =
        retrieval_crowdout_fixture(|memory| memory.agent_id = "foreign-owner".into());
    let before = manager.snapshot();
    let baseline = manager.index.search("needle", 9);
    let baseline_score = baseline
        .iter()
        .find(|result| result.id == own.id)
        .unwrap()
        .score;
    let admitted = [baseline[0].id.clone(), own.id.clone()];
    let expected_order: Vec<_> = baseline
        .iter()
        .filter(|result| admitted.contains(&result.id))
        .map(|result| (result.id.clone(), result.score))
        .collect();
    let admitted_order: Vec<_> = manager
        .index
        .search_filtered("needle", 2, |id| {
            admitted.iter().any(|allowed| allowed == id)
        })
        .into_iter()
        .map(|result| (result.id, result.score))
        .collect();
    assert_eq!(
        admitted_order, expected_order,
        "retain existing BM25 score order among eligible documents"
    );
    let filtered = manager
        .index
        .search_filtered("needle", 1, |id| id == own.id);
    assert_eq!(filtered.len(), 1);
    assert_eq!(filtered[0].id, own.id);
    assert_eq!(
        filtered[0].score, baseline_score,
        "eligibility must not recompute corpus statistics"
    );
    let options = MemorySearchOptions {
        agent_id: Some("agent-1".into()),
        memory_type: Some(MemoryType::Fact),
        scope: Some(MemoryScope::Room),
        room_id: Some("room-eligible".into()),
        world_id: Some("world-eligible".into()),
        session_id: Some("session-eligible".into()),
        min_importance: Some(0.7),
        limit: Some(2),
        ..MemorySearchOptions::default()
    };
    let search = manager.search_filtered("needle", options.clone(), |_| true);
    assert_eq!(search.len(), 1);
    assert_eq!(search[0].id, own.id);
    assert_eq!(search[0].score, baseline_score);
    let vector = StaticVectorIndex {
        hits: vec![VectorMemoryHit {
            memory_id: own.id.clone(),
            score: 0.7,
        }],
    };
    let recall = MemoryRecallOptions {
        search: options,
        limit: Some(2),
        recent_limit: Some(0),
        temporal_limit: Some(0),
        ..MemoryRecallOptions::default()
    };
    let results =
        manager.recall_with_vector_index_filtered("needle", recall, Some(&vector), |_| true);
    assert_eq!(results.len(), 1);
    assert_eq!(results[0].memory.id, own.id);
    assert_eq!(results[0].lexical_score, 1.0);
    assert_eq!(results[0].vector_score, 1.0);
    let weights = super::MemoryRecallWeights::default();
    let expected_score = weights.lexical + weights.importance * own.importance;
    assert!(
        (results[0].score - expected_score).abs() < 1e-12,
        "retain the existing exact-lexical vector suppression and weighting"
    );
    assert_eq!(manager.snapshot(), before);
}

#[test]
fn retrieval_filter_visibility_precedes_limits_on_each_recall_source() {
    for source in [
        "lexical",
        "recent",
        "vector",
        "relationship",
        "temporal",
        "fallback",
    ] {
        let mut manager = MemoryManager::new();
        let visible = add_memory(
            &mut manager,
            base(|memory| {
                memory.content = "Leo prefers mint tea needle visible".into();
                memory.importance = 0.1;
            }),
        );
        let hidden = add_memory(
            &mut manager,
            base(|memory| {
                memory.content = "Leo prefers mint tea needle hidden".into();
                memory.importance = 1.0;
            }),
        );
        manager.memories.get_mut(&visible.id).unwrap().created_at = 10;
        manager.memories.get_mut(&hidden.id).unwrap().created_at = 20;
        let mut options = MemoryRecallOptions {
            search: MemorySearchOptions {
                agent_id: Some("agent-1".into()),
                ..MemorySearchOptions::default()
            },
            limit: Some(1),
            lexical_limit: Some(0),
            recent_limit: Some(0),
            temporal_limit: Some(0),
            ..MemoryRecallOptions::default()
        };
        let vector = StaticVectorIndex {
            hits: vec![
                VectorMemoryHit {
                    memory_id: hidden.id.clone(),
                    score: 1.0,
                },
                VectorMemoryHit {
                    memory_id: visible.id.clone(),
                    score: 0.5,
                },
            ],
        };
        let mut query = "nonmatching lookup";
        match source {
            "lexical" => {
                options.lexical_limit = Some(1);
                query = "needle";
            }
            "recent" => options.recent_limit = Some(1),
            "vector" => options.lexical_limit = Some(2),
            "relationship" => {
                manager
                    .upsert_agent_relationship(base_relationship(|relationship| {
                        relationship.source_agent_id = "agent-1".into();
                        relationship.evidence_memory_ids =
                            vec![hidden.id.clone(), visible.id.clone()];
                    }))
                    .unwrap();
            }
            "temporal" | "fallback" => {
                options.entity_id = Some("user-leo".into());
                options.temporal_limit = Some(1);
                query = "What drink does Leo prefer?";
                manager
                    .add_temporal_fact(base_temporal_fact(|fact| {
                        if source == "temporal" {
                            fact.evidence_memory_ids = vec![hidden.id.clone(), visible.id.clone()];
                        }
                    }))
                    .unwrap();
            }
            _ => unreachable!(),
        }
        let before = manager.snapshot();
        let results = manager.recall_with_vector_index_filtered(
            query,
            options,
            (source == "vector").then_some(&vector as &dyn MemoryVectorIndex),
            |memory| memory.id != hidden.id,
        );
        assert_eq!(results.len(), 1, "{source} must retain the eligible fact");
        assert_eq!(
            results[0].memory.id, visible.id,
            "{source} must reject hidden candidates before final truncation"
        );
        match source {
            "lexical" => assert!(results[0].lexical_score > 0.0),
            "recent" => assert_eq!(results[0].recency_score, 1.0),
            "vector" => assert_eq!(
                results[0].vector_score, 1.0,
                "vector normalization uses only eligible hits"
            ),
            "relationship" => assert!(results[0].relationship_score > 0.0),
            "temporal" | "fallback" => assert!(results[0].temporal_score > 0.0),
            _ => unreachable!(),
        }
        assert_eq!(manager.snapshot(), before);
    }
}

#[test]
fn retrieval_filter_filtered_apis_handle_zero_empty_and_rejected_results() {
    let mut manager = MemoryManager::new();
    add_memory(
        &mut manager,
        base(|memory| memory.content = "needle fact".into()),
    );
    assert!(manager
        .index
        .search_filtered("needle", 0, |_| true)
        .is_empty());
    assert!(manager
        .search_filtered(
            "needle",
            MemorySearchOptions {
                limit: Some(0),
                ..MemorySearchOptions::default()
            },
            |_| true
        )
        .is_empty());
    assert!(manager
        .recall_with_vector_index_filtered(
            "needle",
            MemoryRecallOptions {
                limit: Some(0),
                ..MemoryRecallOptions::default()
            },
            None,
            |_| true
        )
        .is_empty());
    assert!(manager
        .get_recent_filtered(
            RecentMemoryOptions {
                limit: Some(0),
                ..RecentMemoryOptions::default()
            },
            |_| true
        )
        .is_empty());
    for query in ["", "nonmatching"] {
        assert!(manager
            .search_filtered(query, MemorySearchOptions::default(), |_| true)
            .is_empty());
    }
    assert!(manager
        .search_filtered("needle", MemorySearchOptions::default(), |_| false)
        .is_empty());
    assert!(manager
        .recall_with_vector_index_filtered("needle", MemoryRecallOptions::default(), None, |_| {
            false
        })
        .is_empty());
    assert!(manager
        .get_recent_filtered(RecentMemoryOptions::default(), |_| false)
        .is_empty());
}

fn context_options(query: &str, limit: usize) -> MemoryContextOptions {
    MemoryContextOptions {
        agent_id: "agent-1".into(),
        room_id: Some("room-current".into()),
        query: query.into(),
        limit,
    }
}

#[test]
fn context_keeps_old_topic_fact_after_twenty_irrelevant_reflections() {
    let mut manager = MemoryManager::new();
    let fact = add_memory(
        &mut manager,
        base(|memory| {
            memory.content = "The citron tea preference is unsweetened.".into();
            memory.importance = 0.1;
        }),
    );
    for index in 0..20 {
        add_memory(
            &mut manager,
            base(|memory| {
                memory.memory_type = MemoryType::Reflection;
                memory.content = format!("Completed unrelated spreadsheet task {index}.");
                memory.importance = 1.0;
            }),
        );
    }

    let selected = manager.select_context(
        context_options("What is my citron tea preference?", 6),
        |_| true,
    );
    assert_eq!(
        selected.iter().map(|memory| &memory.id).collect::<Vec<_>>(),
        vec![&fact.id]
    );
}

#[test]
fn context_filters_owner_type_and_visibility_before_limits() {
    let mut manager = MemoryManager::new();
    for index in 0..40 {
        add_memory(
            &mut manager,
            base(|memory| {
                memory.agent_id = "foreign-owner".into();
                memory.content = format!("citron tea foreign preference {index}");
                memory.importance = 1.0;
            }),
        );
    }
    for index in 0..12 {
        add_memory(
            &mut manager,
            base(|memory| {
                memory.content = format!("citron tea hidden preference {index}");
                memory.tags = Some(vec!["hidden".into()]);
                memory.importance = 1.0;
            }),
        );
        add_memory(
            &mut manager,
            base(|memory| {
                memory.content = format!("citron tea reflection {index}");
                memory.memory_type = MemoryType::Reflection;
                memory.importance = 1.0;
            }),
        );
    }
    let own = add_memory(
        &mut manager,
        base(|memory| {
            memory.content = "citron tea own preference unsweetened".into();
            memory.importance = 0.1;
        }),
    );

    // Reflections are core-eligible now; the caller's predicate decides which ones are visible.
    let selected = manager.select_context(context_options("citron tea preference", 1), |memory| {
        memory.memory_type == MemoryType::Fact
            && !memory
                .tags
                .as_ref()
                .is_some_and(|tags| tags.iter().any(|tag| tag == "hidden"))
    });
    assert_eq!(selected, vec![own]);
}

#[test]
fn context_accepts_a_reflection_when_the_predicate_allows_it() {
    let mut manager = MemoryManager::new();
    let lesson = add_memory(
        &mut manager,
        base(|memory| {
            memory.memory_type = MemoryType::Reflection;
            memory.content = "Lesson: always confirm the citron tea order.".into();
            memory.tags = Some(vec!["learning-review".into()]);
        }),
    );
    let ids = |predicate: &dyn Fn(&super::Memory) -> bool| {
        manager
            .select_context(context_options("citron tea", 6), |memory| predicate(memory))
            .into_iter()
            .map(|memory| memory.id)
            .collect::<Vec<_>>()
    };
    assert_eq!(ids(&|_| true), vec![lesson.id.clone()]);
    assert!(ids(&|memory| memory.memory_type == MemoryType::Fact).is_empty());
}

#[test]
fn context_requires_positive_distinct_term_relevance_without_recent_fallback() {
    let mut manager = MemoryManager::new();
    add_memory(
        &mut manager,
        base(|memory| {
            memory.content = "The user's pineapple preferences are known.".into();
            memory.importance = 1.0;
        }),
    );
    for query in ["", "?!", "citron", "apple"] {
        assert!(
            manager
                .select_context(context_options(query, 6), |_| true)
                .is_empty(),
            "unexpected context for {query:?}"
        );
    }
}

#[test]
fn context_preserves_short_and_non_english_query_terms() {
    let mut manager = MemoryManager::new();
    let fact = add_memory(
        &mut manager,
        base(|memory| memory.content = "茶 x daily ritual".into()),
    );
    assert_eq!(
        manager.select_context(context_options("茶 x", 1), |_| true),
        vec![fact]
    );
}

#[test]
fn chat_recall_and_excerpt_find_unspaced_evidence_within_long_records() {
    for (query, fact) in [
        ("下次京都出差日期", "京都出差是九月"),
        ("京都への出張はいつですか", "次の京都出張は九月です"),
        ("서울출장일정", "이번서울출장은구월입니다"),
        ("Where is Atlas京都?", "計画Atlas京都は九月"),
    ] {
        let mut manager = MemoryManager::new();
        let memory = add_memory(
            &mut manager,
            base(|m| {
                m.content = format!(
                    "{}。{fact}。{}",
                    "過去資料".repeat(140),
                    "無関係".repeat(80)
                );
            }),
        );
        let selected = manager.select_context(context_options(query, 1), |_| true);
        assert_eq!(selected, [memory], "{query}");
        let excerpt = super::context_excerpt(&selected[0].content, query, 44);
        assert!(excerpt.contains(fact), "{query} => {excerpt}");
        assert!(excerpt.chars().count() <= 44);
    }
}

#[test]
fn context_allows_owner_shared_private_and_exact_room_without_unprovided_provenance() {
    let mut manager = MemoryManager::new();
    let mut permitted = Vec::new();
    for scope in [MemoryScope::Shared, MemoryScope::Private, MemoryScope::Room] {
        let memory = add_memory(
            &mut manager,
            base(|memory| {
                memory.content = format!("citron tea allowed {}", scope.as_str());
                memory.scope = Some(scope);
                memory.room_id = (scope == MemoryScope::Room).then(|| "room-current".into());
            }),
        );
        permitted.push(memory.id);
        for provenance in ["world", "session"] {
            add_memory(
                &mut manager,
                base(|memory| {
                    memory.content = format!("citron tea excluded {} {provenance}", scope.as_str());
                    memory.scope = Some(scope);
                    memory.room_id = (scope == MemoryScope::Room).then(|| "room-current".into());
                    memory.world_id = (provenance == "world").then(|| "world-1".into());
                    memory.session_id = (provenance == "session").then(|| "session-1".into());
                    memory.importance = 1.0;
                }),
            );
        }
    }
    for room in [Some("room-other"), None] {
        add_memory(
            &mut manager,
            base(|memory| {
                memory.content = format!("citron tea excluded room {room:?}");
                memory.scope = Some(MemoryScope::Room);
                memory.room_id = room.map(String::from);
                memory.importance = 1.0;
            }),
        );
    }

    let mut selected = manager
        .select_context(context_options("citron tea", 6), |_| true)
        .into_iter()
        .map(|memory| memory.id)
        .collect::<Vec<_>>();
    selected.sort();
    permitted.sort();
    assert_eq!(selected, permitted);
    let mut options = context_options("citron tea", 6);
    options.room_id = None;
    let selected = manager.select_context(options, |_| true);
    assert_eq!(selected.len(), 2);
    assert!(selected
        .iter()
        .all(|memory| memory.scope != MemoryScope::Room));
}

#[test]
fn context_ranks_coverage_before_importance_then_recency_and_stable_id() {
    let mut manager = MemoryManager::new();
    for (id, content, importance, created_at) in [
        ("partial", "citron breakfast", 1.0, 100),
        ("less-important", "citron tea outside", 0.1, 100),
        ("tie-b", "citron tea evening", 0.7, 5),
        ("tie-a", "citron tea morning", 0.7, 5),
        ("newer", "citron tea desk", 0.7, 6),
    ] {
        let original = add_memory(
            &mut manager,
            base(|memory| {
                memory.content = content.into();
                memory.importance = importance;
            }),
        );
        let mut snapshot = manager.snapshot();
        let memory = snapshot
            .memories
            .iter_mut()
            .find(|memory| memory.id == original.id)
            .unwrap();
        memory.id = id.into();
        memory.created_at = created_at;
        manager.replace_snapshot(snapshot);
    }

    let selected = manager.select_context(context_options("citron citron tea", 6), |_| true);
    let ids: Vec<_> = selected.iter().map(|memory| memory.id.as_str()).collect();
    assert_eq!(
        ids,
        vec!["newer", "tie-a", "tie-b", "less-important", "partial"]
    );
    assert_eq!(
        manager.select_context(context_options("citron tea", 3), |_| true),
        selected[..3]
    );
}

#[test]
fn context_deduplicates_normalized_prompt_content_without_mutating_storage() {
    let mut manager = MemoryManager::new();
    add_memory(
        &mut manager,
        base(|memory| {
            memory.content = "  CITRON   tea preference.  ".into();
            memory.importance = 0.3;
        }),
    );
    let best = add_memory(
        &mut manager,
        base(|memory| {
            memory.content = "citron TEA preference.".into();
            memory.importance = 0.9;
        }),
    );
    add_memory(
        &mut manager,
        base(|memory| {
            memory.content = "Citron tea preference".into();
            memory.importance = 0.8;
        }),
    );
    let distinct = add_memory(
        &mut manager,
        base(|memory| {
            memory.content = "citron tea serving temperature".into();
            memory.importance = 0.5;
        }),
    );
    let before = manager.snapshot();
    let selected = manager.select_context(context_options("citron tea", 2), |_| true);
    assert_eq!(selected, vec![best, distinct]);
    assert_eq!(manager.snapshot(), before);
    assert!(manager
        .select_context(context_options("citron tea", 0), |_| true)
        .is_empty());
}

#[test]
fn context_bounds_query_characters() {
    let mut manager = MemoryManager::new();
    let note = add_memory(
        &mut manager,
        base(|memory| memory.content = "citron brief".into()),
    );
    let select = |query: &str| manager.select_context(context_options(query, 6), |_| true);
    assert!(select(&format!("{}citron", "what ".repeat(110))).is_empty());
    assert_eq!(select(&format!("citron {}", "what ".repeat(110))), [note]);
}

struct ContextVectorIndex {
    hits: Vec<VectorMemoryHit>,
    queries: std::cell::RefCell<Vec<(String, usize)>>,
}

impl MemoryVectorIndex for ContextVectorIndex {
    fn search(&self, _query: &str, _limit: usize) -> Vec<VectorMemoryHit> {
        panic!("context must use the filtered port");
    }

    fn search_filtered(
        &self,
        query: &str,
        limit: usize,
        _eligible: &dyn Fn(&str) -> bool,
    ) -> Vec<VectorMemoryHit> {
        self.queries.borrow_mut().push((query.into(), limit));
        // Deliberately ignore the contract to exercise the canonical bounded postfilter.
        self.hits.clone()
    }
}

#[test]
fn semantic_context_adds_meaning_and_falls_back_to_words() {
    let mut manager = MemoryManager::new();
    let lexical = add_memory(
        &mut manager,
        base(|memory| memory.content = "citron tea preference".into()),
    );
    let partial = add_memory(
        &mut manager,
        base(|memory| {
            memory.content = "citron breakfast".into();
            memory.importance = 1.0;
        }),
    );
    let semantic = add_memory(
        &mut manager,
        base(|memory| memory.content = "The beverage is served unsweetened.".into()),
    );
    let options = context_options("citron tea", 3);
    let expected = manager.select_context(options.clone(), |_| true);
    assert_eq!(expected, vec![lexical.clone(), partial.clone()]);
    let index = ContextVectorIndex {
        hits: vec![VectorMemoryHit {
            memory_id: semantic.id.clone(),
            score: 99.0,
        }],
        queries: Default::default(),
    };
    let before = manager.snapshot();
    let selected =
        manager.select_context_with_vector_index(options.clone(), Some(&index), |_| true);
    assert_eq!(selected.len(), 3);
    assert!(selected[..2].contains(&lexical) && selected[..2].contains(&semantic));
    assert_eq!(selected[2], partial);
    assert_eq!(
        index.queries.borrow().as_slice(),
        &[("citron tea".into(), 3)]
    );
    assert_eq!(
        manager.select_context_with_vector_index(options.clone(), None, |_| true),
        expected
    );
    let empty = ContextVectorIndex {
        hits: Vec::new(),
        queries: Default::default(),
    };
    assert_eq!(
        manager.select_context_with_vector_index(options, Some(&empty), |_| true),
        expected
    );
    assert_eq!(manager.snapshot(), before);
}

#[test]
fn semantic_context_excludes_lexical_copies_before_native_vector_top_k() {
    use crate::vector_index::{InMemoryVectorIndex, MemoryTextEmbedder, MemoryVectorError};
    use std::cell::Cell;
    use std::rc::Rc;

    struct CountingEmbedder(Rc<Cell<usize>>);
    impl MemoryTextEmbedder for CountingEmbedder {
        fn embed(&self, _text: &str) -> Result<Vec<f32>, MemoryVectorError> {
            self.0.set(self.0.get() + 1);
            Ok(vec![1.0, 0.0])
        }
    }
    let mut manager = MemoryManager::new();
    let embeddings = Rc::new(Cell::new(0));
    let mut index = InMemoryVectorIndex::new(CountingEmbedder(embeddings.clone()));
    for copy in 0..8 {
        let memory = add_memory(
            &mut manager,
            base(|memory| {
                memory.content = if copy % 2 == 0 {
                    "citron tea preference"
                } else {
                    "  CITRON   tea   preference  "
                }
                .into();
            }),
        );
        index.upsert_embedding(&memory.id, vec![1.0, 0.0]).unwrap();
    }
    let semantic = add_memory(
        &mut manager,
        base(|memory| {
            memory.content = "The beverage is served unsweetened.".into();
        }),
    );
    index
        .upsert_embedding(&semantic.id, vec![0.1, 1.0])
        .unwrap();
    let options = context_options("citron tea", 2);
    let lexical = manager.select_context(options.clone(), |_| true);
    assert_eq!(
        lexical.len(),
        1,
        "normalized copies occupy one lexical slot"
    );
    assert!(
        index
            .search("citron tea", 2)
            .iter()
            .all(|hit| hit.memory_id != semantic.id),
        "high-ranked lexical copies must crowd out the semantic fixture globally"
    );
    assert_eq!(embeddings.get(), 1);
    let before = manager.snapshot();
    let selected = manager.select_context_with_vector_index(options, Some(&index), |_| true);
    assert_eq!(selected, vec![lexical[0].clone(), semantic]);
    assert_eq!(
        embeddings.get(),
        2,
        "one bounded lookup fills the spare slot without overfetch or another embedding"
    );
    assert_eq!(manager.snapshot(), before);
}

#[test]
fn semantic_context_filters_canonical_scope_and_visibility_before_native_top_k() {
    use crate::vector_index::{InMemoryVectorIndex, MemoryTextEmbedder, MemoryVectorError};

    struct FixedEmbedder;
    impl MemoryTextEmbedder for FixedEmbedder {
        fn embed(&self, _text: &str) -> Result<Vec<f32>, MemoryVectorError> {
            Ok(vec![1.0, 0.0])
        }
    }
    let mut manager = MemoryManager::new();
    let mut index = InMemoryVectorIndex::new(FixedEmbedder);
    let mut permitted = Vec::new();
    for scope in [MemoryScope::Shared, MemoryScope::Private, MemoryScope::Room] {
        let memory = add_memory(
            &mut manager,
            base(|memory| {
                memory.content = format!("semantic eligible {}", scope.as_str());
                memory.scope = Some(scope);
                memory.room_id = (scope == MemoryScope::Room).then(|| "room-current".into());
            }),
        );
        index.upsert_embedding(&memory.id, vec![0.1, 1.0]).unwrap();
        permitted.push(memory.id);
    }
    for exclusion in [
        "foreign",
        "observation",
        "task",
        "world",
        "session",
        "other-room",
        "missing-room",
        "hidden",
    ] {
        let memory = add_memory(
            &mut manager,
            base(|memory| {
                memory.content = format!("excluded evidence {exclusion}");
                match exclusion {
                    "foreign" => memory.agent_id = "other".into(),
                    "observation" => memory.memory_type = MemoryType::Observation,
                    "task" => memory.memory_type = MemoryType::TaskResult,
                    "world" => memory.world_id = Some("world".into()),
                    "session" => memory.session_id = Some("session".into()),
                    "other-room" | "missing-room" => {
                        memory.scope = Some(MemoryScope::Room);
                        memory.room_id = (exclusion == "other-room").then(|| "other".into());
                    }
                    "hidden" => memory.tags = Some(vec!["hidden".into()]),
                    _ => unreachable!(),
                }
            }),
        );
        index.upsert_embedding(&memory.id, vec![1.0, 0.0]).unwrap();
    }
    index
        .upsert_embedding("missing-canonical", vec![1.0, 0.0])
        .unwrap();
    let query = "unmatched paraphrase";
    assert!(manager
        .select_context(context_options(query, 3), |_| true)
        .is_empty());
    assert!(index
        .search(query, 3)
        .iter()
        .all(|hit| !permitted.contains(&hit.memory_id)));
    let visible = |memory: &super::Memory| {
        memory
            .tags
            .as_ref()
            .is_none_or(|tags| !tags.iter().any(|tag| tag == "hidden"))
    };
    let before = manager.snapshot();
    let mut selected: Vec<_> = manager
        .select_context_with_vector_index(context_options(query, 3), Some(&index), visible)
        .into_iter()
        .map(|memory| memory.id)
        .collect();
    selected.sort();
    permitted.sort();
    assert_eq!(selected, permitted);
    let mut no_room = context_options(query, 3);
    no_room.room_id = None;
    let selected = manager.select_context_with_vector_index(no_room, Some(&index), visible);
    assert_eq!(selected.len(), 2);
    assert!(selected
        .iter()
        .all(|memory| memory.scope != MemoryScope::Room));
    assert_eq!(manager.snapshot(), before);
}

#[test]
fn semantic_context_ignores_unusable_hits_and_repeated_facts() {
    let mut manager = MemoryManager::new();
    for (id, content, importance, created_at) in [
        ("lexical", "citron fact", 0.1, 1),
        ("lexical-copy", "  CITRON   fact ", 1.0, 2),
        ("score", "best semantic evidence", 0.1, 1),
        ("importance", "important evidence", 0.9, 1),
        ("newer", "newer evidence", 0.7, 6),
        ("tie-a", "tie evidence", 0.7, 5),
        ("tie-b", "distinct tied evidence", 0.7, 5),
        ("duplicate", "  TIE   evidence ", 0.1, 1),
        ("hidden", "hidden evidence", 1.0, 99),
        ("beyond", "outside the shortlist", 1.0, 100),
    ] {
        let original = add_memory(
            &mut manager,
            base(|memory| {
                memory.content = content.into();
                memory.importance = importance;
            }),
        );
        let mut snapshot = manager.snapshot();
        let memory = snapshot
            .memories
            .iter_mut()
            .find(|memory| memory.id == original.id)
            .unwrap();
        memory.id = id.into();
        memory.created_at = created_at;
        manager.replace_snapshot(snapshot);
    }
    let index = ContextVectorIndex {
        hits: [
            ("hidden", 100.0),
            ("missing", 100.0),
            ("score", f64::NAN),
            ("score", f64::INFINITY),
            ("score", 0.0),
            ("score", -1.0),
            ("duplicate", 0.5),
            ("tie-b", 1.0),
            ("tie-a", 1.0),
            ("newer", 1.0),
            ("importance", 1.0),
            ("score", 2.0),
            ("lexical", 200.0),
            ("beyond", 999.0),
        ]
        .into_iter()
        .map(|(id, score)| VectorMemoryHit {
            memory_id: id.into(),
            score,
        })
        .collect(),
        queries: Default::default(),
    };
    let before = manager.snapshot();
    let selected = manager.select_context_with_vector_index(
        context_options("citron", 13),
        Some(&index),
        |memory| memory.id != "hidden",
    );
    let ids: Vec<_> = selected.iter().map(|memory| memory.id.as_str()).collect();
    // One copy of each fact, none that are hidden, missing or without a score.
    assert_eq!(ids[..2], ["lexical", "beyond"]);
    let mut rest = ids[2..].to_vec();
    rest.sort_unstable();
    assert_eq!(rest, ["importance", "newer", "score", "tie-a", "tie-b"]);
    assert_eq!(index.queries.borrow().len(), 1);
    assert_eq!(manager.snapshot(), before);
}

#[test]
fn semantic_context_bounds_a_unicode_query_and_skips_zero_or_blank_lookups() {
    let mut manager = MemoryManager::new();
    let fact = add_memory(
        &mut manager,
        base(|memory| memory.content = "citron preference".into()),
    );
    let index = ContextVectorIndex {
        hits: vec![VectorMemoryHit {
            memory_id: fact.id.clone(),
            score: 1.0,
        }],
        queries: Default::default(),
    };
    assert!(manager
        .select_context_with_vector_index(context_options("semantic", 0), Some(&index), |_| true)
        .is_empty());
    assert!(manager
        .select_context_with_vector_index(context_options(" \t\n", 6), Some(&index), |_| true)
        .is_empty());
    assert_eq!(
        manager.select_context_with_vector_index(
            context_options("citron", 1),
            Some(&index),
            |_| true
        ),
        vec![fact.clone()]
    );
    assert_eq!(index.queries.borrow_mut().drain(..).count(), 1);
    let query = format!("{}ignored-tail", "茶".repeat(512));
    assert_eq!(
        manager
            .select_context_with_vector_index(context_options(&query, 2), Some(&index), |_| true),
        vec![fact]
    );
    let queries = index.queries.borrow();
    assert_eq!(queries.len(), 1);
    assert_eq!(queries[0], ("茶".repeat(512), 1));
}

fn base_relationship(overrides: impl FnOnce(&mut NewAgentRelationship)) -> NewAgentRelationship {
    let mut relationship = NewAgentRelationship {
        source_kind: None,
        source_agent_id: "planner".into(),
        source_agent_name: "Planner".into(),
        target_kind: None,
        target_agent_id: "critic".into(),
        target_agent_name: "Critic".into(),
        relationship_type: "collaborates_with".into(),
        summary: Some("Critic pressure-tests Planner's launch assumptions.".into()),
        strength: 0.8,
        confidence: 0.7,
        evidence_memory_ids: vec!["mem-1".into()],
        tags: Some(vec!["launch".into()]),
        room_id: Some("room-1".into()),
        world_id: Some("world-1".into()),
        session_id: Some("session-1".into()),
    };
    overrides(&mut relationship);
    relationship
}

fn base_temporal_fact(overrides: impl FnOnce(&mut NewTemporalFact)) -> NewTemporalFact {
    let mut fact = NewTemporalFact {
        subject_kind: RelationshipEndpointKind::User,
        subject_id: "user-leo".into(),
        subject_name: "Leo".into(),
        predicate: "prefers_drink".into(),
        object_kind: None,
        object_id: None,
        object_name: None,
        value: Some("mint tea".into()),
        valid_from: Some(1_700_000_000_000),
        valid_to: None,
        observed_at: Some(1_700_000_000_000),
        confidence: 0.84,
        evidence_memory_ids: Vec::new(),
        supersedes_fact_ids: Vec::new(),
        status: None,
        tags: Some(vec!["preference".into()]),
        room_id: Some("room-1".into()),
        world_id: Some("world-1".into()),
        session_id: Some("session-1".into()),
    };
    overrides(&mut fact);
    fact
}

fn base_temporal_relationship(
    overrides: impl FnOnce(&mut NewTemporalRelationship),
) -> NewTemporalRelationship {
    let mut relationship = NewTemporalRelationship {
        source_kind: RelationshipEndpointKind::Agent,
        source_id: "planner".into(),
        source_name: "Planner".into(),
        target_kind: RelationshipEndpointKind::Agent,
        target_id: "critic".into(),
        target_name: "Critic".into(),
        relationship_type: "trusts_for_launch_review".into(),
        summary: Some("Planner trusts Critic for launch review.".into()),
        strength: 0.65,
        confidence: 0.72,
        valid_from: Some(1_700_000_000_000),
        valid_to: None,
        observed_at: Some(1_700_000_000_000),
        evidence_memory_ids: Vec::new(),
        supersedes_relationship_ids: Vec::new(),
        status: None,
        tags: Some(vec!["agent-agent".into()]),
        room_id: Some("room-1".into()),
        world_id: Some("world-1".into()),
        session_id: Some("session-1".into()),
    };
    overrides(&mut relationship);
    relationship
}

struct StaticVectorIndex {
    hits: Vec<VectorMemoryHit>,
}

#[test]
fn legacy_vector_index_filtered_default_is_object_safe_and_bounded() {
    use std::cell::Cell;

    struct LegacyIndex(Cell<usize>);
    impl MemoryVectorIndex for LegacyIndex {
        fn search(&self, _query: &str, limit: usize) -> Vec<VectorMemoryHit> {
            self.0.set(self.0.get() + 1);
            assert_eq!(limit, 2);
            ["hidden", "eligible", "beyond"]
                .into_iter()
                .map(|id| VectorMemoryHit {
                    memory_id: id.into(),
                    score: 1.0,
                })
                .collect()
        }
    }
    let legacy = LegacyIndex(Cell::new(0));
    let port: &dyn MemoryVectorIndex = &legacy;
    assert!(port
        .search_filtered("query", 0, &|_| panic!("zero limit must not filter"))
        .is_empty());
    assert_eq!(legacy.0.get(), 0);
    let examined = Cell::new(0);
    let hits = port.search_filtered("query", 2, &|id| {
        examined.set(examined.get() + 1);
        id != "hidden"
    });
    assert_eq!(legacy.0.get(), 1);
    assert_eq!(examined.get(), 2);
    assert_eq!(hits.len(), 1);
    assert_eq!(
        hits[0].memory_id, "eligible",
        "legacy fallback cannot backfill beyond old top-k"
    );
}

#[test]
fn filtered_vector_recall_applies_every_option_and_canonical_visibility_before_top_k() {
    use crate::vector_index::{InMemoryVectorIndex, MemoryTextEmbedder, MemoryVectorError};

    struct FixedEmbedder;
    impl MemoryTextEmbedder for FixedEmbedder {
        fn embed(&self, _text: &str) -> Result<Vec<f32>, MemoryVectorError> {
            Ok(vec![1.0, 0.0])
        }
    }
    for field in [
        "agent_id",
        "agent_name",
        "type",
        "scope",
        "room",
        "world",
        "session",
        "importance",
        "visible",
        "canonical",
    ] {
        let mut manager = MemoryManager::new();
        let own = add_memory(
            &mut manager,
            base(|memory| {
                memory.content = "stored semantic detail".into();
                memory.scope = Some(MemoryScope::Room);
                memory.room_id = Some("room".into());
                memory.world_id = Some("world".into());
                memory.session_id = Some("session".into());
                memory.importance = 0.8;
            }),
        );
        let excluded = add_memory(
            &mut manager,
            base(|memory| {
                memory.content = own.content.clone();
                memory.scope = Some(MemoryScope::Room);
                memory.room_id = own.room_id.clone();
                memory.world_id = own.world_id.clone();
                memory.session_id = own.session_id.clone();
                memory.importance = own.importance;
                match field {
                    "agent_id" => memory.agent_id = "other".into(),
                    "agent_name" => memory.agent_name = "other".into(),
                    "type" => memory.memory_type = MemoryType::Reflection,
                    "scope" => memory.scope = Some(MemoryScope::Private),
                    "room" => memory.room_id = Some("other".into()),
                    "world" => memory.world_id = Some("other".into()),
                    "session" => memory.session_id = Some("other".into()),
                    "importance" => memory.importance = 0.1,
                    _ => {}
                }
            }),
        );
        let mut search = MemorySearchOptions::default();
        match field {
            "agent_id" => search.agent_id = Some(own.agent_id.clone()),
            "agent_name" => search.agent_name = Some(own.agent_name.clone()),
            "type" => search.memory_type = Some(own.memory_type),
            "scope" => search.scope = Some(own.scope),
            "room" => search.room_id = own.room_id.clone(),
            "world" => search.world_id = own.world_id.clone(),
            "session" => search.session_id = own.session_id.clone(),
            "importance" => search.min_importance = Some(0.7),
            _ => {}
        }
        let mut index = InMemoryVectorIndex::new(FixedEmbedder);
        index.upsert_embedding(&own.id, vec![0.5, 0.5]).unwrap();
        let excluded_id = if field == "canonical" {
            "missing"
        } else {
            &excluded.id
        };
        index.upsert_embedding(excluded_id, vec![1.0, 0.0]).unwrap();
        assert_eq!(index.search("unmatched-query", 1)[0].memory_id, excluded_id);
        assert!(manager.search("unmatched-query", search.clone()).is_empty());
        let before = manager.snapshot();
        let hits = manager.recall_with_vector_index_filtered(
            "unmatched-query",
            MemoryRecallOptions {
                search,
                limit: Some(1),
                lexical_limit: Some(1),
                recent_limit: Some(0),
                temporal_limit: Some(0),
                ..MemoryRecallOptions::default()
            },
            Some(&index),
            |memory| field != "visible" || memory.id != excluded.id,
        );
        assert_eq!(hits.len(), 1, "{field}");
        assert_eq!(hits[0].memory.id, own.id, "{field}");
        assert_eq!(hits[0].vector_score, 1.0, "{field}");
        assert_eq!(manager.snapshot(), before, "{field}");
    }
}

#[test]
fn filtered_vector_recall_defends_against_oversized_and_invalid_adapter_hits() {
    struct NoncompliantIndex(Vec<VectorMemoryHit>);
    impl MemoryVectorIndex for NoncompliantIndex {
        fn search(&self, _query: &str, _limit: usize) -> Vec<VectorMemoryHit> {
            panic!("recall must use the filtered port");
        }
        fn search_filtered(
            &self,
            _query: &str,
            limit: usize,
            _eligible: &dyn Fn(&str) -> bool,
        ) -> Vec<VectorMemoryHit> {
            assert_eq!(limit, 7);
            self.0.clone()
        }
    }
    let mut manager = MemoryManager::new();
    let own = add_memory(&mut manager, base(|_| {}));
    let hidden = add_memory(&mut manager, base(|_| {}));
    let beyond = add_memory(&mut manager, base(|_| {}));
    let mut raw = vec![
        VectorMemoryHit {
            memory_id: "missing".into(),
            score: 99.0,
        },
        VectorMemoryHit {
            memory_id: hidden.id.clone(),
            score: 10.0,
        },
    ];
    raw.extend(
        [f64::NAN, f64::INFINITY, 0.0, -1.0, 0.4]
            .into_iter()
            .map(|score| VectorMemoryHit {
                memory_id: own.id.clone(),
                score,
            }),
    );
    raw.push(VectorMemoryHit {
        memory_id: beyond.id.clone(),
        score: 100.0,
    });
    let index = NoncompliantIndex(raw);
    let before = manager.snapshot();
    let hits = manager.recall_with_vector_index_filtered(
        "unmatched-query",
        MemoryRecallOptions {
            limit: Some(2),
            lexical_limit: Some(7),
            recent_limit: Some(0),
            temporal_limit: Some(0),
            ..MemoryRecallOptions::default()
        },
        Some(&index),
        |memory| memory.id != hidden.id,
    );
    assert_eq!(
        hits.len(),
        1,
        "extra hits beyond the requested candidate budget must not be examined"
    );
    assert_eq!(hits[0].memory.id, own.id);
    assert_eq!(
        hits[0].vector_score, 1.0,
        "only eligible finite positive hits normalize the vector score"
    );
    assert_eq!(manager.snapshot(), before);
}

impl MemoryVectorIndex for StaticVectorIndex {
    fn search(&self, _query: &str, limit: usize) -> Vec<VectorMemoryHit> {
        self.hits.iter().take(limit).cloned().collect()
    }
}

#[test]
fn add_assigns_unique_ids() {
    let mut manager = MemoryManager::new();
    let a = add_memory(
        &mut manager,
        base(|memory| memory.content = "fact one".into()),
    );
    let b = add_memory(
        &mut manager,
        base(|memory| memory.content = "fact two".into()),
    );

    assert!(!a.id.is_empty());
    assert!(!b.id.is_empty());
    assert_ne!(a.id, b.id);
}

#[test]
fn add_sets_created_at_to_now() {
    let mut manager = MemoryManager::new();
    let before = anima_core::primitives::now_millis();
    let memory = add_memory(&mut manager, base(|_| {}));
    let after = anima_core::primitives::now_millis();

    assert!(memory.created_at >= before);
    assert!(memory.created_at <= after);
}

#[test]
fn add_preserves_provided_fields() {
    let mut manager = MemoryManager::new();
    let memory = add_memory(
        &mut manager,
        base(|memory| {
            memory.agent_id = "a99".into();
            memory.agent_name = "writer".into();
            memory.memory_type = MemoryType::TaskResult;
            memory.content = "Task was completed successfully".into();
            memory.importance = 0.9;
            memory.tags = Some(vec!["done".into(), "verified".into()]);
            memory.scope = Some(MemoryScope::Room);
            memory.room_id = Some("room-1".into());
            memory.world_id = Some("world-1".into());
            memory.session_id = Some("session-1".into());
        }),
    );

    assert_eq!(memory.agent_id, "a99");
    assert_eq!(memory.agent_name, "writer");
    assert_eq!(memory.memory_type, MemoryType::TaskResult);
    assert_eq!(memory.content, "Task was completed successfully");
    assert_eq!(memory.importance, 0.9);
    assert_eq!(
        memory.tags,
        Some(vec!["done".to_string(), "verified".to_string()])
    );
    assert_eq!(memory.scope, MemoryScope::Room);
    assert_eq!(memory.room_id.as_deref(), Some("room-1"));
    assert_eq!(memory.world_id.as_deref(), Some("world-1"));
    assert_eq!(memory.session_id.as_deref(), Some("session-1"));
}

#[test]
fn add_defaults_room_scope_when_room_id_is_present() {
    let mut manager = MemoryManager::new();
    let memory = add_memory(
        &mut manager,
        base(|memory| memory.room_id = Some("room-1".into())),
    );

    assert_eq!(memory.scope, MemoryScope::Room);
}

#[test]
fn add_defaults_private_scope_without_room_id() {
    let mut manager = MemoryManager::new();
    let memory = add_memory(&mut manager, base(|_| {}));

    assert_eq!(memory.scope, MemoryScope::Private);
}

#[test]
fn add_rejects_non_finite_importance() {
    let mut manager = MemoryManager::new();

    for importance in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let result = manager.add(base(|memory| memory.importance = importance));
        assert!(
            result.is_err(),
            "importance {importance:?} should be rejected"
        );
    }

    assert_eq!(manager.size(), 0);
}

#[test]
fn add_rejects_out_of_range_importance() {
    let mut manager = MemoryManager::new();

    for importance in [-0.1, 1.1] {
        let result = manager.add(base(|memory| memory.importance = importance));
        assert!(
            result.is_err(),
            "importance {importance:?} should be rejected"
        );
    }

    assert_eq!(manager.size(), 0);
}

#[test]
fn add_increments_size() {
    let mut manager = MemoryManager::new();
    assert_eq!(manager.size(), 0);

    add_memory(&mut manager, base(|_| {}));
    assert_eq!(manager.size(), 1);

    add_memory(&mut manager, base(|_| {}));
    assert_eq!(manager.size(), 2);
}

#[test]
fn add_makes_memories_immediately_searchable() {
    let mut manager = MemoryManager::new();
    add_memory(
        &mut manager,
        base(|memory| {
            memory.content = "pglite is an in-process SQLite database".into();
        }),
    );

    let results = manager.search("SQLite database", MemorySearchOptions::default());
    assert!(!results.is_empty());
    assert!(results[0].content.contains("pglite"));
}

fn seeded_manager() -> MemoryManager {
    let mut manager = MemoryManager::new();
    add_memory(
        &mut manager,
        base(|memory| {
            memory.agent_id = "a1".into();
            memory.agent_name = "researcher".into();
            memory.memory_type = MemoryType::Fact;
            memory.content = "TypeScript is a statically typed superset of JavaScript".into();
            memory.importance = 0.9;
        }),
    );
    add_memory(
        &mut manager,
        base(|memory| {
            memory.agent_id = "a1".into();
            memory.agent_name = "researcher".into();
            memory.memory_type = MemoryType::Observation;
            memory.content = "React hooks simplify stateful component logic".into();
            memory.importance = 0.7;
        }),
    );
    add_memory(
        &mut manager,
        base(|memory| {
            memory.agent_id = "a2".into();
            memory.agent_name = "writer".into();
            memory.memory_type = MemoryType::Fact;
            memory.content = "BM25 is a probabilistic ranking algorithm for text search".into();
            memory.importance = 0.8;
        }),
    );
    add_memory(
        &mut manager,
        base(|memory| {
            memory.agent_id = "a2".into();
            memory.agent_name = "writer".into();
            memory.memory_type = MemoryType::TaskResult;
            memory.content = "Wrote API documentation covering 12 endpoints".into();
            memory.importance = 0.3;
        }),
    );
    add_memory(
        &mut manager,
        base(|memory| {
            memory.agent_id = "a3".into();
            memory.agent_name = "reviewer".into();
            memory.memory_type = MemoryType::Reflection;
            memory.content = "Code review revealed three potential null pointer exceptions".into();
            memory.importance = 0.6;
        }),
    );
    manager
}

#[test]
fn search_returns_relevant_results() {
    let manager = seeded_manager();
    let results = manager.search(
        "TypeScript JavaScript typed",
        MemorySearchOptions::default(),
    );

    assert!(!results.is_empty());
    assert!(results[0].content.contains("TypeScript"));
}

#[test]
fn search_attaches_positive_scores() {
    let manager = seeded_manager();
    let results = manager.search("TypeScript", MemorySearchOptions::default());

    assert!(!results.is_empty());
    assert!(results.iter().all(|result| result.score > 0.0));
}

#[test]
fn search_ranks_more_relevant_results_higher() {
    let manager = seeded_manager();
    let results = manager.search(
        "BM25 ranking algorithm text search",
        MemorySearchOptions::default(),
    );

    assert!(results[0].content.contains("BM25"));
}

#[test]
fn search_returns_empty_when_nothing_matches() {
    let manager = seeded_manager();
    let results = manager.search(
        "quantum entanglement neutron stars",
        MemorySearchOptions::default(),
    );

    assert!(results.is_empty());
}

#[test]
fn search_returns_empty_for_blank_queries() {
    let manager = seeded_manager();
    let results = manager.search("", MemorySearchOptions::default());

    assert!(results.is_empty());
}

#[test]
fn search_filters_by_agent_id() {
    let manager = seeded_manager();
    let results = manager.search(
        "code review documentation",
        MemorySearchOptions {
            agent_id: Some("a2".into()),
            ..MemorySearchOptions::default()
        },
    );

    assert!(!results.is_empty());
    assert!(results.iter().all(|result| result.agent_id == "a2"));
}

#[test]
fn search_returns_nothing_for_unknown_agent_id() {
    let manager = seeded_manager();
    let results = manager.search(
        "TypeScript",
        MemorySearchOptions {
            agent_id: Some("nonexistent".into()),
            ..MemorySearchOptions::default()
        },
    );

    assert!(results.is_empty());
}

#[test]
fn search_filters_by_agent_name() {
    let manager = seeded_manager();
    let results = manager.search(
        "TypeScript React hooks",
        MemorySearchOptions {
            agent_name: Some("researcher".into()),
            ..MemorySearchOptions::default()
        },
    );

    assert!(!results.is_empty());
    assert!(results
        .iter()
        .all(|result| result.agent_name == "researcher"));
}

#[test]
fn search_filters_by_memory_type() {
    let manager = seeded_manager();
    let results = manager.search(
        "code endpoints documentation",
        MemorySearchOptions {
            memory_type: Some(MemoryType::TaskResult),
            ..MemorySearchOptions::default()
        },
    );

    assert!(!results.is_empty());
    assert!(results
        .iter()
        .all(|result| result.memory_type == MemoryType::TaskResult));
}

#[test]
fn search_filters_by_min_importance() {
    let manager = seeded_manager();
    let results = manager.search(
        "code review documentation TypeScript",
        MemorySearchOptions {
            min_importance: Some(0.5),
            ..MemorySearchOptions::default()
        },
    );

    assert!(!results.is_empty());
    assert!(results.iter().all(|result| result.importance >= 0.5));
}

#[test]
fn search_includes_low_importance_when_threshold_is_zero() {
    let manager = seeded_manager();
    let results = manager.search(
        "documentation",
        MemorySearchOptions {
            min_importance: Some(0.0),
            ..MemorySearchOptions::default()
        },
    );

    assert!(results.iter().any(|result| result.importance < 0.5));
}

#[test]
fn search_respects_limit() {
    let manager = seeded_manager();
    let results = manager.search(
        "code",
        MemorySearchOptions {
            limit: Some(2),
            ..MemorySearchOptions::default()
        },
    );

    assert!(results.len() <= 2);
}

#[test]
fn search_combines_filters() {
    let manager = seeded_manager();
    let results = manager.search(
        "BM25 algorithm",
        MemorySearchOptions {
            agent_name: Some("writer".into()),
            memory_type: Some(MemoryType::Fact),
            min_importance: Some(0.5),
            limit: Some(5),
            ..MemorySearchOptions::default()
        },
    );

    assert!(results.iter().all(|result| result.agent_name == "writer"));
    assert!(results
        .iter()
        .all(|result| result.memory_type == MemoryType::Fact));
    assert!(results.iter().all(|result| result.importance >= 0.5));
}

#[test]
fn search_filters_by_scope_and_room() {
    let mut manager = MemoryManager::new();
    add_memory(
        &mut manager,
        base(|memory| {
            memory.content = "shared planning note".into();
            memory.scope = Some(MemoryScope::Room);
            memory.room_id = Some("room-a".into());
        }),
    );
    add_memory(
        &mut manager,
        base(|memory| {
            memory.content = "shared planning note".into();
            memory.scope = Some(MemoryScope::Room);
            memory.room_id = Some("room-b".into());
        }),
    );

    let results = manager.search(
        "planning note",
        MemorySearchOptions {
            scope: Some(MemoryScope::Room),
            room_id: Some("room-a".into()),
            ..MemorySearchOptions::default()
        },
    );

    assert_eq!(results.len(), 1);
    assert_eq!(results[0].room_id.as_deref(), Some("room-a"));
    assert_eq!(results[0].scope, MemoryScope::Room);
}

#[test]
fn upsert_entity_creates_and_merges_identity_record() {
    let mut manager = MemoryManager::new();
    let first = manager
        .upsert_entity(NewMemoryEntity {
            kind: RelationshipEndpointKind::User,
            id: "user-1".into(),
            name: "Leo".into(),
            aliases: vec!["leoca".into()],
            summary: Some("Primary playground user".into()),
        })
        .expect("entity should be created");

    let updated = manager
        .upsert_entity(NewMemoryEntity {
            kind: RelationshipEndpointKind::User,
            id: "user-1".into(),
            name: "Leo C".into(),
            aliases: vec!["leoca".into(), "g9000".into()],
            summary: None,
        })
        .expect("entity should be updated");

    assert_eq!(first.id, updated.id);
    assert_eq!(updated.kind, RelationshipEndpointKind::User);
    assert_eq!(updated.name, "Leo C");
    assert_eq!(
        updated.aliases,
        vec!["leoca".to_string(), "g9000".to_string()]
    );
    assert_eq!(updated.summary.as_deref(), Some("Primary playground user"));
    assert_eq!(manager.entity_count(), 1);
}

#[test]
fn list_entities_filters_by_kind_and_alias() {
    let mut manager = MemoryManager::new();
    manager
        .upsert_entity(NewMemoryEntity {
            kind: RelationshipEndpointKind::User,
            id: "user-1".into(),
            name: "Leo".into(),
            aliases: vec!["operator".into()],
            summary: None,
        })
        .expect("user entity should be created");
    manager
        .upsert_entity(NewMemoryEntity {
            kind: RelationshipEndpointKind::Agent,
            id: "agent-1".into(),
            name: "Planner".into(),
            aliases: vec!["operator".into()],
            summary: None,
        })
        .expect("agent entity should be created");

    let users = manager.list_entities(MemoryEntityOptions {
        kind: Some(RelationshipEndpointKind::User),
        alias: Some("operator".into()),
        ..MemoryEntityOptions::default()
    });

    assert_eq!(users.len(), 1);
    assert_eq!(users[0].id, "user-1");
}

#[test]
fn add_registers_agent_entity_without_rejecting_memory() {
    let mut manager = MemoryManager::new();
    add_memory(
        &mut manager,
        base(|memory| {
            memory.agent_id = "agent-entity".into();
            memory.agent_name = "Entity Agent".into();
        }),
    );

    let entity = manager
        .get_entity(RelationshipEndpointKind::Agent, "agent-entity")
        .expect("agent entity should be registered");

    assert_eq!(entity.name, "Entity Agent");
}

#[test]
fn evaluate_new_memory_detects_exact_duplicate() {
    let mut manager = MemoryManager::new();
    let existing = add_memory(&mut manager, base(|_| {}));

    let evaluation = manager
        .evaluate_new_memory(
            &base(|memory| memory.content = " TypeScript   is a statically typed language ".into()),
            MemoryEvaluationOptions::default(),
        )
        .expect("evaluation should succeed");

    assert_eq!(evaluation.decision, MemoryEvaluationDecision::Merge);
    assert_eq!(
        evaluation.duplicate_memory_id.as_deref(),
        Some(existing.id.as_str())
    );
}

#[test]
fn add_evaluated_ignores_low_value_short_memory() {
    let mut manager = MemoryManager::new();
    let outcome = manager
        .add_evaluated(
            base(|memory| {
                memory.content = "ok".into();
                memory.importance = 0.05;
            }),
            MemoryEvaluationOptions::default(),
        )
        .expect("evaluated add should succeed");

    assert_eq!(
        outcome.evaluation.decision,
        MemoryEvaluationDecision::Ignore
    );
    assert!(outcome.memory.is_none());
    assert_eq!(manager.size(), 0);
}

#[test]
fn add_evaluated_stores_distinct_memory_with_suggested_importance() {
    let mut manager = MemoryManager::new();
    let outcome = manager
        .add_evaluated(
            base(|memory| {
                memory.content = "The user prefers concise design review notes.".into();
                memory.importance = 0.4;
                memory.tags = Some(vec!["preference".into()]);
                memory.world_id = Some("world-1".into());
            }),
            MemoryEvaluationOptions::default(),
        )
        .expect("evaluated add should succeed");

    assert_eq!(outcome.evaluation.decision, MemoryEvaluationDecision::Store);
    let stored = outcome.memory.expect("memory should be stored");
    assert!(stored.importance > 0.4);
    assert_eq!(manager.size(), 1);
}

#[test]
fn upsert_agent_relationship_creates_agent_edge() {
    let mut manager = MemoryManager::new();

    let relationship = manager
        .upsert_agent_relationship(base_relationship(|_| {}))
        .expect("relationship should be created");

    assert!(!relationship.id.is_empty());
    assert_eq!(relationship.source_kind, RelationshipEndpointKind::Agent);
    assert_eq!(relationship.source_agent_id, "planner");
    assert_eq!(relationship.target_kind, RelationshipEndpointKind::Agent);
    assert_eq!(relationship.target_agent_id, "critic");
    assert_eq!(relationship.relationship_type, "collaborates_with");
    assert_eq!(relationship.evidence_memory_ids, vec!["mem-1".to_string()]);
    assert_eq!(manager.relationship_count(), 1);
}

#[test]
fn upsert_agent_relationship_supports_agent_user_edges() {
    let mut manager = MemoryManager::new();
    let relationship = manager
        .upsert_agent_relationship(base_relationship(|relationship| {
            relationship.target_kind = Some(RelationshipEndpointKind::User);
            relationship.target_agent_id = "user-1".into();
            relationship.target_agent_name = "User".into();
            relationship.relationship_type = "responds_to".into();
        }))
        .expect("agent-user relationship should be created");

    assert_eq!(relationship.source_kind, RelationshipEndpointKind::Agent);
    assert_eq!(relationship.target_kind, RelationshipEndpointKind::User);
    assert_eq!(relationship.target_agent_id, "user-1");

    let relationships = manager.list_agent_relationships(AgentRelationshipOptions {
        entity_id: Some("user-1".into()),
        target_kind: Some(RelationshipEndpointKind::User),
        ..AgentRelationshipOptions::default()
    });

    assert_eq!(relationships.len(), 1);
    assert_eq!(relationships[0].relationship_type, "responds_to");
}

#[test]
fn upsert_agent_relationship_registers_endpoint_entities() {
    let mut manager = MemoryManager::new();
    manager
        .upsert_agent_relationship(base_relationship(|relationship| {
            relationship.target_kind = Some(RelationshipEndpointKind::User);
            relationship.target_agent_id = "user-1".into();
            relationship.target_agent_name = "Leo".into();
        }))
        .expect("relationship should be created");

    let source = manager
        .get_entity(RelationshipEndpointKind::Agent, "planner")
        .expect("source entity should exist");
    let target = manager
        .get_entity(RelationshipEndpointKind::User, "user-1")
        .expect("target entity should exist");

    assert_eq!(source.name, "Planner");
    assert_eq!(target.name, "Leo");
}

#[test]
fn trace_memory_returns_relationship_evidence_and_entities() {
    let mut manager = MemoryManager::new();
    let memory = add_memory(
        &mut manager,
        base(|memory| {
            memory.agent_id = "planner".into();
            memory.agent_name = "Planner".into();
            memory.content = "The launch plan needs a rollback rehearsal.".into();
        }),
    );
    manager
        .upsert_agent_relationship(base_relationship(|relationship| {
            relationship.target_kind = Some(RelationshipEndpointKind::User);
            relationship.target_agent_id = "user-1".into();
            relationship.target_agent_name = "Leo".into();
            relationship.relationship_type = "responds_to".into();
            relationship.evidence_memory_ids = vec![memory.id.clone()];
        }))
        .expect("relationship should be created");

    let trace = manager
        .trace_memory(&memory.id)
        .expect("trace should exist for stored memory");

    assert_eq!(trace.memory.id, memory.id);
    assert_eq!(trace.relationships.len(), 1);
    assert_eq!(
        trace.relationships[0].target_kind,
        RelationshipEndpointKind::User
    );
    assert!(trace
        .entities
        .iter()
        .any(|entity| entity.kind == RelationshipEndpointKind::User && entity.id == "user-1"));
}

#[test]
fn temporal_fact_supersession_prefers_current_fact_by_default() {
    let mut manager = MemoryManager::new();
    let january = add_memory(
        &mut manager,
        base(|memory| {
            memory.content = "In January, Leo preferred espresso before demos.".into();
        }),
    );
    let april = add_memory(
        &mut manager,
        base(|memory| {
            memory.content = "In April, Leo switched to mint tea before demos.".into();
        }),
    );
    let old_fact = manager
        .add_temporal_fact(base_temporal_fact(|fact| {
            fact.value = Some("espresso".into());
            fact.valid_from = Some(1_704_067_200_000);
            fact.observed_at = Some(1_704_067_200_000);
            fact.evidence_memory_ids = vec![january.id.clone()];
        }))
        .expect("old fact should be added");
    let current_fact = manager
        .add_temporal_fact(base_temporal_fact(|fact| {
            fact.value = Some("mint tea".into());
            fact.valid_from = Some(1_711_923_200_000);
            fact.observed_at = Some(1_711_923_200_000);
            fact.evidence_memory_ids = vec![april.id.clone()];
            fact.supersedes_fact_ids = vec![old_fact.id.clone()];
        }))
        .expect("current fact should be added");

    let current = manager.list_temporal_facts(TemporalFactOptions {
        subject_id: Some("user-leo".into()),
        predicate: Some("prefers_drink".into()),
        valid_at: Some(1_713_000_000_000),
        ..TemporalFactOptions::default()
    });
    let historical = manager.list_temporal_facts(TemporalFactOptions {
        subject_id: Some("user-leo".into()),
        predicate: Some("prefers_drink".into()),
        valid_at: Some(1_705_000_000_000),
        include_inactive: true,
        ..TemporalFactOptions::default()
    });
    let superseded = manager
        .get_temporal_fact(&old_fact.id)
        .expect("superseded fact should still exist");

    assert_eq!(current.len(), 1);
    assert_eq!(current[0].id, current_fact.id);
    assert_eq!(current[0].value.as_deref(), Some("mint tea"));
    assert_eq!(historical.len(), 1);
    assert_eq!(historical[0].id, old_fact.id);
    assert_eq!(superseded.status, TemporalRecordStatus::Superseded);
    assert_eq!(superseded.valid_to, Some(1_711_923_200_000));
    assert_eq!(manager.temporal_fact_count(), 2);
}

#[test]
fn temporal_fact_rejects_invalid_ranges_and_empty_values() {
    let mut manager = MemoryManager::new();

    let range_error = manager
        .add_temporal_fact(base_temporal_fact(|fact| {
            fact.valid_from = Some(200);
            fact.valid_to = Some(100);
        }))
        .expect_err("invalid temporal range should fail");
    let empty_error = manager
        .add_temporal_fact(base_temporal_fact(|fact| {
            fact.object_id = None;
            fact.object_name = None;
            fact.value = None;
        }))
        .expect_err("fact without object or value should fail");

    assert_eq!(range_error, MemoryError::InvalidTemporalValidityRange);
    assert_eq!(empty_error, MemoryError::InvalidTemporalObject);
}

#[test]
fn recall_uses_active_temporal_fact_evidence() {
    let mut manager = MemoryManager::new();
    let evidence = add_memory(
        &mut manager,
        base(|memory| {
            memory.content = "In April, Leo switched to mint tea before demos.".into();
            memory.importance = 0.4;
        }),
    );
    manager
        .add_temporal_fact(base_temporal_fact(|fact| {
            fact.predicate = "prefers_drink".into();
            fact.value = Some("mint tea".into());
            fact.evidence_memory_ids = vec![evidence.id.clone()];
        }))
        .expect("temporal fact should add");

    let results = manager.recall(
        "What drink does Leo prefer before demos?",
        MemoryRecallOptions {
            lexical_limit: Some(0),
            recent_limit: Some(0),
            relationship_limit: Some(0),
            temporal_limit: Some(5),
            limit: Some(3),
            ..MemoryRecallOptions::default()
        },
    );

    assert_eq!(results.len(), 1);
    assert_eq!(results[0].memory.id, evidence.id);
    assert!(results[0].temporal_score > 0.8);
    assert_eq!(results[0].lexical_score, 0.0);
}

#[test]
fn recall_finds_a_facts_evidence_from_its_subject_however_the_question_is_asked() {
    let mut manager = MemoryManager::new();
    let evidence = add_memory(
        &mut manager,
        base(|memory| {
            memory.content = "Leo switched to yerba mate before demos.".into();
            memory.importance = 0.4;
        }),
    );
    manager
        .add_temporal_fact(base_temporal_fact(|fact| {
            fact.predicate = "prefers_drink".into();
            fact.value = Some("yerba mate".into());
            fact.evidence_memory_ids = vec![evidence.id.clone()];
        }))
        .expect("temporal fact should add");

    for (question, found) in [
        ("¿Qué bebida pide Leo?", true),
        ("Leoは何を飲みますか", true),
        ("Apa minuman Leo sekarang?", true),
        ("What is his favorite drink now?", true),
        ("Which status is current?", false),
    ] {
        let results = manager.recall(
            question,
            MemoryRecallOptions {
                lexical_limit: Some(0),
                recent_limit: Some(0),
                relationship_limit: Some(0),
                temporal_limit: Some(5),
                limit: Some(3),
                ..MemoryRecallOptions::default()
            },
        );
        assert_eq!(results.len(), usize::from(found), "{question}");
        if found {
            assert_eq!(results[0].memory.id, evidence.id);
            assert!(results[0].temporal_score > 0.8);
        }
    }
}

#[test]
fn recall_ignores_superseded_temporal_fact_evidence() {
    let mut manager = MemoryManager::new();
    let old_evidence = add_memory(
        &mut manager,
        base(|memory| {
            memory.content = "In January, Leo preferred espresso before demos.".into();
        }),
    );
    let current_evidence = add_memory(
        &mut manager,
        base(|memory| {
            memory.content = "In April, Leo switched to mint tea before demos.".into();
        }),
    );
    let old_fact = manager
        .add_temporal_fact(base_temporal_fact(|fact| {
            fact.value = Some("espresso".into());
            fact.evidence_memory_ids = vec![old_evidence.id.clone()];
        }))
        .expect("old fact should add");
    manager
        .add_temporal_fact(base_temporal_fact(|fact| {
            fact.value = Some("mint tea".into());
            fact.evidence_memory_ids = vec![current_evidence.id.clone()];
            fact.supersedes_fact_ids = vec![old_fact.id.clone()];
        }))
        .expect("current fact should add");

    let results = manager.recall(
        "What does Leo prefer before demos?",
        MemoryRecallOptions {
            lexical_limit: Some(0),
            recent_limit: Some(0),
            temporal_limit: Some(5),
            limit: Some(3),
            ..MemoryRecallOptions::default()
        },
    );

    assert_eq!(results.len(), 1);
    assert_eq!(results[0].memory.id, current_evidence.id);
    assert!(results[0].temporal_score > 0.8);
}

#[test]
fn recall_temporal_fact_respects_context_filters() {
    let mut manager = MemoryManager::new();
    let evidence = add_memory(
        &mut manager,
        base(|memory| {
            memory.content = "Leo prefers mint tea in the private planning room.".into();
            memory.scope = Some(MemoryScope::Room);
            memory.room_id = Some("room-2".into());
        }),
    );
    manager
        .add_temporal_fact(base_temporal_fact(|fact| {
            fact.value = Some("mint tea".into());
            fact.evidence_memory_ids = vec![evidence.id];
            fact.room_id = Some("room-2".into());
        }))
        .expect("temporal fact should add");

    let results = manager.recall(
        "What drink does Leo prefer?",
        MemoryRecallOptions {
            lexical_limit: Some(0),
            recent_limit: Some(0),
            temporal_limit: Some(5),
            limit: Some(3),
            search: MemorySearchOptions {
                scope: Some(MemoryScope::Room),
                room_id: Some("room-1".into()),
                ..MemorySearchOptions::default()
            },
            ..MemoryRecallOptions::default()
        },
    );

    assert!(results.is_empty());
}

#[test]
fn recall_temporal_text_fallback_requires_subject_anchor() {
    let mut manager = MemoryManager::new();
    let leo_memory = add_memory(
        &mut manager,
        base(|memory| {
            memory.content = "Leo prefers mint tea before demos.".into();
        }),
    );
    add_memory(
        &mut manager,
        base(|memory| {
            memory.content = "Maya prefers mint tea before finance reviews.".into();
        }),
    );
    manager
        .add_temporal_fact(base_temporal_fact(|fact| {
            fact.value = Some("mint tea".into());
            fact.evidence_memory_ids = Vec::new();
        }))
        .expect("temporal fact should add");

    let results = manager.recall(
        "What drink does Leo prefer?",
        MemoryRecallOptions {
            lexical_limit: Some(0),
            recent_limit: Some(0),
            temporal_limit: Some(5),
            limit: Some(3),
            ..MemoryRecallOptions::default()
        },
    );

    assert_eq!(results.len(), 1);
    assert_eq!(results[0].memory.id, leo_memory.id);
    assert!(results[0].temporal_score > 0.7);
}

#[test]
fn temporal_relationship_supersession_tracks_agent_relationship_evolution() {
    let mut manager = MemoryManager::new();
    let old_relationship = manager
        .add_temporal_relationship(base_temporal_relationship(|relationship| {
            relationship.summary = Some("Planner has limited confidence in Critic.".into());
            relationship.strength = 0.35;
            relationship.valid_from = Some(1_704_067_200_000);
            relationship.observed_at = Some(1_704_067_200_000);
        }))
        .expect("old relationship should be added");
    let current_relationship = manager
        .add_temporal_relationship(base_temporal_relationship(|relationship| {
            relationship.summary = Some("Planner now trusts Critic for launch review.".into());
            relationship.strength = 0.91;
            relationship.valid_from = Some(1_711_923_200_000);
            relationship.observed_at = Some(1_711_923_200_000);
            relationship.supersedes_relationship_ids = vec![old_relationship.id.clone()];
        }))
        .expect("current relationship should be added");

    let current = manager.list_temporal_relationships(TemporalRelationshipOptions {
        source_id: Some("planner".into()),
        target_id: Some("critic".into()),
        valid_at: Some(1_713_000_000_000),
        ..TemporalRelationshipOptions::default()
    });
    let superseded = manager
        .get_temporal_relationship(&old_relationship.id)
        .expect("superseded relationship should remain traceable");

    assert_eq!(current.len(), 1);
    assert_eq!(current[0].id, current_relationship.id);
    assert_eq!(current[0].strength, 0.91);
    assert_eq!(superseded.status, TemporalRecordStatus::Superseded);
    assert_eq!(superseded.valid_to, Some(1_711_923_200_000));
    assert_eq!(manager.temporal_relationship_count(), 2);
}

#[test]
fn list_agent_relationships_agent_filter_ignores_non_agent_endpoints() {
    let mut manager = MemoryManager::new();
    manager
        .upsert_agent_relationship(base_relationship(|relationship| {
            relationship.target_kind = Some(RelationshipEndpointKind::User);
            relationship.target_agent_id = "critic".into();
            relationship.target_agent_name = "Critic User".into();
            relationship.relationship_type = "responds_to".into();
        }))
        .expect("agent-user relationship should be created");

    let agent_relationships = manager.list_agent_relationships(AgentRelationshipOptions {
        agent_id: Some("critic".into()),
        ..AgentRelationshipOptions::default()
    });
    let entity_relationships = manager.list_agent_relationships(AgentRelationshipOptions {
        entity_id: Some("critic".into()),
        target_kind: Some(RelationshipEndpointKind::User),
        ..AgentRelationshipOptions::default()
    });

    assert!(agent_relationships.is_empty());
    assert_eq!(entity_relationships.len(), 1);
}

#[test]
fn upsert_agent_relationship_rejects_blank_endpoint_ids() {
    let mut manager = MemoryManager::new();
    let error = manager
        .upsert_agent_relationship(base_relationship(|relationship| {
            relationship.source_agent_id = "  ".into();
        }))
        .expect_err("blank endpoint should be rejected");

    assert_eq!(error, MemoryError::InvalidRelationshipEndpoint);
}

#[test]
fn upsert_agent_relationship_merges_existing_edge_evidence() {
    let mut manager = MemoryManager::new();
    let first = manager
        .upsert_agent_relationship(base_relationship(|_| {}))
        .expect("relationship should be created");

    let updated = manager
        .upsert_agent_relationship(base_relationship(|relationship| {
            relationship.summary = Some("Critic is the right reviewer before launch.".into());
            relationship.strength = 0.95;
            relationship.confidence = 0.9;
            relationship.evidence_memory_ids = vec!["mem-1".into(), "mem-2".into()];
            relationship.tags = Some(vec!["launch".into(), "review".into()]);
        }))
        .expect("relationship should update");

    assert_eq!(updated.id, first.id);
    assert_eq!(
        updated.summary.as_deref(),
        Some("Critic is the right reviewer before launch.")
    );
    assert_eq!(updated.strength, 0.95);
    assert_eq!(updated.confidence, 0.9);
    assert_eq!(
        updated.evidence_memory_ids,
        vec!["mem-1".to_string(), "mem-2".to_string()]
    );
    assert_eq!(
        updated.tags,
        Some(vec!["launch".to_string(), "review".to_string()])
    );
    assert_eq!(manager.relationship_count(), 1);
}

#[test]
fn list_agent_relationships_filters_by_agent_and_world() {
    let mut manager = MemoryManager::new();
    manager
        .upsert_agent_relationship(base_relationship(|_| {}))
        .expect("relationship should be created");
    manager
        .upsert_agent_relationship(base_relationship(|relationship| {
            relationship.source_agent_id = "writer".into();
            relationship.source_agent_name = "Writer".into();
            relationship.target_agent_id = "researcher".into();
            relationship.target_agent_name = "Researcher".into();
            relationship.world_id = Some("world-2".into());
            relationship.strength = 0.4;
        }))
        .expect("second relationship should be created");

    let relationships = manager.list_agent_relationships(AgentRelationshipOptions {
        agent_id: Some("critic".into()),
        world_id: Some("world-1".into()),
        min_strength: Some(0.5),
        ..AgentRelationshipOptions::default()
    });

    assert_eq!(relationships.len(), 1);
    assert_eq!(relationships[0].source_agent_id, "planner");
    assert_eq!(relationships[0].target_agent_id, "critic");
}

#[test]
fn clear_with_agent_id_removes_agent_relationships() {
    let mut manager = MemoryManager::new();
    manager
        .upsert_agent_relationship(base_relationship(|_| {}))
        .expect("relationship should be created");

    manager.clear(Some("critic"));

    assert_eq!(manager.relationship_count(), 0);
}

#[test]
fn apply_retention_removes_low_importance_memory_and_orphan_relationship() {
    let mut manager = MemoryManager::new();
    let memory = add_memory(
        &mut manager,
        base(|memory| {
            memory.agent_id = "planner".into();
            memory.agent_name = "Planner".into();
            memory.importance = 0.1;
        }),
    );
    manager
        .upsert_agent_relationship(base_relationship(|relationship| {
            relationship.evidence_memory_ids = vec![memory.id.clone()];
        }))
        .expect("relationship should be created");

    let report = manager
        .apply_retention(MemoryRetentionPolicy {
            min_importance: Some(0.2),
            ..MemoryRetentionPolicy::default()
        })
        .expect("retention should succeed");

    assert_eq!(report.removed_memory_ids, vec![memory.id]);
    assert_eq!(report.removed_relationship_ids.len(), 1);
    assert_eq!(manager.size(), 0);
    assert_eq!(manager.relationship_count(), 0);
}

#[test]
fn apply_retention_decays_old_memory_importance() {
    let mut manager = MemoryManager::new();
    let memory = add_memory(
        &mut manager,
        base(|memory| {
            memory.content = "Durable but fading memory".into();
            memory.importance = 0.8;
        }),
    );

    let report = manager
        .apply_retention_at(
            MemoryRetentionPolicy {
                decay_half_life_millis: Some(1),
                ..MemoryRetentionPolicy::default()
            },
            memory.created_at + 1,
        )
        .expect("retention should succeed");
    let retained = manager.get(&memory.id).expect("memory should remain");

    assert_eq!(report.decayed_memories.len(), 1);
    assert!(retained.importance < 0.8);
    assert!(retained.importance > 0.0);
}

#[test]
fn recall_uses_relationship_evidence_without_keyword_match() {
    let mut manager = MemoryManager::new();
    let memory = add_memory(
        &mut manager,
        base(|memory| {
            memory.agent_id = "planner".into();
            memory.agent_name = "Planner".into();
            memory.content = "Launch checklist requires a rollback rehearsal.".into();
            memory.importance = 0.7;
            memory.world_id = Some("world-1".into());
        }),
    );
    manager
        .upsert_agent_relationship(base_relationship(|relationship| {
            relationship.target_kind = Some(RelationshipEndpointKind::User);
            relationship.target_agent_id = "user-1".into();
            relationship.target_agent_name = "Leo".into();
            relationship.relationship_type = "responds_to".into();
            relationship.evidence_memory_ids = vec![memory.id.clone()];
            relationship.world_id = Some("world-1".into());
        }))
        .expect("relationship should be created");

    let results = manager.recall(
        "unrelated query text",
        MemoryRecallOptions {
            entity_id: Some("user-1".into()),
            recent_limit: Some(0),
            limit: Some(5),
            search: MemorySearchOptions {
                world_id: Some("world-1".into()),
                ..MemorySearchOptions::default()
            },
            ..MemoryRecallOptions::default()
        },
    );

    assert_eq!(results.len(), 1);
    assert_eq!(results[0].memory.id, memory.id);
    assert!(results[0].relationship_score > 0.5);
}

#[test]
fn recall_with_vector_index_can_retrieve_semantic_hit() {
    let mut manager = MemoryManager::new();
    add_memory(
        &mut manager,
        base(|memory| memory.content = "Lexical only note about TypeScript".into()),
    );
    let vector_memory = add_memory(
        &mut manager,
        base(|memory| {
            memory.content = "User likes quiet operational dashboards".into();
            memory.importance = 0.8;
        }),
    );
    let vector_index = StaticVectorIndex {
        hits: vec![VectorMemoryHit {
            memory_id: vector_memory.id.clone(),
            score: 0.92,
        }],
    };

    let results = manager.recall_with_vector_index(
        "semantic design preference",
        MemoryRecallOptions {
            recent_limit: Some(0),
            limit: Some(3),
            ..MemoryRecallOptions::default()
        },
        Some(&vector_index),
    );

    assert_eq!(results[0].memory.id, vector_memory.id);
    assert_eq!(results[0].vector_score, 1.0);
}

#[test]
fn recall_prioritizes_exact_lexical_evidence_over_noisy_vector_hit() {
    let mut manager = MemoryManager::new();
    let exact_memory = add_memory(
        &mut manager,
        base(|memory| {
            memory.content =
                "Melanie's kids love nature. The kids love forest hikes and nature views.".into();
            memory.importance = 0.55;
        }),
    );
    let noisy_vector_memory = add_memory(
        &mut manager,
        base(|memory| {
            memory.content = "Melanie likes learning about animals at the museum.".into();
            memory.importance = 0.55;
        }),
    );
    let vector_index = StaticVectorIndex {
        hits: vec![VectorMemoryHit {
            memory_id: noisy_vector_memory.id,
            score: 1.0,
        }],
    };

    let results = manager.recall_with_vector_index(
        "What nature and forest things do Melanie's kids love?",
        MemoryRecallOptions {
            recent_limit: Some(0),
            limit: Some(2),
            ..MemoryRecallOptions::default()
        },
        Some(&vector_index),
    );

    assert_eq!(results[0].memory.id, exact_memory.id);
    assert!(results[0].lexical_score > results[1].lexical_score);
    assert_eq!(results[1].vector_score, 1.0);
}

#[test]
fn get_recent_returns_newest_first() {
    let mut manager = MemoryManager::new();
    add_memory(
        &mut manager,
        base(|memory| memory.content = "oldest".into()),
    );
    sleep(Duration::from_millis(10));
    add_memory(
        &mut manager,
        base(|memory| memory.content = "middle".into()),
    );
    sleep(Duration::from_millis(10));
    add_memory(
        &mut manager,
        base(|memory| memory.content = "newest".into()),
    );

    let recent = manager.get_recent(RecentMemoryOptions::default());
    assert_eq!(recent[0].content, "newest");
    assert_eq!(recent[1].content, "middle");
    assert_eq!(recent[2].content, "oldest");
}

#[test]
fn get_recent_breaks_same_timestamp_ties_by_insertion_order() {
    let mut manager = MemoryManager::new();
    let first = add_memory(&mut manager, base(|memory| memory.content = "first".into()));
    let second = add_memory(
        &mut manager,
        base(|memory| memory.content = "second".into()),
    );

    manager
        .memories
        .get_mut(&first.id)
        .expect("first memory should exist")
        .created_at = 100;
    manager
        .memories
        .get_mut(&second.id)
        .expect("second memory should exist")
        .created_at = 100;

    let recent = manager.get_recent(RecentMemoryOptions::default());

    assert_eq!(recent[0].content, "second");
    assert_eq!(recent[1].content, "first");
}

#[test]
fn get_recent_respects_limit() {
    let mut manager = MemoryManager::new();
    add_memory(&mut manager, base(|memory| memory.content = "a".into()));
    add_memory(&mut manager, base(|memory| memory.content = "b".into()));
    add_memory(&mut manager, base(|memory| memory.content = "c".into()));
    add_memory(&mut manager, base(|memory| memory.content = "d".into()));

    let recent = manager.get_recent(RecentMemoryOptions {
        limit: Some(2),
        ..RecentMemoryOptions::default()
    });

    assert_eq!(recent.len(), 2);
}

#[test]
fn get_recent_filters_by_agent_id() {
    let mut manager = MemoryManager::new();
    add_memory(
        &mut manager,
        base(|memory| {
            memory.agent_id = "a1".into();
            memory.agent_name = "agent-a".into();
            memory.content = "a1 memory".into();
        }),
    );
    add_memory(
        &mut manager,
        base(|memory| {
            memory.agent_id = "a2".into();
            memory.agent_name = "agent-b".into();
            memory.content = "a2 memory".into();
        }),
    );
    add_memory(
        &mut manager,
        base(|memory| {
            memory.agent_id = "a1".into();
            memory.agent_name = "agent-a".into();
            memory.content = "a1 again".into();
        }),
    );

    let recent = manager.get_recent(RecentMemoryOptions {
        agent_id: Some("a1".into()),
        ..RecentMemoryOptions::default()
    });

    assert_eq!(recent.len(), 2);
    assert!(recent.iter().all(|result| result.agent_id == "a1"));
}

#[test]
fn get_recent_filters_by_agent_name() {
    let mut manager = MemoryManager::new();
    add_memory(
        &mut manager,
        base(|memory| {
            memory.agent_name = "researcher".into();
            memory.content = "research memory".into();
        }),
    );
    add_memory(
        &mut manager,
        base(|memory| {
            memory.agent_name = "writer".into();
            memory.content = "writing memory".into();
        }),
    );
    add_memory(
        &mut manager,
        base(|memory| {
            memory.agent_name = "researcher".into();
            memory.content = "more research".into();
        }),
    );

    let recent = manager.get_recent(RecentMemoryOptions {
        agent_name: Some("researcher".into()),
        ..RecentMemoryOptions::default()
    });

    assert_eq!(recent.len(), 2);
    assert!(recent
        .iter()
        .all(|result| result.agent_name == "researcher"));
}

#[test]
fn get_recent_filters_by_session_id() {
    let mut manager = MemoryManager::new();
    add_memory(
        &mut manager,
        base(|memory| {
            memory.content = "older session".into();
            memory.session_id = Some("session-a".into());
        }),
    );
    add_memory(
        &mut manager,
        base(|memory| {
            memory.content = "newer session".into();
            memory.session_id = Some("session-b".into());
        }),
    );

    let recent = manager.get_recent(RecentMemoryOptions {
        session_id: Some("session-a".into()),
        ..RecentMemoryOptions::default()
    });

    assert_eq!(recent.len(), 1);
    assert_eq!(recent[0].content, "older session");
}

#[test]
fn get_recent_returns_empty_when_no_memories_exist() {
    assert!(MemoryManager::new()
        .get_recent(RecentMemoryOptions::default())
        .is_empty());
}

#[test]
fn forget_removes_memory_from_store() {
    let mut manager = MemoryManager::new();
    let memory = add_memory(
        &mut manager,
        base(|memory| memory.content = "temporary fact".into()),
    );

    assert_eq!(manager.size(), 1);
    manager.forget(&memory.id);
    assert_eq!(manager.size(), 0);
}

#[test]
fn forget_removes_memory_from_search_index() {
    let mut manager = MemoryManager::new();
    let memory = add_memory(
        &mut manager,
        base(|memory| {
            memory.content = "pglite is an in-process database".into();
        }),
    );

    manager.forget(&memory.id);
    let results = manager.search("pglite in-process database", MemorySearchOptions::default());
    assert!(results.is_empty());
}

#[test]
fn forget_leaves_other_memories_intact() {
    let mut manager = MemoryManager::new();
    let a = add_memory(
        &mut manager,
        base(|memory| memory.content = "memory A about TypeScript".into()),
    );
    add_memory(
        &mut manager,
        base(|memory| memory.content = "memory B about React".into()),
    );
    manager.forget(&a.id);

    assert_eq!(manager.size(), 1);
    let results = manager.search("React", MemorySearchOptions::default());
    assert_eq!(results.len(), 1);
    assert!(results[0].content.contains("React"));
}

#[test]
fn forget_is_a_noop_for_unknown_id() {
    let mut manager = MemoryManager::new();
    add_memory(&mut manager, base(|_| {}));

    manager.forget("non-existent-id");
    assert_eq!(manager.size(), 1);
}

#[test]
fn clear_without_agent_id_clears_everything() {
    let mut manager = MemoryManager::new();
    add_memory(
        &mut manager,
        base(|memory| {
            memory.agent_id = "a1".into();
            memory.agent_name = "agent-a".into();
            memory.content = "agent A fact 1".into();
        }),
    );
    add_memory(
        &mut manager,
        base(|memory| {
            memory.agent_id = "a1".into();
            memory.agent_name = "agent-a".into();
            memory.content = "agent A fact 2".into();
        }),
    );
    add_memory(
        &mut manager,
        base(|memory| {
            memory.agent_id = "a2".into();
            memory.agent_name = "agent-b".into();
            memory.content = "agent B fact".into();
        }),
    );

    manager.clear(None);
    assert_eq!(manager.size(), 0);
    assert!(manager
        .search("fact", MemorySearchOptions::default())
        .is_empty());
}

#[test]
fn clear_with_agent_id_only_clears_that_agent() {
    let mut manager = MemoryManager::new();
    add_memory(
        &mut manager,
        base(|memory| {
            memory.agent_id = "a1".into();
            memory.agent_name = "agent-a".into();
            memory.content = "agent A fact 1".into();
        }),
    );
    add_memory(
        &mut manager,
        base(|memory| {
            memory.agent_id = "a1".into();
            memory.agent_name = "agent-a".into();
            memory.content = "agent A fact 2".into();
        }),
    );
    add_memory(
        &mut manager,
        base(|memory| {
            memory.agent_id = "a2".into();
            memory.agent_name = "agent-b".into();
            memory.content = "agent B fact".into();
        }),
    );

    manager.clear(Some("a1"));
    assert_eq!(manager.size(), 1);
    assert_eq!(
        manager.get_recent(RecentMemoryOptions::default())[0].agent_id,
        "a2"
    );
}

#[test]
fn clear_removes_cleared_memories_from_search_index() {
    let mut manager = MemoryManager::new();
    add_memory(
        &mut manager,
        base(|memory| {
            memory.agent_id = "a1".into();
            memory.agent_name = "agent-a".into();
            memory.content = "agent A fact 1".into();
        }),
    );
    add_memory(
        &mut manager,
        base(|memory| {
            memory.agent_id = "a1".into();
            memory.agent_name = "agent-a".into();
            memory.content = "agent A fact 2".into();
        }),
    );
    add_memory(
        &mut manager,
        base(|memory| {
            memory.agent_id = "a2".into();
            memory.agent_name = "agent-b".into();
            memory.content = "agent B fact".into();
        }),
    );

    manager.clear(Some("a1"));
    let results = manager.search("agent B fact", MemorySearchOptions::default());
    assert!(!results.is_empty());
    assert!(results.iter().all(|result| result.agent_id == "a2"));
}

#[test]
fn summary_reflects_current_count_and_keeps_plural_bug_for_one() {
    let mut manager = MemoryManager::new();
    assert_eq!(manager.summary(), "0 memories");
    assert_ne!(manager.summary(), "1 memory");

    add_memory(&mut manager, base(|_| {}));
    assert_eq!(manager.summary(), "1 memories");

    add_memory(&mut manager, base(|_| {}));
    assert_eq!(manager.summary(), "2 memories");
}

#[test]
fn size_is_zero_for_fresh_instance() {
    assert_eq!(MemoryManager::new().size(), 0);
}

#[test]
fn private_erasure_prunes_search_recall_and_only_exclusively_private_evidence() {
    let mut manager = MemoryManager::new();
    let private = add_memory(
        &mut manager,
        base(|item| {
            item.content = "confidentialquartz private note".into();
            item.scope = Some(MemoryScope::Private);
        }),
    );
    let room = add_memory(
        &mut manager,
        base(|item| {
            item.content = "confidentialquartz room note".into();
            item.scope = Some(MemoryScope::Room);
            item.room_id = Some("room-only".into());
        }),
    );
    let shared = add_memory(
        &mut manager,
        base(|item| {
            item.content = "sharedproject fact".into();
            item.scope = Some(MemoryScope::Shared);
        }),
    );
    let other = add_memory(
        &mut manager,
        base(|item| {
            item.agent_id = "agent-2".into();
            item.scope = Some(MemoryScope::Private);
        }),
    );
    let only_private = manager
        .add_temporal_fact(base_temporal_fact(|fact| {
            fact.value = Some("confidentialquartz".into());
            fact.evidence_memory_ids = vec![private.id.clone()];
        }))
        .unwrap();
    let link = manager
        .add_temporal_relationship(base_temporal_relationship(|link| {
            link.evidence_memory_ids = vec![room.id.clone()];
        }))
        .unwrap();
    let both = manager
        .add_temporal_fact(base_temporal_fact(|fact| {
            fact.evidence_memory_ids = vec![private.id.clone(), shared.id.clone()];
        }))
        .unwrap();
    let mut selected = manager.private_memory_ids("agent-1");
    assert_eq!(selected.len(), 2);
    assert!(!manager
        .search("confidentialquartz", MemorySearchOptions::default())
        .is_empty());
    selected.extend([shared.id.clone(), other.id.clone(), private.id.clone()]);
    manager.erase_private_memories("agent-1", &selected);
    let verify = |manager: &MemoryManager| {
        assert!(manager.private_memory_ids("agent-1").is_empty());
        assert!(manager.get_temporal_fact(&only_private.id).is_none());
        assert!(manager.get_temporal_relationship(&link.id).is_none());
        assert!(manager
            .search("confidentialquartz", MemorySearchOptions::default())
            .is_empty());
        assert!(manager
            .recall(
                "confidentialquartz",
                MemoryRecallOptions {
                    recent_limit: Some(0),
                    ..MemoryRecallOptions::default()
                }
            )
            .is_empty());
        assert_eq!(
            manager
                .search("sharedproject", MemorySearchOptions::default())
                .len(),
            1
        );
        assert!(manager.get_ref(&other.id).is_some());
        let remaining = manager.get_temporal_fact(&both.id).unwrap();
        assert_eq!(remaining.evidence_memory_ids, vec![shared.id.clone()]);
    };
    verify(&manager);
    let mut restored = MemoryManager::new();
    restored.replace_snapshot(manager.snapshot());
    verify(&restored);
}
