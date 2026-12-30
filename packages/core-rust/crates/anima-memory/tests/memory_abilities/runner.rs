//! Data-driven memory ability evals. Cases live in `evals/<ability>.json`;
//! this runner seeds a `MemoryManager`, applies the case's steps, grades the
//! single probe with code and aggregates retrieval metrics per ability.
//!
//! Everything here is test-only: the daemon never compiles or runs it.

use std::collections::{BTreeMap, HashMap};
use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use anima_memory::{
    AgentRelationship, Memory, MemoryConsolidationSource, MemoryContextOptions,
    MemoryEvaluationDecision, MemoryEvaluationOptions, MemoryManager, MemoryManagerSnapshot,
    MemoryPatch, MemoryRecallOptions, MemoryRecallWeights, MemoryRetentionPolicy, MemoryScope,
    MemorySearchOptions, MemoryType, NewMemory, NewTemporalFact, RecentMemoryOptions,
    RelationshipEndpointKind, TemporalFact, TemporalFactOptions, TemporalRecordStatus,
};
use serde::Deserialize;
use serde_json::{json, Value};

/// 2024-01-01T00:00:00Z. Seeded records are placed at `BASE_MS + day`.
pub const BASE_MS: u64 = 1_704_067_200_000;
const DAY_MS: u64 = 86_400_000;
const MINUTE_MS: u64 = 60_000;
/// Each case runs this many times on fresh managers; outcomes must agree.
const TRIALS: usize = 3;
pub const DEFAULT_AGENT: &str = "agent-main";
pub const DEFAULT_AGENT_NAME: &str = "Juniper";
/// Mirrors `hosts/rust-daemon/src/tools/memory.rs` (memory_search default limit).
const TOOL_LIMIT: usize = 3;
/// Mirrors `CONTEXT_RECORD_LIMIT` in `hosts/rust-daemon/src/components/providers.rs`.
const CONTEXT_LIMIT: usize = 6;

// ---------------------------------------------------------------- data model

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AbilityFile {
    pub ability: String,
    pub title: String,
    pub measures: String,
    pub taxonomy: Vec<String>,
    #[serde(default)]
    pub corpus: Option<String>,
    pub thresholds: BTreeMap<String, f64>,
    pub cases: Vec<Case>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CorpusFile {
    pub description: String,
    pub memories: Vec<SeedMemory>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Case {
    pub id: String,
    pub description: String,
    pub polarity: Polarity,
    #[serde(default)]
    pub known_gap: Option<String>,
    #[serde(default = "default_true")]
    pub use_corpus: bool,
    #[serde(default)]
    pub seed: Vec<SeedMemory>,
    #[serde(default)]
    pub seed_facts: Vec<SeedFact>,
    #[serde(default)]
    pub seed_relationships: Vec<SeedRelationship>,
    #[serde(default)]
    pub steps: Vec<Step>,
    pub probe: Probe,
}

fn default_true() -> bool {
    true
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Polarity {
    Positive,
    Negative,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SeedMemory {
    pub key: String,
    pub content: String,
    #[serde(default)]
    pub agent: Option<String>,
    #[serde(default)]
    pub agent_name: Option<String>,
    #[serde(default, rename = "type")]
    pub memory_type: Option<String>,
    #[serde(default)]
    pub importance: Option<f64>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub scope: Option<String>,
    #[serde(default)]
    pub room: Option<String>,
    #[serde(default)]
    pub world: Option<String>,
    #[serde(default)]
    pub session: Option<String>,
    #[serde(default)]
    pub day: u64,
    #[serde(default)]
    pub minute: u64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SeedFact {
    pub key: String,
    pub subject: String,
    #[serde(default)]
    pub subject_name: Option<String>,
    pub predicate: String,
    #[serde(default)]
    pub value: Option<String>,
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub object_name: Option<String>,
    #[serde(default)]
    pub valid_from_day: Option<u64>,
    #[serde(default)]
    pub valid_to_day: Option<u64>,
    #[serde(default)]
    pub observed_day: Option<u64>,
    #[serde(default)]
    pub confidence: Option<f64>,
    #[serde(default)]
    pub evidence: Vec<String>,
    #[serde(default)]
    pub supersedes: Vec<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub room: Option<String>,
    #[serde(default)]
    pub world: Option<String>,
    #[serde(default)]
    pub session: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SeedRelationship {
    pub source: String,
    #[serde(default)]
    pub source_kind: Option<String>,
    pub target: String,
    #[serde(default)]
    pub target_kind: Option<String>,
    pub relationship_type: String,
    #[serde(default)]
    pub strength: Option<f64>,
    #[serde(default)]
    pub confidence: Option<f64>,
    pub evidence: Vec<String>,
    #[serde(default)]
    pub room: Option<String>,
    #[serde(default)]
    pub world: Option<String>,
    #[serde(default)]
    pub session: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum Step {
    /// `MemoryManager::add` at wall-clock time (newer than every seed).
    Add {
        #[serde(flatten)]
        memory: StepMemory,
    },
    /// `add_evaluated`; the stored record (if any) is bound to `key`.
    AddEvaluated {
        #[serde(flatten)]
        memory: StepMemory,
    },
    /// The daemon `memory_add` decision for a native, default-scope fact.
    ToolAdd {
        key: String,
        content: String,
        #[serde(default, rename = "type")]
        memory_type: Option<String>,
        #[serde(default)]
        importance: Option<f64>,
    },
    Update {
        key: String,
        #[serde(default)]
        content: Option<String>,
        #[serde(default)]
        importance: Option<f64>,
    },
    Forget {
        key: String,
    },
    Fact {
        #[serde(flatten)]
        fact: SeedFact,
    },
    Consolidate {
        key: String,
        sources: Vec<String>,
        content: String,
        group_tag: String,
    },
    Retention {
        policy: RetentionPolicy,
        now_day: u64,
    },
    /// Serialize a snapshot to JSON text and restore it into a fresh manager.
    Roundtrip,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StepMemory {
    pub key: String,
    pub content: String,
    #[serde(default)]
    pub agent: Option<String>,
    #[serde(default, rename = "type")]
    pub memory_type: Option<String>,
    #[serde(default)]
    pub importance: Option<f64>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub scope: Option<String>,
    #[serde(default)]
    pub room: Option<String>,
    #[serde(default)]
    pub world: Option<String>,
    #[serde(default)]
    pub session: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RetentionPolicy {
    #[serde(default)]
    pub max_age_days: Option<u64>,
    #[serde(default)]
    pub min_importance: Option<f64>,
    #[serde(default)]
    pub max_memories: Option<usize>,
    #[serde(default)]
    pub decay_half_life_days: Option<u64>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Profile {
    /// `memory_search` tool: agent filter, recent_limit 0, limit 3.
    #[default]
    Tool,
    /// `GET /api/memories/recall` with explicit filters.
    Recall,
    /// Prompt context injection: `select_context`, limit 6.
    Context,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Query {
    pub query: String,
    #[serde(default)]
    pub profile: Profile,
    #[serde(default)]
    pub agent: Option<String>,
    #[serde(default)]
    pub k: Option<usize>,
    #[serde(default)]
    pub scope: Option<String>,
    #[serde(default)]
    pub room: Option<String>,
    #[serde(default)]
    pub world: Option<String>,
    #[serde(default)]
    pub session: Option<String>,
    #[serde(default)]
    pub entity: Option<String>,
    #[serde(default)]
    pub recent_limit: Option<usize>,
    #[serde(default)]
    pub temporal_weight: Option<f64>,
    #[serde(default)]
    pub temporal_intent_terms: Vec<String>,
    /// Recall-profile only: filter by agent (defaults to no agent filter).
    #[serde(default)]
    pub filter_agent: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Probe {
    /// Relevant keys must appear in the top k; forbidden keys must not.
    Recall {
        #[serde(flatten)]
        query: Query,
        #[serde(default)]
        relevant: Vec<String>,
        #[serde(default)]
        forbidden: Vec<String>,
        /// Require every relevant key in the top k (multi-evidence questions).
        #[serde(default)]
        require_all: bool,
        /// Require the first relevant key to rank above every forbidden key
        /// in the full result list (forbidden may still appear lower).
        #[serde(default)]
        rank_above_forbidden: bool,
    },
    /// No result may carry retrieval evidence (lexical, vector, relationship
    /// or temporal signal); the context profile must select nothing.
    Abstain {
        #[serde(flatten)]
        query: Query,
        #[serde(default)]
        distractors: Vec<String>,
    },
    Evaluate {
        #[serde(flatten)]
        memory: StepMemory,
        expect: String,
        #[serde(default)]
        min_content_chars: Option<usize>,
        #[serde(default)]
        min_importance: Option<f64>,
        /// When the decision is Merge, the reported duplicate must be this key.
        #[serde(default)]
        duplicate_of: Option<String>,
    },
    ToolAdd {
        content: String,
        #[serde(default, rename = "type")]
        memory_type: Option<String>,
        expect: String,
        #[serde(default)]
        duplicate_of: Option<String>,
    },
    Facts {
        subject: String,
        #[serde(default)]
        predicate: Option<String>,
        #[serde(default)]
        valid_day: Option<u64>,
        #[serde(default)]
        status: Option<String>,
        #[serde(default)]
        include_inactive: bool,
        #[serde(default)]
        room: Option<String>,
        #[serde(default)]
        world: Option<String>,
        #[serde(default)]
        expect_values: Vec<String>,
        #[serde(default)]
        forbid_values: Vec<String>,
        /// Expected values must appear in this order (newest first).
        #[serde(default)]
        ordered: bool,
    },
    State {
        #[serde(default)]
        present: Vec<String>,
        #[serde(default)]
        absent: Vec<String>,
        #[serde(default)]
        content_count: Option<ContentCount>,
        #[serde(default)]
        importance_at_least: BTreeMap<String, f64>,
        #[serde(default)]
        importance_below: BTreeMap<String, f64>,
        #[serde(default)]
        content_equals: BTreeMap<String, String>,
        #[serde(default)]
        type_equals: BTreeMap<String, String>,
    },
    Retention {
        policy: RetentionPolicy,
        now_day: u64,
        #[serde(default)]
        removed: Vec<String>,
        #[serde(default)]
        retained: Vec<String>,
        #[serde(default)]
        protect_tags: Vec<String>,
    },
    /// The listed queries return identical ranked ids before and after a JSON
    /// snapshot round-trip, and the restored manager accepts new writes.
    Roundtrip { queries: Vec<Query> },
    /// `MemoryAuthority::trusted` grant construction and read/write checks.
    /// Scopes are written `owner:<id>`, `agent:<id>`, `session:<id>`, `workspace:<id>`.
    Authority {
        owner: String,
        individual: String,
        read: Vec<String>,
        #[serde(default)]
        write: Vec<String>,
        /// `granted` or `refused`.
        expect: String,
        #[serde(default)]
        can_read: Vec<String>,
        #[serde(default)]
        cannot_read: Vec<String>,
        #[serde(default)]
        can_write: Vec<String>,
        #[serde(default)]
        cannot_write: Vec<String>,
    },
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ContentCount {
    pub contains: String,
    pub equals: usize,
}

// ---------------------------------------------------------------- results

#[derive(Clone, Debug, PartialEq)]
pub struct CaseOutcome {
    pub passed: bool,
    pub detail: String,
    pub metrics: ProbeMetrics,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ProbeMetrics {
    /// Present for recall probes.
    pub retrieval: Option<RetrievalMetrics>,
    /// Present for abstain probes: true when something was returned.
    pub false_positive: Option<bool>,
    /// Present for write-decision probes.
    pub decision_correct: Option<bool>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RetrievalMetrics {
    pub hit: bool,
    pub recall_at_k: f64,
    pub all_hit: bool,
    pub reciprocal_rank: f64,
    pub forbidden_in_k: bool,
}

#[derive(Debug)]
pub struct CaseReport {
    pub id: String,
    pub description: String,
    pub polarity: Polarity,
    pub known_gap: Option<String>,
    pub outcome: CaseOutcome,
    pub deterministic: bool,
}

impl CaseReport {
    /// A gating case that failed, a nondeterministic case, or a known gap that now passes.
    pub fn gate_failure(&self) -> Option<String> {
        if !self.deterministic {
            return Some(format!("{}: outcome differed across trials", self.id));
        }
        match (&self.known_gap, self.outcome.passed) {
            (None, false) => Some(format!("{}: {}", self.id, self.outcome.detail)),
            (Some(reason), true) => Some(format!(
                "{}: known gap now passes; remove `known_gap` ({reason})",
                self.id
            )),
            _ => None,
        }
    }
}

#[derive(Debug)]
pub struct AbilityReport {
    pub ability: String,
    pub title: String,
    pub measures: String,
    pub taxonomy: Vec<String>,
    pub cases: Vec<CaseReport>,
    pub metrics: BTreeMap<String, f64>,
    pub thresholds: BTreeMap<String, f64>,
}

impl AbilityReport {
    pub fn failures(&self) -> Vec<String> {
        let mut failures: Vec<String> = self
            .cases
            .iter()
            .filter_map(CaseReport::gate_failure)
            .collect();
        for (name, minimum) in &self.thresholds {
            let lower_is_better = name.ends_with("_max");
            let metric = name.trim_end_matches("_max").trim_end_matches("_min");
            match self.metrics.get(metric) {
                Some(value) if lower_is_better && *value > *minimum + 1e-9 => failures.push(
                    format!("{metric} = {value:.3} exceeds threshold {minimum:.3}"),
                ),
                Some(value) if !lower_is_better && *value + 1e-9 < *minimum => failures.push(
                    format!("{metric} = {value:.3} is below threshold {minimum:.3}"),
                ),
                Some(_) => {}
                None => failures.push(format!("threshold {name} names no measured metric")),
            }
        }
        failures
    }

    pub fn known_gaps(&self) -> Vec<&CaseReport> {
        self.cases
            .iter()
            .filter(|case| case.known_gap.is_some())
            .collect()
    }

    pub fn to_json(&self) -> Value {
        json!({
            "ability": self.ability,
            "title": self.title,
            "measures": self.measures,
            "taxonomy": self.taxonomy,
            "metrics": self.metrics,
            "thresholds": self.thresholds,
            "failures": self.failures(),
            "cases": self.cases.iter().map(|case| {
                let retrieval = case.outcome.metrics.retrieval.as_ref().map(|metrics| json!({
                    "hit": metrics.hit,
                    "recallAtK": metrics.recall_at_k,
                    "allHit": metrics.all_hit,
                    "reciprocalRank": metrics.reciprocal_rank,
                    "forbiddenInK": metrics.forbidden_in_k,
                }));
                json!({
                    "id": case.id,
                    "description": case.description,
                    "polarity": match case.polarity { Polarity::Positive => "positive", Polarity::Negative => "negative" },
                    "knownGap": case.known_gap,
                    "passed": case.outcome.passed,
                    "deterministic": case.deterministic,
                    "detail": case.outcome.detail,
                    "retrieval": retrieval,
                    "falsePositive": case.outcome.metrics.false_positive,
                    "decisionCorrect": case.outcome.metrics.decision_correct,
                })
            }).collect::<Vec<_>>(),
        })
    }
}

// ---------------------------------------------------------------- loading

pub fn crate_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

pub fn load_ability(ability: &str) -> (AbilityFile, Vec<SeedMemory>) {
    let path = crate_dir().join("evals").join(format!("{ability}.json"));
    let file: AbilityFile = read_json(&path);
    assert_eq!(
        file.ability,
        ability,
        "{} names the wrong ability",
        path.display()
    );
    let corpus = match &file.corpus {
        Some(name) => {
            let corpus: CorpusFile = read_json(
                &crate_dir()
                    .join("evals/corpus")
                    .join(format!("{name}.json")),
            );
            assert!(!corpus.description.is_empty());
            corpus.memories
        }
        None => Vec::new(),
    };
    validate(&file, &corpus);
    (file, corpus)
}

fn read_json<T: for<'de> Deserialize<'de>>(path: &Path) -> T {
    let text = std::fs::read_to_string(path)
        .unwrap_or_else(|error| panic!("read {}: {error}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|error| panic!("parse {}: {error}", path.display()))
}

fn validate(file: &AbilityFile, corpus: &[SeedMemory]) {
    let mut ids = std::collections::BTreeSet::new();
    for case in &file.cases {
        assert!(ids.insert(case.id.clone()), "duplicate case id {}", case.id);
        assert!(
            !case.description.trim().is_empty(),
            "{} lacks a description",
            case.id
        );
        if let Some(reason) = &case.known_gap {
            assert!(
                !reason.trim().is_empty(),
                "{} has an empty known_gap",
                case.id
            );
        }
        let mut keys = std::collections::BTreeSet::new();
        let corpus_seeds = if case.use_corpus { corpus } else { &[] };
        for memory in corpus_seeds.iter().chain(&case.seed) {
            assert!(
                keys.insert(memory.key.clone()),
                "{}: duplicate key {}",
                case.id,
                memory.key
            );
        }
    }
}

// ---------------------------------------------------------------- running

struct World {
    manager: MemoryManager,
    keys: HashMap<String, String>,
    fact_keys: HashMap<String, String>,
}

pub fn run_ability(ability: &str) -> AbilityReport {
    let (file, corpus) = load_ability(ability);
    let mut cases = Vec::new();
    for case in &file.cases {
        let first = run_case(case, &corpus);
        let deterministic = (1..TRIALS).all(|_| run_case(case, &corpus) == first);
        cases.push(CaseReport {
            id: case.id.clone(),
            description: case.description.clone(),
            polarity: case.polarity,
            known_gap: case.known_gap.clone(),
            outcome: first,
            deterministic,
        });
    }
    let metrics = aggregate(&cases);
    AbilityReport {
        ability: file.ability,
        title: file.title,
        measures: file.measures,
        taxonomy: file.taxonomy,
        cases,
        metrics,
        thresholds: file.thresholds,
    }
}

fn run_case(case: &Case, corpus: &[SeedMemory]) -> CaseOutcome {
    let mut world = match seed_world(case, corpus) {
        Ok(world) => world,
        Err(error) => return fail(format!("setup failed: {error}")),
    };
    for (index, step) in case.steps.iter().enumerate() {
        if let Err(error) = apply_step(&mut world, step) {
            return fail(format!("step {} failed: {error}", index + 1));
        }
    }
    grade(&mut world, &case.probe, case.polarity)
}

fn fail(detail: String) -> CaseOutcome {
    CaseOutcome {
        passed: false,
        detail,
        metrics: ProbeMetrics::default(),
    }
}

fn seed_world(case: &Case, corpus: &[SeedMemory]) -> Result<World, String> {
    let mut keys = HashMap::new();
    let mut memories = Vec::new();
    let corpus_seeds = if case.use_corpus { corpus } else { &[] };
    for (index, seed) in corpus_seeds.iter().chain(&case.seed).enumerate() {
        let created_at = BASE_MS + seed.day * DAY_MS + seed.minute * MINUTE_MS;
        let id = format!("mem-{created_at}-{index}");
        let agent = seed.agent.clone().unwrap_or_else(|| DEFAULT_AGENT.into());
        let agent_name = seed
            .agent_name
            .clone()
            .unwrap_or_else(|| agent_display_name(&agent));
        let room = seed.room.clone();
        memories.push(Memory {
            id: id.clone(),
            agent_id: agent,
            agent_name,
            memory_type: parse_type(seed.memory_type.as_deref())?,
            content: seed.content.clone(),
            importance: seed.importance.unwrap_or(0.6),
            created_at,
            tags: seed.tags.clone(),
            scope: parse_scope(seed.scope.as_deref(), &room)?,
            room_id: room,
            world_id: seed.world.clone(),
            session_id: seed.session.clone(),
        });
        keys.insert(seed.key.clone(), id);
    }

    let mut relationships = Vec::new();
    for (index, seed) in case.seed_relationships.iter().enumerate() {
        let at = BASE_MS + index as u64;
        relationships.push(AgentRelationship {
            id: format!("rel-{at}-{index}"),
            source_kind: parse_kind(seed.source_kind.as_deref())?,
            source_agent_id: seed.source.clone(),
            source_agent_name: agent_display_name(&seed.source),
            target_kind: parse_kind(seed.target_kind.as_deref())?,
            target_agent_id: seed.target.clone(),
            target_agent_name: agent_display_name(&seed.target),
            relationship_type: seed.relationship_type.clone(),
            summary: None,
            strength: seed.strength.unwrap_or(0.8),
            confidence: seed.confidence.unwrap_or(0.8),
            evidence_memory_ids: resolve(&keys, &seed.evidence)?,
            tags: None,
            room_id: seed.room.clone(),
            world_id: seed.world.clone(),
            session_id: seed.session.clone(),
            created_at: at,
            updated_at: at,
        });
    }

    let mut fact_keys = HashMap::new();
    let mut facts = Vec::new();
    for (index, seed) in case.seed_facts.iter().enumerate() {
        let observed = BASE_MS + seed.observed_day.or(seed.valid_from_day).unwrap_or(0) * DAY_MS;
        let id = format!("tfact-{observed}-{index}");
        facts.push(TemporalFact {
            id: id.clone(),
            subject_kind: RelationshipEndpointKind::User,
            subject_id: seed.subject.clone(),
            subject_name: seed
                .subject_name
                .clone()
                .unwrap_or_else(|| seed.subject.clone()),
            predicate: seed.predicate.clone(),
            object_kind: seed
                .object_id
                .as_ref()
                .map(|_| RelationshipEndpointKind::External),
            object_id: seed.object_id.clone(),
            object_name: seed.object_name.clone(),
            value: seed.value.clone(),
            valid_from: seed.valid_from_day.map(day_ms),
            valid_to: seed.valid_to_day.map(day_ms),
            observed_at: observed,
            confidence: seed.confidence.unwrap_or(0.9),
            evidence_memory_ids: resolve(&keys, &seed.evidence)?,
            supersedes_fact_ids: resolve(&fact_keys, &seed.supersedes)?,
            status: parse_status(seed.status.as_deref())?.unwrap_or_default(),
            tags: None,
            room_id: seed.room.clone(),
            world_id: seed.world.clone(),
            session_id: seed.session.clone(),
            created_at: observed,
            updated_at: observed,
        });
        fact_keys.insert(seed.key.clone(), id);
    }

    let mut manager = MemoryManager::new();
    manager.replace_snapshot(MemoryManagerSnapshot {
        memories,
        memory_entities: Vec::new(),
        agent_relationships: relationships,
        temporal_facts: facts,
        temporal_relationships: Vec::new(),
    });
    Ok(World {
        manager,
        keys,
        fact_keys,
    })
}

fn apply_step(world: &mut World, step: &Step) -> Result<(), String> {
    match step {
        Step::Add { memory } => {
            let stored = world
                .manager
                .add(new_memory(memory)?)
                .map_err(|error| error.message().to_string())?;
            world.keys.insert(memory.key.clone(), stored.id);
        }
        Step::AddEvaluated { memory } => {
            let outcome = world
                .manager
                .add_evaluated(new_memory(memory)?, MemoryEvaluationOptions::default())
                .map_err(|error| error.message().to_string())?;
            if let Some(stored) = outcome.memory {
                world.keys.insert(memory.key.clone(), stored.id);
            } else if let Some(duplicate) = outcome.evaluation.duplicate_memory_id {
                world.keys.insert(memory.key.clone(), duplicate);
            }
        }
        Step::ToolAdd {
            key,
            content,
            memory_type,
            importance,
        } => {
            let (memory, _) = tool_add(
                &mut world.manager,
                content,
                memory_type.as_deref(),
                *importance,
            )?;
            if let Some(memory) = memory {
                world.keys.insert(key.clone(), memory.id);
            }
        }
        Step::Update {
            key,
            content,
            importance,
        } => {
            let id = key_id(&world.keys, key)?;
            world
                .manager
                .update_memory(
                    &id,
                    MemoryPatch {
                        content: content.clone(),
                        importance: *importance,
                        tags: None,
                    },
                )
                .map_err(|error| error.message().to_string())?
                .ok_or("memory not found")?;
        }
        Step::Forget { key } => {
            let id = key_id(&world.keys, key)?;
            world.manager.delete_memory(&id).ok_or("memory not found")?;
        }
        Step::Fact { fact } => {
            let stored = world
                .manager
                .add_temporal_fact(NewTemporalFact {
                    subject_kind: RelationshipEndpointKind::User,
                    subject_id: fact.subject.clone(),
                    subject_name: fact
                        .subject_name
                        .clone()
                        .unwrap_or_else(|| fact.subject.clone()),
                    predicate: fact.predicate.clone(),
                    object_kind: fact
                        .object_id
                        .as_ref()
                        .map(|_| RelationshipEndpointKind::External),
                    object_id: fact.object_id.clone(),
                    object_name: fact.object_name.clone(),
                    value: fact.value.clone(),
                    valid_from: fact.valid_from_day.map(day_ms),
                    valid_to: fact.valid_to_day.map(day_ms),
                    observed_at: fact.observed_day.map(day_ms),
                    confidence: fact.confidence.unwrap_or(0.9),
                    evidence_memory_ids: resolve(&world.keys, &fact.evidence)?,
                    supersedes_fact_ids: resolve(&world.fact_keys, &fact.supersedes)?,
                    status: parse_status(fact.status.as_deref())?,
                    tags: None,
                    room_id: fact.room.clone(),
                    world_id: fact.world.clone(),
                    session_id: fact.session.clone(),
                })
                .map_err(|error| error.message().to_string())?;
            world.fact_keys.insert(fact.key.clone(), stored.id);
        }
        Step::Consolidate {
            key,
            sources,
            content,
            group_tag,
        } => {
            let mut consolidation_sources = Vec::new();
            for source in sources {
                let id = key_id(&world.keys, source)?;
                let memory = world.manager.get(&id).ok_or("source missing")?;
                consolidation_sources.push(MemoryConsolidationSource {
                    id,
                    expected_content: memory.content,
                });
            }
            let first = world
                .manager
                .get(&consolidation_sources[0].id)
                .ok_or("source missing")?;
            let consolidation = world
                .manager
                .consolidate_facts(
                    &first.agent_id,
                    first.room_id.as_deref(),
                    &consolidation_sources,
                    content,
                    group_tag,
                    |_| true,
                )
                .map_err(|error| error.message().to_string())?;
            world.keys.insert(key.clone(), consolidation.summary.id);
        }
        Step::Retention { policy, now_day } => {
            world
                .manager
                .apply_retention_at(retention_policy(policy), day_ms(*now_day))
                .map_err(|error| error.message().to_string())?;
        }
        Step::Roundtrip => roundtrip(&mut world.manager)?,
    }
    Ok(())
}

/// The daemon `memory_add` tool body, minus persistence and embeddings.
fn tool_add(
    manager: &mut MemoryManager,
    content: &str,
    memory_type: Option<&str>,
    importance: Option<f64>,
) -> Result<(Option<Memory>, bool), String> {
    let content = content.trim().to_string();
    let memory_type = parse_type(memory_type)?;
    let candidate = NewMemory {
        agent_id: DEFAULT_AGENT.into(),
        agent_name: DEFAULT_AGENT_NAME.into(),
        memory_type,
        content,
        importance: importance.unwrap_or_else(|| memory_type.default_importance()),
        tags: Some(vec!["runtime".into(), "tool-memory-add".into()]),
        scope: None,
        room_id: None,
        world_id: None,
        session_id: None,
    };
    let evaluation = manager
        .evaluate_chat_write(&candidate, |_| true)
        .map_err(|error| error.message().to_string())?;
    match evaluation.decision {
        MemoryEvaluationDecision::Ignore => Ok((None, false)),
        MemoryEvaluationDecision::Merge => {
            let existing = evaluation
                .duplicate_memory_id
                .as_deref()
                .and_then(|id| manager.get(id))
                .ok_or("duplicate must resolve")?;
            Ok((Some(existing), false))
        }
        MemoryEvaluationDecision::Store => manager
            .add(candidate)
            .map(|stored| (Some(stored), true))
            .map_err(|error| error.message().to_string()),
    }
}

fn roundtrip(manager: &mut MemoryManager) -> Result<(), String> {
    let text = serde_json::to_string(&manager.snapshot()).map_err(|error| error.to_string())?;
    let snapshot: MemoryManagerSnapshot =
        serde_json::from_str(&text).map_err(|error| error.to_string())?;
    let mut restored = MemoryManager::new();
    restored.replace_snapshot(snapshot);
    *manager = restored;
    Ok(())
}

// ---------------------------------------------------------------- grading

/// One ranked result with whether retrieval evidence (not just recency or
/// importance) put it there.
struct Ranked {
    id: String,
    evidence: bool,
}

fn run_query(world: &World, query: &Query) -> Result<Vec<Ranked>, String> {
    let agent = query.agent.clone().unwrap_or_else(|| DEFAULT_AGENT.into());
    match query.profile {
        Profile::Context => {
            let selected = world.manager.select_context(
                MemoryContextOptions {
                    agent_id: agent,
                    room_id: query.room.clone(),
                    query: query.query.clone(),
                    limit: query.k.unwrap_or(CONTEXT_LIMIT),
                },
                |_| true,
            );
            Ok(selected
                .into_iter()
                .map(|memory| Ranked {
                    id: memory.id,
                    evidence: true,
                })
                .collect())
        }
        Profile::Tool | Profile::Recall => {
            let k = query.k.unwrap_or(TOOL_LIMIT);
            let tool = query.profile == Profile::Tool;
            let weights = query.temporal_weight.map(|temporal| MemoryRecallWeights {
                temporal,
                ..MemoryRecallWeights::default()
            });
            let options = MemoryRecallOptions {
                search: MemorySearchOptions {
                    agent_id: query.filter_agent.then(|| agent.clone()),
                    scope: query
                        .scope
                        .as_deref()
                        .map(|scope| parse_scope(Some(scope), &None))
                        .transpose()?,
                    room_id: if tool { None } else { query.room.clone() },
                    world_id: query.world.clone(),
                    session_id: query.session.clone(),
                    limit: Some(k),
                    ..MemorySearchOptions::default()
                },
                entity_id: query.entity.clone(),
                limit: Some(k),
                recent_limit: Some(query.recent_limit.unwrap_or(0)),
                temporal_intent_terms: query.temporal_intent_terms.clone(),
                weights,
                ..MemoryRecallOptions::default()
            };
            // Exercise the same authorization and ranking path as memory_search.
            // The raw recall profile retains explicit owner-scoped filters.
            let results = if tool {
                world.manager.recall_for_chat(
                    &query.query,
                    &agent,
                    query.room.as_deref(),
                    options,
                    None,
                    |_| true,
                )
            } else {
                world.manager.recall(&query.query, options)
            };
            Ok(results
                .into_iter()
                .map(|result| Ranked {
                    evidence: result.lexical_score > 0.0
                        || result.vector_score > 0.0
                        || result.relationship_score > 0.0
                        || result.temporal_score > 0.0,
                    id: result.memory.id,
                })
                .collect())
        }
    }
}

fn grade(world: &mut World, probe: &Probe, polarity: Polarity) -> CaseOutcome {
    match grade_inner(world, probe, polarity) {
        Ok(outcome) => outcome,
        Err(error) => fail(format!("probe failed: {error}")),
    }
}

fn grade_inner(
    world: &mut World,
    probe: &Probe,
    _polarity: Polarity,
) -> Result<CaseOutcome, String> {
    match probe {
        Probe::Recall {
            query,
            relevant,
            forbidden,
            require_all,
            rank_above_forbidden,
        } => {
            let k = query.k.unwrap_or(match query.profile {
                Profile::Context => CONTEXT_LIMIT,
                _ => TOOL_LIMIT,
            });
            let results = run_query(world, query)?;
            let relevant_ids = resolve(&world.keys, relevant)?;
            let forbidden_ids = resolve(&world.keys, forbidden)?;
            let top: Vec<&Ranked> = results.iter().take(k).collect();
            let rank_of = |id: &str| results.iter().position(|result| result.id == id);
            let found = relevant_ids
                .iter()
                .filter(|id| top.iter().any(|result| &result.id == *id))
                .count();
            let first_rank = relevant_ids
                .iter()
                .filter_map(|id| rank_of(id))
                .filter(|rank| *rank < k)
                .min();
            let forbidden_in_k = forbidden_ids
                .iter()
                .any(|id| top.iter().any(|result| &result.id == id));
            let first_forbidden = forbidden_ids.iter().filter_map(|id| rank_of(id)).min();
            let metrics = RetrievalMetrics {
                hit: found > 0,
                recall_at_k: if relevant_ids.is_empty() {
                    1.0
                } else {
                    found as f64 / relevant_ids.len() as f64
                },
                all_hit: found == relevant_ids.len(),
                reciprocal_rank: first_rank.map_or(0.0, |rank| 1.0 / (rank + 1) as f64),
                forbidden_in_k,
            };
            let mut problems = Vec::new();
            if !relevant_ids.is_empty() && !metrics.hit {
                problems.push("no relevant memory in top k".to_string());
            } else if *require_all && !metrics.all_hit {
                problems.push(format!("{found}/{} relevant in top k", relevant_ids.len()));
            }
            if *rank_above_forbidden {
                if let (Some(forbidden_rank), true) = (first_forbidden, true) {
                    if first_rank.is_none_or(|rank| rank > forbidden_rank) {
                        problems.push("a forbidden memory outranks the relevant one".into());
                    }
                }
            } else if forbidden_in_k {
                problems.push("a forbidden memory is in top k".into());
            }
            let detail = format!(
                "{}top{k}={}",
                if problems.is_empty() {
                    String::new()
                } else {
                    format!("{}; ", problems.join("; "))
                },
                describe(&world.keys, &results, k)
            );
            Ok(CaseOutcome {
                passed: problems.is_empty(),
                detail,
                metrics: ProbeMetrics {
                    retrieval: (!relevant_ids.is_empty()).then_some(metrics),
                    ..ProbeMetrics::default()
                },
            })
        }
        Probe::Abstain { query, distractors } => {
            resolve(&world.keys, distractors)?;
            let results = run_query(world, query)?;
            let leaked: Vec<&Ranked> = results.iter().filter(|result| result.evidence).collect();
            let passed = leaked.is_empty();
            Ok(CaseOutcome {
                passed,
                detail: if passed {
                    "nothing returned with retrieval evidence".into()
                } else {
                    format!(
                        "returned {} memories with evidence: {}",
                        leaked.len(),
                        describe(&world.keys, &results, results.len().min(4))
                    )
                },
                metrics: ProbeMetrics {
                    false_positive: Some(!passed),
                    ..ProbeMetrics::default()
                },
            })
        }
        Probe::Evaluate {
            memory,
            expect,
            min_content_chars,
            min_importance,
            duplicate_of,
        } => {
            let defaults = MemoryEvaluationOptions::default();
            let options = MemoryEvaluationOptions {
                min_content_chars: min_content_chars.unwrap_or(defaults.min_content_chars),
                min_importance: min_importance.unwrap_or(defaults.min_importance),
            };
            let evaluation = world
                .manager
                .evaluate_new_memory(&new_memory(memory)?, options)
                .map_err(|error| error.message().to_string())?;
            let expected = match expect.as_str() {
                "store" => MemoryEvaluationDecision::Store,
                "merge" => MemoryEvaluationDecision::Merge,
                "ignore" => MemoryEvaluationDecision::Ignore,
                other => return Err(format!("unknown decision {other}")),
            };
            let mut passed = evaluation.decision == expected;
            if let (true, Some(key)) = (passed, duplicate_of) {
                passed = evaluation.duplicate_memory_id.as_deref()
                    == Some(key_id(&world.keys, key)?.as_str());
            }
            Ok(CaseOutcome {
                passed,
                detail: format!(
                    "expected {expect}, got {:?} ({})",
                    evaluation.decision, evaluation.reason
                ),
                metrics: ProbeMetrics {
                    decision_correct: Some(passed),
                    ..ProbeMetrics::default()
                },
            })
        }
        Probe::ToolAdd {
            content,
            memory_type,
            expect,
            duplicate_of,
        } => {
            let (memory, added) =
                tool_add(&mut world.manager, content, memory_type.as_deref(), None)?;
            let actual = match (&memory, added) {
                (_, true) => "stored",
                (Some(_), false) => "already_present",
                (None, false) => "not_stored",
            };
            let mut passed = if expect == "not_stored" {
                !added
            } else {
                actual == expect
            };
            if let (true, Some(key)) = (passed && !added, duplicate_of) {
                passed = memory.as_ref().map(|item| item.id.as_str())
                    == Some(key_id(&world.keys, key)?.as_str());
            }
            Ok(CaseOutcome {
                passed,
                detail: format!("expected {expect}, got {actual}"),
                metrics: ProbeMetrics {
                    decision_correct: Some(passed),
                    ..ProbeMetrics::default()
                },
            })
        }
        Probe::Facts {
            subject,
            predicate,
            valid_day,
            status,
            include_inactive,
            room,
            world: world_id,
            expect_values,
            forbid_values,
            ordered,
        } => {
            let facts = world.manager.list_temporal_facts(TemporalFactOptions {
                subject_id: Some(subject.clone()),
                predicate: predicate.clone(),
                valid_at: valid_day.map(day_ms),
                status: parse_status(status.as_deref())?,
                include_inactive: *include_inactive,
                room_id: room.clone(),
                world_id: world_id.clone(),
                ..TemporalFactOptions::default()
            });
            let values: Vec<String> = facts
                .iter()
                .map(|fact| {
                    fact.value
                        .clone()
                        .or_else(|| fact.object_name.clone())
                        .unwrap_or_default()
                })
                .collect();
            let mut problems = Vec::new();
            for expected in expect_values {
                if !values.contains(expected) {
                    problems.push(format!("missing {expected:?}"));
                }
            }
            for forbidden in forbid_values {
                if values.contains(forbidden) {
                    problems.push(format!("unexpected {forbidden:?}"));
                }
            }
            if *ordered {
                let positions: Vec<usize> = expect_values
                    .iter()
                    .filter_map(|value| values.iter().position(|candidate| candidate == value))
                    .collect();
                if positions.windows(2).any(|pair| pair[0] > pair[1]) {
                    problems.push("expected order not kept".into());
                }
            }
            Ok(CaseOutcome {
                passed: problems.is_empty(),
                detail: format!("{} values={values:?}", problems.join("; ")),
                metrics: ProbeMetrics::default(),
            })
        }
        Probe::State {
            present,
            absent,
            content_count,
            importance_at_least,
            importance_below,
            content_equals,
            type_equals,
        } => {
            let mut problems = Vec::new();
            for key in present {
                if world.manager.get(&key_id(&world.keys, key)?).is_none() {
                    problems.push(format!("{key} missing"));
                }
            }
            for key in absent {
                if world
                    .keys
                    .get(key)
                    .and_then(|id| world.manager.get(id))
                    .is_some()
                {
                    problems.push(format!("{key} still present"));
                }
            }
            if let Some(count) = content_count {
                let actual = all_memories(&world.manager)
                    .iter()
                    .filter(|memory| {
                        memory
                            .content
                            .to_lowercase()
                            .contains(&count.contains.to_lowercase())
                    })
                    .count();
                if actual != count.equals {
                    problems.push(format!(
                        "{actual} memories contain {:?}, expected {}",
                        count.contains, count.equals
                    ));
                }
            }
            for (key, minimum) in importance_at_least {
                let memory = world
                    .manager
                    .get(&key_id(&world.keys, key)?)
                    .ok_or("missing")?;
                if memory.importance + 1e-9 < *minimum {
                    problems.push(format!(
                        "{key} importance {:.3} < {minimum}",
                        memory.importance
                    ));
                }
            }
            for (key, maximum) in importance_below {
                let memory = world
                    .manager
                    .get(&key_id(&world.keys, key)?)
                    .ok_or("missing")?;
                if memory.importance >= *maximum {
                    problems.push(format!(
                        "{key} importance {:.3} >= {maximum}",
                        memory.importance
                    ));
                }
            }
            for (key, content) in content_equals {
                let memory = world
                    .manager
                    .get(&key_id(&world.keys, key)?)
                    .ok_or("missing")?;
                if &memory.content != content {
                    problems.push(format!("{key} content is {:?}", memory.content));
                }
            }
            for (key, memory_type) in type_equals {
                let memory = world
                    .manager
                    .get(&key_id(&world.keys, key)?)
                    .ok_or("missing")?;
                if memory.memory_type.as_str() != memory_type {
                    problems.push(format!("{key} type is {}", memory.memory_type.as_str()));
                }
            }
            Ok(CaseOutcome {
                passed: problems.is_empty(),
                detail: if problems.is_empty() {
                    "state matches".into()
                } else {
                    problems.join("; ")
                },
                metrics: ProbeMetrics::default(),
            })
        }
        Probe::Retention {
            policy,
            now_day,
            removed,
            retained,
            protect_tags,
        } => {
            let report = world
                .manager
                .apply_retention_protecting_at(
                    retention_policy(policy),
                    day_ms(*now_day),
                    |memory| {
                        memory
                            .tags
                            .as_ref()
                            .is_some_and(|tags| tags.iter().any(|tag| protect_tags.contains(tag)))
                    },
                )
                .map_err(|error| error.message().to_string())?;
            let mut problems = Vec::new();
            for key in removed {
                let id = key_id(&world.keys, key)?;
                if !report.removed_memory_ids.contains(&id) {
                    problems.push(format!("{key} kept"));
                }
            }
            for key in retained {
                let id = key_id(&world.keys, key)?;
                if world.manager.get(&id).is_none() {
                    problems.push(format!("{key} removed"));
                }
            }
            Ok(CaseOutcome {
                passed: problems.is_empty(),
                detail: format!(
                    "{}removed {} memories",
                    if problems.is_empty() {
                        String::new()
                    } else {
                        format!("{}; ", problems.join("; "))
                    },
                    report.removed_memory_ids.len()
                ),
                metrics: ProbeMetrics::default(),
            })
        }
        Probe::Authority {
            owner,
            individual,
            read,
            write,
            expect,
            can_read,
            cannot_read,
            can_write,
            cannot_write,
        } => {
            let identity = anima_core::IdentityBinding::new(owner.as_str(), individual.as_str())
                .map_err(|error| error.message)?;
            let scopes = |values: &[String]| -> Result<Vec<anima_core::MemoryScope>, String> {
                values.iter().map(|value| core_scope(value)).collect()
            };
            let grant =
                anima_memory::MemoryAuthority::trusted(identity, scopes(read)?, scopes(write)?);
            let mut problems = Vec::new();
            match (expect.as_str(), &grant) {
                ("granted", Err(error)) => problems.push(format!("refused: {}", error.message)),
                ("refused", Ok(_)) => problems.push("granted".into()),
                ("granted" | "refused", _) => {}
                (other, _) => return Err(format!("unknown authority expectation {other}")),
            }
            if let Ok(grant) = &grant {
                for (values, want, write) in [
                    (can_read, true, false),
                    (cannot_read, false, false),
                    (can_write, true, true),
                    (cannot_write, false, true),
                ] {
                    for value in values {
                        let scope = core_scope(value)?;
                        let allowed = if write {
                            grant.allows_write(&scope)
                        } else {
                            grant.allows_read(&scope)
                        };
                        if allowed != want {
                            problems.push(format!(
                                "{} {value} was {}",
                                if write { "write" } else { "read" },
                                if allowed { "allowed" } else { "refused" }
                            ));
                        }
                    }
                }
            }
            Ok(CaseOutcome {
                passed: problems.is_empty(),
                detail: if problems.is_empty() {
                    "authority matches".into()
                } else {
                    problems.join("; ")
                },
                metrics: ProbeMetrics {
                    false_positive: Some(
                        problems.iter().any(|problem| {
                            problem == "granted" || problem.ends_with("was allowed")
                        }),
                    ),
                    ..ProbeMetrics::default()
                },
            })
        }
        Probe::Roundtrip { queries } => {
            let before: Vec<Vec<String>> = queries
                .iter()
                .map(|query| run_query(world, query).map(ids))
                .collect::<Result<_, _>>()?;
            let snapshot_before = world.manager.snapshot();
            roundtrip(&mut world.manager)?;
            let after: Vec<Vec<String>> = queries
                .iter()
                .map(|query| run_query(world, query).map(ids))
                .collect::<Result<_, _>>()?;
            let mut problems = Vec::new();
            if world.manager.snapshot() != snapshot_before {
                problems.push("snapshot changed across round-trip".to_string());
            }
            for (index, (left, right)) in before.iter().zip(&after).enumerate() {
                if left != right {
                    problems.push(format!(
                        "query {} ranked {left:?} then {right:?}",
                        index + 1
                    ));
                }
                if left.is_empty() {
                    problems.push(format!("query {} returned nothing", index + 1));
                }
            }
            let (_, added) = tool_add(
                &mut world.manager,
                "Restored managers accept new writes after a round-trip",
                None,
                None,
            )?;
            if !added {
                problems.push("post-restore write was not stored".into());
            }
            Ok(CaseOutcome {
                passed: problems.is_empty(),
                detail: if problems.is_empty() {
                    format!("{} queries stable", queries.len())
                } else {
                    problems.join("; ")
                },
                metrics: ProbeMetrics::default(),
            })
        }
    }
}

fn ids(results: Vec<Ranked>) -> Vec<String> {
    results.into_iter().map(|result| result.id).collect()
}

fn describe(keys: &HashMap<String, String>, results: &[Ranked], k: usize) -> String {
    let by_id: HashMap<&str, &str> = keys
        .iter()
        .map(|(key, id)| (id.as_str(), key.as_str()))
        .collect();
    let names: Vec<&str> = results
        .iter()
        .take(k)
        .map(|result| by_id.get(result.id.as_str()).copied().unwrap_or("?"))
        .collect();
    format!("[{}]", names.join(", "))
}

// ---------------------------------------------------------------- metrics

fn aggregate(cases: &[CaseReport]) -> BTreeMap<String, f64> {
    let mut metrics = BTreeMap::new();
    let total = cases.len() as f64;
    let passed = cases.iter().filter(|case| case.outcome.passed).count() as f64;
    let gaps = cases.iter().filter(|case| case.known_gap.is_some()).count() as f64;
    metrics.insert("cases".into(), total);
    metrics.insert("passed".into(), passed);
    metrics.insert("known_gaps".into(), gaps);
    metrics.insert("pass_rate".into(), ratio(passed, total));
    let positives: Vec<_> = cases
        .iter()
        .filter(|case| case.polarity == Polarity::Positive)
        .collect();
    let negatives: Vec<_> = cases
        .iter()
        .filter(|case| case.polarity == Polarity::Negative)
        .collect();
    metrics.insert("positive_cases".into(), positives.len() as f64);
    metrics.insert("negative_cases".into(), negatives.len() as f64);
    metrics.insert(
        "positive_pass_rate".into(),
        ratio(
            positives.iter().filter(|case| case.outcome.passed).count() as f64,
            positives.len() as f64,
        ),
    );
    metrics.insert(
        "negative_pass_rate".into(),
        ratio(
            negatives.iter().filter(|case| case.outcome.passed).count() as f64,
            negatives.len() as f64,
        ),
    );
    let retrieval: Vec<&RetrievalMetrics> = cases
        .iter()
        .filter_map(|case| case.outcome.metrics.retrieval.as_ref())
        .collect();
    if !retrieval.is_empty() {
        let count = retrieval.len() as f64;
        metrics.insert("retrieval_probes".into(), count);
        metrics.insert(
            "hit_rate".into(),
            retrieval.iter().filter(|metrics| metrics.hit).count() as f64 / count,
        );
        metrics.insert(
            "all_evidence_hit_rate".into(),
            retrieval.iter().filter(|metrics| metrics.all_hit).count() as f64 / count,
        );
        metrics.insert(
            "recall_at_k".into(),
            retrieval
                .iter()
                .map(|metrics| metrics.recall_at_k)
                .sum::<f64>()
                / count,
        );
        metrics.insert(
            "mrr".into(),
            retrieval
                .iter()
                .map(|metrics| metrics.reciprocal_rank)
                .sum::<f64>()
                / count,
        );
        metrics.insert(
            "forbidden_in_k_rate".into(),
            retrieval
                .iter()
                .filter(|metrics| metrics.forbidden_in_k)
                .count() as f64
                / count,
        );
    }
    let abstain: Vec<bool> = cases
        .iter()
        .filter_map(|case| case.outcome.metrics.false_positive)
        .collect();
    if !abstain.is_empty() {
        metrics.insert("abstain_probes".into(), abstain.len() as f64);
        metrics.insert(
            "false_positive_rate".into(),
            abstain.iter().filter(|value| **value).count() as f64 / abstain.len() as f64,
        );
    }
    let decisions: Vec<bool> = cases
        .iter()
        .filter_map(|case| case.outcome.metrics.decision_correct)
        .collect();
    if !decisions.is_empty() {
        metrics.insert("decision_probes".into(), decisions.len() as f64);
        metrics.insert(
            "decision_accuracy".into(),
            decisions.iter().filter(|value| **value).count() as f64 / decisions.len() as f64,
        );
    }
    metrics
}

fn ratio(numerator: f64, denominator: f64) -> f64 {
    if denominator == 0.0 {
        1.0
    } else {
        numerator / denominator
    }
}

// ---------------------------------------------------------------- reporting

pub fn report_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("MEMORY_EVAL_REPORT_DIR") {
        return PathBuf::from(dir);
    }
    // crates/anima-memory -> repository root.
    let root = crate_dir().join("../../../..");
    root.canonicalize()
        .unwrap_or(root)
        .join("test-output/memory-eval")
}

pub fn table(reports: &[&AbilityReport]) -> String {
    let mut out = String::new();
    let _ = writeln!(
        out,
        "{:<24} {:>5} {:>6} {:>4} {:>7} {:>7} {:>7} {:>7} {:>7} {:>7}",
        "ability", "cases", "passed", "gaps", "pass", "hit", "rec@k", "mrr", "fpr", "decide"
    );
    for report in reports {
        let metric = |name: &str| {
            report
                .metrics
                .get(name)
                .map_or_else(|| "-".to_string(), |value| format!("{value:.3}"))
        };
        let _ = writeln!(
            out,
            "{:<24} {:>5} {:>6} {:>4} {:>7} {:>7} {:>7} {:>7} {:>7} {:>7}",
            report.ability,
            report.cases.len(),
            report
                .cases
                .iter()
                .filter(|case| case.outcome.passed)
                .count(),
            report.known_gaps().len(),
            metric("pass_rate"),
            metric("hit_rate"),
            metric("recall_at_k"),
            metric("mrr"),
            metric("false_positive_rate"),
            metric("decision_accuracy"),
        );
    }
    out
}

pub fn write_report(name: &str, value: &Value) -> PathBuf {
    let dir = report_dir();
    std::fs::create_dir_all(&dir).expect("create report directory");
    let path = dir.join(format!("{name}.json"));
    std::fs::write(
        &path,
        serde_json::to_string_pretty(value).expect("serialize report"),
    )
    .expect("write report");
    path
}

/// Run one ability, print its table row and gaps, write its report, then
/// assert the gate.
pub fn assert_ability(ability: &str) {
    let report = run_ability(ability);
    print!("{}", table(&[&report]));
    for case in report.known_gaps() {
        println!(
            "  known gap {} [{}]: {}",
            case.id,
            if case.outcome.passed {
                "now passes"
            } else {
                "fails"
            },
            case.known_gap.as_deref().unwrap_or_default()
        );
    }
    let path = write_report(ability, &report.to_json());
    println!("  report: {}", path.display());
    let failures = report.failures();
    assert!(
        failures.is_empty(),
        "{ability} gate failed:\n  {}",
        failures.join("\n  ")
    );
}

// ---------------------------------------------------------------- helpers

fn day_ms(day: u64) -> u64 {
    BASE_MS + day * DAY_MS
}

fn agent_display_name(agent: &str) -> String {
    if agent == DEFAULT_AGENT {
        DEFAULT_AGENT_NAME.into()
    } else {
        agent.into()
    }
}

fn key_id(keys: &HashMap<String, String>, key: &str) -> Result<String, String> {
    keys.get(key)
        .cloned()
        .ok_or_else(|| format!("unknown key {key:?}"))
}

fn resolve(keys: &HashMap<String, String>, wanted: &[String]) -> Result<Vec<String>, String> {
    wanted.iter().map(|key| key_id(keys, key)).collect()
}

fn new_memory(memory: &StepMemory) -> Result<NewMemory, String> {
    let agent = memory.agent.clone().unwrap_or_else(|| DEFAULT_AGENT.into());
    Ok(NewMemory {
        agent_name: agent_display_name(&agent),
        agent_id: agent,
        memory_type: parse_type(memory.memory_type.as_deref())?,
        content: memory.content.clone(),
        importance: memory.importance.unwrap_or(0.6),
        tags: memory.tags.clone(),
        scope: memory
            .scope
            .as_deref()
            .map(|scope| parse_scope(Some(scope), &memory.room))
            .transpose()?,
        room_id: memory.room.clone(),
        world_id: memory.world.clone(),
        session_id: memory.session.clone(),
    })
}

fn retention_policy(policy: &RetentionPolicy) -> MemoryRetentionPolicy {
    MemoryRetentionPolicy {
        max_age_millis: policy.max_age_days.map(|days| days * DAY_MS),
        min_importance: policy.min_importance,
        max_memories: policy.max_memories,
        decay_half_life_millis: policy.decay_half_life_days.map(|days| days * DAY_MS),
    }
}

fn parse_type(value: Option<&str>) -> Result<MemoryType, String> {
    MemoryType::parse(value.unwrap_or("fact")).map_err(|()| format!("bad type {value:?}"))
}

fn parse_scope(value: Option<&str>, room: &Option<String>) -> Result<MemoryScope, String> {
    match value {
        Some(value) => MemoryScope::parse(value).map_err(|()| format!("bad scope {value}")),
        None if room.is_some() => Ok(MemoryScope::Room),
        None => Ok(MemoryScope::Private),
    }
}

fn core_scope(value: &str) -> Result<anima_core::MemoryScope, String> {
    let (kind, id) = value
        .split_once(':')
        .ok_or_else(|| format!("scope {value:?} needs a kind prefix"))?;
    let scope = match kind {
        "owner" => anima_core::MemoryScope::owner(id),
        "agent" => anima_core::MemoryScope::agent(id),
        "session" => anima_core::MemoryScope::session(id),
        "workspace" => anima_core::MemoryScope::workspace(id),
        other => return Err(format!("unknown scope kind {other}")),
    };
    scope.map_err(|error| error.message)
}

fn parse_kind(value: Option<&str>) -> Result<RelationshipEndpointKind, String> {
    RelationshipEndpointKind::from_str(value.unwrap_or("agent"))
        .map_err(|error| error.message().to_string())
}

fn parse_status(value: Option<&str>) -> Result<Option<TemporalRecordStatus>, String> {
    value
        .map(|value| TemporalRecordStatus::parse(value).map_err(|()| format!("bad status {value}")))
        .transpose()
}

fn all_memories(manager: &MemoryManager) -> Vec<Memory> {
    manager.get_recent(RecentMemoryOptions {
        limit: Some(usize::MAX),
        ..RecentMemoryOptions::default()
    })
}
