//! Offline acceptance assets are supplied explicitly; this loader cannot download a model.
use super::*;

pub(crate) fn cached_multilingual(directory: &std::path::Path) -> MemoryEmbeddingRuntime {
    use fastembed::{InitOptionsUserDefined, Pooling, TokenizerFiles, UserDefinedEmbeddingModel};
    let read = |name: &str| std::fs::read(directory.join(name)).expect("explicit cached E5 asset");
    let model = UserDefinedEmbeddingModel::new(
        read("onnx/model.onnx"),
        TokenizerFiles {
            tokenizer_file: read("tokenizer.json"),
            config_file: read("config.json"),
            special_tokens_map_file: read("special_tokens_map.json"),
            tokenizer_config_file: read("tokenizer_config.json"),
        },
    )
    .with_pooling(Pooling::Mean);
    let options = InitOptionsUserDefined::new()
        .with_environment(anima_model_adapters::onnx_environment().unwrap());
    let model = TextEmbedding::try_new_from_user_defined(model, options)
        .expect("offline cached multilingual E5 model");
    MemoryEmbeddingRuntime::from_provider(MemoryEmbeddingProvider::FastEmbed(
        FastEmbedMemoryEmbedder {
            project_session: uuid::Uuid::new_v4().to_string(),
            model_name: DEFAULT_FASTEMBED_MODEL.into(),
            dimension: 384,
            prompt_style: FastEmbedPromptStyle::E5,
            model: IdleModel::new(model, MODEL_IDLE, || {
                Err(io::Error::other("the test model was released"))
            }),
        },
    ))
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
