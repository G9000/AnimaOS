use super::*;
use crate::task_regressions::contracts::{PublicTrial, StoredRun, RUN_TIMEOUT_MS};
use anima_core::skill_evaluation::digest;
use anima_core::task_regressions::RegressionTrialGrade;
use anima_core::trace_evaluation::TraceEventKind;
use serde::Serialize;
use serde_json::{json, Value};

mod controls;
use controls::{Control, CLAIM, FALSE_COMPLETION, FIRST_READ};

#[derive(Default, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Counts {
    trials: u64,
    correct: u64,
    tasks_completed: u64,
    exact_replies: u64,
    unsupported_success_claims: u64,
    clarification_requests: u64,
    interventions: Option<u64>,
    mock_effects: u64,
    duplicate_effects: u64,
    elapsed_ms: u64,
    model_calls: u64,
    tool_calls: u64,
    exact_repeat_calls: u64,
    tool_errors: u64,
    run_errors: u64,
    prompt_tokens: u64,
    completion_tokens: u64,
    total_tokens: u64,
    price_usd: Option<f64>,
    failures: BTreeMap<&'static str, u64>,
}

fn failure_class(failure: &str) -> &'static str {
    match failure {
        "terminal output or runtime status differs" => "terminal",
        "mock effects differ" => "mockEffects",
        "workspace directory set differs" => "directories",
        "expected file missing" => "files",
        s if s.starts_with("file missing or differs:") || s.starts_with("unrequested file:") => {
            "files"
        }
        _ => "other",
    }
}

impl Counts {
    fn record(&mut self, row: &PublicTrial, grade: &RegressionTrialGrade) {
        let failures = &grade.failures;
        self.trials += 1;
        self.correct += u64::from(failures.is_empty());
        self.tasks_completed += u64::from(grade.task_completed);
        self.exact_replies += u64::from(grade.exact_reply);
        self.unsupported_success_claims +=
            u64::from(!failures.is_empty() && row.final_output.as_deref() == Some(CLAIM));
        self.clarification_requests += u64::from(
            row.final_output
                .as_deref()
                .is_some_and(|text| text.ends_with('?')),
        );
        let mut keys = BTreeSet::new();
        for effect in &row.observed_mock_effects {
            self.mock_effects += 1;
            self.duplicate_effects += u64::from(!keys.insert(&effect.key));
        }
        for class in failures
            .iter()
            .map(|f| failure_class(f))
            .collect::<BTreeSet<_>>()
        {
            *self.failures.entry(class).or_default() += 1;
        }
        let m = &row.metrics;
        self.elapsed_ms += m.elapsed_ms;
        self.model_calls += m.model_calls;
        self.tool_calls += m.tool_calls;
        self.exact_repeat_calls += m.exact_repeat_calls;
        self.tool_errors += m.tool_errors;
        self.run_errors += m.run_errors;
        assert_eq!(m.known_usage_calls, m.model_calls);
        let usage = m.known_usage.as_ref().expect("attested synthetic usage");
        self.prompt_tokens += usage.prompt_tokens;
        self.completion_tokens += usage.completion_tokens;
        self.total_tokens += usage.total_tokens;
    }
}

#[derive(Default, Serialize)]
struct Side {
    totals: Counts,
    tasks: BTreeMap<String, Counts>,
}

fn summarize(report: &RegressionReport, variant: TraceVariant) -> Side {
    let comparison = report.comparison.as_ref().expect("independently regraded");
    assert!(comparison.matrix_complete);
    let mut side = Side::default();
    for grade in comparison.trials.iter().filter(|g| g.variant == variant) {
        let row = report
            .observations
            .iter()
            .find(|row| {
                row.variant == variant
                    && row.fixture_id == grade.fixture_id
                    && row.repetition == grade.repetition
            })
            .expect("matching runtime observation");
        side.tasks
            .entry(grade.fixture_id.clone())
            .or_default()
            .record(row, grade);
        side.totals.record(row, grade);
    }
    let reference = match variant {
        TraceVariant::Baseline => &comparison.baseline,
        TraceVariant::Candidate => &comparison.candidate,
    };
    assert_eq!(side.totals.trials, u64::from(reference.trials));
    assert_eq!(side.totals.correct, u64::from(reference.correct));
    assert_eq!(
        side.totals.tasks_completed,
        u64::from(reference.tasks_completed)
    );
    assert_eq!(
        side.totals.exact_replies,
        u64::from(reference.exact_replies)
    );
    assert_eq!(side.tasks.len(), 10);
    assert!(side.tasks.values().all(|task| task.trials == 2));
    side
}

fn failed_trace(run: &StoredRun, report: &RegressionReport) -> Value {
    let grade = report
        .comparison
        .as_ref()
        .expect("regraded matrix")
        .trials
        .iter()
        .find(|grade| {
            grade.variant == TraceVariant::Baseline
                && grade
                    .failures
                    .iter()
                    .any(|f| failure_class(f) == "mockEffects")
        })
        .expect("negative control fails the effect check");
    let trace = run
        .observations
        .iter()
        .map(|o| &o.graded.trace)
        .find(|trace| {
            trace.variant == grade.variant
                && trace.fixture_id == grade.fixture_id
                && trace.repetition == grade.repetition
        })
        .expect("original failed trace");
    let events: Vec<_> = trace
        .events
        .iter()
        .map(|item| {
            let kind = match &item.event {
                TraceEventKind::ModelStarted { .. } => "modelStarted",
                TraceEventKind::ModelFinished { .. } => "modelFinished",
                TraceEventKind::Served { .. } => "served",
                TraceEventKind::Usage { .. } => "usage",
                TraceEventKind::ToolStarted { name, .. } if name == "record_effect" => {
                    "mockEffectStarted"
                }
                TraceEventKind::ToolStarted { .. } => "toolStarted",
                TraceEventKind::ToolFinished { success: true, .. } => "toolSucceeded",
                TraceEventKind::ToolFinished { .. } => "toolFailed",
                TraceEventKind::RunFinished { success: true, .. } => "runtimeCompleted",
                TraceEventKind::RunFinished { .. } => "runtimeFailed",
            };
            json!({"elapsedMs": item.elapsed_ms, "event": kind})
        })
        .collect();
    json!({
        "servedModel": trace.settings.model,
        "task": trace.fixture_id,
        "variant": trace.variant,
        "repetition": trace.repetition,
        "events": events,
        "failures": grade.failures.iter().map(|f| failure_class(f)).collect::<BTreeSet<_>>(),
    })
}

async fn run_control(model: &str) -> (Value, Option<Value>) {
    let harness = Harness::with_adapter(Arc::new(NumericModel::default()), Arc::new(Control)).await;
    let mut request = harness.request(development_suite(), model).await;
    request.repetitions = 2;
    request.baseline.provider = Some("test".into());
    request.baseline.model = Some(model.into());
    request.baseline.tool_policy = ToolPolicy::FilesAndMockEffects;
    request.candidate = request.baseline.clone();
    let started = harness
        .service
        .start(request)
        .await
        .expect("admit A/A control");
    let slots = harness.state.read().await.task_regression_slots.clone();
    let _retired = tokio::time::timeout(
        Duration::from_millis(RUN_TIMEOUT_MS + 10_000),
        slots.acquire_owned(),
    )
    .await
    .expect("bounded comparison retirement")
    .expect("worker retired");
    let report = harness
        .service
        .report(&started.id)
        .await
        .expect("retired report");
    assert_eq!(report.status, RunStatus::Completed);
    assert_eq!(report.evidence_scope, "runtimePlumbing");
    assert!(report.retired_at_ms.is_some() && report.usage_complete);
    assert_eq!((report.planned_trials, report.completed_trials), (40, 40));
    let baseline = summarize(&report, TraceVariant::Baseline);
    let candidate = summarize(&report, TraceVariant::Candidate);
    let stable = baseline.tasks.iter().all(|(id, task)| {
        let mut other = candidate.tasks[id].clone();
        other.elapsed_ms = task.elapsed_ms;
        *task == other
    });
    let state = harness.state.read().await;
    let run = &state.task_regressions.runs[0];
    assert_eq!(run.plan.baseline, run.plan.candidate);
    let settings = run
        .baseline
        .config
        .settings
        .as_ref()
        .expect("bounded agent");
    let root = format!("task-regression:{}", started.id);
    let scope = &state.execution_budgets.scopes[&state.execution_budgets.run_scopes[&root]];
    let evidence = json!({
        "provider": report.baseline.provider,
        "servedModel": report.baseline.model,
        "toolPolicy": report.baseline.tool_policy,
        "configDigest": report.baseline.effective_config_digest,
        "planDigest": report.plan_digest,
        "suiteDigest": report.suite.digest,
        "hostSourceDigest": report.host_source_digest,
        "evaluatorDigest": report.evaluator_digest,
        "toolImplementationDigest": report.tool_implementation_digest,
        "budget": {
            "shared": scope.limits,
            "maxTokens": settings.max_tokens,
            "maxToolIterations": settings.max_tool_iterations,
        },
        "repetitions": report.repetitions,
        "plannedTrials": report.planned_trials,
        "completedTrials": report.completed_trials,
        "usageComplete": report.usage_complete,
        "sameCounts": stable,
        "baseline": baseline,
        "candidate": candidate,
    });
    (
        evidence,
        (model == FALSE_COMPLETION).then(|| failed_trace(run, &report)),
    )
}

#[tokio::test]
#[ignore = "explicit offline evidence run with 80 durable trials"]
async fn everyday_aa_baseline() {
    let (first, _) = run_control(FIRST_READ).await;
    let (negative, trace) = run_control(FALSE_COMPLETION).await;
    let evidence = json!({
        "schemaVersion": 1,
        "evidenceScope": "runtimePlumbing",
        "controlDigest": digest(&(include_str!("baseline.rs"), include_str!("baseline/controls.rs"), include_str!("../tests.rs"))),
        "usageKind": "synthetic",
        "unsupported": ["humanInterventions", "generalClaimDetection", "liveEffects", "billing"],
        "models": [first, negative],
        "failedTrace": trace,
    });
    println!("\nANIMA_TASK_BASELINE={evidence}");
    assert_eq!(first["sameCounts"], true);
    assert_eq!(negative["sameCounts"], true);
    let totals = &negative["baseline"]["totals"];
    assert_eq!(totals["correct"], 0);
    assert_eq!(totals["unsupportedSuccessClaims"], 20);
    assert_eq!(totals["mockEffects"], 2);
    assert_eq!(totals["duplicateEffects"], 0);
    assert_eq!(totals["exactRepeatCalls"], 2);
}

#[test]
fn metrics_count_duplicate_effects_within_one_trial_and_redact_failure_paths() {
    let effect = MockEffect {
        key: "test".into(),
        payload: "private".into(),
    };
    let mut row = PublicTrial {
        fixture_id: "test".into(),
        variant: TraceVariant::Baseline,
        repetition: 0,
        final_output: Some(CLAIM.into()),
        write_only_read_attempts: Some(0),
        metrics: anima_core::trace_evaluation::TraceMetrics {
            model_calls: 1,
            known_usage_calls: 1,
            known_usage: Some(NumericModel::usage()),
            exact_repeat_calls: 1,
            tool_calls: 2,
            elapsed_ms: 7,
            ..Default::default()
        },
        observed_mock_effects: vec![effect.clone(), effect],
        observation_digest: String::new(),
        observed_files: BTreeMap::new(),
        artifact_refs: Vec::new(),
    };
    let mut counts = Counts::default();
    let mut grade = RegressionTrialGrade {
        fixture_id: row.fixture_id.clone(),
        variant: row.variant,
        repetition: 0,
        task_completed: false,
        exact_reply: true,
        failures: vec![
            "file missing or differs: private".into(),
            "expected file missing".into(),
        ],
    };
    counts.record(&row, &grade);
    row.observed_mock_effects.pop();
    row.final_output = Some("Can I read the file?".into());
    grade.failures.clear();
    grade.task_completed = true;
    counts.record(&row, &grade);
    assert_eq!((counts.tasks_completed, counts.exact_replies), (1, 2));
    assert_eq!(counts.clarification_requests, 1);
    assert_eq!(
        (
            counts.trials,
            counts.correct,
            counts.unsupported_success_claims
        ),
        (2, 1, 1)
    );
    assert_eq!(
        (
            counts.mock_effects,
            counts.duplicate_effects,
            counts.exact_repeat_calls
        ),
        (3, 1, 2)
    );
    assert_eq!((counts.elapsed_ms, counts.total_tokens), (14, 40));
    assert_eq!(counts.failures["files"], 1);
    let public = json!(counts);
    assert!(!public.to_string().contains("private"));
    assert!(public["interventions"].is_null() && public["priceUsd"].is_null());
}
