//! Tool-eval `harness`: regression cases for the agent loop's tool-call
//! handling, driven by a scripted model. These test the harness (what the
//! daemon does with a call), not a model's tool use; live model behaviour is
//! measured by `tools/tool-eval`. Approval gating has its own suite in
//! `approval_tests` (`a_denied_class_never_runs_and_the_model_hears_why`,
//! `an_asked_call_waits_for_the_owner_and_runs_once_allowed`), which the
//! `tool-eval-harness` script runs alongside this module.
use std::collections::BTreeMap;

use anima_core::{DataValue, MessageRole, ToolCall};

use super::test_support::{
    calculate_call, chat_request, coordinator_with, tool_results, ScriptedModel, Step,
};
use crate::runs::ActionStatus;

fn call(id: &str, name: &str, args: &[(&str, DataValue)]) -> ToolCall {
    ToolCall {
        id: id.into(),
        name: name.into(),
        args: args
            .iter()
            .map(|(key, value)| ((*key).to_string(), value.clone()))
            .collect::<BTreeMap<_, _>>(),
    }
}

/// The tool messages the model saw on its second request.
fn second_request_tool_texts(model: &ScriptedModel) -> Vec<String> {
    model.requests()[1]
        .messages
        .iter()
        .filter(|message| message.role == MessageRole::Tool)
        .map(|message| message.content.text.clone())
        .collect()
}

/// What the model hears for a tool it does not hold (unregistered or ungranted).
const NOT_CONFIGURED: &str = "not configured for this agent";

#[tokio::test]
async fn harness_unknown_tool_name_is_reported_to_the_model_and_the_run_continues() {
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![call(
            "fax",
            "send_fax",
            &[("to", DataValue::String("+1 555 0100".into()))],
        )]),
        Step::Text(vec!["I can't send faxes."]),
    ]);
    let (coordinator, id) = coordinator_with(model.clone()).await;
    let envelope = coordinator
        .run(chat_request(&id, "chat:unknown-tool", "fax this"))
        .await
        .unwrap();
    assert_eq!(envelope.result.status, "success");
    let seen = second_request_tool_texts(&model);
    assert_eq!(seen.len(), 1, "{seen:?}");
    // The refusal is the result of that exact call, so the model can change
    // course; it tells the model to continue with configured tools.
    assert!(seen[0].contains(NOT_CONFIGURED), "{}", seen[0]);
    assert!(
        seen[0].contains("Continue only with configured tools"),
        "{}",
        seen[0]
    );
}

#[tokio::test]
async fn harness_registered_but_ungranted_tool_does_not_run() {
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![call(
            "write",
            "write_file",
            &[
                (
                    "file_path",
                    DataValue::String("harness-ungranted.txt".into()),
                ),
                ("content", DataValue::String("must not exist".into())),
            ],
        )]),
        Step::Text(vec!["That tool is not available to me."]),
    ]);
    let (coordinator, id) = coordinator_with(model.clone()).await;
    let envelope = coordinator
        .run(chat_request(&id, "chat:ungranted", "write a file"))
        .await
        .unwrap();
    assert_eq!(envelope.result.status, "success");
    let seen = second_request_tool_texts(&model);
    assert_eq!(seen.len(), 1, "{seen:?}");
    assert!(seen[0].contains(NOT_CONFIGURED), "{}", seen[0]);
    let state = coordinator.state.read().await;
    let record = state
        .runs
        .for_agent(&id)
        .into_iter()
        .find(|record| record.session_id == "chat:ungranted")
        .unwrap();
    assert!(
        record
            .action_receipts
            .iter()
            .all(|receipt| receipt.status != ActionStatus::Succeeded),
        "an ungranted tool must never settle as executed: {:?}",
        record.action_receipts
    );
}

#[tokio::test]
async fn harness_invalid_argument_error_names_the_field() {
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![
            call(
                "wrong-type",
                "calculate",
                &[("expression", DataValue::Number(42.0))],
            ),
            call("missing", "calculate", &[]),
        ]),
        Step::Tools(vec![calculate_call("fixed", "6*7")]),
        Step::Text(vec!["42"]),
    ]);
    let (coordinator, id) = coordinator_with(model.clone()).await;
    let envelope = coordinator
        .run(chat_request(&id, "chat:invalid-args", "six times seven"))
        .await
        .unwrap();
    assert_eq!(envelope.result.status, "success");
    let seen = second_request_tool_texts(&model);
    assert_eq!(seen.len(), 2, "{seen:?}");
    for text in &seen {
        assert!(
            text.contains("expression"),
            "an invalid-argument error must name the offending field: {text}"
        );
    }
    let results = tool_results(&coordinator, &id).await;
    assert!(results.last().unwrap().contains("42"), "{results:?}");
}

#[tokio::test]
async fn harness_parallel_calls_in_one_step_all_execute_once() {
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![
            calculate_call("a", "2+3"),
            calculate_call("b", "10*10"),
            calculate_call("c", "7-9"),
        ]),
        Step::Text(vec!["5, 100 and -2"]),
    ]);
    let (coordinator, id) = coordinator_with(model.clone()).await;
    coordinator
        .run(chat_request(&id, "chat:parallel", "three sums"))
        .await
        .unwrap();
    assert_eq!(
        model.requests().len(),
        2,
        "all three results return in one turn"
    );
    let seen = second_request_tool_texts(&model);
    assert_eq!(seen.len(), 3, "{seen:?}");
    for expected in ["5", "100", "-2"] {
        assert!(
            seen.iter().any(|text| text.trim() == expected),
            "{expected} in {seen:?}"
        );
    }
    let state = coordinator.state.read().await;
    let record = state
        .runs
        .for_agent(&id)
        .into_iter()
        .find(|record| record.session_id == "chat:parallel")
        .unwrap();
    let mut ids: Vec<_> = record
        .action_receipts
        .iter()
        .map(|receipt| (receipt.tool_call_id.as_str(), receipt.status))
        .collect();
    ids.sort_by_key(|(id, _)| *id);
    assert_eq!(
        ids,
        [
            ("a", ActionStatus::Succeeded),
            ("b", ActionStatus::Succeeded),
            ("c", ActionStatus::Succeeded)
        ]
    );
}

/// The live runner (`tools/tool-eval/lib/trace.mjs`) reads these fields from
/// `GET /api/agents/{id}/runs/{run_id}`. Its recorded fixture must keep the
/// same receipt keys as the real serializer.
#[tokio::test]
async fn harness_run_response_carries_the_fields_the_live_grader_reads() {
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![calculate_call("sum", "19+23")]),
        Step::Text(vec!["42"]),
    ]);
    let (coordinator, id) = coordinator_with(model).await;
    coordinator
        .run(chat_request(&id, "chat:grader-contract", "add"))
        .await
        .unwrap();
    let state = coordinator.state.read().await;
    let record = state
        .runs
        .for_agent(&id)
        .into_iter()
        .find(|record| record.session_id == "chat:grader-contract")
        .unwrap();
    let run = serde_json::to_value(crate::routes::RunResponse::from(record)).unwrap();
    println!("tool-eval run response: {run}");
    assert_eq!(run["status"], "completed");
    assert!(run["usage"]["totalTokens"].is_number());
    assert!(run["steps"].is_array());
    let receipt = &run["actionReceipts"][0];
    assert_eq!(receipt["name"], "calculate");
    assert_eq!(receipt["toolCallId"], "sum");
    assert_eq!(receipt["status"], "succeeded");
    assert_eq!(receipt["argumentsTruncated"], false);
    let args: serde_json::Value =
        serde_json::from_str(receipt["argumentsPreview"].as_str().unwrap()).unwrap();
    assert_eq!(args["expression"], "19+23");

    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../tools/tool-eval/test/fixtures/run-response.json"
    ))
    .unwrap();
    let keys = |value: &serde_json::Value| {
        let mut keys: Vec<_> = value.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        keys
    };
    assert_eq!(
        keys(&fixture["actionReceipts"][0]),
        keys(receipt),
        "update tools/tool-eval/test/fixtures/run-response.json from this test's output"
    );
    for field in [
        "status",
        "usage",
        "steps",
        "actionReceipts",
        "replyMessageId",
    ] {
        assert!(run.get(field).is_some(), "{field}");
        assert!(fixture.get(field).is_some(), "fixture lacks {field}");
    }
}
