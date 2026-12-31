use super::*;
use crate::capability::MAX_CAPABILITY_ARGUMENT_BYTES;
use crate::runtime::{RunControl, RUN_STOPPED_ERROR};
use std::sync::atomic::{AtomicUsize, Ordering};

const BATCH_HINT: &str =
    "The same batch of tool calls has failed three times with the same errors.";
const BATCH_SUCCESS_HINT: &str =
    "The same batch of tool calls has returned the same results three times.";

fn parallel_reads(round: usize) -> ModelGenerateResponse {
    let mut response = cycle_round(&format!("left-{round}"), 0);
    let calls = response.tool_calls.as_mut().unwrap();
    calls.extend(
        cycle_round(&format!("right-{round}"), 1)
            .tool_calls
            .unwrap(),
    );
    if round % 2 == 1 {
        calls.reverse();
    }
    response
}

fn read_script(
    rounds: impl IntoIterator<Item = ModelGenerateResponse>,
) -> Arc<BudgetBoundaryModel> {
    BudgetBoundaryModel::new(
        rounds
            .into_iter()
            .map(Ok)
            .chain([Ok(budget_reply(
                ModelStopReason::End,
                "The reads are blocked.",
                false,
            ))])
            .collect(),
    )
}

#[test]
fn repeated_parallel_success_warns_once_without_interrupting_polling_or_reordering_results() {
    let rounds: Vec<_> = (1..=7).map(parallel_reads).collect();
    let expected: Vec<_> = rounds
        .iter()
        .flat_map(|round| round.tool_calls.iter().flatten())
        .map(|call| DataValue::String(call.id.clone()))
        .collect();
    let model = read_script(rounds);
    let config = budget_config(8);
    let mut runtime = AgentRuntime::new(config.clone(), model.clone());
    let calls = AtomicUsize::new(0);
    let result = block_on(runtime.run_with_context_and_tools(
        Vec::new(),
        text("Poll both files"),
        |_, _, call| {
            let duration = calls.fetch_add(1, Ordering::SeqCst) as u64;
            let data = text(&format!("private-result-{:?}", call.args["position"]));
            async move { TaskResult::success(data, duration) }
        },
    ));
    assert_eq!(result.status, TaskStatus::Success);
    assert_eq!(calls.load(Ordering::SeqCst), expected.len());
    let requests = model.requests.lock().unwrap();
    assert_eq!(requests.len(), 8);
    for (i, (sent, request)) in requests.iter().enumerate() {
        assert_eq!(sent, &config);
        assert_eq!(
            request.system.matches(BATCH_SUCCESS_HINT).count(),
            usize::from(i == 3),
            "request {i}"
        );
        assert!(!request.system.contains(REPEATED_SUCCESS_HINT));
        assert!(!request.system.contains(REPEATED_TOOL_CYCLE_HINT));
        assert!(!request.system.contains("private-argument-sentinel"));
        assert!(!request.system.contains("private-result-"));
    }
    assert!(requests[3].1.system.contains("continue necessary polling"));
    let ids: Vec<_> = requests[7]
        .1
        .messages
        .iter()
        .filter(|message| message.role == MessageRole::Tool)
        .map(|message| message.content.metadata.as_ref().unwrap()["toolCallId"].clone())
        .collect();
    assert_eq!(ids, expected);
    assert!(!serde_json::to_string(&runtime.snapshot())
        .unwrap()
        .contains(BATCH_SUCCESS_HINT));
}

#[test]
fn repeated_parallel_success_skips_incomplete_or_oversized_evidence() {
    let mut partial = text("same visible preview");
    partial.metadata = Some(BTreeMap::from([(
        "toolResultArtifact".into(),
        DataValue::Null,
    )]));
    for hidden in [
        partial,
        text(&"x".repeat(MAX_CAPABILITY_ARGUMENT_BYTES + 1)),
    ] {
        let model = read_script((1..=4).map(parallel_reads));
        let mut runtime = AgentRuntime::new(budget_config(8), model.clone());
        let result = block_on(runtime.run_with_context_and_tools(
            Vec::new(),
            text("Poll both files"),
            |_, _, call| {
                let data = if call.id.starts_with("right") {
                    hidden.clone()
                } else {
                    text("unchanged")
                };
                std::future::ready(TaskResult::success(data, 1))
            },
        ));
        assert_eq!(result.status, TaskStatus::Success);
        let requests = model.requests.lock().unwrap();
        assert_eq!(requests.len(), 5);
        assert!(requests
            .iter()
            .all(|(_, request)| !request.system.contains(BATCH_SUCCESS_HINT)));
    }
}

#[test]
fn warn_once_per_streak_and_finish_after_six_rounds() {
    let model = read_script((1..=6).map(parallel_reads));
    let mut config = budget_config(24);
    config.settings.as_mut().unwrap().max_tool_iterations = None;
    let mut runtime = AgentRuntime::new(config.clone(), model.clone());
    runtime.set_default_tool_iterations(24);
    let actual = std::sync::Mutex::new(Vec::new());
    let result = block_on(runtime.run_with_context_and_tools(
        Vec::new(),
        text("Read both files"),
        |_, _, call| {
            let mut calls = actual.lock().unwrap();
            let failed = TaskResult::<Content>::error(
                format!("private-error-{:?}", call.args["position"]),
                calls.len() as u64,
            );
            calls.push((call.id, failed.clone()));
            async move { failed }
        },
    ));
    assert_eq!(result.status, TaskStatus::Success);
    assert_eq!(runtime.config(), &config);
    let requests = model.requests.lock().unwrap();
    assert_eq!(requests.len(), 7);
    for (index, (sent, request)) in requests.iter().enumerate() {
        assert_eq!(sent.tools.as_ref().unwrap().is_empty(), index == 6);
        assert_eq!(
            request.system.matches(BATCH_HINT).count(),
            usize::from(index == 3),
            "advice must appear only on the fourth request"
        );
        assert!(!request.system.contains(EXACT_FAILURE_HINT));
        assert!(!request.system.contains("private-argument-sentinel"));
        assert!(!request.system.contains("private-error-"));
    }
    assert_eq!(
        requests[6].0.settings.as_ref().unwrap().max_retries,
        Some(0)
    );
    assert!(requests[6].1.system.contains("Six consecutive"));
    let metadata = result.data.unwrap().metadata.unwrap();
    assert_eq!(metadata["noProgressWrapup"], DataValue::Bool(true));
    assert!(!metadata.contains_key("budgetWrapup"));
    let actual = actual.lock().unwrap();
    assert_eq!(actual.len(), 12);
    let tools: Vec<_> = requests[6]
        .1
        .messages
        .iter()
        .filter(|message| message.role == MessageRole::Tool)
        .collect();
    assert_eq!(tools.len(), actual.len());
    for (message, (id, original)) in tools.iter().zip(actual.iter()) {
        let metadata = message.content.metadata.as_ref().unwrap();
        assert_eq!(metadata["toolCallId"], DataValue::String(id.clone()));
        assert_eq!(
            metadata["taskResult"],
            crate::runtime_serde::task_result_data_value(original)
        );
    }
    assert!(!serde_json::to_string(&runtime.snapshot())
        .unwrap()
        .contains(BATCH_HINT));
}

#[test]
fn a_seventh_batch_requested_during_wrapup_is_never_dispatched() {
    let model = read_script((1..=7).map(parallel_reads));
    let mut runtime = AgentRuntime::new(budget_config(24), model.clone());
    let calls = AtomicUsize::new(0);
    let result = block_on(runtime.run_with_context_and_tools(
        Vec::new(),
        text("Read both files"),
        |_, _, _| {
            calls.fetch_add(1, Ordering::SeqCst);
            async { TaskResult::error("unavailable", 1) }
        },
    ));
    assert_eq!(
        result.error.as_deref(),
        Some("exact failure limit exceeded")
    );
    assert_eq!(calls.load(Ordering::SeqCst), 12);
    let requests = model.requests.lock().unwrap();
    assert_eq!(requests.len(), 7);
    assert_eq!(requests[6].0.tools, Some(Vec::new()));
}

#[test]
fn one_oversized_error_makes_the_whole_batch_ineligible() {
    let model = read_script((1..=6).map(parallel_reads));
    let mut runtime = AgentRuntime::new(budget_config(8), model.clone());
    let result = block_on(runtime.run_with_context_and_tools(
        Vec::new(),
        text("Read both files"),
        |_, _, call| async move {
            if call.id.starts_with("right") {
                TaskResult::error("x".repeat(MAX_CAPABILITY_ARGUMENT_BYTES + 1), 1)
            } else {
                TaskResult::error("unavailable", 1)
            }
        },
    ));
    assert_eq!(result.status, TaskStatus::Success);
    let requests = model.requests.lock().unwrap();
    assert_eq!(requests.len(), 7);
    for (config, request) in requests.iter() {
        assert!(!config.tools.as_ref().unwrap().is_empty());
        assert!(!request.system.contains(BATCH_HINT));
    }
}

fn seed_third_round_replay(
    runtime: &mut AgentRuntime,
    input: &mut Content,
    replay: TaskResult<Content>,
) {
    input.metadata = Some(BTreeMap::from([(
        "retryKey".into(),
        DataValue::String("parallel-retry".into()),
    )]));
    let db = Arc::new(InMemoryAdapter::new());
    let seed = read_script([
        cycle_round("other-1", 4),
        cycle_round("other-2", 4),
        cycle_round("cached", 1),
    ]);
    let mut previous = AgentRuntime::from_snapshot(runtime.snapshot(), seed);
    previous.set_database(db.clone());
    let seeded = block_on(previous.run_with_context_and_tools(
        Vec::new(),
        input.clone(),
        |_, _, _| std::future::ready(replay.clone()),
    ));
    assert_eq!(seeded.status, TaskStatus::Success);
    runtime.set_database(db);
}

#[test]
fn require_uninterrupted_fresh_matching_pairs() {
    check_matching_pairs(TaskStatus::Error, BATCH_HINT);
}

#[test]
fn repeated_parallel_success_requires_uninterrupted_fresh_matching_pairs() {
    check_matching_pairs(TaskStatus::Success, BATCH_SUCCESS_HINT);
}

fn check_matching_pairs(status: TaskStatus, hint: &str) {
    let result_for = |value: &str| match status {
        TaskStatus::Error => TaskResult::error(value, 1),
        TaskStatus::Success => TaskResult::success(text(value), 1),
    };
    #[derive(Debug, Clone, Copy)]
    enum Change {
        MixedStatus,
        Result,
        SwappedResults,
        Argument,
        Duplicate,
        Single,
        Steering,
        Recovered,
    }
    for change in [
        Change::MixedStatus,
        Change::Result,
        Change::SwappedResults,
        Change::Argument,
        Change::Duplicate,
        Change::Single,
        Change::Steering,
        Change::Recovered,
    ] {
        let mut rounds: Vec<_> = (1..=6).map(parallel_reads).collect();
        let third = rounds[2].tool_calls.as_mut().unwrap();
        match change {
            Change::Argument => {
                third[0].args.insert("page".into(), DataValue::Number(2.0));
            }
            Change::Duplicate => {
                let mut extra = third[0].clone();
                extra.id = "right-extra".into();
                third.push(extra);
            }
            Change::Single => {
                third.pop();
            }
            _ => {}
        }
        let model = read_script(rounds);
        let mut runtime = AgentRuntime::new(budget_config(8), model.clone());
        let control = RunControl::new();
        runtime.set_run_control(control.clone());
        let mut input = text("Read both files");
        if matches!(change, Change::Recovered) {
            seed_third_round_replay(&mut runtime, &mut input, result_for("right"));
        }
        let result =
            block_on(
                runtime.run_with_context_and_tools(Vec::new(), input, |_, _, call| {
                    let mut right = call.id.starts_with("right");
                    if matches!(change, Change::SwappedResults) && call.id.ends_with("-3") {
                        right = !right;
                    }
                    let mut result = result_for(if right { "right" } else { "left" });
                    if call.id == "right-3" {
                        match change {
                            Change::MixedStatus => {
                                result = match status {
                                    TaskStatus::Success => TaskResult::error("failed", 1),
                                    TaskStatus::Error => TaskResult::success(text("found"), 1),
                                }
                            }
                            Change::Result => result = result_for("changed"),
                            Change::Steering => control
                                .steering
                                .push(text("Check the repaired files"))
                                .unwrap(),
                            Change::Recovered => panic!("the persisted result must be reused"),
                            _ => {}
                        }
                    }
                    async move { result }
                }),
            );
        assert_eq!(result.status, TaskStatus::Success, "{change:?}");
        let requests = model.requests.lock().unwrap();
        assert_eq!(requests.len(), 7);
        for (i, (config, request)) in requests.iter().enumerate() {
            assert!(!config.tools.as_ref().unwrap().is_empty(), "{change:?}");
            assert_eq!(
                request.system.contains(hint),
                i == 6,
                "{change:?} on request {i}"
            );
        }
    }
}

#[test]
fn respect_explicit_round_limits_and_stop() {
    check_round_limits(TaskResult::error("unavailable", 1), BATCH_HINT);
}

#[test]
fn repeated_parallel_success_respects_explicit_round_limits_and_stop() {
    check_round_limits(
        TaskResult::success(text("unchanged"), 1),
        BATCH_SUCCESS_HINT,
    );
}

fn check_round_limits(outcome: TaskResult<Content>, hint: &str) {
    for (rounds, stop) in [(2, false), (3, false), (6, true)] {
        let model = read_script((1..=rounds).map(parallel_reads));
        let mut runtime = AgentRuntime::new(budget_config(rounds), model.clone());
        runtime.set_default_tool_iterations(24);
        let control = RunControl::new();
        runtime.set_run_control(control.clone());
        let calls = AtomicUsize::new(0);
        let result = block_on(runtime.run_with_context_and_tools(
            Vec::new(),
            text("Read both files"),
            |_, _, _| {
                let count = calls.fetch_add(1, Ordering::SeqCst) + 1;
                if stop && count == 2 * rounds {
                    control.cancel.cancel();
                }
                std::future::ready(outcome.clone())
            },
        ));
        assert_eq!(calls.load(Ordering::SeqCst), 2 * rounds);
        assert_eq!(
            runtime
                .messages()
                .iter()
                .filter(|m| m.role == MessageRole::Tool)
                .count(),
            2 * rounds
        );
        let requests = model.requests.lock().unwrap();
        if stop {
            assert_eq!(result.error.as_deref(), Some(RUN_STOPPED_ERROR));
            assert_eq!(requests.len(), rounds);
        } else {
            assert_eq!(requests.len(), rounds + 1);
            assert_eq!(requests[rounds].0.tools, Some(Vec::new()));
            assert!(requests[rounds]
                .1
                .system
                .contains("Tool-round budget exhausted"));
            assert_eq!(requests[rounds].1.system.contains(hint), rounds == 3);
            let metadata = result.data.unwrap().metadata.unwrap();
            assert_eq!(metadata["budgetWrapup"], DataValue::Bool(true));
            assert!(!metadata.contains_key("noProgressWrapup"));
        }
    }
}

async fn yield_once() {
    let mut yielded = false;
    futures::future::poll_fn(|context| {
        if std::mem::replace(&mut yielded, true) {
            return std::task::Poll::Ready(());
        }
        context.waker().wake_by_ref();
        std::task::Poll::Pending
    })
    .await;
}

/// A crash while the slow tool still runs must not lose the fast tool's result.
#[test]
fn a_finished_tool_is_saved_while_its_sibling_still_runs() {
    let mut runtime = AgentRuntime::new(budget_config(8), read_script([parallel_reads(2)]));
    let db = Arc::new(InMemoryAdapter::new());
    runtime.set_database(db.clone());
    let saved_early = std::sync::atomic::AtomicBool::new(false);
    let result = block_on(runtime.run_with_context_and_tools(
        Vec::new(),
        text("Read both files"),
        |_, _, call| {
            let (db, saved_early) = (db.clone(), &saved_early);
            async move {
                if call.id.starts_with("right") {
                    for _ in 0..100 {
                        let steps = db.recorded_steps();
                        if steps.iter().any(|step| step.status == StepStatus::Done) {
                            saved_early.store(true, Ordering::SeqCst);
                            break;
                        }
                        yield_once().await;
                    }
                }
                TaskResult::success(text("read"), 1)
            }
        },
    ));
    assert_eq!(result.status, TaskStatus::Success);
    assert!(saved_early.load(Ordering::SeqCst));
    let steps = db.recorded_steps();
    assert_eq!(steps.len(), 2);
    assert!(steps.iter().all(|step| step.status == StepStatus::Done));
}

#[test]
fn a_panicking_tool_becomes_its_own_error_and_keeps_its_siblings_result() {
    let model = read_script([parallel_reads(2)]);
    let mut runtime = AgentRuntime::new(budget_config(8), model.clone());
    let db = Arc::new(InMemoryAdapter::new());
    runtime.set_database(db.clone());
    let result = block_on(runtime.run_with_context_and_tools(
        Vec::new(),
        text("Read both files"),
        |_, _, call| async move {
            if call.id.starts_with("left") {
                panic!("private-panic-detail");
            }
            TaskResult::success(text("right file"), 1)
        },
    ));
    assert_eq!(result.status, TaskStatus::Success);
    let requests = model.requests.lock().unwrap();
    let results: Vec<_> = requests[1]
        .1
        .messages
        .iter()
        .filter(|message| message.role == MessageRole::Tool)
        .map(|message| message.content.text.as_str())
        .collect();
    assert_eq!(
        results.len(),
        2,
        "every requested call keeps a paired result"
    );
    assert!(
        results[0].contains("may have taken effect"),
        "{}",
        results[0]
    );
    assert!(results[1].contains("right file"));
    assert!(!serde_json::to_string(&runtime.snapshot())
        .unwrap()
        .contains("private-panic-detail"));
    let statuses: Vec<_> = db
        .recorded_steps()
        .into_iter()
        .map(|step| step.status)
        .collect();
    assert_eq!(statuses, [StepStatus::Failed, StepStatus::Done]);
}
