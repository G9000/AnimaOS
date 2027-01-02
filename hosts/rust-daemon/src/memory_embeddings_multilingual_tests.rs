//! Offline acceptance assets are supplied explicitly; this loader cannot download a model.
use super::*;

pub(crate) fn cached_multilingual(directory: &std::path::Path) -> MemoryEmbeddingRuntime {
    MemoryEmbeddingRuntime::from_provider(
        offline_e5_provider(directory).expect("offline cached multilingual E5 model"),
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Profile {
    name: String,
    memories: Vec<Note>,
    questions: Vec<Question>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Note {
    key: String,
    content: String,
    day: u64,
    importance: f64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Question {
    route: Route,
    query: String,
    expected: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Route {
    Context,
    Tool,
}

fn profiles() -> Vec<Profile> {
    serde_json::from_str(include_str!(
        "../tests/fixtures/memory/recall-profiles.json"
    ))
    .unwrap()
}

#[test]
fn recall_profiles_have_valid_targets_and_balanced_controls() {
    let mut counts = [0; 2];
    for profile in profiles() {
        let keys: std::collections::BTreeSet<_> = profile.memories.iter().map(|m| &m.key).collect();
        assert_eq!(keys.len(), profile.memories.len());
        for question in &profile.questions {
            if let Some(key) = &question.expected {
                assert!(keys.contains(key), "{}: {key}", profile.name);
            }
            counts[usize::from(question.expected.is_some())] += 1;
        }
    }
    assert_eq!(counts, [64, 64]);
}

/// Notes saved with the full model are searched with the shrunk one.
#[test]
#[ignore = "requires ANIMA_TEST_E5_SNAPSHOT with local model files, no downloads"]
fn the_shrunk_e5_model_reads_text_like_the_full_one() {
    let source = std::env::var_os("ANIMA_TEST_E5_SNAPSHOT").expect("local E5 snapshot");
    let source = std::path::Path::new(&source);
    let cache = tempfile::tempdir().unwrap();
    let mut config = FastEmbedEmbeddingConfig::from_env(None, None).unwrap();
    config.cache_dir = Some(cache.path().into());
    let repository = cache.path().join("models--intfloat--multilingual-e5-small");
    let download = repository.join("snapshots/one");
    std::fs::create_dir_all(download.join("onnx")).unwrap();
    std::fs::create_dir(repository.join("refs")).unwrap();
    std::fs::write(repository.join("refs/main"), "one").unwrap();
    for file in [
        "onnx/model.onnx",
        "tokenizer.json",
        "config.json",
        "special_tokens_map.json",
        "tokenizer_config.json",
    ] {
        std::fs::copy(source.join(file), download.join(file)).unwrap();
    }
    let original = download.join("onnx/model.onnx");
    let options = || {
        fastembed::InitOptionsUserDefined::new()
            .with_environment(anima_model_adapters::onnx_environment().unwrap())
    };
    let texts: Vec<String> = profiles()
        .into_iter()
        .flat_map(|profile| profile.memories)
        .map(|note| format!("passage: {}", note.content))
        .collect();
    let full = compact::open_bytes(std::fs::read(&original).unwrap(), &download, options())
        .and_then(|mut model| model.embed(&texts, Some(4)).map_err(fastembed_error))
        .unwrap();

    // Why: a copy that fails to open is removed and the full model hides it.
    let copy = original.with_file_name(compact::COPY);
    for _ in 0..2 {
        let shrunk = config
            .open()
            .and_then(|mut model| model.embed(&texts, Some(4)).map_err(fastembed_error))
            .unwrap();
        for ((full, shrunk), text) in full.iter().zip(&shrunk).zip(&texts) {
            let likeness: f32 = full.iter().zip(shrunk).map(|(one, two)| one * two).sum();
            assert!(likeness > 0.999, "{likeness}: {text}");
        }
        assert!(copy.exists(), "the full-size model was used");
    }

    std::fs::write(&copy, b"broken").unwrap();
    assert!(compact::open(&original, options()).is_err());
    assert!(!copy.exists());
}

#[test]
#[ignore = "requires ANIMA_TEST_E5_SNAPSHOT with local model files, no downloads"]
fn offline_e5_recall_profiles_stay_above_the_measured_floor() {
    use anima_memory::{
        MemoryContextOptions, MemoryManagerSnapshot, MemoryRecallOptions, MemoryScope, MemoryType,
    };

    let directory = std::env::var_os("ANIMA_TEST_E5_SNAPSHOT").expect("local E5 snapshot");
    let mut runtime = cached_multilingual(std::path::Path::new(&directory));
    // A floor under general recall, not a target. Questions that miss stay
    // missed: a rule written to pass one of them does not help unseen ones.
    const MIN_FOUND: usize = 60;
    // Unanswerable questions are not scored: the closest notes are offered and
    // the agent's model decides whether one fits.
    let (mut missed, mut supported) = (Vec::new(), 0);
    for profile in profiles() {
        let mut manager = MemoryManager::new();
        let memories = profile
            .memories
            .into_iter()
            .map(|note| {
                let memory = Memory {
                    id: note.key,
                    agent_id: "agent-main".into(),
                    agent_name: "Juniper".into(),
                    memory_type: MemoryType::Fact,
                    content: note.content,
                    importance: note.importance,
                    created_at: 1_704_067_200_000 + note.day * 86_400_000,
                    scope: MemoryScope::Private,
                    tags: None,
                    room_id: None,
                    world_id: None,
                    session_id: None,
                };
                runtime.upsert_memory(&memory).unwrap();
                memory
            })
            .collect();
        manager.replace_snapshot(MemoryManagerSnapshot {
            memories,
            ..Default::default()
        });
        let index = runtime.for_memories(&manager);
        for question in profile.questions {
            let hits = match question.route {
                Route::Context => manager.select_context_with_vector_index(
                    MemoryContextOptions {
                        agent_id: "agent-main".into(),
                        room_id: None,
                        query: question.query.clone(),
                        limit: 6,
                    },
                    Some(&index),
                    |_| true,
                ),
                Route::Tool => manager
                    .recall_for_chat(
                        &question.query,
                        "agent-main",
                        None,
                        MemoryRecallOptions {
                            limit: Some(3),
                            recent_limit: Some(0),
                            ..Default::default()
                        },
                        Some(&index),
                        |_| true,
                    )
                    .into_iter()
                    .map(|hit| hit.memory)
                    .collect(),
            };
            let ids: Vec<_> = hits.iter().map(|m| m.id.as_str()).collect();
            let Some(expected) = question.expected.as_deref() else {
                continue;
            };
            supported += 1;
            if !ids.contains(&expected) {
                missed.push(format!(
                    "{} {:?} {:?} expected {expected:?}, got {ids:?}",
                    profile.name, question.route, question.query
                ));
            }
        }
    }
    let found = supported - missed.len();
    println!("found {found}/{supported}");
    assert!(found >= MIN_FOUND, "{}", missed.join("\n"));
}
