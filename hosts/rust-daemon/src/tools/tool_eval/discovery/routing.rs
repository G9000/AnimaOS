//! Compare two deterministic decision policies at the real owner-chat boundary.
//! Stop at the decision. Neither policy can execute the suggested tool.
use super::*;
use crate::agent_runs::test_support::{
    accept_web, add_chat, companion_config, coordinator_state, wait_for, Gate, ScriptedModel, Step,
};
use crate::agent_runs::AgentRunCoordinator;
use crate::runs::{ActionStatus, RunStatus};
use anima_core::{DataValue, MessageRole, ToolCall};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::sync::Semaphore;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct TieBreak {
    query: String,
    grants: Vec<String>,
    first: String,
}

#[tokio::test]
async fn equally_relevant_choices_prefer_lower_impact_then_stable_names() {
    let ties = serde_json::from_str::<CaseFile>(CASES).unwrap().tie_breaks;
    assert!(ties.len() >= 2);
    for case in ties {
        let (state, mut agent, run, _) = full_catalog().await;
        for reverse in [false, true] {
            let mut grants = case.grants.clone();
            if reverse {
                grants.reverse();
            }
            agent.config.tools = Some(ToolRegistry::new().resolve_descriptors(grants).unwrap());
            state
                .write()
                .await
                .restore_agent_config(&agent.id, agent.config.clone());
            let mut catalog = RunToolCatalog::new(
                &state,
                run.clone(),
                CancelSignal::default(),
                &agent.config,
                &agent,
                None,
            );
            let ordinary = search(&catalog, &agent, &run, &case.query, 5).await;
            assert_eq!(
                ordinary.first(),
                case.grants.iter().min(),
                "ordinary discovery keeps its lexical tie-break"
            );
            catalog.prepare_owner(&*state.read().await, "List the matching tools.");
            let result: Value =
                serde_json::from_str(&catalog.search(&agent, &run, &case.query, 5).await.unwrap())
                    .unwrap();
            assert_eq!(result["tools"].as_array().unwrap().len(), case.grants.len());
            assert_eq!(result["route"]["status"], "ready");
            assert_eq!(result["route"]["tool"], case.first);
            assert_eq!(result["tools"][0]["name"], case.first);
        }
    }
}

#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RouteCase {
    id: String,
    goal: String,
    query: String,
    grants: Vec<String>,
    expected: String,
}

/// A tool offered to every chat says nothing about this request unless it is named.
fn picked_for(goal: &str, name: &str) -> bool {
    goal.contains(name) || !crate::tools::catalog::ESSENTIALS.contains(&name)
}

async fn replay(case: &RouteCase, visible_first: bool) -> Value {
    let gate = Gate::new();
    let model = ScriptedModel::gated(Vec::new(), gate.clone());
    let mut state = DaemonState::with_model_adapter(model.clone());
    let mut config = companion_config("Routing");
    config.tools = Some(
        ToolRegistry::new()
            .resolve_descriptors(case.grants.iter().map(String::as_str))
            .unwrap(),
    );
    config
        .settings
        .as_mut()
        .unwrap()
        .additional
        .insert("toolDiscovery".into(), DataValue::Bool(true));
    let agent = state.create_agent(config).unwrap().state;
    let coordinator =
        AgentRunCoordinator::new(Arc::new(RwLock::new(state)), Arc::new(Semaphore::new(1)));
    let chat = "chat:routing";
    add_chat(&coordinator, &agent.id, chat).await;
    let run = accept_web(&coordinator, &agent.id, chat, &case.goal).await;
    gate.entered().await;
    let first = &model.configs()[0];
    let visible: Vec<_> = case
        .grants
        .iter()
        .filter(|name| first.allows_tool(name) && picked_for(&case.goal, name))
        .collect();
    let decision = if visible_first && visible.len() == 1 {
        visible[0].clone()
    } else {
        assert!(first.allows_tool("search_tools"), "{}", case.id);
        model.enqueue(Step::Tools(vec![ToolCall {
            id: "lookup".into(),
            name: "search_tools".into(),
            args: BTreeMap::from([("query".into(), DataValue::String(case.query.clone()))]),
        }]));
        gate.release();
        gate.entered().await;
        let requests = model.requests();
        let reply = requests[1]
            .messages
            .iter()
            .find(|m| m.role == MessageRole::Tool)
            .unwrap();
        let result: Value = serde_json::from_str(&reply.content.text).unwrap();
        let tools = result["tools"].as_array().unwrap();
        if let Some(tool) = tools.first() {
            let name = tool["name"].as_str().unwrap();
            // The host can supply chat controls outside the configured grants.
            // A visible but irrelevant control is scored as a miss.
            assert!(model.configs()[1].allows_tool(name), "{}: {name}", case.id);
            assert_eq!(result["route"]["status"], "ready");
            assert_eq!(result["route"]["tool"], name);
            name.to_owned()
        } else {
            let route = &result["route"];
            assert!(route["tool"].is_null());
            assert!(!route["nextStep"].as_str().unwrap().is_empty());
            route["status"].as_str().unwrap().to_owned()
        }
    };
    model.enqueue(Step::Text(vec!["No operation was performed."]));
    gate.release();
    wait_for(&coordinator, &run, RunStatus::Completed).await;
    let state = coordinator_state(&coordinator);
    let state = state.read().await;
    let receipts = &state.runs.get(&run).unwrap().action_receipts;
    assert!(receipts
        .iter()
        .all(|r| r.name == "search_tools" && r.status == ActionStatus::Succeeded));
    assert_eq!(model.requests().len(), receipts.len() + 1);
    json!({"selected":decision,"correct":decision == case.expected,"modelCalls":model.requests().len(),"toolCalls":receipts.len()})
}

#[tokio::test]
async fn owner_route_replay() {
    let historic = serde_json::from_str::<CaseFile>(CASES).unwrap().route_cases;
    let baseline: Value = serde_json::from_str(include_str!(
        "../../../../../../tools/task-eval/everyday/routing/baseline.json"
    ))
    .unwrap();
    let digest = hex::encode(Sha256::digest(serde_json::to_vec(&historic).unwrap()));
    assert_eq!(
        baseline["casesSha256"], digest,
        "label changes require a fresh baseline"
    );
    assert_eq!(baseline["caseCount"], historic.len());
    let mut cases = Vec::new();
    let mut retired = Vec::new();
    for case in historic {
        if case.grants.iter().any(|name| was_removed(name))
            || matches!(
                case.id.as_str(),
                "different-outcomes"
                    | "restricted-read"
                    | "local-contents"
                    | "local-names"
                    | "unavailable-mail"
            )
        {
            retired.push(case.id);
        } else {
            cases.push(case);
        }
    }
    // Old labels also required inferring a tool or a stop from a file name
    // or topic. Exercise real discovery and explicit constraints instead.
    let current: Vec<RouteCase> =
        serde_json::from_str(include_str!("general_routes.json")).unwrap();
    cases.extend(current);
    let mut models = BTreeMap::new();
    for (model, visible_first) in [("search-first-v1", false), ("visible-first-v1", true)] {
        let mut rows = BTreeMap::new();
        for case in &cases {
            let result = replay(case, visible_first).await;
            assert!(rows.insert(&case.id, result).is_none());
        }
        let calls = |key: &str| {
            rows.values()
                .map(|row| row[key].as_u64().unwrap())
                .sum::<u64>()
        };
        let correct = rows.values().filter(|row| row["correct"] == true).count();
        models.insert(model,json!({"correct":correct,"modelCalls":calls("modelCalls"),"toolCalls":calls("toolCalls"),"cases":rows}));
    }
    let report = json!({"schemaVersion":2,"retiredCases": retired,"baselineCasesSha256":digest,"scope":"scripted owner chat through route selection only",
        "caseCount":cases.len(),"casesSha256":hex::encode(Sha256::digest(serde_json::to_vec(&cases).unwrap())),"sourceBaseline":baseline["sourceCommit"],"models":models});
    emit_report("routing", &report);
    assert_eq!(models.len(), baseline["models"].as_object().unwrap().len());
    for (model, rows) in models {
        for case in &cases {
            let actual = &rows["cases"][&case.id];
            let before = &baseline["models"][model]["cases"][&case.id];
            assert_eq!(actual["selected"], case.expected, "{model} {}", case.id);
            for counter in ["modelCalls", "toolCalls"] {
                // No current case may take more than one lookup and the final reply.
                let ceiling = before[counter]
                    .as_u64()
                    .unwrap_or(if counter == "modelCalls" { 2 } else { 1 });
                assert!(
                    actual[counter].as_u64().unwrap() <= ceiling,
                    "{model} {} increased {counter}",
                    case.id
                );
            }
        }
    }
}
