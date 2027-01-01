use super::*;
use anima_core::ToolCall;
use serde_json::{json, Value};

async fn owner(
    names: &[&str],
    goal: &str,
) -> (SharedDaemonState, AgentState, RunLink, Arc<RunToolCatalog>) {
    let (state, agent, run, mut catalog) = fixture(names).await;
    Arc::get_mut(&mut catalog)
        .unwrap()
        .prepare_owner(&*state.read().await, goal);
    (state, agent, run, catalog)
}

fn call(name: &str) -> ToolCall {
    ToolCall {
        id: "check".into(),
        name: name.into(),
        args: Default::default(),
    }
}

async fn lookup(catalog: &RunToolCatalog, agent: &AgentState, run: &RunLink, query: &str) -> Value {
    let result = catalog.search(agent, run, query, 3).await.unwrap();
    assert!(result.len() <= 4096);
    serde_json::from_str(&result).unwrap()
}

#[tokio::test]
async fn local_launchers_are_offered_only_where_stop_covers_every_child() {
    let launchers = ["app_start", "bash", "bg_start", "acp_start"];
    let (state, agent, run, catalog) = fixture(&launchers).await;
    state.write().await.execution = Arc::new(
        crate::execution_backends::ExecutionService::default().with_host_execution_for_test(),
    );
    let offered = anima_process::Custody::supports_strong();
    for name in launchers {
        assert!(agent.config.allows_tool(name));
        let result = lookup(&catalog, &agent, &run, name).await;
        assert_eq!(
            result["tools"]
                .as_array()
                .unwrap()
                .iter()
                .any(|tool| tool["name"] == name),
            offered,
            "{name}"
        );
        assert_eq!(
            catalog.describe(&agent, &run, name).await.is_ok(),
            offered,
            "{name}"
        );
        assert_eq!(
            catalog.visible_tool_names().contains(name),
            offered,
            "{name}"
        );
    }
}

#[tokio::test]
async fn a_shell_grant_does_not_grant_an_interactive_terminal() {
    let (state, agent, run, catalog) = fixture(&["bash"]).await;
    state.write().await.execution = Arc::new(
        crate::execution_backends::ExecutionService::default().with_host_execution_for_test(),
    );
    assert!(!agent.config.allows_tool("app_start"));
    assert_eq!(
        catalog.describe(&agent, &run, "bash").await.is_ok(),
        anima_process::Custody::supports_strong()
    );
    let result = lookup(&catalog, &agent, &run, "app_start").await;
    assert!(result["tools"]
        .as_array()
        .unwrap()
        .iter()
        .all(|tool| tool["name"] != "app_start"));
    assert!(catalog.describe(&agent, &run, "app_start").await.is_err());
    assert!(!catalog.visible_tool_names().contains("app_start"));
}

#[tokio::test]
async fn revoked_local_read_cannot_expand_to_a_web_search_or_write() {
    let (state, agent, run, catalog) = owner(
        &["read_file", "write_file", "web_search"],
        "Use read_file only for my local file private.txt",
    )
    .await;
    assert!(catalog.visible_tool_names().contains("read_file"));
    let mut config = agent.config.clone();
    config
        .tools
        .as_mut()
        .unwrap()
        .retain(|tool| tool.name != "read_file");
    state.write().await.restore_agent_config(&agent.id, config);
    for query in ["open the file", "write_file", "web_search"] {
        let reply = lookup(&catalog, &agent, &run, query).await;
        assert_eq!(reply["tools"], json!([]));
        assert_eq!(reply["route"]["status"], "unavailable");
        assert!(!reply["route"]["nextStep"].as_str().unwrap().is_empty());
        assert!(!reply.to_string().contains("private.txt"));
    }
    for name in ["read_file", "write_file", "web_search"] {
        assert!(catalog.check_call(&agent, &run, &call(name)).await.is_err());
        assert!(catalog.describe(&agent, &run, name).await.is_err());
        assert!(!catalog.visible_tool_names().contains(name));
    }
}

#[tokio::test]
async fn web_tools_are_offered_without_discovery_only_when_permitted() {
    let (_state, _, _, catalog) = owner(&["web_search", "web_fetch"], "Is it raining?").await;
    let visible = catalog.visible_tool_names();
    assert!(visible.contains("web_search") && visible.contains("web_fetch"));
    let (_state, _, _, catalog) = owner(&["read_file"], "Is it raining?").await;
    let visible = catalog.visible_tool_names();
    assert!(!visible.contains("web_search") && !visible.contains("web_fetch"));
}

#[tokio::test]
async fn explicit_local_boundary_applies_to_discovery_and_execution() {
    for request in [
        "Keep this local",
        "Local-only analysis",
        "Do not upload this file",
    ] {
        let (_state, agent, run, catalog) =
            owner(&["read_file", "web_search", "web_fetch", "bash"], request).await;
        for name in ["web_search", "web_fetch", "bash"] {
            let reply = lookup(&catalog, &agent, &run, name).await;
            assert_eq!(reply["tools"], json!([]));
            assert!(catalog.check_call(&agent, &run, &call(name)).await.is_err());
            assert!(!catalog.visible_tool_names().contains(name));
        }
        assert!(catalog
            .check_call(&agent, &run, &call("read_file"))
            .await
            .is_ok());
    }
}

#[tokio::test]
async fn filenames_and_topics_do_not_choose_a_method_or_a_provider() {
    let names = ["read_file", "write_file", "web_search", "connected_search"];
    let (_state, _, _, plain) = owner(&names, "Read my local workspace file notes.txt.").await;
    let plain = plain.visible_tool_names();
    for path in [
        "gmail.md",
        "outlook.txt",
        "onedrive.pdf",
        "Gmail export.pdf",
        "inventory.xlsx",
    ] {
        let (_state, agent, run, catalog) =
            owner(&names, &format!("Read my local workspace file {path}.")).await;
        let visible = catalog.visible_tool_names();
        assert_eq!(visible, plain, "{path} changed the offered tools");
        for name in ["read_file", "connected_search"] {
            assert!(!visible.contains(name), "{path} preloaded {name}");
        }
        let reply = lookup(&catalog, &agent, &run, "read_file").await;
        assert_eq!(reply["route"]["tool"], "read_file");
        assert!(!reply.to_string().contains(path));
    }
}

#[tokio::test]
async fn a_short_tool_name_can_be_an_explicit_choice() {
    let (_state, agent, run, catalog) =
        owner(&["grep", "read_file"], "Use only grep for this task").await;
    assert!(catalog.visible_tool_names().contains("grep"));
    assert!(catalog
        .check_call(&agent, &run, &call("read_file"))
        .await
        .is_err());
    assert!(catalog
        .check_call(&agent, &run, &call("grep"))
        .await
        .is_ok());
}

#[tokio::test]
async fn exclusive_tool_choice_applies_to_exact_lookups_and_direct_calls() {
    for goal in [
        "Use edit_file only for this correction.",
        "Use only edit_file for this correction.",
        "Only use edit_file for this correction.",
    ] {
        let (_state, agent, run, catalog) =
            owner(&["edit_file", "write_file", "web_search"], goal).await;
        let selected = lookup(&catalog, &agent, &run, "change a file").await;
        assert_eq!(selected["route"]["tool"], "edit_file", "{goal}");
        assert!(catalog
            .check_call(&agent, &run, &call("edit_file"))
            .await
            .is_ok());
        for other in ["write_file", "web_search"] {
            assert!(
                catalog
                    .check_call(&agent, &run, &call(other))
                    .await
                    .is_err(),
                "{goal}"
            );
            assert!(catalog.describe(&agent, &run, other).await.is_err());
            let reply = lookup(&catalog, &agent, &run, other).await;
            assert_eq!(reply["route"]["status"], "unavailable");
        }
    }
}

#[tokio::test]
async fn named_but_unavailable_target_does_not_authorize_a_substitute() {
    let (_state, agent, run, catalog) = owner(
        &["write_file", "web_search"],
        "Use edit_file for this small correction.",
    )
    .await;
    let result = lookup(&catalog, &agent, &run, "change a file").await;
    assert_eq!(result["route"]["status"], "unavailable");
    assert_eq!(result["tools"], json!([]));
    for alternative in ["write_file", "web_search"] {
        assert!(catalog
            .check_call(&agent, &run, &call(alternative))
            .await
            .is_err());
    }
}

#[tokio::test]
async fn exhausted_shared_tool_budget_does_not_advertise_a_follow_up() {
    let (state, agent, run, catalog) = owner(&["read_file"], "Read local file notes.txt").await;
    let mut guard = state.write().await;
    let mut candidate = guard
        .execution_budgets
        .prepare_operation(&run.run_id, anima_core::primitives::now_millis())
        .unwrap();
    candidate
        .registry
        .scopes
        .get_mut(&candidate.binding.scope_id)
        .unwrap()
        .limits
        .max_tool_calls = 0;
    guard.execution_budgets = candidate.registry;
    drop(guard);
    let reply = lookup(&catalog, &agent, &run, "read_file").await;
    assert_eq!(reply["route"]["status"], "budget");
    assert_eq!(reply["tools"], json!([]));
    assert!(catalog.describe(&agent, &run, "read_file").await.is_err());
    assert!(catalog.visible_tool_names_for_request().await.is_empty());
}

#[tokio::test]
async fn recovery_distinguishes_an_expired_approval_from_a_missing_action_receipt() {
    use crate::approvals::{ApprovalRequest, PendingApprovalStart};
    use crate::runs::{recovery, RunRecord, RunStatus};
    use anima_core::turn_recovery::{TurnCheckpoint, TurnPhase, TurnToolIntent};

    let (state, agent, run, mut catalog) = fixture(&["write_file"]).await;
    let mut guard = state.write().await;
    let mut prior = guard.runs.get(&run.run_id).unwrap().clone();
    prior.id = "waiting-for-owner".into();
    prior.status = RunStatus::AwaitingApproval;
    let write = call("write_file");
    prior.note_tool_started(&write.name);
    let mut turn = crate::runs::turn::bind(&guard, &prior, false).unwrap();
    let mut saved =
        TurnCheckpoint::bounded(turn.binding.clone(), 2, TurnPhase::ModelResponded, 1, &[]);
    saved.pending_tools.push(TurnToolIntent::from_call(&write));
    turn.checkpoint = Some(saved);
    prior.turn = Some(turn);
    let approval = ApprovalRequest::pending(
        PendingApprovalStart {
            agent_id: &prior.agent_id,
            session_id: &prior.session_id,
            run_id: &prior.id,
            call: &write,
            timeout_ms: 1000,
            reason: None,
        },
        1,
    );
    let mut other = approval.clone();
    other.tool_call_id = "different-call".into();
    recovery::capture_pending_approvals(std::slice::from_mut(&mut prior), &[other]);
    assert_eq!(recovery::summary(&prior).unknown_action_count, 1);
    let before = recovery::summary(&prior).fingerprint;
    recovery::capture_pending_approvals(std::slice::from_mut(&mut prior), &[approval]);
    assert_ne!(recovery::summary(&prior).fingerprint, before);
    prior.finish(RunStatus::Interrupted, None, 2);
    let restored: RunRecord = serde_json::from_value(json!(&prior)).unwrap();
    assert_eq!(restored.tools_started, ["write_file"]);
    assert!(restored.action_receipts.is_empty());
    let summary = recovery::summary(&restored);
    assert!(summary.review_required);
    assert_eq!(summary.unknown_action_count, 0);
    guard.runs.get_mut(&run.run_id).unwrap().recovery_of = Some(restored.id.clone());
    guard.runs.insert(restored);
    Arc::get_mut(&mut catalog)
        .unwrap()
        .prepare_owner(&guard, "reviewed continuation");
    drop(guard);
    assert_eq!(
        lookup(&catalog, &agent, &run, "write_file").await["route"]["status"],
        "ready"
    );
}

#[tokio::test]
async fn recovery_keeps_completed_evidence_and_blocks_uncertain_effects_but_allows_inspection() {
    use crate::runs::{ActionDurability, ActionReceipt, ActionStatus, RunStatus};
    let (state, agent, run, mut catalog) =
        fixture(&["read_file", "write_file", "edit_file", "web_search"]).await;
    let mut guard = state.write().await;
    let mut previous = guard.runs.get(&run.run_id).unwrap().clone();
    previous.id = "interrupted".into();
    previous.status = RunStatus::Interrupted;
    previous.action_receipts = ["read_file", "write_file"]
        .into_iter()
        .enumerate()
        .map(|(i, name)| ActionReceipt {
            name: name.into(),
            tool_call_id: format!("old-{i}"),
            status: if i == 0 {
                ActionStatus::Succeeded
            } else {
                ActionStatus::Started
            },
            started_at_ms: 1,
            finished_at_ms: (i == 0).then_some(2),
            duration_ms: (i == 0).then_some(1),
            arguments_preview: String::new(),
            arguments_truncated: false,
            result_preview: (i == 0).then(|| "private completed evidence".into()),
            result_truncated: false,
            job_artifact: None,
            durability: ActionDurability::Persistent,
        })
        .collect();
    guard.runs.get_mut(&run.run_id).unwrap().recovery_of = Some(previous.id.clone());
    guard.runs.insert(previous.clone());
    Arc::get_mut(&mut catalog)
        .unwrap()
        .prepare_owner(&guard, "use web_search");
    drop(guard);
    for name in ["write_file", "edit_file", "web_search"] {
        let reply = lookup(&catalog, &agent, &run, name).await;
        assert_eq!(reply["route"]["status"], "verify");
        assert_eq!(reply["tools"], json!([]));
        assert!(!reply.to_string().contains("private completed evidence"));
        assert!(catalog.check_call(&agent, &run, &call(name)).await.is_err());
    }
    assert_eq!(
        lookup(&catalog, &agent, &run, "read_file").await["route"]["tool"],
        "read_file"
    );
    assert_eq!(
        state
            .read()
            .await
            .runs
            .get(&previous.id)
            .unwrap()
            .action_receipts,
        previous.action_receipts
    );
}
