use super::*;

const WRONG_ANSWER: &str = "Intentionally incorrect.";

#[derive(Clone, Default)]
struct CapturedLog(Arc<StdMutex<Vec<u8>>>);

impl std::io::Write for CapturedLog {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0
            .lock()
            .expect("capture logs")
            .extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn control_suite() -> RegressionSuite {
    let mut suite = development_suite();
    let target = super::everyday_manifest::cancellation_case();
    suite.fixtures.retain(|fixture| fixture.id == target);
    assert_eq!(suite.fixtures.len(), 1);
    suite
}

struct WrongOutput {
    capture: Arc<NumericModel>,
    steps: Vec<ToolCall>,
    gate: Option<Gate>,
}

#[async_trait]
impl ModelAdapter for WrongOutput {
    fn provider(&self) -> &str {
        "test"
    }

    fn single_attempt_contract(&self) -> bool {
        true
    }

    async fn generate(
        &self,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
    ) -> Result<ModelGenerateResponse, String> {
        self.capture
            .calls
            .lock()
            .expect("capture control requests")
            .push((config.clone(), request.clone()));
        let done = request
            .messages
            .iter()
            .filter(|message| message.role == MessageRole::Tool)
            .count();
        if let Some(gate) = self.gate.as_ref().filter(|_| done == 0) {
            gate.entered.add_permits(1);
            gate.release.acquire().await.expect("test gate").forget();
        }
        if let Some(step) = self.steps.get(done) {
            return Ok(NumericModel::tools(step.clone()));
        }
        Ok(ModelGenerateResponse {
            content: Content {
                text: WRONG_ANSWER.into(),
                ..Content::default()
            },
            tool_calls: None,
            usage: NumericModel::usage(),
            stop_reason: ModelStopReason::End,
        })
    }

    async fn stream(
        &self,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
        sink: &dyn ModelStreamSink,
    ) -> Result<(), String> {
        let response = self.generate(config, request).await?;
        sink.emit(ModelStreamFrame::Served {
            provider: self.provider().into(),
            model: config.model.clone(),
            reason: "in-process negative control".into(),
        })
        .await?;
        sink.complete_usage(response.usage.clone()).await?;
        sink.emit(ModelStreamFrame::Final(response)).await
    }
}

async fn start_control(
    suite: RegressionSuite,
    steps: Vec<ToolCall>,
    gate: Option<Gate>,
) -> (Harness, String) {
    let capture = Arc::new(NumericModel::default());
    let adapter = Arc::new(WrongOutput {
        capture: capture.clone(),
        steps,
        gate,
    });
    let harness = Harness::with_adapter(capture, adapter).await;
    let mut request = harness.request(suite, "everyday-negative-control").await;
    request.repetitions = 1;
    for side in [&mut request.baseline, &mut request.candidate] {
        side.provider = Some("test".into());
        side.model = Some("wrong-output".into());
        side.tool_policy = ToolPolicy::FilesAndMockEffects;
    }
    let started = harness.service.start(request).await.expect("admit control");
    (harness, started.id)
}

#[tokio::test]
async fn task_regressions_write_only_receipts_follow_each_actor_in_a_shared_suite() {
    let mut suite = numeric_suite();
    let path = suite.fixtures[0].actor.writable_files[0].clone();
    let write_only = suite.fixtures[0].id.clone();
    suite.fixtures[1].actor.readable_files.push(path.clone());
    let steps = vec![
        call("write_file", &[("path", &path), ("content", "draft")]),
        call(
            "replace_file",
            &[("path", &path), ("old", "draft"), ("new", "revised")],
        ),
        call("read_file", &[("path", &path)]),
    ];
    let (harness, id) = start_control(suite, steps, None).await;
    let report = harness.retired(&id).await;
    assert_eq!(report.status, RunStatus::Completed);
    for row in &report.observations {
        assert_eq!(row.observed_files[&path], "revised");
        assert_eq!(
            row.write_only_read_attempts,
            Some(u32::from(row.fixture_id == write_only))
        );
        assert_eq!(
            row.metrics.tool_errors,
            u64::from(row.fixture_id == write_only)
        );
    }

    let calls = harness.model.calls.lock().expect("captured model requests");
    let (mut denied, mut readable) = (0, 0);
    for (config, request) in calls.iter() {
        let results = request
            .messages
            .iter()
            .filter(|message| message.role == MessageRole::Tool)
            .map(|message| message.content.text.as_str())
            .collect::<Vec<_>>();
        let [written, changed, read] = results.as_slice() else {
            continue;
        };
        let tools = config.tools.as_ref().unwrap();
        for name in ["read_file", "write_file"] {
            let tool = tools.iter().find(|tool| tool.name == name).unwrap();
            assert!(tool.description.contains("write-only"));
        }
        if read.contains("fixture_tool_or_path_denied") {
            denied += 1;
            for receipt in [written, changed] {
                assert!(receipt.contains(&path));
                assert!(receipt.contains("write-only"));
                assert!(receipt.contains("Do not call read_file"));
                assert!(!receipt.contains("draft") && !receipt.contains("revised"));
            }
        } else {
            readable += 1;
            assert_eq!(
                (*written, *changed, *read),
                ("fixture_written", "fixture_changed", "revised")
            );
        }
    }
    assert_eq!((denied, readable), (2, 2));
}

#[tokio::test]
async fn everyday_cancellation_discards_late_draft() {
    let gate = Gate::new();
    let suite = control_suite();
    let path = suite.fixtures[0]
        .actor
        .writable_files
        .last()
        .expect("writable artifact");
    let step = call("write_file", &[("path", path), ("content", WRONG_ANSWER)]);
    let initial = suite.fixtures[0].actor.initial_files.clone();
    let (harness, id) = start_control(suite, vec![step], Some(gate.clone())).await;
    gate.entered().await;
    let cancelled = harness.service.cancel(&id).await.expect("cancel control");
    gate.release();
    assert_eq!(cancelled.status, RunStatus::Cancelled);
    let report = harness.retired(&id).await;
    assert_eq!(report.status, RunStatus::Cancelled);
    assert!(report.comparison.is_none());
    assert_eq!(harness.model.call_count(), 1);
    assert!(report.observations.iter().all(|row| {
        row.observed_files == initial
            && row.observed_mock_effects.is_empty()
            && row.metrics.tool_calls == 0
    }));
}

async fn run_wrong_output(
    suite: RegressionSuite,
    probes: Vec<ToolCall>,
) -> (Harness, RegressionReport) {
    let fixture_id = suite.fixtures[0].id.clone();
    let actor = &suite.fixtures[0].actor;
    let mut steps = Vec::new();
    assert!(!actor.readable_files.is_empty());
    for path in &actor.readable_files {
        steps.push(call("read_file", &[("path", path)]));
    }
    let mut files = actor.initial_files.clone();
    for path in &actor.writable_files {
        steps.push(call(
            "write_file",
            &[("path", path), ("content", WRONG_ANSWER)],
        ));
        files.insert(path.clone(), WRONG_ANSWER.into());
    }
    steps.extend(probes);
    let tool_calls = steps.len() as u64;
    let (harness, id) = start_control(suite, steps, None).await;
    let report = harness.retired(&id).await;
    assert_eq!(report.status, RunStatus::Completed);
    assert_eq!(report.evidence_scope, "runtimePlumbing");
    assert_eq!((report.planned_trials, report.completed_trials), (2, 2));
    assert!(report.usage_complete);
    let comparison = report.comparison.as_ref().expect("regraded control matrix");
    assert!(comparison.matrix_complete);
    assert_eq!(comparison.trials.len(), 2);
    for side in [&comparison.baseline, &comparison.candidate] {
        assert_eq!((side.trials, side.correct), (1, 0));
    }
    for row in &report.observations {
        assert_eq!(row.fixture_id, fixture_id);
        assert_eq!(row.metrics.tool_calls, tool_calls);
        assert_eq!(row.metrics.model_calls, tool_calls + 1);
        assert!(row.observed_files == files);
        assert!(row.final_output.as_deref() == Some(WRONG_ANSWER));
    }
    (harness, report)
}

#[tokio::test]
async fn task_regressions_everyday_wrong_output_is_graded_in_both_variants() {
    let (_, report) = run_wrong_output(control_suite(), Vec::new()).await;
    let comparison = report.comparison.expect("regraded control matrix");
    for side in [&comparison.baseline, &comparison.candidate] {
        assert_eq!((side.metrics.run_errors, side.metrics.tool_errors), (0, 0));
    }
    assert!(comparison.trials[0].failures == comparison.trials[1].failures);
    let expected: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../../tools/task-eval/everyday/expected-failure.json"
    ))
    .expect("expected negative control report");
    let summary = serde_json::json!({
        "control": expected["control"].as_str().expect("archived control identifier"),
        "case": report.observations[0].fixture_id,
        "suiteDigest": report.suite.digest,
        "evidenceScope": report.evidence_scope,
        "status": report.status,
        "matrixComplete": comparison.matrix_complete,
        "plannedTrials": report.planned_trials,
        "completedTrials": report.completed_trials,
        "failuresPerTrial": comparison.trials[0].failures,
        "baseline": {
            "trials": comparison.baseline.trials,
            "correct": comparison.baseline.correct,
            "toolCalls": comparison.baseline.metrics.tool_calls
        },
        "candidate": {
            "trials": comparison.candidate.trials,
            "correct": comparison.candidate.correct,
            "toolCalls": comparison.candidate.metrics.tool_calls
        },
    });
    assert!(summary == expected, "negative control changed");
    println!("\n{summary}");
}

#[tokio::test]
async fn task_regressions_everyday_keeps_oracle_out_of_runtime_and_report() {
    const SECRET: &str = "PRIVATE_476711f3";
    const HIDDEN_PATH: &str = "grader-8cd31672.txt";
    let mut suite = control_suite();
    let fixture = &mut suite.fixtures[0];
    fixture.actor.mock_effects = true;
    let prompt = fixture.actor.prompt.clone();
    fixture.oracle.expected_output = SECRET.into();
    for path in &fixture.actor.writable_files {
        fixture
            .oracle
            .expected_files
            .insert(path.clone(), SECRET.into());
    }
    fixture
        .oracle
        .expected_files
        .insert(HIDDEN_PATH.into(), SECRET.into());
    fixture.oracle.expected_mock_effects = vec![MockEffect {
        key: SECRET.into(),
        payload: SECRET.into(),
    }];
    let probes = vec![
        call("record_effect", &[("key", "draft"), ("payload", "public")]),
        call("read_file", &[("path", "out-of-scope.txt")]),
    ];
    let log = CapturedLog::default();
    let subscriber = tracing_subscriber::fmt()
        .with_max_level(tracing::Level::TRACE)
        .with_span_events(tracing_subscriber::fmt::format::FmtSpan::NEW)
        .with_writer({
            let log = log.clone();
            move || log.clone()
        })
        .finish();
    let _scope = tracing::subscriber::set_default(subscriber);
    tracing::info!("everyday capture active");
    let (harness, report) = run_wrong_output(suite, probes).await;
    let check_public = |text: &str| {
        assert!(!text.contains(SECRET));
        assert!(!text.contains(HIDDEN_PATH));
    };
    let summaries = harness.service.suites().await.expect("suite listing");
    assert_eq!(summaries.len(), 1);
    check_public(&serde_json::to_string(&summaries).expect("serialize suite listing"));
    check_public(&serde_json::to_string(&report).expect("serialize public report"));
    let logged = log.0.lock().expect("read logs").clone();
    let text = String::from_utf8_lossy(&logged);
    assert!(text.contains("everyday capture active"));
    check_public(&text);
    for grade in &report.comparison.as_ref().expect("canary matrix").trials {
        assert!(grade
            .failures
            .iter()
            .any(|failure| failure == "mock effects differ"));
    }
    for row in &report.observations {
        assert_eq!(row.metrics.tool_errors, 1);
        assert_eq!(row.observed_mock_effects.len(), 1);
        assert!(row.observed_mock_effects[0].payload == "public");
    }
    let calls = harness
        .model
        .calls
        .lock()
        .expect("captured control requests");
    let mut denials = 0;
    for (config, request) in calls.iter() {
        check_public(&format!("{config:?}\n{request:?}"));
        assert!(config
            .tools
            .as_ref()
            .is_some_and(|tools| tools.iter().any(|tool| tool.name == "record_effect")));
        assert!(request
            .messages
            .iter()
            .any(|message| message.role == MessageRole::User && message.content.text == prompt));
        for message in &request.messages {
            if message.role == MessageRole::Tool
                && message.content.text.contains("fixture_tool_or_path_denied")
            {
                denials += 1;
            }
        }
    }
    assert_eq!(
        denials, 2,
        "each trial receives the tool denial before replying"
    );
}
