//! Memory ability evals: one test per ability, cases as data under `evals/`.
//!
//! Run one ability:  cargo test -p anima-memory --test memory_abilities information_extraction -- --nocapture
//! Run all of them:  cargo test -p anima-memory --test memory_abilities -- --nocapture --test-threads=1

#[path = "memory_abilities/runner.rs"]
mod runner;

const ABILITIES: &[&str] = &[
    "information_extraction",
    "multi_session",
    "temporal_reasoning",
    "knowledge_updates",
    "abstention",
    "write_decisions",
    "scope_isolation",
    "retention",
    "persistence",
];

#[test]
fn information_extraction() {
    runner::assert_ability("information_extraction");
}

#[test]
fn multi_session() {
    runner::assert_ability("multi_session");
}

#[test]
fn temporal_reasoning() {
    runner::assert_ability("temporal_reasoning");
}

#[test]
fn knowledge_updates() {
    runner::assert_ability("knowledge_updates");
}

#[test]
fn abstention() {
    runner::assert_ability("abstention");
}

#[test]
fn write_decisions() {
    runner::assert_ability("write_decisions");
}

#[test]
fn scope_isolation() {
    runner::assert_ability("scope_isolation");
}

#[test]
fn retention() {
    runner::assert_ability("retention");
}

#[test]
fn persistence() {
    runner::assert_ability("persistence");
}

/// Every ability in one table and one combined report (`summary.json`).
/// Gating stays with the per-ability tests; this only reports.
#[test]
fn all_abilities_summary() {
    let reports: Vec<_> = ABILITIES
        .iter()
        .map(|ability| runner::run_ability(ability))
        .collect();
    let refs: Vec<_> = reports.iter().collect();
    println!("{}", runner::table(&refs));
    let mut gaps = Vec::new();
    for report in &reports {
        for case in report.known_gaps() {
            gaps.push(serde_json::json!({
                "ability": report.ability,
                "id": case.id,
                "reason": case.known_gap,
                "stillFails": !case.outcome.passed,
            }));
        }
    }
    let summary = serde_json::json!({
        "suite": "anima-memory ability evals",
        "abilities": reports.iter().map(|report| serde_json::json!({
            "ability": report.ability,
            "title": report.title,
            "metrics": report.metrics,
            "thresholds": report.thresholds,
            "gatePassed": report.failures().is_empty(),
        })).collect::<Vec<_>>(),
        "knownGaps": gaps,
    });
    let path = runner::write_report("summary", &summary);
    println!("summary report: {}", path.display());
}

#[test]
fn gate_flags_regressions_fixed_gaps_and_threshold_misses() {
    use runner::{AbilityReport, CaseOutcome, CaseReport, Polarity, ProbeMetrics};
    let case = |id: &str, gap: Option<&str>, passed: bool, deterministic: bool| CaseReport {
        id: id.into(),
        description: String::new(),
        polarity: Polarity::Positive,
        known_gap: gap.map(str::to_string),
        outcome: CaseOutcome {
            passed,
            detail: "detail".into(),
            metrics: ProbeMetrics::default(),
        },
        deterministic,
    };
    let report = AbilityReport {
        ability: "synthetic".into(),
        title: String::new(),
        measures: String::new(),
        taxonomy: Vec::new(),
        cases: vec![
            case("ok", None, true, true),
            case("regressed", None, false, true),
            case("gap-still-fails", Some("reason"), false, true),
            case("gap-now-passes", Some("reason"), true, true),
            case("flaky", None, true, false),
        ],
        metrics: [
            ("pass_rate".to_string(), 0.4),
            ("false_positive_rate".to_string(), 0.5),
        ]
        .into_iter()
        .collect(),
        thresholds: [
            ("pass_rate_min".to_string(), 0.5),
            ("false_positive_rate_max".to_string(), 0.4),
            ("missing_min".to_string(), 0.1),
        ]
        .into_iter()
        .collect(),
    };
    let failures = report.failures();
    assert_eq!(failures.len(), 6, "{failures:#?}");
    assert!(failures
        .iter()
        .any(|failure| failure.starts_with("regressed:")));
    assert!(failures
        .iter()
        .any(|failure| failure.contains("known gap now passes")));
    assert!(failures
        .iter()
        .any(|failure| failure.contains("differed across trials")));
    assert!(failures
        .iter()
        .any(|failure| failure.contains("pass_rate = 0.400 is below")));
    assert!(failures
        .iter()
        .any(|failure| failure.contains("false_positive_rate = 0.500 exceeds")));
    assert!(failures
        .iter()
        .any(|failure| failure.contains("names no measured metric")));
}

#[test]
fn every_ability_file_is_listed() {
    let mut on_disk: Vec<String> = std::fs::read_dir(runner::crate_dir().join("evals"))
        .expect("evals directory")
        .filter_map(|entry| {
            let name = entry.ok()?.file_name().into_string().ok()?;
            name.strip_suffix(".json").map(str::to_string)
        })
        .collect();
    on_disk.sort();
    let mut listed: Vec<String> = ABILITIES.iter().map(|name| name.to_string()).collect();
    listed.sort();
    assert_eq!(on_disk, listed);
}
