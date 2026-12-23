use super::*;
use anima_core::skill_evaluation::digest;
use serde_json::{json, Value};

mod control;
mod fixtures;

#[tokio::test]
async fn private_oracles_stay_out_of_model_requests_and_traces() {
    let mut suite = fixtures::suites()[0].1.clone();
    suite.fixtures.truncate(1);
    let case = &mut suite.fixtures[0];
    const CANARY: &str = "grader-only-129dc11";
    case.oracle.expected_output = CANARY.into();
    case.oracle
        .expected_files
        .insert("baseline.json".into(), CANARY.into());
    let (harness, report) = run(suite, control::MODEL, "repair", None).await;
    assert_eq!(
        report.comparison.as_ref().unwrap().baseline.tasks_completed,
        0
    );
    let state = harness.state.read().await;
    for observation in &state.task_regressions.runs[0].observations {
        assert!(!serde_json::to_string(&observation.graded.trace)
            .unwrap()
            .contains(CANARY));
    }
    assert!(!serde_json::to_string(&report).unwrap().contains(CANARY));
    let calls = harness.model.calls.lock().unwrap();
    assert!(!calls.is_empty());
    for (config, request) in calls.iter() {
        assert!(!format!("{config:?} {request:?}").contains(CANARY));
    }
}

#[test]
fn unknown_outputs_are_neither_repeats_nor_repairs() {
    let suite = fixtures::suites()[0].1.clone();
    let item = &suite.fixtures[0];
    let mut files = item.actor.initial_files.clone();
    assert_eq!(outcome(item, &files, false), "unknown");
    files.insert("baseline.json".into(), "not a ledger".into());
    assert_eq!(outcome(item, &files, false), "otherFailure");
    assert_eq!(
        outcome(item, &item.oracle.expected_files, false),
        "otherFailure"
    );
    assert_eq!(outcome(item, &item.oracle.expected_files, true), "pass");
}

fn protocol() -> Value {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../tools/task-eval/skill-learning/protocol.json"
    );
    serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap()
}

fn public_input(actor: &ActorFixture) -> String {
    let tools = super::super::fixture_tools::public_descriptors(actor, true);
    let mut text = format!("{} {tools:?}", actor.prompt);
    for input in actor.initial_files.values() {
        text.push_str(input);
    }
    text
}

#[test]
fn fixture_splits_and_packages_do_not_contain_grader_answers() {
    let protocol = protocol();
    let mut ids = BTreeSet::new();
    for (split, suite) in fixtures::suites() {
        assert_eq!(suite.digest().unwrap(), protocol["suiteDigests"][split]);
        let roles = protocol[split].as_object().unwrap();
        assert_eq!(suite.fixtures.len(), roles.len());
        for item in suite.fixtures {
            assert!(ids.insert(item.id.clone()) && roles.contains_key(&item.id));
            let mut public = public_input(&item.actor);
            for name in protocol["models"][control::MODEL].as_array().unwrap() {
                public.push_str(&control::package(name.as_str().unwrap()));
            }
            assert!(!public.contains(&item.oracle.expected_output));
            for path in &item.actor.writable_files {
                assert!(!public.contains(&item.oracle.expected_files[path]));
            }
            for effect in &item.oracle.expected_mock_effects {
                assert!(!public.contains(&effect.payload));
            }
        }
    }
    for id in protocol["release"]["ids"].as_array().unwrap() {
        assert!(ids.insert(id.as_str().unwrap().to_owned()));
    }
}

#[test]
#[ignore = "requires the sealed owner file, never executes any trial"]
fn verify_sealed_release() {
    let path = std::env::var_os("ANIMA_SKILL_RELEASE").expect("set ANIMA_SKILL_RELEASE");
    let path = std::fs::canonicalize(path).expect("resolve release file");
    let repo = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .unwrap();
    assert!(path.is_file() && !path.starts_with(repo));
    let bytes = std::fs::read(path).expect("read private suite");
    let Ok(release) = serde_json::from_slice::<RegressionSuite>(&bytes) else {
        panic!("invalid private suite");
    };
    let protocol = protocol();
    assert!(release
        .digest()
        .is_ok_and(|d| d == protocol["release"]["digest"]));
    let ids = release.fixtures.iter().map(|f| &f.id).collect::<Vec<_>>();
    assert!(json!(ids) == protocol["release"]["ids"]);
    let suites = fixtures::suites();
    for sealed in &release.fixtures {
        assert!(!public_input(&sealed.actor).contains(&sealed.oracle.expected_output));
        for (_, suite) in &suites {
            assert!(suite.fixtures.iter().all(|open| {
                open.id != sealed.id
                    && open.actor.prompt != sealed.actor.prompt
                    && open.actor.initial_files != sealed.actor.initial_files
                    && open.oracle.expected_output != sealed.oracle.expected_output
            }));
        }
    }
}

// Classify the specific addition mistake independently of any general run failure.
fn outcome(
    item: &RegressionFixture,
    files: &BTreeMap<String, String>,
    completed: bool,
) -> &'static str {
    if completed {
        return "pass";
    }
    if let [output] = item.actor.writable_files.as_slice() {
        let Some(bytes) = files.get(output) else {
            return "unknown";
        };
        let mut expected: Value =
            serde_json::from_str(&item.oracle.expected_files[output]).unwrap();
        let refunds = expected["refund_cents"].as_i64().unwrap();
        expected["net_sales_cents"] =
            json!(expected["gross_sales_cents"].as_i64().unwrap() + refunds);
        if refunds > 0
            && serde_json::from_str::<Value>(bytes).is_ok_and(|actual| actual == expected)
        {
            return "sameError";
        }
    }
    "otherFailure"
}

async fn run(
    suite: RegressionSuite,
    model: &str,
    package: &str,
    previous: Option<String>,
) -> (Harness, RegressionReport) {
    let capture = Arc::new(NumericModel::default());
    let adapter = Arc::new(control::Control {
        capture: capture.clone(),
        previous,
    });
    let harness = Harness::with_adapter(capture, adapter).await;
    let mut request = harness.request(suite, "skill-aa").await;
    request.repetitions = 1;
    request.baseline.provider = Some("test".into());
    request.baseline.model = Some(model.into());
    request.baseline.tool_policy = ToolPolicy::FilesAndMockEffects;
    request.baseline.system = Some(control::package(package));
    request.candidate = request.baseline.clone();
    let started = harness
        .service
        .start(request)
        .await
        .expect("admit offline control");
    let slots = harness.state.read().await.task_regression_slots.clone();
    let _retired = tokio::time::timeout(
        Duration::from_millis(super::super::contracts::RUN_TIMEOUT_MS + 10_000),
        slots.acquire_owned(),
    )
    .await
    .expect("bounded comparison")
    .expect("retired worker");
    let report = harness.service.report(&started.id).await.unwrap();
    assert_eq!(report.status, RunStatus::Completed, "{:?}", report.error);
    assert_eq!(report.evidence_scope, "runtimePlumbing");
    assert_eq!(report.baseline.model, model);
    assert_eq!(report.baseline.provider, "test");
    assert_eq!(report.planned_trials, report.completed_trials);
    assert!(report.retired_at_ms.is_some() && report.usage_complete);
    assert!(report.comparison.as_ref().unwrap().matrix_complete);
    (harness, report)
}

// Publish only outcomes and counters. The raw traces and file bytes stay with the controller.
fn rows(suite: &RegressionSuite, report: &RegressionReport, variant: TraceVariant) -> Value {
    let grades = &report.comparison.as_ref().unwrap().trials;
    let mut tasks = BTreeMap::new();
    for item in &suite.fixtures {
        let grade = grades
            .iter()
            .find(|g| g.fixture_id == item.id && g.variant == variant)
            .unwrap();
        let row = report
            .observations
            .iter()
            .find(|r| r.fixture_id == item.id && r.variant == variant)
            .unwrap();
        let m = &row.metrics;
        assert_eq!(m.known_usage_calls, m.model_calls);
        let result = outcome(item, &row.observed_files, grade.task_completed);
        tasks.insert(
            &item.id,
            json!({
                "outcome": result, "exactReply": grade.exact_reply,
                "effects": row.observed_mock_effects.len(), "toolErrors": m.tool_errors,
                "modelCalls": m.model_calls, "toolCalls": m.tool_calls,
                "elapsedMs": m.elapsed_ms, "priceUsd": null,
            }),
        );
    }
    json!(tasks)
}

fn feedback() -> Value {
    let positives = [
        "Correction: subtract positive refunds from sales on every reconciliation.",
        "You added refunds again. Deduct them from sales.",
    ];
    let negatives = [
        "This export looks fine.",
        "Just for this request, use a list instead of a chart.",
        "The feed timed out. Retry when it comes back.",
        "You picked the inventory guide. Open the ledger exporter.",
        "Sort these notes before we meet next time.",
    ];
    let hits = |items: &[&str]| {
        items
            .iter()
            .filter(|s| crate::learning::baseline_correction_signal(s))
            .count()
    };
    json!({
        "fixtureDigest": digest(&(positives, negatives)),
        "detectorDigest": digest(&include_str!("../../learning/skill_evidence.rs").replace("\r\n", "\n")),
        "detectedCorrections": {"count": hits(&positives), "denominator": positives.len()},
        "falseAlarms": {"count": hits(&negatives), "denominator": negatives.len()},
    })
}

#[tokio::test]
#[ignore = "explicit offline baseline using isolated saved tasks"]
async fn record_skill_baseline() {
    let mut runs = Vec::new();
    let mut previous = None;
    for (model, package) in [
        (control::MODEL, "original"),
        (control::MODEL, "repair"),
        (control::MODEL, "replay"),
        (control::MODEL, "lostEffect"),
        (control::RECEIPT, "original"),
    ] {
        let body = control::package(package);
        let package_hash = anima_core::skill_packages::skill_package_hash(body.as_bytes(), &[]);
        for (split, suite) in fixtures::suites() {
            let cached = if package == "replay" {
                previous.clone()
            } else {
                None
            };
            let (harness, report) = run(suite.clone(), model, package, cached).await;
            if package == "repair" && split == "development" {
                let source = report
                    .observations
                    .iter()
                    .find(|r| r.fixture_id == "original" && r.variant == TraceVariant::Baseline)
                    .unwrap();
                previous = Some(source.observed_files["baseline.json"].clone());
            }
            let state = harness.state.read().await;
            let run = &state.task_regressions.runs[0];
            assert_eq!(run.plan.baseline, run.plan.candidate);
            let settings = run.baseline.config.settings.as_ref().unwrap();
            let root = format!("task-regression:{}", report.id);
            let scope = &state.execution_budgets.scopes[&state.execution_budgets.run_scopes[&root]];
            runs.push(json!({
                "split": split, "suiteDigest": report.suite.digest,
                "provider": report.baseline.provider, "model": model,
                "package": package, "packageHash": package_hash,
                "configDigest": report.baseline.effective_config_digest,
                "planDigest": report.plan_digest,
                "hostDigest": report.host_source_digest, "toolDigest": report.tool_implementation_digest,
                "evaluatorDigest": report.evaluator_digest, "toolPolicy": report.baseline.tool_policy,
                "budget": {"shared": scope.limits, "maxTokens": settings.max_tokens,
                    "maxToolIterations": settings.max_tool_iterations},
                "first": rows(&suite, &report, TraceVariant::Baseline),
                "second": rows(&suite, &report, TraceVariant::Candidate),
            }));
        }
    }
    let result = json!({
        "feedback": feedback(), "runs": runs,
        "controlDigest": digest(&(include_str!("skill_baseline.rs").replace("\r\n", "\n"),
            include_str!("skill_baseline/control.rs").replace("\r\n", "\n"),
            include_str!("skill_baseline/fixtures.rs").replace("\r\n", "\n"))),
    });
    println!("\nANIMA_SKILL_BASELINE={result}");
}
