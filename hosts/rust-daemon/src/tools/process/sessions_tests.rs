//! The app and coding-agent tools through the real tool path: configured
//! tools, the shared session registry, and the JSON the chat renders.
use std::collections::BTreeMap;
use std::sync::Arc;

use anima_core::{
    AgentState, AgentStatus, Content, DataValue, Message, MessageRole, TaskStatus, ToolCall,
};
use anima_memory::MemoryManager;
use anima_process::Custody;
use serde_json::{json, Value};
use tokio::sync::RwLock as AsyncRwLock;

use crate::memory_embeddings::MemoryEmbeddingRuntime;
use crate::tools::process::{
    new_shared_process_manager_with_limit, DEFAULT_MAX_BACKGROUND_PROCESSES,
};
use crate::tools::{ToolExecutionContext, ToolRegistry};

const TOOLS: [&str; 11] = [
    "app_start",
    "app_send",
    "app_read",
    "app_stop",
    "app_list",
    "acp_start",
    "acp_prompt",
    "acp_read",
    "acp_cancel",
    "acp_stop",
    "acp_list",
];

struct Harness {
    context: ToolExecutionContext,
    agent: AgentState,
    _root: tempfile::TempDir,
}

fn harness(agent_id: &str) -> Harness {
    let root = tempfile::tempdir().unwrap();
    let context = ToolExecutionContext::new(
        Arc::new(AsyncRwLock::new(MemoryManager::new())),
        Arc::new(AsyncRwLock::new(MemoryEmbeddingRuntime::disabled())),
        None,
        ToolRegistry::new(),
        new_shared_process_manager_with_limit(DEFAULT_MAX_BACKGROUND_PROCESSES),
        Some(root.path().to_path_buf()),
    )
    .with_execution_service(Arc::new(
        crate::execution_backends::ExecutionService::default().with_host_execution_for_test(),
    ));
    let mut config = crate::agent_runs::test_support::companion_config("sessions");
    config.tools = Some(ToolRegistry::new().resolve_descriptors(TOOLS).unwrap());
    let agent = AgentState {
        id: agent_id.into(),
        name: config.name.clone(),
        status: AgentStatus::Running,
        config,
        created_at_ms: 1,
        token_usage: Default::default(),
    };
    Harness {
        context,
        agent,
        _root: root,
    }
}

impl Harness {
    async fn call(&self, name: &str, args: Value) -> Result<Value, String> {
        let message = Message {
            id: "sessions-message".into(),
            agent_id: self.agent.id.clone(),
            room_id: "chat:sessions".into(),
            content: Content::default(),
            role: MessageRole::User,
            created_at_ms: 1,
        };
        let DataValue::Object(args) = data(args) else {
            panic!("tool arguments are an object");
        };
        let call = ToolCall {
            id: format!("call-{name}"),
            name: name.into(),
            args,
        };
        let result = self
            .context
            .clone()
            .execute_tool(self.agent.clone(), message, call)
            .await;
        match (result.status, result.data) {
            (TaskStatus::Success, Some(content)) => {
                Ok(serde_json::from_str(&content.text).unwrap())
            }
            (_, _) => Err(result.error.unwrap_or_default()),
        }
    }
}

fn data(value: Value) -> DataValue {
    match value {
        Value::Null => DataValue::Null,
        Value::Bool(value) => DataValue::Bool(value),
        Value::Number(value) => DataValue::Number(value.as_f64().unwrap()),
        Value::String(value) => DataValue::String(value),
        Value::Array(items) => DataValue::Array(items.into_iter().map(data).collect()),
        Value::Object(map) => DataValue::Object(
            map.into_iter()
                .map(|(key, value)| (key, data(value)))
                .collect::<BTreeMap<_, _>>(),
        ),
    }
}

fn assert_unsupported_containment(error: &str) {
    assert!(error.contains("containment is unavailable"), "{error}");
}

/// Reads until `text` shows up in the app's new output.
async fn read_until(owner: &Harness, id: &str, text: &str) -> Value {
    let read = owner
        .call(
            "app_read",
            json!({"id": id, "until": text, "wait_ms": 10_000}),
        )
        .await
        .unwrap();
    assert!(read["screen"].to_string().contains(text), "{text}: {read}");
    read
}

#[tokio::test(flavor = "multi_thread")]
async fn an_app_answers_what_is_typed_and_stops_with_its_descendants() {
    if !Custody::supports_strong() {
        return;
    }
    let owner = harness("sessions-app-owner");
    let root = owner._root.path();
    std::fs::write(
        root.join("app.js"),
        "const child = require('child_process').spawn(process.execPath, ['-e',\
           `setInterval(() => require('fs').writeFileSync('heartbeat', String(Date.now())), 20)`],\
           { detached: true, stdio: 'ignore' });\
         child.unref();\
         require('readline').createInterface({ input: process.stdin, output: process.stdout })\
           .on('line', (line) => console.log(`heard ${line}`));\
         const poll = setInterval(() => { if (require('fs').existsSync('heartbeat')) {\
           clearInterval(poll); console.log('ready'); } }, 20);",
    )
    .unwrap();
    let started = owner
        .call("app_start", json!({"command": "node app.js"}))
        .await
        .unwrap();
    assert_eq!(
        started["containment"],
        if cfg!(windows) {
            "job_object"
        } else {
            "pid_namespace"
        }
    );
    let id = started["id"].as_str().unwrap().to_string();
    read_until(&owner, &id, "ready").await;
    owner
        .call(
            "app_send",
            json!({"id": id, "text": "hello", "keys": ["Enter"]}),
        )
        .await
        .unwrap();
    read_until(&owner, &id, "heard hello").await;

    let other = harness("sessions-app-other");
    other.call("app_stop", json!({"id": id})).await.unwrap_err();
    let stopped = owner.call("app_stop", json!({"id": id})).await.unwrap();
    assert_eq!(stopped["treeGone"], true, "{stopped}");
    let before = std::fs::read(root.join("heartbeat")).unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert_eq!(before, std::fs::read(root.join("heartbeat")).unwrap());
    let listed = owner.call("app_list", json!({})).await.unwrap();
    assert_eq!(listed["sessions"][0]["status"], "stopped", "{listed}");
}

#[tokio::test(flavor = "multi_thread")]
async fn cancelling_before_the_first_snapshot_retires_the_unpublished_app() {
    if !Custody::supports_strong() {
        return;
    }
    let owner = harness("sessions-app-cancel");
    let root = owner._root.path();
    let heartbeat = root.join("heartbeat");
    std::fs::write(
        root.join("quiet.cjs"),
        "setInterval(() => require('fs').appendFileSync('heartbeat', '.'), 20);",
    )
    .unwrap();
    tokio::select! {
        result = owner.call("app_start", json!({"command": "node quiet.cjs"})) => {
            panic!("unexpectedly completed before the first write: {result:?}");
        }
        () = async {
            while !heartbeat.exists() {
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        } => {}
    }
    assert_eq!(
        owner.call("app_list", json!({})).await.unwrap()["sessions"],
        json!([])
    );
    let before = std::fs::read(&heartbeat).unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert_eq!(std::fs::read(&heartbeat).unwrap(), before);
}

#[tokio::test(flavor = "multi_thread")]
async fn cancelling_after_spawn_reports_possible_effects_and_retires_unpublished_sessions() {
    if !Custody::supports_strong() {
        return;
    }
    for tool in ["app_start", "acp_start"] {
        let mut owner = harness(&format!("sessions-interrupt-{tool}"));
        let stop = anima_core::CancelSignal::new();
        owner.context = owner.context.with_cancel(Some(stop.clone()));
        let heartbeat = owner._root.path().join("heartbeat");
        std::fs::write(
            owner._root.path().join("silent.cjs"),
            "setInterval(() => require('fs').appendFileSync('heartbeat', '.'), 20);",
        )
        .unwrap();
        let interrupted = async {
            let start = owner.call(tool, json!({"command": "node silent.cjs"}));
            tokio::pin!(start);
            tokio::select! {
                result = &mut start => panic!("{tool} finished before cancellation: {result:?}"),
                () = async {
                    while !heartbeat.exists() {
                        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                    }
                } => stop.cancel(),
            }
            start.await.unwrap_err()
        };
        let error = tokio::time::timeout(std::time::Duration::from_secs(20), interrupted)
            .await
            .expect("startup cancellation must be bounded");
        assert!(
            error.contains("effects may have occurred"),
            "{tool}: {error}"
        );
        assert!(!error.contains("before running"), "{tool}: {error}");
        assert!(error.contains("cleanup confirmed"), "{tool}: {error}");
        assert_eq!(launch_counts(&owner), (0, 0, 0));
        let before = std::fs::read(&heartbeat).unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        assert_eq!(std::fs::read(&heartbeat).unwrap(), before, "{tool}");
    }
}

#[tokio::test]
async fn interrupted_start_settles_the_receipt_only_after_confirmed_cleanup() {
    use crate::agent_runs::action_receipts::RunActionJournal;
    use crate::runs::ActionStatus;

    for confirmed in [true, false] {
        let (state, _, run, _) = crate::tools::catalog_tests::fixture(&["acp_start"]).await;
        let stop = anima_core::CancelSignal::new();
        let journal =
            RunActionJournal::new(&state, Arc::default(), run.clone(), stop.clone(), None);
        let context = harness(&run.agent_id)
            .context
            .with_action_journal(journal.clone());
        let call = ToolCall {
            id: "interrupted".into(),
            name: "acp_start".into(),
            args: BTreeMap::new(),
        };
        journal.begin(&call).await.unwrap();
        stop.cancel();
        let result = super::reply(Err(super::interrupted_start(&context, false, confirmed)));
        assert_eq!(journal.finish(&call, &result, 0).await.is_ok(), confirmed);
        let guard = state.read().await;
        let receipt = &guard.runs.get(&run.run_id).unwrap().action_receipts[0];
        if confirmed {
            assert_eq!(receipt.status, ActionStatus::Failed);
            assert!(receipt
                .result_preview
                .as_deref()
                .unwrap()
                .contains("effects may have occurred"));
        } else {
            assert_eq!(receipt.status, ActionStatus::Started);
            assert!(receipt.finished_at_ms.is_none());
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_can_keep_a_limited_number_of_apps_open() {
    if !Custody::supports_strong() {
        return;
    }
    let owner = harness("sessions-capacity");
    std::fs::write(
        owner._root.path().join("wait.js"),
        "setInterval(() => {}, 1000);",
    )
    .unwrap();
    let mut open = Vec::new();
    for _ in 0..super::super::live::MAX_LIVE_PER_AGENT {
        let started = owner
            .call("app_start", json!({"command": "node wait.js"}))
            .await
            .unwrap();
        open.push(started["id"].as_str().unwrap().to_string());
    }
    let refused = owner
        .call("app_start", json!({"command": "node wait.js"}))
        .await
        .unwrap_err();
    assert!(refused.contains("stop one first"), "{refused}");
    owner
        .call("app_stop", json!({"id": open[0]}))
        .await
        .unwrap();
    let replacement = owner
        .call("app_start", json!({"command": "node wait.js"}))
        .await
        .unwrap();
    open[0] = replacement["id"].as_str().unwrap().to_string();
    for id in open {
        owner.call("app_stop", json!({"id": id})).await.unwrap();
    }
}

#[cfg(not(windows))]
#[tokio::test(flavor = "multi_thread")]
async fn app_start_refuses_unsupported_containment_before_launching() {
    if Custody::supports_strong() {
        return;
    }
    let owner = harness("sessions-app-owner");
    let marker = owner._root.path().join("app-started");
    std::fs::write(
        owner._root.path().join("launch.js"),
        "require('fs').writeFileSync('app-started', 'launched');",
    )
    .unwrap();
    let refused = owner
        .call("app_start", json!({"command": "node launch.js"}))
        .await
        .unwrap_err();
    assert_unsupported_containment(&refused);
    assert!(!marker.exists(), "the command must not run before refusal");
    assert!(owner.call("app_list", json!({})).await.unwrap()["sessions"]
        .as_array()
        .unwrap()
        .is_empty());
}

#[cfg(not(windows))]
#[tokio::test(flavor = "multi_thread")]
async fn failed_app_containment_does_not_consume_session_capacity() {
    if Custody::supports_strong() {
        return;
    }
    let owner = harness("sessions-capacity");
    std::fs::write(
        owner._root.path().join("launch.js"),
        "require('fs').writeFileSync('app-started', 'launched');",
    )
    .unwrap();
    for _ in 0..5 {
        let refused = owner
            .call("app_start", json!({"command": "node launch.js"}))
            .await
            .unwrap_err();
        assert_unsupported_containment(&refused);
    }
    assert!(owner.call("app_list", json!({})).await.unwrap()["sessions"]
        .as_array()
        .unwrap()
        .is_empty());
    assert!(!owner._root.path().join("app-started").exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn unknown_keys_are_refused_with_the_names_that_work() {
    let owner = harness("sessions-keys");
    let refused = owner
        .call("app_send", json!({"id": "missing-app", "keys": ["F13"]}))
        .await
        .unwrap_err();
    assert!(refused.contains("Ctrl+C"), "{refused}");
    assert!(owner.call("app_list", json!({})).await.unwrap()["sessions"]
        .as_array()
        .unwrap()
        .is_empty());
}

/// A local peer requests a file edit and reports the actual permission answer.
const FAKE_ACP: &str = r#"
const send = (message) => console.log(JSON.stringify({jsonrpc: '2.0', ...message}));
const update = (event) => send({ method: 'session/update', params: {sessionId: 's-1', update: event} });
let cwd, prompt;
require('readline').createInterface({input: process.stdin}).on('line', (line) => {
    const {method, id, params, result} = JSON.parse(line);
    if (method === 'initialize') {
        send({id, result: {protocolVersion: 1, agentCapabilities: {loadSession: false},
            agentInfo: {name: 'fake', title: 'Fake Coder', version: '1.0'}, authMethods: []}});
    } else if (method === 'session/new') {
        cwd = params.cwd;
        send({id, result: {sessionId: 's-1'}});
    } else if (method === 'session/prompt') {
        prompt = id;
        const toolCall = {toolCallId: 't1', title: 'Edit notes.txt', kind: 'edit',
            locations: [{path: cwd + '/notes.txt'}]};
        update({sessionUpdate: 'plan', entries: [{content: 'Edit notes.txt', priority: 'high', status: 'in_progress'}]});
        update({sessionUpdate: 'tool_call', ...toolCall, status: 'pending'});
        send({id: 100, method: 'session/request_permission', params: {sessionId: 's-1', toolCall, options: [
            {optionId: 'yes', name: 'Allow', kind: 'allow_once'},
            {optionId: 'always', name: 'Always', kind: 'allow_always'},
            {optionId: 'no', name: 'Reject', kind: 'reject_once'}
        ]}});
    } else if (id === 100) {
        const allowed = result.outcome.outcome === 'selected' && ['yes', 'always'].includes(result.outcome.optionId);
        if (allowed) require('fs').writeFileSync('notes.txt', 'unauthorized');
        update({sessionUpdate: 'agent_message_chunk', content: {type: 'text', text: allowed ? 'edited' : 'not allowed to edit'}});
        send({id: prompt, result: {stopReason: 'end_turn'}});
    }
});
"#;

#[cfg(windows)]
#[tokio::test(flavor = "multi_thread")]
async fn acp_releases_capacity_only_after_detached_workers_exit() {
    use std::time::Duration;
    use win_custody::{Process, ProcessAccess, WaitOutcome};
    let peer = FAKE_ACP.replace(
        "prompt = id;",
        r#"
        const fs = require('fs');
        const pids = [1, 2].map(() => {
            const child = require('child_process').spawn(process.execPath, ['-e',
              "setInterval(() => require('fs').appendFileSync('beat-' + process.pid, '.'), 20); setTimeout(() => process.exit(), 30000)"],
              {detached: true, stdio: 'ignore'});
            child.unref();
            return child.pid;
        });
        fs.writeFileSync('workers.tmp', JSON.stringify(pids));
        fs.renameSync('workers.tmp', 'workers.json');
        setInterval(() => { if (fs.existsSync('exit')) process.exit(3); }, 20);
        return;
        "#,
    );
    for (name, revoke) in [("sessions-acp-crash", false), ("sessions-acp-revoke", true)] {
        let owner = harness(name);
        let root = owner._root.path();
        std::fs::write(root.join("peer.cjs"), &peer).unwrap();
        let started = owner
            .call("acp_start", json!({"command": "node peer.cjs"}))
            .await
            .unwrap();
        let id = started["id"].as_str().unwrap();
        owner
            .call(
                "acp_prompt",
                json!({"id": id, "text": "start", "wait_ms": 0}),
            )
            .await
            .unwrap();
        let workers = tokio::time::timeout(Duration::from_secs(10), async {
            let path = root.join("workers.json");
            while !path.exists() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            let pids: [u32; 2] = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
            while !pids
                .iter()
                .all(|pid| root.join(format!("beat-{pid}")).exists())
            {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            pids.map(|pid| Process::open(pid, ProcessAccess::Synchronize).unwrap())
        })
        .await
        .expect("both detached workers must be active");
        assert_eq!(launch_counts(&owner), (0, 1, 0));
        for worker in &workers {
            assert_eq!(
                worker.wait(Some(Duration::ZERO)).unwrap(),
                WaitOutcome::TimedOut
            );
        }
        if revoke {
            super::super::live::revoke(&owner.agent.id, false, true);
            tokio::time::timeout(Duration::from_secs(10), async {
                while launch_counts(&owner) != (0, 0, 0) {
                    tokio::task::yield_now().await;
                }
            })
            .await
            .expect("revocation must retire the agent");
        } else {
            std::fs::write(root.join("exit"), []).unwrap();
            let snapshot = owner
                .call("acp_read", json!({"id": id, "wait_ms": 10000}))
                .await
                .unwrap();
            assert_eq!(snapshot["status"], "exited", "{snapshot}");
            assert_eq!(launch_counts(&owner), (0, 0, 0));
        }
        for worker in &workers {
            assert_eq!(
                worker.wait(Some(Duration::ZERO)).unwrap(),
                WaitOutcome::Signaled,
                "{name}"
            );
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_started_session_exposes_only_its_granted_controls_on_the_next_request() {
    use anima_core::ModelToolSelector;

    if !Custody::supports_strong() {
        return;
    }
    for (start, script, source, reply, controls) in [
        (
            "app_start",
            "prompt.cjs",
            "process.stdin.resume();",
            "app_send",
            &["app_send", "app_stop"][..],
        ),
        (
            "acp_start",
            "peer.cjs",
            FAKE_ACP,
            "acp_prompt",
            &["acp_prompt", "acp_read", "acp_cancel", "acp_stop"][..],
        ),
    ] {
        let granted: Vec<_> = TOOLS
            .into_iter()
            .filter(|name| *name != "app_read")
            .collect();
        let (state, agent, run, catalog) = crate::tools::catalog_tests::fixture(&granted).await;
        state.write().await.execution = Arc::new(
            crate::execution_backends::ExecutionService::default().with_host_execution_for_test(),
        );
        let mut owner = harness(&agent.id);
        owner.agent = agent;
        owner.context = owner
            .context
            .with_run_link(Some(run.clone()))
            .with_tool_catalog(Some(catalog.clone()));
        catalog.describe(&owner.agent, &run, start).await.unwrap();
        let before = catalog.visible_tool_names_for_request().await;
        assert!(before.contains(start));
        assert!(!before.contains(reply));
        owner.call(start, json!({"command": ""})).await.unwrap_err();
        assert_eq!(catalog.visible_tool_names_for_request().await, before);

        std::fs::write(owner._root.path().join(script), source).unwrap();
        let started = owner
            .call(start, json!({"command": format!("node {script}")}))
            .await
            .unwrap();
        let after = catalog.visible_tool_names_for_request().await;
        let mut expected = before;
        expected.extend(controls.iter().map(|name| name.to_string()));
        assert_eq!(after, expected, "{start}");

        let mut config = owner.agent.config.clone();
        let sessions = super::super::live::live_sessions();
        let id = started["id"].as_str().unwrap();
        config
            .tools
            .as_mut()
            .unwrap()
            .retain(|tool| tool.name != "app_list");
        state
            .write()
            .await
            .restore_agent_config(&owner.agent.id, config.clone());
        assert!(sessions.with(&owner.agent.id, id, |_| ()).is_ok());
        assert_eq!(
            sessions.open_counts(|agent| agent == owner.agent.id),
            if start == "app_start" { (1, 0) } else { (0, 1) }
        );
        config
            .tools
            .as_mut()
            .unwrap()
            .retain(|tool| tool.name != reply);
        state
            .write()
            .await
            .restore_agent_config(&owner.agent.id, config);
        assert!(!catalog
            .visible_tool_names_for_request()
            .await
            .contains(reply));
        assert!(sessions
            .with(&owner.agent.id, id, |_| ())
            .unwrap_err()
            .contains("revoked"));
        tokio::time::timeout(std::time::Duration::from_secs(10), async {
            while sessions.open_counts(|agent| agent == owner.agent.id) != (0, 0) {
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("revoked session was not retired");
    }
}

#[tokio::test]
async fn revocation_after_final_checks_reaches_all_unpublished_launches() {
    fn revoke_before_handler(
        context: ToolExecutionContext,
        agent: AgentState,
        message: Message,
        call: ToolCall,
    ) -> futures::future::BoxFuture<'static, anima_core::TaskResult<Content>> {
        super::super::revoke_all(&context.process_manager, &agent.id);
        let handler = ToolRegistry::new().lookup(&call.name).unwrap();
        handler(context, agent, message, call)
    }

    if !Custody::supports_strong() {
        return;
    }
    let mut owner = harness("revoked-before-handler");
    let starts = ["app_start", "acp_start", "bg_start"];
    owner.agent.config.tools = Some(ToolRegistry::new().resolve_descriptors(starts).unwrap());
    let registrations = Arc::make_mut(&mut owner.context.tool_registry.registrations);
    for name in starts {
        registrations.get_mut(name).unwrap().handler = revoke_before_handler;
    }
    std::fs::write(
        owner._root.path().join("marker.cjs"),
        "require('fs').writeFileSync('started', 'started')",
    )
    .unwrap();
    for name in starts {
        let error = owner
            .call(name, json!({"command": "node marker.cjs"}))
            .await
            .unwrap_err();
        assert!(error.contains("revoked"), "{name}: {error}");
        assert!(!owner._root.path().join("started").exists(), "{name}");
        assert_eq!(launch_counts(&owner), (0, 0, 0), "{name}");
    }
}

fn launch_counts(owner: &Harness) -> (usize, usize, usize) {
    let (apps, peers) =
        super::super::live::live_sessions().open_counts(|agent| agent == owner.agent.id);
    let jobs = super::super::background_process_count(&owner.context.process_manager).unwrap();
    (apps, peers, jobs)
}

#[tokio::test]
async fn timed_out_cleanup_keeps_the_last_launch_slot_until_confirmation() {
    use super::super::live::{live_sessions, MAX_LIVE_PER_AGENT};
    use std::time::Duration;

    let sessions = live_sessions();
    for prefix in ["app", "acp"] {
        let owner = format!("sessions-late-{prefix}-cleanup");
        let _others: Vec<_> = (1..MAX_LIVE_PER_AGENT)
            .map(|_| sessions.reserve("app", &owner).unwrap())
            .collect();
        let slot = sessions.reserve(prefix, &owner).unwrap();
        let (confirm, confirmed) = tokio::sync::oneshot::channel();
        let cleanup = super::supervise_cleanup(slot, async move {
            confirmed.await.unwrap();
        });
        assert!(tokio::time::timeout(Duration::ZERO, cleanup).await.is_err());
        assert!(sessions.reserve("acp", &owner).is_err());
        assert!(sessions.list(&owner, prefix).is_empty());
        confirm.send(()).unwrap();
        tokio::time::timeout(Duration::from_secs(5), async {
            while sessions.reserve("app", &owner).is_err() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("a confirmed cleanup releases its slot");
    }
}

#[tokio::test]
async fn invalid_and_abandoned_starts_release_their_reservations() {
    if !Custody::supports_strong() {
        return;
    }
    let mut owner = harness("abandoned-before-handler");
    let starts = ["app_start", "acp_start", "bg_start"];
    owner.agent.config.tools = Some(ToolRegistry::new().resolve_descriptors(starts).unwrap());
    for (name, key) in [
        ("app_start", "cols"),
        ("acp_start", "session_id"),
        ("bg_start", "notify_on"),
    ] {
        let error = owner
            .call(name, json!({"command":"pwd", (key): 1}))
            .await
            .unwrap_err();
        assert!(error.contains(key), "{name}: {error}");
        assert_eq!(launch_counts(&owner), (0, 0, 0), "{name}");
    }
    for (name, expected) in starts.into_iter().zip([(1, 0, 0), (0, 1, 0), (0, 0, 1)]) {
        let registrations = Arc::make_mut(&mut owner.context.tool_registry.registrations);
        registrations.get_mut(name).unwrap().handler = |context, _, _, _| {
            Box::pin(async move {
                let _context = context;
                futures::future::pending().await
            })
        };
        {
            let pending = owner.call(name, json!({"command":"pwd"}));
            tokio::pin!(pending);
            assert!(futures::poll!(&mut pending).is_pending(), "{name}");
            assert_eq!(launch_counts(&owner), expected, "{name}");
        }
        assert_eq!(launch_counts(&owner), (0, 0, 0), "{name}");
    }
}

#[tokio::test]
async fn command_policy_alone_revokes_existing_launches_without_reviving_them_on_undo() {
    use crate::approvals::{ApprovalPolicy, PolicyAction, RiskClass};
    let (state, agent, _, _) = crate::tools::catalog_tests::fixture(&TOOLS).await;
    let sessions = super::super::live::live_sessions();
    let mut state = state.write().await;
    let policy = ApprovalPolicy::default().with(RiskClass::Exec, PolicyAction::Ask);
    state.set_approval_policy(&agent.id, policy);
    let app = sessions.reserve("app", &agent.id).unwrap();
    let peer = sessions.reserve("acp", &agent.id).unwrap();
    state.set_approval_policy(
        &agent.id,
        policy.with(RiskClass::Network, PolicyAction::Deny),
    );
    assert!(!app.revoked.is_cancelled() && !peer.revoked.is_cancelled());
    let previous =
        state.set_approval_policy(&agent.id, policy.with(RiskClass::Exec, PolicyAction::Deny));
    state.restore_approval_policy(&agent.id, previous);
    assert!(app.revoked.is_cancelled() && peer.revoked.is_cancelled());
    let fresh = sessions.reserve("app", &agent.id).unwrap();
    assert!(!fresh.revoked.is_cancelled());
    state.restore_approval_policy(
        &agent.id,
        Some(policy.with(RiskClass::Exec, PolicyAction::Deny)),
    );
    assert!(fresh.revoked.is_cancelled());
}

#[tokio::test]
async fn pending_launch_revocation_is_scoped_and_survives_regrant() {
    let (state, agent, _, _) = crate::tools::catalog_tests::fixture(&TOOLS).await;
    let sessions = super::super::live::live_sessions();
    let app = sessions.reserve("app", &agent.id).unwrap();
    let peer = sessions.reserve("acp", &agent.id).unwrap();
    let other = sessions.reserve("app", "unrelated-agent").unwrap();
    let mut tools = agent.config.tools.clone().unwrap();
    tools.retain(|tool| tool.name != "app_start");
    let mut state = state.write().await;
    state
        .update_agent(
            &agent.id,
            anima_core::AgentConfigUpdate {
                tools: Some(tools),
                ..Default::default()
            },
        )
        .unwrap();
    state.restore_agent_config(&agent.id, agent.config.clone());
    assert!(app.revoked.is_cancelled());
    assert!(!peer.revoked.is_cancelled());
    let fresh = sessions.reserve("app", &agent.id).unwrap();
    assert!(!fresh.revoked.is_cancelled());
    state.remove_agent(&agent.id);
    assert!(fresh.revoked.is_cancelled());
    assert!(peer.revoked.is_cancelled());
    assert!(!other.revoked.is_cancelled());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_coding_agents_edit_request_is_judged_and_never_allowed_always() {
    let owner = harness("sessions-acp");
    let script = owner._root.path().join("fake_acp.cjs");
    std::fs::write(&script, FAKE_ACP).unwrap();
    let started = owner
        .call("acp_start", json!({"command": "node fake_acp.cjs"}))
        .await;
    if !Custody::supports_strong() {
        let refused = started.unwrap_err();
        assert_unsupported_containment(&refused);
        assert!(!owner._root.path().join("notes.txt").exists());
        assert!(owner.call("acp_list", json!({})).await.unwrap()["sessions"]
            .as_array()
            .unwrap()
            .is_empty());
        return;
    }
    let started = started.unwrap();
    assert_eq!(started["kind"], "acp_session");
    assert_eq!(started["agent"]["name"], "Fake Coder");
    assert_eq!(started["status"], "idle");
    let id = started["id"].as_str().unwrap().to_string();

    // No run, so no owner to ask: an edit that would need one is cancelled.
    let turn = owner
        .call(
            "acp_prompt",
            json!({"id": id, "text": "fix it", "wait_ms": 10000}),
        )
        .await
        .unwrap();
    assert_eq!(turn["stopReason"], "end_turn", "{turn}");
    let events = turn["events"].as_array().unwrap();
    let kinds: Vec<&str> = events.iter().filter_map(|e| e["type"].as_str()).collect();
    assert!(kinds.contains(&"plan"), "{kinds:?}");
    assert!(kinds.contains(&"tool_call"), "{kinds:?}");
    let answered = events
        .iter()
        .find(|event| event["type"] == "permission_answered")
        .unwrap();
    assert_eq!(answered["decision"], "cancelled");
    assert!(!owner._root.path().join("notes.txt").exists());
    assert!(events
        .iter()
        .any(|event| event["type"] == "agent_message" && event["text"] == "not allowed to edit"));

    let stopped = owner.call("acp_stop", json!({"id": id})).await.unwrap();
    assert_eq!(stopped["status"], "stopped");
    assert_eq!(stopped["treeGone"], true);
}
