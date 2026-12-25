//! Tool-eval `discovery`: labelled natural-language queries through the real
//! `search_tools` ranking (`RunToolCatalog::search`) over the full native
//! catalog. Reports hit@1/3/5 and MRR@5 per stratum; `search_tools` returns at
//! most five results and three by default, so a case passes at rank <= 3.
//! The `holdout` strata were written before any ranking change was measured
//! against them and stay out of `overall`, so tuning on the other strata
//! shows up as a gap between the two.
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use anima_core::{AgentConfig, AgentState, CancelSignal};
use serde::Deserialize;
use serde_json::json;
use tokio::sync::RwLock;

use super::{emit_report, known_gaps};
use crate::runs::{RunLink, RunRecord, RunSource, RunStart};
use crate::sessions::{SessionKind, SessionOrigin, SessionRecord, TitleSource};
use crate::state::{retired_tools::was_removed, DaemonState};
use crate::tools::catalog::RunToolCatalog;
use crate::tools::ToolRegistry;

mod everyday;
mod routing;

const CASES: &str = include_str!("discovery_cases.json");
const MAX_LIMIT: usize = 5;
const DEFAULT_LIMIT: usize = 3;
const STRATA: &[&str] = &[
    "exact_name",
    "name_words",
    "description_terms",
    "paraphrase",
    "negative",
    "holdout",
    "holdout_negative",
];

fn is_negative(stratum: &str) -> bool {
    stratum == "negative" || stratum == "holdout_negative"
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CaseFile {
    #[allow(dead_code)]
    description: String,
    thresholds: BTreeMap<String, f64>,
    known_gaps: BTreeMap<String, String>,
    route_cases: Vec<routing::RouteCase>,
    tie_breaks: Vec<routing::TieBreak>,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Case {
    id: String,
    stratum: String,
    query: String,
    /// Any one of these is a correct find; empty for negative cases.
    expected: Vec<String>,
}

async fn full_catalog() -> (
    Arc<RwLock<DaemonState>>,
    AgentState,
    RunLink,
    Arc<RunToolCatalog>,
) {
    let registry = ToolRegistry::new();
    let names = registry.tool_names();
    let mut config: AgentConfig = serde_json::from_value(json!({
        "name": "tool-eval",
        "model": "fixture",
        "tools": registry.resolve_descriptors(names.iter().map(String::as_str)).unwrap()
    }))
    .unwrap();
    config
        .settings
        .get_or_insert_with(Default::default)
        .additional
        .insert("toolDiscovery".into(), anima_core::DataValue::Bool(true));
    let mut state = DaemonState::new();
    let agent = state.create_agent(config.clone()).unwrap().state;
    state.sessions.insert(SessionRecord::new(
        &agent.id,
        "tool-eval-session",
        SessionKind::Chat,
        SessionOrigin::Api,
        "tool eval".into(),
        TitleSource::FirstMessage,
        1,
    ));
    let record = RunRecord::running(
        RunStart {
            agent_id: agent.id.clone(),
            session_id: "tool-eval-session".into(),
            source: RunSource::Api,
            source_ref: None,
            idempotency_key: None,
            text: "tool eval".into(),
            model: "fixture".into(),
            provider: None,
            parent_run_id: None,
        },
        1,
    );
    let run = RunLink {
        agent_id: agent.id.clone(),
        session_id: record.session_id.clone(),
        run_id: record.id.clone(),
    };
    state.runs.insert(record);
    let state = Arc::new(RwLock::new(state));
    // Ranking needs every registered handler to be configured regardless of the
    // developer's local accounts. The real catalog still enforces grants and policy.
    let catalog = Arc::new(
        RunToolCatalog::new(
            &state,
            run.clone(),
            CancelSignal::default(),
            &config,
            &agent,
            None,
        )
        .with_native_setup_fixture(|state, _, name| state.tool_registry.lookup(name).is_some()),
    );
    // The catalog holds a weak reference; the caller keeps the state alive.
    (state, agent, run, catalog)
}

async fn search(
    catalog: &RunToolCatalog,
    agent: &AgentState,
    run: &RunLink,
    query: &str,
    limit: usize,
) -> Vec<String> {
    let text = catalog.search(agent, run, query, limit).await.unwrap();
    let result: serde_json::Value = serde_json::from_str(&text).unwrap();
    result["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap().to_string())
        .collect()
}

#[derive(Default)]
struct Tally {
    cases: usize,
    hit1: usize,
    hit3: usize,
    hit5: usize,
    reciprocal_rank: f64,
}

impl Tally {
    fn add(&mut self, rank: Option<usize>) {
        self.cases += 1;
        if let Some(rank) = rank {
            self.hit1 += usize::from(rank <= 1);
            self.hit3 += usize::from(rank <= 3);
            self.hit5 += usize::from(rank <= 5);
            self.reciprocal_rank += 1.0 / rank as f64;
        }
    }
    fn ratio(count: usize, total: usize) -> f64 {
        if total == 0 {
            0.0
        } else {
            // Four decimals keep the report stable and readable.
            (count as f64 / total as f64 * 10_000.0).round() / 10_000.0
        }
    }
    fn metrics(&self) -> BTreeMap<String, f64> {
        BTreeMap::from([
            ("cases".into(), self.cases as f64),
            ("hitAt1".into(), Self::ratio(self.hit1, self.cases)),
            ("hitAt3".into(), Self::ratio(self.hit3, self.cases)),
            ("hitAt5".into(), Self::ratio(self.hit5, self.cases)),
            (
                "mrrAt5".into(),
                if self.cases == 0 {
                    0.0
                } else {
                    (self.reciprocal_rank / self.cases as f64 * 10_000.0).round() / 10_000.0
                },
            ),
        ])
    }
}

#[tokio::test]
async fn tool_eval_discovery() {
    let file: CaseFile = serde_json::from_str(CASES).expect("discovery_cases.json");
    let gaps = known_gaps(CASES);
    assert_eq!(gaps, file.known_gaps);
    let (_state, agent, run, catalog) = full_catalog().await;
    let registry = ToolRegistry::new();

    // Data validity and population: every label must be a registered tool
    // that this fixture can surface, or authority would look like a ranking gap.
    let mut ids = BTreeSet::new();
    let mut labelled = BTreeSet::new();
    let mut retired = BTreeSet::new();
    for case in &file.cases {
        assert!(ids.insert(case.id.as_str()), "duplicate case {}", case.id);
        assert!(STRATA.contains(&case.stratum.as_str()), "{}", case.id);
        assert_eq!(
            is_negative(&case.stratum),
            case.expected.is_empty(),
            "{}: only negative cases have no expected tool",
            case.id
        );
        // Keep frozen prompts and scores intact. Former primary targets are
        // reported separately. A removed fallback never invalidates a live target.
        if case.expected.first().is_some_and(|name| was_removed(name)) {
            retired.insert(case.id.as_str());
        }
        for name in &case.expected {
            if was_removed(name) {
                assert!(registry.lookup(name).is_none());
                continue;
            }
            assert!(
                registry.descriptor(name).is_some(),
                "{}: {name} is not registered",
                case.id
            );
            labelled.insert(name.clone());
        }
    }
    for id in gaps.keys() {
        assert!(ids.contains(id.as_str()), "known gap {id} has no case");
    }
    let mut unreachable = Vec::new();
    for name in &labelled {
        if search(&catalog, &agent, &run, name, 1).await.first() != Some(name) {
            unreachable.push(name.clone());
        }
    }
    assert!(
        unreachable.is_empty(),
        "the API-run fixture cannot surface these labelled tools (authority, not ranking); do not label them: {unreachable:?}"
    );

    let mut overall = Tally::default();
    let mut strata: BTreeMap<String, Tally> = BTreeMap::new();
    // stratum -> (cases, returned nothing)
    let mut negatives: BTreeMap<String, (usize, usize)> = BTreeMap::new();
    let mut failures = Vec::new();
    let mut unexpected = Vec::new();
    let mut stale = Vec::new();
    let mut rows = Vec::new();
    for case in &file.cases {
        if retired.contains(case.id.as_str()) {
            continue;
        }
        let found = search(&catalog, &agent, &run, &case.query, MAX_LIMIT).await;
        let passed = if case.expected.is_empty() {
            let tally = negatives.entry(case.stratum.clone()).or_default();
            tally.0 += 1;
            tally.1 += usize::from(found.is_empty());
            found.is_empty()
        } else {
            let rank = found
                .iter()
                .position(|name| case.expected.contains(name))
                .map(|index| index + 1);
            if case.stratum != "holdout" {
                overall.add(rank);
            }
            strata.entry(case.stratum.clone()).or_default().add(rank);
            rank.is_some_and(|rank| rank <= DEFAULT_LIMIT)
        };
        let gap = gaps.get(&case.id);
        if !passed {
            failures.push(case.id.clone());
            if gap.is_none() {
                unexpected.push(json!({"id": case.id, "query": case.query, "expected": case.expected, "found": found}));
            }
        } else if gap.is_some() {
            stale.push(case.id.clone());
        }
        rows.push(json!({
            "id": case.id,
            "stratum": case.stratum,
            "query": case.query,
            "expected": case.expected,
            "found": found,
            "passed": passed,
            "knownGap": gap,
        }));
    }

    let mut measured: BTreeMap<String, f64> = overall
        .metrics()
        .into_iter()
        .map(|(key, value)| (format!("overall.{key}"), value))
        .collect();
    for (stratum, tally) in &strata {
        for (key, value) in tally.metrics() {
            measured.insert(format!("{stratum}.{key}"), value);
        }
    }
    for (stratum, (cases, empty)) in &negatives {
        measured.insert(format!("{stratum}.cases"), *cases as f64);
        measured.insert(format!("{stratum}.emptyRate"), Tally::ratio(*empty, *cases));
    }
    let below: Vec<_> = file
        .thresholds
        .iter()
        .filter(|(key, minimum)| measured.get(*key).is_none_or(|value| value < *minimum))
        .map(|(key, minimum)| {
            format!(
                "{key}: measured {:?} < minimum {minimum}",
                measured.get(key)
            )
        })
        .collect();
    emit_report(
        "discovery",
        &json!({
            "eval": "discovery",
            "scope": "native ranking with synthetic setup for every registered handler",
            "tier": "deterministic",
            "catalogTools": registry.tool_names().len(),
            "passRankAtMost": DEFAULT_LIMIT,
            "metrics": measured,
            "thresholds": file.thresholds,
            "belowThreshold": below,
            "failedCases": failures,
            "retiredCases": retired,
            "knownGaps": gaps,
            "unexpectedFailures": unexpected,
            "staleKnownGaps": stale,
            "cases": rows,
        }),
    );
    assert!(
        unexpected.is_empty(),
        "discovery cases failed without a recorded known gap: {unexpected:#?}"
    );
    assert!(
        stale.is_empty(),
        "known gaps now pass; remove them from discovery_cases.json: {stale:?}"
    );
    assert!(below.is_empty(), "discovery metrics below gate: {below:#?}");
}

#[test]
fn tool_eval_discovery_tally_scores_ranks() {
    let mut tally = Tally::default();
    for rank in [Some(1), Some(2), Some(4), None] {
        tally.add(rank);
    }
    let metrics = tally.metrics();
    assert_eq!(metrics["hitAt1"], 0.25);
    assert_eq!(metrics["hitAt3"], 0.5);
    assert_eq!(metrics["hitAt5"], 0.75);
    assert_eq!(metrics["mrrAt5"], 0.4375);
}
