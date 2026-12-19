use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, AtomicUsize, Ordering},
    Arc, Mutex as StdMutex,
};

use anima_core::{prepare_external_tool, CancelSignal, ExternalToolResult, ToolCall};
use futures::future::BoxFuture;
use serde_json::json;
use tokio::sync::{Mutex, Notify, RwLock, Semaphore};
use tokio::time::{timeout, Duration};

use super::credentials::{McpBearerToken, McpCredentialStore};
use super::transport::*;
use super::*;
use crate::control_plane_store::ControlPlaneStoreConfig;
use crate::runs::{RunLink, RunRecord, RunSource, RunStart};
use crate::sessions::{SessionKind, SessionOrigin, SessionRecord, TitleSource};
use crate::state::DaemonState;

#[path = "chat_management_tests.rs"]
mod chat_management_tests;

#[path = "autonomy_tests.rs"]
mod autonomy_tests;

#[path = "workspace_context_tests.rs"]
mod workspace_context_tests;

#[path = "graph_acceptance_tests.rs"]
mod graph_acceptance_tests;

#[path = "oauth_tests.rs"]
mod oauth_tests;

fn candidate() -> anima_core::ExternalToolDescriptor {
    prepare_external_tool("echo_record","Read a synthetic record",json!({"type":"object",
        "properties":{"value":{"type":"string"}},"required":["value"],"additionalProperties":false}),None).unwrap()
}

#[derive(Default)]
struct FakeFactory {
    changed_schema_on_connect: bool,
    context_result: Arc<StdMutex<Option<serde_json::Value>>>,
    garden_records: Arc<StdMutex<Option<Vec<serde_json::Value>>>>,
    garden_search_fixture: Arc<StdMutex<Option<GardenSearchFixture>>>,
    garden_calls: Arc<StdMutex<Vec<(String, serde_json::Value)>>>,
    garden_graph: Arc<StdMutex<Option<GardenGraphFixture>>>,
    connects: AtomicUsize,
    stdio_launches: StdMutex<Vec<(McpStdioSpec, String)>>,
    hold_calls: AtomicBool,
    sessions: StdMutex<Vec<Arc<FakeSession>>>,
    bearer_launches: StdMutex<Vec<(String, super::credentials::McpBearerToken)>>,
    oauth_launches: StdMutex<Vec<Arc<dyn McpAccessTokenProvider>>>,
}
#[derive(Clone)]
struct GardenSearchFixture {
    literal_records: Vec<serde_json::Value>,
    semantic_records: Vec<serde_json::Value>,
}
#[derive(Clone)]
struct GardenGraphFixture {
    capabilities: serde_json::Value,
    records: Vec<serde_json::Value>,
    query_epoch: String,
    get_epoch: String,
    deny_reads: bool,
    hold_remote: Option<String>,
}

impl GardenGraphFixture {
    fn reply(&self, call: &McpCall) -> Option<(serde_json::Value, bool)> {
        if call.remote_name == "mother_get_capabilities" {
            return Some((self.capabilities.clone(), false));
        }
        if !matches!(
            call.remote_name.as_str(),
            "mother_garden_query" | "mother_garden_get"
        ) {
            return None;
        }
        if self.deny_reads {
            return Some((
                json!({"error":{"code":"FORBIDDEN","message":"Current garden:read required"}}),
                true,
            ));
        }
        let identity = json!({"version":2,"workspaceId":self.capabilities["workspace"]["workspaceId"],"generation":self.capabilities["workspace"]["generation"]});
        let coverage = json!({"complete":true,"truncated":false,"reason":null,"canonicalWatermark":8,
            "indexWatermark":8,"searchMode":"literal","model":null,"profile":null});
        let mut response = identity;
        response["coverage"] = coverage;
        if call.remote_name == "mother_garden_get" {
            let reference = &call.arguments["reference"];
            let record = self.records.iter().find(|r| {
                r["metadata"]["id"] == reference["id"] && r["draft"]["kind"] == reference["kind"]
            });
            response["record"] = record.cloned().unwrap_or(serde_json::Value::Null);
            response["visibilityEpoch"] = json!(self.get_epoch);
        } else {
            let text = call.arguments["text"]
                .as_str()
                .unwrap_or_default()
                .to_lowercase();
            let starts: Vec<_> = call.arguments["traversal"]["start"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|r| r["id"].as_str())
                .collect();
            let records: Vec<_> = self
                .records
                .iter()
                .filter(|r| {
                    if !starts.is_empty() {
                        return r["draft"]["subject"]["id"]
                            .as_str()
                            .is_some_and(|id| starts.contains(&id));
                    }
                    r["draft"].to_string().to_lowercase().contains(&text)
                })
                .collect();
            let limit = call.arguments["limit"].as_u64().unwrap_or(4) as usize;
            response["hits"] = json!(records
                .iter()
                .take(limit)
                .map(|r| json!({"record":r,"sources":[],"scores":{"lexical":1,"vector":null}}))
                .collect::<Vec<_>>());
            if records.len() > limit {
                response["coverage"]["complete"] = json!(false);
                response["coverage"]["truncated"] = json!(true);
                response["coverage"]["reason"] = json!("page_limit");
            }
            response["page"] = json!({"nextCursor":null,"visibilityEpoch":self.query_epoch,
                "snapshotId":"synthetic-snapshot","snapshotExpiresAt":"2027-01-01T00:00:00.000Z"});
        }
        Some((response, false))
    }
}
struct FakeSession {
    fail_calls: AtomicBool,
    wire_limit_calls: AtomicBool,
    hold_after_wire_limit: AtomicBool,
    context_result: Arc<StdMutex<Option<serde_json::Value>>>,
    garden_records: Arc<StdMutex<Option<Vec<serde_json::Value>>>>,
    garden_search_fixture: Arc<StdMutex<Option<GardenSearchFixture>>>,
    garden_calls: Arc<StdMutex<Vec<(String, serde_json::Value)>>>,
    garden_graph: Arc<StdMutex<Option<GardenGraphFixture>>>,
    changed_schema: AtomicBool,
    discoveries: AtomicUsize,
    calls: AtomicUsize,
    hold_calls: AtomicBool,
    entered: Semaphore,
    hold_close: AtomicBool,
    fail_close: AtomicBool,
    close_release: Arc<Semaphore>,
    closed: Arc<AtomicBool>,
    closed_notify: Arc<Notify>,
    close_entered: Arc<Semaphore>,
}
impl FakeSession {
    fn new(hold: bool, context_result: Arc<StdMutex<Option<serde_json::Value>>>) -> Self {
        Self {
            fail_calls: AtomicBool::new(false),
            wire_limit_calls: AtomicBool::new(false),
            hold_after_wire_limit: AtomicBool::new(false),
            context_result,
            garden_records: Default::default(),
            garden_search_fixture: Default::default(),
            garden_calls: Default::default(),
            garden_graph: Default::default(),
            changed_schema: AtomicBool::new(false),
            discoveries: AtomicUsize::new(0),
            calls: AtomicUsize::new(0),
            hold_calls: AtomicBool::new(hold),
            entered: Semaphore::new(0),
            hold_close: AtomicBool::new(false),
            fail_close: AtomicBool::new(false),
            close_release: Arc::new(Semaphore::new(0)),
            closed: Arc::new(AtomicBool::new(false)),
            closed_notify: Arc::new(Notify::new()),
            close_entered: Arc::new(Semaphore::new(0)),
        }
    }
}
impl McpTransportFactory for FakeFactory {
    fn connect(
        &self,
        launch: ValidatedMcpLaunch,
        _control: TransportControl,
    ) -> BoxFuture<'static, Result<Arc<dyn McpTransportSession>, McpTransportError>> {
        self.connects.fetch_add(1, Ordering::SeqCst);
        if let ValidatedMcpLaunch::HttpOAuth { provider, .. } = &launch {
            self.oauth_launches.lock().unwrap().push(provider.clone());
        }
        if let ValidatedMcpLaunch::HttpBearer { endpoint, token } = &launch {
            self.bearer_launches
                .lock()
                .unwrap()
                .push((endpoint.0.clone(), token.clone()));
        }
        if let ValidatedMcpLaunch::Stdio {
            spec,
            connection_id,
        } = launch
        {
            self.stdio_launches
                .lock()
                .unwrap()
                .push((spec, connection_id));
        }
        let mut session = FakeSession::new(
            self.hold_calls.load(Ordering::SeqCst),
            self.context_result.clone(),
        );
        session.changed_schema = AtomicBool::new(self.changed_schema_on_connect);
        session.garden_records = self.garden_records.clone();
        session.garden_search_fixture = self.garden_search_fixture.clone();
        session.garden_calls = self.garden_calls.clone();
        session.garden_graph = self.garden_graph.clone();
        let session = Arc::new(session);
        self.sessions.lock().unwrap().push(session.clone());
        Box::pin(async move { Ok(session as Arc<dyn McpTransportSession>) })
    }
}
impl McpTransportSession for FakeSession {
    fn discover(
        &self,
        _control: TransportControl,
    ) -> BoxFuture<'static, Result<McpDiscovery, McpTransportError>> {
        self.discoveries.fetch_add(1, Ordering::SeqCst);
        let changed = self.changed_schema.load(Ordering::SeqCst);
        let context = self.context_result.lock().unwrap().is_some();
        let garden = self.garden_records.lock().unwrap().is_some();
        let graph = self.garden_graph.lock().unwrap().is_some();
        Box::pin(async move {
            let mut descriptor = if context {
                prepare_external_tool(
                    "mother_get_context",
                    "Read synthetic workspace context",
                    json!({"type":"object","properties":{"limit":{"type":"integer","minimum":1,"maximum":100}},"additionalProperties":false}),
                    None,
                )
                .unwrap()
            } else {
                candidate()
            };
            if changed {
                descriptor.input_schema["properties"]["revision"] = json!({"type":"integer"});
                descriptor = prepare_external_tool(
                    &descriptor.remote_name,
                    &descriptor.description,
                    descriptor.input_schema,
                    descriptor.output_schema,
                )
                .unwrap();
            }
            let mut tools = vec![descriptor];
            if garden {
                tools.push(prepare_external_tool("mother_search_context","Search synthetic garden",json!({"type":"object","properties":{"query":{"type":"string"},"limit":{"type":"integer"},"mode":{"type":"string"},"kind":{"type":"string"}},"required":["query"],"additionalProperties":false}),None).unwrap());
                tools.push(prepare_external_tool("mother_get_record","Read full synthetic record",json!({"type":"object","properties":{"id":{"type":"string"}},"required":["id"],"additionalProperties":false}),None).unwrap());
            }
            if graph {
                for name in [
                    "mother_get_capabilities",
                    "mother_garden_query",
                    "mother_garden_get",
                ] {
                    tools.push(
                        prepare_external_tool(
                            name,
                            "Synthetic optional graph reader",
                            json!({"type":"object","additionalProperties":true}),
                            None,
                        )
                        .unwrap(),
                    );
                }
            }
            Ok(McpDiscovery {
                protocol_version: "2025-11-25".into(),
                tools,
            })
        })
    }
    fn call_once(
        &self,
        call: McpCall,
        control: TransportControl,
    ) -> BoxFuture<'static, Result<ExternalToolResult, McpTransportError>> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        let hold = self.hold_calls.load(Ordering::SeqCst)
            || self
                .garden_graph
                .lock()
                .unwrap()
                .as_ref()
                .is_some_and(|graph| {
                    graph.hold_remote.as_deref() == Some(call.remote_name.as_str())
                });
        let fail = self.fail_calls.load(Ordering::SeqCst);
        let wire_limit = self.wire_limit_calls.load(Ordering::SeqCst);
        let hold_after_wire_limit = self.hold_after_wire_limit.load(Ordering::SeqCst);
        if wire_limit {
            control.dispatched.store(true, Ordering::SeqCst);
            control.note_wire_limit();
        }
        self.entered.add_permits(1);
        let mut context = self.context_result.lock().unwrap().clone();
        let mut is_error = false;
        if let Some(records) = self.garden_records.lock().unwrap().as_ref() {
            self.garden_calls
                .lock()
                .unwrap()
                .push((call.remote_name.clone(), call.arguments.clone()));
            if call.remote_name == "mother_search_context" {
                if let Some(context) = &mut context {
                    if let Some(search) = self.garden_search_fixture.lock().unwrap().as_ref() {
                        let literal = call.arguments["mode"] == "literal";
                        let query = call.arguments["query"].as_str().unwrap().to_lowercase();
                        let literal_match = |r: &&serde_json::Value| {
                            ["title", "content"].iter().any(|key| {
                                r[key]
                                    .as_str()
                                    .is_some_and(|text| text.to_lowercase().contains(&query))
                            })
                        };
                        let source: Vec<_> = if literal {
                            search.literal_records.iter().collect()
                        } else if call.arguments["mode"] == "hybrid" {
                            search
                                .literal_records
                                .iter()
                                .filter(literal_match)
                                .chain(search.semantic_records.iter())
                                .collect()
                        } else {
                            search.semantic_records.iter().collect()
                        };
                        context["records"] = json!(source.iter().filter(|r| call.arguments["kind"].as_str().is_none_or(|kind| r["kind"]==kind)).filter(|r| !literal ||
                            ["title", "content"].iter().any(|key| r[key].as_str().is_some_and(|text| text.to_lowercase().contains(&query))))
                            .map(|r| json!({"id":r["id"],"kind":r["kind"],"title":r["title"],"revision":r["revision"],"excerpt":r["content"].as_str().unwrap().chars().take(400).collect::<String>(),"truncated":true}))
                            .collect::<Vec<_>>());
                        context["search"] = json!({"effectiveMode":if literal {"literal"} else {"hybrid"},
                            "reason":if literal {serde_json::Value::Null} else {json!("index_incomplete")},
                            "eligibleRecords":140,"indexedRecords":if literal {0} else {13},"unindexedRecords":127});
                    } else {
                        context["records"] = json!(records
                            .iter()
                            .map(|r| json!({"id":r["id"],"excerpt":"preview only"}))
                            .collect::<Vec<_>>());
                    }
                }
            } else if call.remote_name == "mother_get_record" {
                context = records
                    .iter()
                    .find(|r| r["id"] == call.arguments["id"])
                    .cloned();
            }
        }
        if let Some((value, error)) = self
            .garden_graph
            .lock()
            .unwrap()
            .as_ref()
            .and_then(|graph| graph.reply(&call))
        {
            context = Some(value);
            is_error = error;
        }
        if let Some(value) = &mut context {
            if let Some(records) = value
                .get_mut("records")
                .and_then(serde_json::Value::as_array_mut)
            {
                if let Some(limit) = call.arguments["limit"].as_u64() {
                    records.truncate(limit as usize);
                }
            }
        }
        Box::pin(async move {
            if wire_limit {
                control.dispatched.store(true, Ordering::SeqCst);
                control.note_wire_limit();
                if hold_after_wire_limit {
                    std::future::pending::<()>().await;
                }
                return Err(McpTransportError::WireLimit);
            }
            if fail {
                return Err(McpTransportError::Unavailable);
            }
            if hold {
                control.cancel.cancelled().await;
                return Err(McpTransportError::OutcomeUnknown);
            }
            Ok(ExternalToolResult {
                structured_data: context.as_ref().map(test_data_value),
                text_blocks: vec![context
                    .map(|value| value.to_string())
                    .unwrap_or_else(|| "synthetic violet record".into())],
                is_error,
                omitted_blocks: 0,
                shortened: false,
            })
        })
    }
    fn close(&self) -> BoxFuture<'static, Result<PhysicalClose, McpTransportError>> {
        self.close_entered.add_permits(1);
        if self.fail_close.load(Ordering::SeqCst) {
            return Box::pin(async { Err(McpTransportError::Unavailable) });
        }
        // Fake owned close state outlives each returned future, as the real transport does.
        if !self.hold_close.load(Ordering::SeqCst) {
            self.closed.store(true, Ordering::SeqCst);
            self.closed_notify.notify_waiters();
            return Box::pin(async { Ok(PhysicalClose::for_test()) });
        }
        let (release, closed, notify) = (
            self.close_release.clone(),
            self.closed.clone(),
            self.closed_notify.clone(),
        );
        Box::pin(async move {
            loop {
                let notified = notify.notified();
                tokio::pin!(notified);
                notified.as_mut().enable();
                if closed.load(Ordering::SeqCst) {
                    return Ok(PhysicalClose::for_test());
                }
                tokio::select! {_=notified=>{},permit=release.acquire()=>{
                permit.map_err(|_|McpTransportError::Unavailable)?.forget();closed.store(true,Ordering::SeqCst);
                notify.notify_waiters();return Ok(PhysicalClose::for_test())}}
            }
        })
    }
}

fn test_data_value(value: &serde_json::Value) -> anima_core::DataValue {
    use anima_core::DataValue;
    match value {
        serde_json::Value::Null => DataValue::Null,
        serde_json::Value::Bool(v) => DataValue::Bool(*v),
        serde_json::Value::Number(v) => DataValue::Number(v.as_f64().unwrap()),
        serde_json::Value::String(v) => DataValue::String(v.clone()),
        serde_json::Value::Array(v) => DataValue::Array(v.iter().map(test_data_value).collect()),
        serde_json::Value::Object(v) => DataValue::Object(
            v.iter()
                .map(|(k, v)| (k.clone(), test_data_value(v)))
                .collect(),
        ),
    }
}

#[derive(Default)]
struct TestCredentialStore {
    inner: super::credentials::InMemoryMcpCredentialStore,
    reads: AtomicUsize,
    puts: AtomicUsize,
    deletes: AtomicUsize,
    fail_load: AtomicBool,
    uncertain_put: AtomicBool,
    fail_delete: AtomicBool,
    read_gate: StdMutex<Option<(Arc<Semaphore>, Arc<Semaphore>)>>,
}
#[async_trait::async_trait]
impl super::credentials::McpCredentialStore for TestCredentialStore {
    async fn load(
        &self,
        id: &str,
        endpoint: &str,
        reference: &str,
    ) -> Result<Option<super::credentials::McpBearerToken>, super::credentials::McpCredentialError>
    {
        self.reads.fetch_add(1, Ordering::SeqCst);
        let gate = self.read_gate.lock().unwrap().clone();
        if let Some((entered, release)) = gate {
            entered.add_permits(1);
            release
                .acquire()
                .await
                .map_err(|_| super::credentials::McpCredentialError::Unavailable)?
                .forget();
        }
        if self.fail_load.load(Ordering::SeqCst) {
            return Err(super::credentials::McpCredentialError::Unavailable);
        }
        self.inner.load(id, endpoint, reference).await
    }
    async fn put(
        &self,
        id: &str,
        endpoint: &str,
        reference: &str,
        token: super::credentials::McpBearerToken,
    ) -> Result<(), super::credentials::McpCredentialError> {
        self.puts.fetch_add(1, Ordering::SeqCst);
        self.inner.put(id, endpoint, reference, token).await?;
        if self.uncertain_put.load(Ordering::SeqCst) {
            Err(super::credentials::McpCredentialError::Uncertain)
        } else {
            Ok(())
        }
    }
    async fn delete(
        &self,
        id: &str,
        reference: &str,
    ) -> Result<(), super::credentials::McpCredentialError> {
        self.deletes.fetch_add(1, Ordering::SeqCst);
        if self.fail_delete.load(Ordering::SeqCst) {
            return Err(super::credentials::McpCredentialError::Unavailable);
        }
        self.inner.delete(id, reference).await
    }
    async fn load_oauth(
        &self,
        id: &str,
        endpoint: &str,
        reference: &str,
    ) -> Result<Option<zeroize::Zeroizing<String>>, super::credentials::McpCredentialError> {
        self.inner.load_oauth(id, endpoint, reference).await
    }
    async fn put_oauth(
        &self,
        id: &str,
        endpoint: &str,
        reference: &str,
        payload: zeroize::Zeroizing<String>,
        replace: bool,
    ) -> Result<(), super::credentials::McpCredentialError> {
        self.inner
            .put_oauth(id, endpoint, reference, payload, replace)
            .await?;
        if self.uncertain_put.load(Ordering::SeqCst) {
            Err(super::credentials::McpCredentialError::Uncertain)
        } else {
            Ok(())
        }
    }
    async fn delete_oauth(
        &self,
        id: &str,
        reference: &str,
    ) -> Result<(), super::credentials::McpCredentialError> {
        if self.fail_delete.load(Ordering::SeqCst) {
            return Err(super::credentials::McpCredentialError::Unavailable);
        }
        self.inner.delete_oauth(id, reference).await
    }
    async fn recover_oauth(
        &self,
        id: &str,
        keep: Option<&str>,
    ) -> Result<(), super::credentials::McpCredentialError> {
        if self.fail_delete.load(Ordering::SeqCst) {
            return Err(super::credentials::McpCredentialError::Unavailable);
        }
        self.inner.recover_oauth(id, keep).await
    }
}

struct Fixture {
    state: Arc<RwLock<DaemonState>>,
    manager: McpManager,
    agent: String,
    factory: Arc<FakeFactory>,
    credentials: Arc<TestCredentialStore>,
    folder: PathBuf,
}
impl Fixture {
    async fn new() -> Self {
        let folder =
            std::env::temp_dir().join(format!("anima-mcp-manager-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&folder).unwrap();
        let mut daemon = DaemonState::new();
        let agent = daemon
            .create_agent(crate::sessions::test_support::agent_config("MCP owner"))
            .unwrap()
            .state
            .id;
        daemon.control_plane_store =
            Some(ControlPlaneStoreConfig::Json(folder.join("control.json")));
        let publication = daemon.mcp_publication.clone();
        let state = Arc::new(RwLock::new(daemon));
        let factory = Arc::new(FakeFactory::default());
        let credentials = Arc::new(TestCredentialStore::default());
        let manager = McpManager::with_credentials(
            Arc::downgrade(&state),
            Arc::new(Mutex::new(())),
            publication,
            factory.clone(),
            credentials.clone(),
        );
        state.write().await.mcp_manager = Some(manager.clone());
        Self {
            state,
            manager,
            agent,
            factory,
            credentials,
            folder,
        }
    }
    async fn create(&self) -> McpConnectionView {
        self.manager
            .create(
                &self.agent,
                CreateMcpConnection {
                    label: "Synthetic".into(),
                    endpoint: "http://127.0.0.1:9123/mcp".into(),
                },
            )
            .await
            .unwrap()
    }
    async fn reviewed(&self) -> McpConnectionView {
        let view = self.create().await;
        let view = self
            .manager
            .update(
                &self.agent,
                &view.record.id,
                UpdateMcpConnection {
                    expected_version: 1,
                    label: None,
                    endpoint: None,
                    enabled: Some(true),
                },
            )
            .await
            .unwrap();
        let view = self
            .manager
            .connect(&self.agent, &view.record.id, view.record.version)
            .await
            .unwrap();
        self.manager
            .review(
                &self.agent,
                &view.record.id,
                ReviewMcpTool {
                    expected_version: view.record.version,
                    discovery_id: view.discovery_id.clone().unwrap(),
                    descriptor_digest: view.candidates[0].descriptor_digest.clone(),
                },
            )
            .await
            .unwrap()
    }
    async fn grant_and_stamp(&self, view: &McpConnectionView) -> McpDispatchStamp {
        let tool = view.record.reviewed_tools[0].tool_descriptor();
        let mut guard = self.state.write().await;
        let runtime = guard.agents.get_mut(&self.agent).unwrap();
        let mut config = runtime.config().clone();
        config.tools = Some(vec![tool.clone()]);
        runtime.replace_config(config);
        let sid = "chat:mcp-fixture";
        guard.sessions.insert(SessionRecord::new(
            &self.agent,
            sid,
            SessionKind::Chat,
            SessionOrigin::Web,
            "MCP test".into(),
            TitleSource::Owner,
            1,
        ));
        let run = RunRecord::running(
            RunStart {
                agent_id: self.agent.clone(),
                session_id: sid.into(),
                source: RunSource::Api,
                source_ref: None,
                idempotency_key: None,
                text: "synthetic fixture".into(),
                model: "mock".into(),
                provider: None,
                parent_run_id: None,
            },
            1,
        );
        let run_id = run.id.clone();
        guard.runs.insert(run);
        let agent = guard.agents[&self.agent].state();
        drop(guard);
        self.manager.note_agent_permissions_changed(&self.agent);
        self.manager
            .capture_dispatch(
                &agent,
                &ToolCall {
                    id: "mcp-call-1".into(),
                    name: tool.name,
                    args: Default::default(),
                },
                &RunLink {
                    agent_id: self.agent.clone(),
                    session_id: sid.into(),
                    run_id,
                },
            )
            .unwrap()
    }
    async fn grant(
        &self,
        view: &McpConnectionView,
        granted: bool,
    ) -> Result<McpGrantOutcome, McpServiceError> {
        let tool = &view.record.reviewed_tools[0];
        self.manager
            .set_grant(
                &self.agent,
                &view.record.id,
                &tool.alias,
                McpGrantInput {
                    expected_version: view.record.version,
                    descriptor_digest: tool.descriptor.descriptor_digest.clone(),
                    granted,
                },
            )
            .await
    }
    async fn persisted(&self) -> crate::control_plane_store::ControlPlaneSnapshot {
        let config = self.state.read().await.control_plane_store.clone().unwrap();
        crate::control_plane_store::load_control_plane_snapshot(&config)
            .await
            .unwrap()
            .unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        assert!(self.folder.starts_with(std::env::temp_dir()));
        let _ = std::fs::remove_dir_all(&self.folder);
    }
}

// Bearer tests use only the existing fake transport and an isolated synthetic control plane.
// The production credential-store seam must keep this deterministic constructor local.
async fn https_connection(fixture: &Fixture) -> McpConnectionView {
    fixture
        .manager
        .create(
            &fixture.agent,
            CreateMcpConnection {
                label: "Synthetic bearer".into(),
                endpoint: "https://bearer.invalid/mcp".into(),
            },
        )
        .await
        .unwrap()
}

async fn saved_bearer_connection(fixture: &Fixture) -> McpConnectionView {
    let view = https_connection(fixture).await;
    fixture
        .manager
        .set_bearer(
            &fixture.agent,
            &view.record.id,
            1,
            McpBearerToken::parse("bearer-first-secret".into()).unwrap(),
        )
        .await
        .unwrap()
}
async fn enabled_connection(fixture: &Fixture, view: &McpConnectionView) -> McpConnectionView {
    fixture
        .manager
        .update(
            &fixture.agent,
            &view.record.id,
            UpdateMcpConnection {
                expected_version: view.record.version,
                label: None,
                endpoint: None,
                enabled: Some(true),
            },
        )
        .await
        .unwrap()
}

#[tokio::test]
async fn reference_replacement_endpoint_change_and_fresh_restore_never_resurrect_old_auth() {
    let fixture = Fixture::new().await;
    let first = saved_bearer_connection(&fixture).await;
    let old_ref = first.record.bearer_credential_ref.clone().unwrap();
    let second = fixture
        .manager
        .set_bearer(
            &fixture.agent,
            &first.record.id,
            first.record.version,
            McpBearerToken::parse("bearer-second-secret".into()).unwrap(),
        )
        .await
        .unwrap();
    let new_ref = second.record.bearer_credential_ref.clone().unwrap();
    assert_ne!(old_ref, new_ref);
    assert!(fixture
        .credentials
        .load(&first.record.id, &first.record.endpoint, &old_ref)
        .await
        .unwrap()
        .is_none());
    let changed = fixture
        .manager
        .update(
            &fixture.agent,
            &first.record.id,
            UpdateMcpConnection {
                expected_version: second.record.version,
                label: None,
                endpoint: Some("https://bearer.invalid/other".into()),
                enabled: None,
            },
        )
        .await
        .unwrap();
    assert!(changed.record.bearer_credential_ref.is_none());
    assert!(fixture
        .credentials
        .load(&first.record.id, &first.record.endpoint, &new_ref)
        .await
        .unwrap()
        .is_none());
    let restored_endpoint = fixture
        .manager
        .update(
            &fixture.agent,
            &first.record.id,
            UpdateMcpConnection {
                expected_version: changed.record.version,
                label: None,
                endpoint: Some(first.record.endpoint.clone()),
                enabled: None,
            },
        )
        .await
        .unwrap();
    assert!(restored_endpoint.record.bearer_credential_ref.is_none());
    let snapshot = fixture.persisted().await;
    let mut fresh = DaemonState::new();
    fresh.restore_control_plane_snapshot(snapshot).unwrap();
    assert_eq!(
        fresh.mcp_registry.connections[&first.record.id],
        restored_endpoint.record
    );
    assert!(fresh.mcp_publication.read().unwrap().live.is_empty());
    assert_eq!(fixture.factory.connects.load(Ordering::SeqCst), 0);
    let encoded = serde_json::to_string(&restored_endpoint.record).unwrap();
    assert!(
        !encoded.contains("bearerCredentialRef"),
        "legacy uncredentialed rows preserve omission"
    );
    assert!(!encoded.contains("bearer-first-secret") && !encoded.contains("bearer-second-secret"));
}

#[tokio::test]
async fn list_get_are_vault_free_and_missing_or_unreadable_credentials_never_dispatch() {
    for missing in [true, false] {
        let fixture = Fixture::new().await;
        let saved = saved_bearer_connection(&fixture).await;
        let enabled = enabled_connection(&fixture, &saved).await;
        if missing {
            fixture
                .credentials
                .delete(
                    &saved.record.id,
                    saved.record.bearer_credential_ref.as_ref().unwrap(),
                )
                .await
                .unwrap();
        } else {
            fixture.credentials.fail_load.store(true, Ordering::SeqCst);
        }
        let reads = fixture.credentials.reads.load(Ordering::SeqCst);
        let app = crate::app::app_with_state_for_owner_test(
            fixture.state.clone(),
            crate::DaemonConfig::default(),
        );
        for uri in [
            format!("/api/agents/{}/mcp-connections", fixture.agent),
            format!(
                "/api/agents/{}/mcp-connections/{}",
                fixture.agent, saved.record.id
            ),
        ] {
            let (status, cache, body) =
                credential_request(&app, "GET", &uri, "http://localhost:4200", json!({})).await;
            assert_eq!(status, axum::http::StatusCode::OK);
            assert_eq!(cache, "no-store");
            let text = body.to_string();
            assert!(text.contains("\"hasBearerCredential\":true"));
            assert!(!text.contains(saved.record.bearer_credential_ref.as_ref().unwrap()));
            assert!(!text.contains("bearer-first-secret"));
        }
        assert_eq!(fixture.credentials.reads.load(Ordering::SeqCst), reads);
        assert_eq!(
            fixture
                .manager
                .connect(&fixture.agent, &saved.record.id, enabled.record.version)
                .await
                .unwrap_err(),
            McpServiceError::Unavailable
        );
        assert_eq!(fixture.factory.connects.load(Ordering::SeqCst), 0);
        assert_eq!(
            fixture
                .manager
                .get(&fixture.agent, &saved.record.id)
                .await
                .unwrap()
                .record,
            enabled.record
        );
        timeout(Duration::from_secs(1), fixture.manager.shutdown())
            .await
            .unwrap();
    }
}

#[tokio::test]
async fn replace_owns_retirement_and_completion_after_http_caller_drop() {
    use futures::FutureExt;
    let fixture = Fixture::new().await;
    let saved = saved_bearer_connection(&fixture).await;
    let enabled = enabled_connection(&fixture, &saved).await;
    fixture
        .manager
        .connect(&fixture.agent, &saved.record.id, enabled.record.version)
        .await
        .unwrap();
    let session = fixture.factory.sessions.lock().unwrap()[0].clone();
    session.hold_close.store(true, Ordering::SeqCst);
    let manager = fixture.manager.clone();
    let agent = fixture.agent.clone();
    let id = saved.record.id.clone();
    let version = enabled.record.version;
    let pending = tokio::spawn(async move {
        manager
            .set_bearer(
                &agent,
                &id,
                version,
                McpBearerToken::parse("bearer-after-drop-secret".into()).unwrap(),
            )
            .await
    });
    let outcome = std::panic::AssertUnwindSafe(async {
        timeout(Duration::from_secs(1), session.close_entered.acquire())
            .await
            .unwrap()
            .unwrap()
            .forget();
        assert_eq!(
            fixture.credentials.puts.load(Ordering::SeqCst),
            1,
            "vault mutation waits for physical close"
        );
        assert_eq!(fixture.credentials.deletes.load(Ordering::SeqCst), 0);
        assert!(
            fixture.state.try_write().is_ok(),
            "no daemon write lock held during close"
        );
        assert!(!pending.is_finished());
        pending.abort();
    })
    .catch_unwind()
    .await;
    // Release and join every owned operation before propagating an assertion failure.
    session.close_release.add_permits(8);
    pending.abort();
    let _ = pending.await;
    timeout(Duration::from_secs(2), async {
        loop {
            if fixture
                .manager
                .get(&fixture.agent, &saved.record.id)
                .await
                .unwrap()
                .record
                .version
                == version + 1
            {
                break;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("owned credential mutation completes after caller drop");
    timeout(Duration::from_secs(1), fixture.manager.shutdown())
        .await
        .unwrap();
    assert!(session.closed.load(Ordering::SeqCst));
    assert_eq!(session.calls.load(Ordering::SeqCst), 0);
    assert_eq!(fixture.factory.connects.load(Ordering::SeqCst), 1);
    assert_eq!(
        fixture.factory.bearer_launches.lock().unwrap()[0]
            .1
            .expose(),
        "bearer-first-secret"
    );
    assert_eq!(fixture.credentials.puts.load(Ordering::SeqCst), 2);
    let current = fixture
        .manager
        .get(&fixture.agent, &saved.record.id)
        .await
        .unwrap();
    assert_eq!(fixture.persisted().await.mcp_connections[0], current.record);
    if let Err(panic) = outcome {
        std::panic::resume_unwind(panic);
    }
}

#[tokio::test]
async fn close_failure_refuses_secret_mutation_and_keeps_old_reference() {
    let fixture = Fixture::new().await;
    let saved = saved_bearer_connection(&fixture).await;
    let enabled = enabled_connection(&fixture, &saved).await;
    fixture
        .manager
        .connect(&fixture.agent, &saved.record.id, enabled.record.version)
        .await
        .unwrap();
    let session = fixture.factory.sessions.lock().unwrap()[0].clone();
    session.fail_close.store(true, Ordering::SeqCst);
    let result = timeout(
        Duration::from_secs(7),
        fixture
            .manager
            .clear_bearer(&fixture.agent, &saved.record.id, enabled.record.version),
    )
    .await
    .unwrap();
    timeout(Duration::from_secs(1), fixture.manager.shutdown())
        .await
        .unwrap();
    assert_eq!(result.unwrap_err(), McpServiceError::Unavailable);
    assert_eq!(fixture.credentials.deletes.load(Ordering::SeqCst), 0);
    assert_eq!(fixture.credentials.puts.load(Ordering::SeqCst), 1);
    assert_eq!(
        fixture
            .manager
            .get(&fixture.agent, &saved.record.id)
            .await
            .unwrap()
            .record,
        enabled.record
    );
    assert_eq!(
        fixture
            .credentials
            .load(
                &saved.record.id,
                &saved.record.endpoint,
                saved.record.bearer_credential_ref.as_ref().unwrap()
            )
            .await
            .unwrap()
            .unwrap()
            .expose(),
        "bearer-first-secret"
    );
    assert_eq!(session.calls.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn clear_joins_active_call_and_revokes_old_dispatch_without_broadening_grants() {
    use futures::FutureExt;
    let fixture = Fixture::new().await;
    fixture.factory.hold_calls.store(true, Ordering::SeqCst);
    let saved = saved_bearer_connection(&fixture).await;
    let enabled = enabled_connection(&fixture, &saved).await;
    let discovered = fixture
        .manager
        .connect(&fixture.agent, &saved.record.id, enabled.record.version)
        .await
        .unwrap();
    let reviewed = fixture
        .manager
        .review(
            &fixture.agent,
            &saved.record.id,
            ReviewMcpTool {
                expected_version: discovered.record.version,
                discovery_id: discovered.discovery_id.unwrap(),
                descriptor_digest: discovered.candidates[0].descriptor_digest.clone(),
            },
        )
        .await
        .unwrap();
    let stamp = fixture.grant_and_stamp(&reviewed).await;
    let stale = stamp.clone();
    let session = fixture.factory.sessions.lock().unwrap()[0].clone();
    session.hold_close.store(true, Ordering::SeqCst);
    let manager = fixture.manager.clone();
    let calling = tokio::spawn(async move {
        manager
            .invoke(stamp, json!({"value":"violet"}), CancelSignal::new())
            .await
    });
    let mut clearing = None;
    let outcome = std::panic::AssertUnwindSafe(async {
        timeout(Duration::from_secs(1), session.entered.acquire())
            .await
            .unwrap()
            .unwrap()
            .forget();
        let manager = fixture.manager.clone();
        let (agent, id, version) = (
            fixture.agent.clone(),
            saved.record.id.clone(),
            reviewed.record.version,
        );
        clearing = Some(tokio::spawn(async move {
            manager.clear_bearer(&agent, &id, version).await
        }));
        timeout(Duration::from_secs(1), session.close_entered.acquire())
            .await
            .unwrap()
            .unwrap()
            .forget();
        assert_eq!(fixture.credentials.deletes.load(Ordering::SeqCst), 0);
        assert!(fixture.manager.ready_descriptors(&fixture.agent).is_empty());
    })
    .catch_unwind()
    .await;
    fixture.manager.retire_agent(&fixture.agent);
    session.close_release.add_permits(8);
    let called = timeout(Duration::from_secs(2), calling)
        .await
        .unwrap()
        .unwrap();
    let cleared = if let Some(clearing) = clearing {
        Some(
            timeout(Duration::from_secs(2), clearing)
                .await
                .unwrap()
                .unwrap(),
        )
    } else {
        None
    };
    let stale_result = fixture
        .manager
        .invoke(stale, json!({"value":"violet"}), CancelSignal::new())
        .await;
    timeout(Duration::from_secs(1), fixture.manager.shutdown())
        .await
        .unwrap();
    assert_eq!(called.unwrap_err(), McpServiceError::OutcomeUnknown);
    if let Some(cleared) = cleared {
        assert!(cleared.unwrap().record.bearer_credential_ref.is_none());
    }
    assert_eq!(stale_result.unwrap_err(), McpServiceError::Revoked);
    assert_eq!(
        session.calls.load(Ordering::SeqCst),
        1,
        "no retry or stale post-clear dispatch after joins"
    );
    assert_eq!(fixture.factory.connects.load(Ordering::SeqCst), 1);
    assert_eq!(
        fixture.state.read().await.agents[&fixture.agent]
            .config()
            .tools,
        Some(vec![reviewed.record.reviewed_tools[0].tool_descriptor()])
    );
    if let Err(panic) = outcome {
        std::panic::resume_unwind(panic);
    }
}

#[tokio::test]
async fn uncertain_vault_save_and_failed_endpoint_delete_fail_closed_without_false_success() {
    let fixture = Fixture::new().await;
    let saved = saved_bearer_connection(&fixture).await;
    let enabled = enabled_connection(&fixture, &saved).await;
    fixture
        .credentials
        .uncertain_put
        .store(true, Ordering::SeqCst);
    let error = fixture
        .manager
        .set_bearer(
            &fixture.agent,
            &saved.record.id,
            enabled.record.version,
            McpBearerToken::parse("bearer-uncertain-secret".into()).unwrap(),
        )
        .await
        .unwrap_err();
    assert_eq!(error, McpServiceError::Unavailable);
    assert_eq!(
        fixture.credentials.deletes.load(Ordering::SeqCst),
        1,
        "compensate fresh orphan only"
    );
    assert_eq!(
        fixture
            .manager
            .get(&fixture.agent, &saved.record.id)
            .await
            .unwrap()
            .record,
        enabled.record
    );
    assert_eq!(
        fixture
            .manager
            .connect(&fixture.agent, &saved.record.id, enabled.record.version)
            .await
            .unwrap_err(),
        McpServiceError::Unavailable
    );
    fixture
        .credentials
        .fail_delete
        .store(true, Ordering::SeqCst);
    let error = fixture
        .manager
        .update(
            &fixture.agent,
            &saved.record.id,
            UpdateMcpConnection {
                expected_version: enabled.record.version,
                endpoint: Some("https://bearer.invalid/changed".into()),
                label: None,
                enabled: None,
            },
        )
        .await
        .unwrap_err();
    assert_eq!(error, McpServiceError::Unavailable);
    assert_eq!(
        fixture
            .manager
            .get(&fixture.agent, &saved.record.id)
            .await
            .unwrap()
            .record,
        enabled.record
    );
    assert_eq!(fixture.persisted().await.mcp_connections[0], enabled.record);
    assert_eq!(fixture.factory.connects.load(Ordering::SeqCst), 0);
    timeout(Duration::from_secs(1), fixture.manager.shutdown())
        .await
        .unwrap();
}

#[tokio::test]
async fn credential_change_joins_inflight_vault_read_before_mutating_or_dispatching() {
    use futures::FutureExt;
    let fixture = Fixture::new().await;
    let saved = saved_bearer_connection(&fixture).await;
    let enabled = enabled_connection(&fixture, &saved).await;
    let entered = Arc::new(Semaphore::new(0));
    let release = Arc::new(Semaphore::new(0));
    *fixture.credentials.read_gate.lock().unwrap() = Some((entered.clone(), release.clone()));
    let manager = fixture.manager.clone();
    let (agent, id, version) = (
        fixture.agent.clone(),
        saved.record.id.clone(),
        enabled.record.version,
    );
    let connecting = tokio::spawn(async move { manager.connect(&agent, &id, version).await });
    let mut changing = None;
    let outcome = std::panic::AssertUnwindSafe(async {
        timeout(Duration::from_secs(1), entered.acquire())
            .await
            .unwrap()
            .unwrap()
            .forget();
        let manager = fixture.manager.clone();
        let (agent, id) = (fixture.agent.clone(), saved.record.id.clone());
        changing = Some(tokio::spawn(async move {
            manager
                .set_bearer(
                    &agent,
                    &id,
                    version,
                    McpBearerToken::parse("bearer-replacement-secret".into()).unwrap(),
                )
                .await
        }));
        timeout(Duration::from_secs(1), async {
            while fixture
                .manager
                .get(&fixture.agent, &saved.record.id)
                .await
                .unwrap()
                .state
                == McpConnectionState::Connecting
            {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert_eq!(fixture.credentials.puts.load(Ordering::SeqCst), 1);
        assert_eq!(fixture.credentials.deletes.load(Ordering::SeqCst), 0);
        assert!(fixture.state.try_write().is_ok());
        assert_eq!(fixture.factory.connects.load(Ordering::SeqCst), 0);
    })
    .catch_unwind()
    .await;
    release.add_permits(8);
    let connected = timeout(Duration::from_secs(2), connecting)
        .await
        .unwrap()
        .unwrap();
    let changed = if let Some(changing) = changing {
        Some(
            timeout(Duration::from_secs(2), changing)
                .await
                .unwrap()
                .unwrap(),
        )
    } else {
        None
    };
    timeout(Duration::from_secs(1), fixture.manager.shutdown())
        .await
        .unwrap();
    assert!(connected.is_err());
    if let Some(changed) = changed {
        assert_eq!(changed.unwrap().record.version, version + 1);
    }
    assert_eq!(fixture.factory.connects.load(Ordering::SeqCst), 0);
    if let Err(panic) = outcome {
        std::panic::resume_unwind(panic);
    }
}

#[tokio::test]
async fn control_plane_failure_compensates_new_slot_and_uncertain_restore_stays_quiet() {
    use futures::FutureExt;
    for uncertain in [false, true] {
        let fixture = Fixture::new().await;
        let saved = saved_bearer_connection(&fixture).await;
        let enabled = enabled_connection(&fixture, &saved).await;
        let gate = if uncertain {
            Some(
                fixture
                    .state
                    .write()
                    .await
                    .install_test_control_plane_uncertain_save_gate(),
            )
        } else {
            let path = fixture.folder.join("unwritable.json");
            std::fs::create_dir(&path).unwrap();
            fixture.state.write().await.control_plane_store =
                Some(ControlPlaneStoreConfig::Json(path));
            None
        };
        let manager = fixture.manager.clone();
        let (agent, id, version) = (
            fixture.agent.clone(),
            saved.record.id.clone(),
            enabled.record.version,
        );
        let task = tokio::spawn(async move {
            manager
                .set_bearer(
                    &agent,
                    &id,
                    version,
                    McpBearerToken::parse("bearer-unpublished-secret".into()).unwrap(),
                )
                .await
        });
        let outcome = std::panic::AssertUnwindSafe(async {
            if let Some(gate) = &gate {
                timeout(Duration::from_secs(1), gate.entered.acquire())
                    .await
                    .unwrap()
                    .unwrap()
                    .forget();
                assert_eq!(
                    fixture
                        .manager
                        .get(&fixture.agent, &saved.record.id)
                        .await
                        .unwrap()
                        .record,
                    enabled.record
                );
                assert!(fixture.state.try_write().is_ok());
            }
        })
        .catch_unwind()
        .await;
        if let Some(gate) = &gate {
            gate.release.add_permits(1);
        }
        let result = timeout(Duration::from_secs(2), task)
            .await
            .unwrap()
            .unwrap();
        timeout(Duration::from_secs(1), fixture.manager.shutdown())
            .await
            .unwrap();
        assert_eq!(result.unwrap_err(), McpServiceError::Unavailable);
        assert_eq!(
            fixture.credentials.deletes.load(Ordering::SeqCst),
            2,
            "old slot invalidated; new orphan compensated"
        );
        let current = fixture
            .manager
            .get(&fixture.agent, &saved.record.id)
            .await
            .unwrap();
        assert_eq!(
            current.record.version,
            enabled.record.version + u64::from(uncertain)
        );
        fixture.state.write().await.control_plane_store = Some(ControlPlaneStoreConfig::Json(
            fixture.folder.join("control.json"),
        ));
        let snapshot = fixture.persisted().await;
        assert_eq!(snapshot.mcp_connections[0], current.record);
        let mut fresh = DaemonState::new();
        fresh.restore_control_plane_snapshot(snapshot).unwrap();
        let publication = fresh.mcp_publication.clone();
        let state = Arc::new(RwLock::new(fresh));
        let factory = Arc::new(FakeFactory::default());
        let manager = McpManager::with_credentials(
            Arc::downgrade(&state),
            Arc::new(Mutex::new(())),
            publication,
            factory.clone(),
            fixture.credentials.clone(),
        );
        assert_eq!(
            factory.connects.load(Ordering::SeqCst),
            0,
            "restoration alone is quiet"
        );
        let result = manager
            .connect(&fixture.agent, &saved.record.id, current.record.version)
            .await;
        timeout(Duration::from_secs(1), manager.shutdown())
            .await
            .unwrap();
        assert_eq!(result.unwrap_err(), McpServiceError::Unavailable);
        assert_eq!(
            factory.connects.load(Ordering::SeqCst),
            0,
            "missing secret never reaches transport"
        );
        if let Err(panic) = outcome {
            std::panic::resume_unwind(panic);
        }
    }
}

async fn credential_request(
    app: &axum::Router,
    method: &str,
    uri: &str,
    origin: &str,
    body: serde_json::Value,
) -> (axum::http::StatusCode, String, serde_json::Value) {
    use axum::body::{to_bytes, Body};
    use axum::http::Request;
    use tower::util::ServiceExt;
    let mut request = Request::builder()
        .method(method)
        .uri(uri)
        .header("host", "127.0.0.1:8080")
        .header("origin", origin)
        .header("content-type", "application/json");
    if origin == "http://localhost:4200" {
        request = crate::routes::owner_test_support::authenticate(request);
    }
    let response = timeout(
        Duration::from_secs(5),
        app.clone()
            .oneshot(request.body(Body::from(body.to_string())).unwrap()),
    )
    .await
    .expect("bounded owner request")
    .unwrap();
    let status = response.status();
    let cache = response
        .headers()
        .get("cache-control")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_owned();
    let bytes = to_bytes(response.into_body(), 64 * 1024).await.unwrap();
    // A missing route has an empty body; retain its status as the useful RED oracle.
    let body = serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null);
    (status, cache, body)
}

fn credential_uri(fixture: &Fixture, id: &str) -> String {
    format!(
        "/api/agents/{}/mcp-connections/{id}/credential",
        fixture.agent
    )
}

#[tokio::test]
async fn unconfigured_public_view_has_false_marker_without_private_reference() {
    let fixture = Fixture::new().await;
    let view = https_connection(&fixture).await;
    let app = crate::app::app_with_state_for_owner_test(
        fixture.state.clone(),
        crate::DaemonConfig::default(),
    );
    let uri = format!(
        "/api/agents/{}/mcp-connections/{}",
        fixture.agent, view.record.id
    );
    let (status, cache, body) =
        credential_request(&app, "GET", &uri, "http://localhost:4200", json!({})).await;
    assert_eq!(status, axum::http::StatusCode::OK);
    assert_eq!(cache, "no-store");
    assert_eq!(body["connection"]["hasBearerCredential"], false);
    assert!(body["connection"].get("bearerCredentialRef").is_none());
    assert!(body["connection"].get("bearerToken").is_none());
    assert_eq!(fixture.factory.connects.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn owner_credential_set_replace_clear_is_versioned_secret_free_and_quiet() {
    use axum::http::StatusCode;
    let fixture = Fixture::new().await;
    let view = https_connection(&fixture).await;
    let app = crate::app::app_with_state_for_owner_test(
        fixture.state.clone(),
        crate::DaemonConfig::default(),
    );
    let uri = credential_uri(&fixture, &view.record.id);
    for (expected, token) in [
        (1, "bearer-fixture-secret-one"),
        (2, "bearer-fixture-secret-two"),
    ] {
        let (status, cache, body) = credential_request(
            &app,
            "PUT",
            &uri,
            "http://localhost:4200",
            json!({"expectedVersion": expected, "bearerToken": token}),
        )
        .await;
        assert_eq!(
            status,
            StatusCode::OK,
            "explicit owner credential save must succeed"
        );
        assert_eq!(cache, "no-store");
        assert_eq!(body["connection"]["version"], expected + 1);
        assert_eq!(body["connection"]["hasBearerCredential"], true);
        assert!(body["connection"].get("bearerCredentialRef").is_none());
        assert!(body["connection"].get("bearerToken").is_none());
        assert!(!body.to_string().contains(token));
        let disk = std::fs::read_to_string(fixture.folder.join("control.json")).unwrap();
        assert!(!disk.contains("bearer-fixture-secret-"));
        let current = fixture
            .manager
            .get(&fixture.agent, &view.record.id)
            .await
            .unwrap();
        assert_eq!(current.record.version, expected + 1);
        assert_eq!(fixture.persisted().await.mcp_connections[0], current.record);
        assert!(!format!("{current:?}").contains(token));
    }
    let (status, cache, body) = credential_request(
        &app,
        "PUT",
        &uri,
        "http://localhost:4200",
        json!({"expectedVersion": 1, "bearerToken": "bearer-fixture-stale-secret"}),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(cache, "no-store");
    assert!(!body.to_string().contains("bearer-fixture-stale-secret"));
    let (status, cache, body) = credential_request(
        &app,
        "DELETE",
        &uri,
        "http://localhost:4200",
        json!({"expectedVersion": 3}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cache, "no-store");
    assert_eq!(body["connection"]["version"], 4);
    assert_eq!(body["connection"]["hasBearerCredential"], false);
    assert_eq!(
        fixture.factory.connects.load(Ordering::SeqCst),
        0,
        "credential operations must never connect or discover automatically"
    );
    assert!(fixture.state.read().await.agents[&fixture.agent]
        .config()
        .tools
        .is_none());
}

#[tokio::test]
async fn clear_absent_credential_is_a_checked_noop() {
    use axum::http::StatusCode;
    let fixture = Fixture::new().await;
    let view = https_connection(&fixture).await;
    let app = crate::app::app_with_state_for_owner_test(
        fixture.state.clone(),
        crate::DaemonConfig::default(),
    );
    let uri = credential_uri(&fixture, &view.record.id);
    let before = std::fs::read(fixture.folder.join("control.json")).unwrap();
    let (status, cache, body) = credential_request(
        &app,
        "DELETE",
        &uri,
        "http://localhost:4200",
        json!({"expectedVersion": 1}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cache, "no-store");
    assert_eq!(body["connection"]["version"], 1);
    assert_eq!(body["connection"]["hasBearerCredential"], false);
    assert_eq!(
        std::fs::read(fixture.folder.join("control.json")).unwrap(),
        before
    );
    let (status, _, _) = credential_request(
        &app,
        "DELETE",
        &uri,
        "http://localhost:4200",
        json!({"expectedVersion": 2}),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(fixture.factory.connects.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn credential_route_rejects_foreign_owner_invalid_body_and_oversize() {
    use axum::http::StatusCode;
    let fixture = Fixture::new().await;
    let view = https_connection(&fixture).await;
    let other = fixture
        .state
        .write()
        .await
        .create_agent(crate::sessions::test_support::agent_config("Other owner"))
        .unwrap()
        .state
        .id;
    let app = crate::app::app_with_state_for_owner_test(
        fixture.state.clone(),
        crate::DaemonConfig::default(),
    );
    let uri = credential_uri(&fixture, &view.record.id);
    let valid = json!({"expectedVersion": 1, "bearerToken": "bearer-fixture-secret"});
    let (status, _, _) =
        credential_request(&app, "PUT", &uri, "https://foreign.invalid", valid.clone()).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let foreign = format!(
        "/api/agents/{other}/mcp-connections/{}/credential",
        view.record.id
    );
    let (status, cache, body) =
        credential_request(&app, "PUT", &foreign, "http://localhost:4200", valid).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(cache, "no-store");
    assert!(!body.to_string().contains("bearer-fixture-secret"));
    for body in [
        json!({"expectedVersion": 1, "bearerToken": "ok", "headers": {}}),
        json!({"expectedVersion": 1, "bearerToken": null}),
        json!({"expectedVersion": 1, "bearerToken": ""}),
        json!({"expectedVersion": 1, "bearerToken": "bad\r\nheader"}),
        json!({"bearerToken": "ok"}),
    ] {
        let (status, cache, _) =
            credential_request(&app, "PUT", &uri, "http://localhost:4200", body).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(cache, "no-store");
    }
    let (status, cache, _) = credential_request(
        &app,
        "PUT",
        &uri,
        "http://localhost:4200",
        json!({"expectedVersion": 1, "bearerToken": "x".repeat(17 * 1024)}),
    )
    .await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(cache, "no-store");
    let (status, _, _) = credential_request(
        &app,
        "DELETE",
        &uri,
        "http://localhost:4200",
        json!({"expectedVersion": 1, "bearerToken": "forbidden"}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(
        fixture
            .manager
            .get(&fixture.agent, &view.record.id)
            .await
            .unwrap()
            .record,
        view.record
    );
    assert_eq!(fixture.factory.connects.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn bearer_set_refuses_stdio_without_transport_dispatch() {
    use axum::http::StatusCode;
    let fixture = Fixture::new().await;
    let stdio = fixture
        .manager
        .create_stdio(
            &fixture.agent,
            "Synthetic stdio".into(),
            McpStdioSpec {
                executable: std::env::current_exe()
                    .unwrap()
                    .to_string_lossy()
                    .into_owned(),
                args: vec![],
            },
        )
        .await
        .unwrap();
    let app = crate::app::app_with_state_for_owner_test(
        fixture.state.clone(),
        crate::DaemonConfig::default(),
    );
    for view in [stdio] {
        let (status, cache, _) = credential_request(
            &app,
            "PUT",
            &credential_uri(&fixture, &view.record.id),
            "http://localhost:4200",
            json!({"expectedVersion": 1, "bearerToken": "bearer-fixture-secret"}),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(cache, "no-store");
        assert_eq!(
            fixture
                .manager
                .get(&fixture.agent, &view.record.id)
                .await
                .unwrap()
                .record,
            view.record
        );
    }
    assert_eq!(fixture.factory.connects.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn local_http_bearer_saves_restores_and_connects_with_bound_credentials() {
    let fixture = Fixture::new().await;
    let view = fixture
        .manager
        .create(
            &fixture.agent,
            CreateMcpConnection {
                label: "Local bearer".into(),
                endpoint: "http://localhost:5173/mcp".into(),
            },
        )
        .await
        .unwrap();
    assert_eq!(view.record.endpoint, "http://localhost:5173/mcp");
    let app = crate::app::app_with_state_for_owner_test(
        fixture.state.clone(),
        crate::DaemonConfig::default(),
    );
    let (status, cache, body) = credential_request(
        &app,
        "PUT",
        &credential_uri(&fixture, &view.record.id),
        "http://localhost:4200",
        json!({"expectedVersion":1,"bearerToken":"local-synthetic-secret"}),
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::OK);
    assert_eq!(cache, "no-store");
    assert_eq!(body["connection"]["hasBearerCredential"], true);
    assert!(!body.to_string().contains("local-synthetic-secret"));
    let saved = fixture
        .manager
        .get(&fixture.agent, &view.record.id)
        .await
        .unwrap();
    assert_eq!(fixture.persisted().await.mcp_connections[0], saved.record);
    let enabled = enabled_connection(&fixture, &saved).await;
    let snapshot = fixture.persisted().await;
    fixture.manager.shutdown().await;
    let mut fresh = DaemonState::new();
    fresh.restore_control_plane_snapshot(snapshot).unwrap();
    fresh.control_plane_store = Some(ControlPlaneStoreConfig::Json(
        fixture.folder.join("control.json"),
    ));
    let publication = fresh.mcp_publication.clone();
    let state = Arc::new(RwLock::new(fresh));
    let factory = Arc::new(FakeFactory::default());
    let manager = McpManager::with_credentials(
        Arc::downgrade(&state),
        Arc::new(Mutex::new(())),
        publication,
        factory.clone(),
        fixture.credentials.clone(),
    );
    assert_eq!(
        factory.connects.load(Ordering::SeqCst),
        0,
        "restart must remain disconnected"
    );
    manager
        .connect(&fixture.agent, &view.record.id, enabled.record.version)
        .await
        .unwrap();
    {
        let launches = factory.bearer_launches.lock().unwrap();
        assert_eq!(launches.len(), 1);
        assert_eq!(launches[0].0, saved.record.endpoint);
        assert_eq!(launches[0].1.expose(), "local-synthetic-secret");
    }
    manager.shutdown().await;
}

#[tokio::test]
async fn actual_owner_router_grants_one_exact_reviewed_alias() {
    use axum::body::{to_bytes, Body};
    use axum::http::{Request, StatusCode};
    use tower::util::ServiceExt;

    let fixture = Fixture::new().await;
    let reviewed = fixture.reviewed().await;
    let tool = &reviewed.record.reviewed_tools[0];
    assert!(fixture.state.read().await.agents[&fixture.agent]
        .config()
        .tools
        .is_none());
    fixture.state.write().await.mcp_manager = Some(fixture.manager.clone());
    let app = crate::app::app_with_state_for_owner_test(
        fixture.state.clone(),
        crate::DaemonConfig::default(),
    );
    let response = app
        .oneshot(
            crate::routes::owner_test_support::authenticate(
                Request::builder()
                    .method("PATCH")
                    .uri(format!(
                        "/api/agents/{}/mcp-connections/{}/grants/{}",
                        fixture.agent, reviewed.record.id, tool.alias
                    ))
                    .header("host", "127.0.0.1:8080")
                    .header("origin", "http://localhost:4200")
                    .header("content-type", "application/json"),
            )
            .body(Body::from(
                json!({"expectedVersion":reviewed.record.version,
            "descriptorDigest":tool.descriptor.descriptor_digest,"granted":true})
                .to_string(),
            ))
            .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        response.status(),
        StatusCode::OK,
        "the owner must be able to grant the exact reviewed alias through the narrow route"
    );
    assert_eq!(response.headers()["cache-control"], "no-store");
    let bytes = to_bytes(response.into_body(), 64 * 1024).await.unwrap();
    let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(body["granted"], true);
    assert_eq!(body["toolNames"], json!([tool.alias]));
    assert_eq!(body["connection"]["id"], reviewed.record.id);
    assert_eq!(body["connection"]["version"], reviewed.record.version + 1);
    assert_eq!(
        fixture.state.read().await.agents[&fixture.agent]
            .config()
            .tools,
        Some(vec![tool.tool_descriptor()])
    );
    assert_eq!(fixture.factory.connects.load(Ordering::SeqCst), 1);
    let session = fixture.factory.sessions.lock().unwrap()[0].clone();
    assert_eq!(session.discoveries.load(Ordering::SeqCst), 1);
    assert_eq!(
        session.calls.load(Ordering::SeqCst),
        0,
        "granting an alias must not invoke a remote tool"
    );
    fixture.manager.shutdown().await;
}

#[tokio::test]
async fn grants_preserve_current_unrelated_descriptors_noops_and_none_semantics() {
    let fixture = Fixture::new().await;
    let first = fixture.reviewed().await;
    let second = fixture.reviewed().await;
    let native = crate::tools::ToolRegistry::new()
        .resolve_descriptors(["read_file", "write_file"])
        .unwrap();
    let unrelated = vec![
        native[0].clone(),
        second.record.reviewed_tools[0].tool_descriptor(),
        native[1].clone(),
    ];
    {
        let mut state = fixture.state.write().await;
        let runtime = state.agents.get_mut(&fixture.agent).unwrap();
        let mut config = runtime.config().clone();
        config.tools = Some(unrelated.clone());
        runtime.replace_config(config);
    }
    let added = fixture.grant(&first, true).await.unwrap();
    assert_eq!(added.connection.record.version, first.record.version + 1);
    let mut expected = unrelated.clone();
    expected.push(first.record.reviewed_tools[0].tool_descriptor());
    assert_eq!(
        fixture.state.read().await.agents[&fixture.agent]
            .config()
            .tools,
        Some(expected.clone())
    );
    let repeat = fixture.grant(&added.connection, true).await.unwrap();
    assert_eq!(repeat.connection.record, added.connection.record);
    let removed = fixture.grant(&repeat.connection, false).await.unwrap();
    assert_eq!(
        removed.connection.record.version,
        added.connection.record.version + 1
    );
    assert_eq!(
        fixture.state.read().await.agents[&fixture.agent]
            .config()
            .tools,
        Some(unrelated)
    );
    assert_eq!(
        fixture
            .manager
            .get(&fixture.agent, &second.record.id)
            .await
            .unwrap()
            .record,
        second.record
    );
    assert_eq!(fixture.factory.connects.load(Ordering::SeqCst), 2);
    assert!(fixture
        .factory
        .sessions
        .lock()
        .unwrap()
        .iter()
        .all(|session| session.calls.load(Ordering::SeqCst) == 0));
    fixture.manager.shutdown().await;

    let fixture = Fixture::new().await;
    let reviewed = fixture.reviewed().await;
    let absent = fixture.grant(&reviewed, false).await.unwrap();
    assert_eq!(absent.connection.record.version, reviewed.record.version);
    assert!(fixture.state.read().await.agents[&fixture.agent]
        .config()
        .tools
        .is_none());
    let added = fixture.grant(&reviewed, true).await.unwrap();
    let removed = fixture.grant(&added.connection, false).await.unwrap();
    assert_eq!(
        fixture.state.read().await.agents[&fixture.agent]
            .config()
            .tools,
        Some(vec![])
    );
    assert_eq!(
        fixture
            .grant(&removed.connection, false)
            .await
            .unwrap()
            .connection
            .record,
        removed.connection.record
    );
    fixture.manager.shutdown().await;
}

async fn grant_request(
    app: &axum::Router,
    uri: &str,
    origin: Option<&str>,
    body: serde_json::Value,
) -> (axum::http::StatusCode, String, serde_json::Value) {
    use axum::body::{to_bytes, Body};
    use axum::http::Request;
    use tower::util::ServiceExt;
    let mut request = Request::builder()
        .method("PATCH")
        .uri(uri)
        .header("host", "127.0.0.1:8080")
        .header("content-type", "application/json");
    if let Some(origin) = origin {
        request = request.header("origin", origin);
        if origin == "http://localhost:4200" {
            request = crate::routes::owner_test_support::authenticate(request);
        }
    }
    let response = app
        .clone()
        .oneshot(request.body(Body::from(body.to_string())).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let cache = response
        .headers()
        .get("cache-control")
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_owned();
    let bytes = to_bytes(response.into_body(), 64 * 1024).await.unwrap();
    (
        status,
        cache,
        serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null),
    )
}

#[tokio::test]
async fn grant_http_rejects_unauthorized_stale_foreign_helper_and_non_strict_inputs() {
    use axum::http::StatusCode;
    let fixture = Fixture::new().await;
    let view = fixture.reviewed().await;
    let tool = &view.record.reviewed_tools[0];
    let (foreign, helper) = {
        let mut state = fixture.state.write().await;
        let foreign = state
            .create_agent(crate::sessions::test_support::agent_config("Foreign owner"))
            .unwrap()
            .state
            .id;
        let mut config = crate::sessions::test_support::agent_config("Helper owner");
        config.settings = Some(anima_core::AgentSettings::default());
        config.settings.as_mut().unwrap().additional.insert(
            "workspaceRole".into(),
            anima_core::DataValue::String("helper".into()),
        );
        let helper = state.create_agent(config).unwrap().state.id;
        state.mcp_manager = Some(fixture.manager.clone());
        (foreign, helper)
    };
    let app = crate::app::app_with_state_for_owner_test(
        fixture.state.clone(),
        crate::DaemonConfig::default(),
    );
    let path = format!(
        "/api/agents/{}/mcp-connections/{}/grants/{}",
        fixture.agent, view.record.id, tool.alias
    );
    let valid = json!({"expectedVersion":view.record.version,"descriptorDigest":tool.descriptor.descriptor_digest,"granted":true});
    for origin in [None, Some("https://foreign.invalid")] {
        let (status, cache, _) = grant_request(&app, &path, origin, valid.clone()).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(cache, "no-store");
    }
    for body in [
        json!({"expectedVersion":view.record.version,"descriptorDigest":tool.descriptor.descriptor_digest}),
        json!({"expectedVersion":null,"descriptorDigest":tool.descriptor.descriptor_digest,"granted":true}),
        json!({"expectedVersion":view.record.version,"descriptorDigest":tool.descriptor.descriptor_digest,"granted":null}),
        json!({"expectedVersion":view.record.version,"descriptorDigest":null,"granted":true}),
        json!({"expectedVersion":view.record.version,"descriptorDigest":tool.descriptor.descriptor_digest,"granted":true,"tools":[]}),
    ] {
        let (status, cache, _) =
            grant_request(&app, &path, Some("http://localhost:4200"), body).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(cache, "no-store");
    }
    for body in [
        json!({"expectedVersion":view.record.version-1,"descriptorDigest":tool.descriptor.descriptor_digest,"granted":true}),
        json!({"expectedVersion":view.record.version,"descriptorDigest":"sha256:wrong","granted":true}),
    ] {
        assert_eq!(
            grant_request(&app, &path, Some("http://localhost:4200"), body)
                .await
                .0,
            StatusCode::CONFLICT
        );
    }
    for agent in [&foreign, &helper] {
        let uri = format!(
            "/api/agents/{agent}/mcp-connections/{}/grants/{}",
            view.record.id, tool.alias
        );
        assert_eq!(
            grant_request(&app, &uri, Some("http://localhost:4200"), valid.clone())
                .await
                .0,
            StatusCode::NOT_FOUND
        );
    }
    let uri = format!(
        "/api/agents/{}/mcp-connections/{}/grants/unreviewed",
        fixture.agent, view.record.id
    );
    assert_eq!(
        grant_request(&app, &uri, Some("http://localhost:4200"), valid)
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    assert!(fixture.state.read().await.agents[&fixture.agent]
        .config()
        .tools
        .is_none());
    assert_eq!(
        fixture
            .manager
            .get(&fixture.agent, &view.record.id)
            .await
            .unwrap()
            .record,
        view.record
    );
    use tower::util::ServiceExt;
    let response = app
        .clone()
        .oneshot(
            axum::http::Request::builder()
                .uri("/openapi.json")
                .body(axum::body::Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = axum::body::to_bytes(response.into_body(), 2 * 1024 * 1024)
        .await
        .unwrap();
    let value: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert!(value["paths"]
        ["/api/agents/{agent_id}/mcp-connections/{connection_id}/grants/{alias}"]["patch"]
        .is_object());
    fixture.manager.shutdown().await;
}

#[tokio::test]
async fn grant_precommit_failure_keeps_state_and_uncertainty_publishes_fail_closed() {
    let fixture = Fixture::new().await;
    let reviewed = fixture.reviewed().await;
    let previous = std::fs::read(fixture.folder.join("control.json")).unwrap();
    let invalid = fixture.folder.join("unwritable.json");
    std::fs::create_dir(&invalid).unwrap();
    fixture.state.write().await.control_plane_store = Some(ControlPlaneStoreConfig::Json(invalid));
    assert_eq!(
        fixture.grant(&reviewed, true).await.unwrap_err(),
        McpServiceError::Unavailable
    );
    assert!(fixture.state.read().await.agents[&fixture.agent]
        .config()
        .tools
        .is_none());
    assert_eq!(
        fixture
            .manager
            .get(&fixture.agent, &reviewed.record.id)
            .await
            .unwrap()
            .record,
        reviewed.record
    );
    assert_eq!(fixture.manager.ready_descriptors(&fixture.agent).len(), 1);
    assert_eq!(
        std::fs::read(fixture.folder.join("control.json")).unwrap(),
        previous
    );
    fixture.state.write().await.control_plane_store = Some(ControlPlaneStoreConfig::Json(
        fixture.folder.join("control.json"),
    ));
    fixture.grant(&reviewed, true).await.unwrap();
    fixture.manager.shutdown().await;

    let fixture = Fixture::new().await;
    let reviewed = fixture.reviewed().await;
    let gate = fixture
        .state
        .write()
        .await
        .install_test_control_plane_uncertain_save_gate();
    let manager = fixture.manager.clone();
    let agent = fixture.agent.clone();
    let row = reviewed.clone();
    let pending = tokio::spawn(async move {
        manager
            .set_grant(
                &agent,
                &row.record.id,
                &row.record.reviewed_tools[0].alias,
                McpGrantInput {
                    expected_version: row.record.version,
                    descriptor_digest: row.record.reviewed_tools[0]
                        .descriptor
                        .descriptor_digest
                        .clone(),
                    granted: true,
                },
            )
            .await
    });
    timeout(Duration::from_secs(1), gate.entered.acquire())
        .await
        .unwrap()
        .unwrap()
        .forget();
    assert!(fixture.state.read().await.agents[&fixture.agent]
        .config()
        .tools
        .is_none());
    assert_eq!(
        fixture
            .manager
            .get(&fixture.agent, &reviewed.record.id)
            .await
            .unwrap()
            .record
            .version,
        reviewed.record.version
    );
    gate.release.add_permits(1);
    assert_eq!(
        timeout(Duration::from_secs(1), pending)
            .await
            .unwrap()
            .unwrap()
            .unwrap_err(),
        McpServiceError::Unavailable
    );
    let alias = &reviewed.record.reviewed_tools[0].alias;
    assert!(fixture.state.read().await.agents[&fixture.agent]
        .config()
        .allows_tool(alias));
    assert_eq!(
        fixture
            .manager
            .get(&fixture.agent, &reviewed.record.id)
            .await
            .unwrap()
            .record
            .version,
        reviewed.record.version + 1
    );
    assert!(fixture.manager.ready_descriptors(&fixture.agent).is_empty());
    let persisted = fixture.persisted().await;
    assert!(persisted
        .agents
        .iter()
        .find(|agent| agent.state.id == fixture.agent)
        .unwrap()
        .state
        .config
        .allows_tool(alias));
    let mut restarted = DaemonState::new();
    restarted.restore_control_plane_snapshot(persisted).unwrap();
    assert!(restarted.agents[&fixture.agent].config().allows_tool(alias));
    assert!(restarted.mcp_publication.read().unwrap().live.is_empty());
    assert_eq!(restarted.mcp_publication.read().unwrap().known.len(), 1);
    fixture.manager.shutdown().await;
}

#[tokio::test]
async fn dropped_grant_caller_still_settles_after_ack_without_staged_publication() {
    let fixture = Fixture::new().await;
    let reviewed = fixture.reviewed().await;
    let gate = fixture
        .state
        .write()
        .await
        .install_test_control_plane_save_gate(false);
    let manager = fixture.manager.clone();
    let agent = fixture.agent.clone();
    let row = reviewed.clone();
    let pending = tokio::spawn(async move {
        manager
            .set_grant(
                &agent,
                &row.record.id,
                &row.record.reviewed_tools[0].alias,
                McpGrantInput {
                    expected_version: row.record.version,
                    descriptor_digest: row.record.reviewed_tools[0]
                        .descriptor
                        .descriptor_digest
                        .clone(),
                    granted: true,
                },
            )
            .await
    });
    timeout(Duration::from_secs(1), gate.entered.acquire())
        .await
        .unwrap()
        .unwrap()
        .forget();
    assert!(fixture.state.read().await.agents[&fixture.agent]
        .config()
        .tools
        .is_none());
    assert_eq!(
        fixture
            .manager
            .get(&fixture.agent, &reviewed.record.id)
            .await
            .unwrap()
            .record,
        reviewed.record
    );
    pending.abort();
    let _ = pending.await;
    gate.release.add_permits(1);
    timeout(Duration::from_secs(1), async {
        loop {
            if fixture.state.read().await.agents[&fixture.agent]
                .config()
                .allows_tool(&reviewed.record.reviewed_tools[0].alias)
            {
                break;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    assert_eq!(
        fixture.persisted().await.mcp_connections[0].version,
        reviewed.record.version + 1
    );
    assert_eq!(
        fixture.factory.sessions.lock().unwrap()[0]
            .calls
            .load(Ordering::SeqCst),
        0
    );
    fixture.manager.shutdown().await;
}

#[tokio::test]
async fn ordered_grant_projection_survives_newer_stale_snapshots_and_opposite_connections() {
    let fixture = Fixture::new().await;
    let first = fixture.reviewed().await;
    let second = fixture.reviewed().await;
    let native = crate::tools::ToolRegistry::new()
        .resolve_descriptors(["read_file"])
        .unwrap()
        .remove(0);
    let a = first.record.reviewed_tools[0].tool_descriptor();
    let b = second.record.reviewed_tools[0].tool_descriptor();
    let (candidate, ordinary) = {
        let mut state = fixture.state.write().await;
        let mut rows = state.mcp_registry.snapshot();
        rows.iter_mut()
            .find(|row| row.id == first.record.id)
            .unwrap()
            .version += 1;
        let candidate = state
            .control_plane_persist_request()
            .with_mcp_grant_candidate(rows, &fixture.agent, Some(vec![native.clone(), a.clone()]))
            .unwrap();
        let runtime = state.agents.get_mut(&fixture.agent).unwrap();
        let mut config = runtime.config().clone();
        config.tools = Some(vec![native.clone()]);
        runtime.replace_config(config);
        let ordinary = state.control_plane_persist_request();
        (candidate, ordinary)
    };
    candidate.save_mcp_candidate().await.unwrap();
    ordinary.save().await.unwrap();
    assert_eq!(
        fixture
            .persisted()
            .await
            .agents
            .iter()
            .find(|row| row.state.id == fixture.agent)
            .unwrap()
            .state
            .config
            .tools,
        Some(vec![native.clone(), a.clone()])
    );
    // Publish the first settled grant, then admit opposite edits on distinct
    // connections. The newer ordinary snapshot still observes both old versions.
    let (candidate, ordinary) = {
        let mut state = fixture.state.write().await;
        state
            .mcp_registry
            .connections
            .get_mut(&first.record.id)
            .unwrap()
            .version += 1;
        let runtime = state.agents.get_mut(&fixture.agent).unwrap();
        let mut config = runtime.config().clone();
        config.tools = Some(vec![native.clone(), a.clone()]);
        runtime.replace_config(config);
        let mut rows = state.mcp_registry.snapshot();
        rows.iter_mut()
            .find(|row| row.id == first.record.id)
            .unwrap()
            .version += 1;
        rows.iter_mut()
            .find(|row| row.id == second.record.id)
            .unwrap()
            .version += 1;
        let candidate = state
            .control_plane_persist_request()
            .with_mcp_grant_candidate(rows, &fixture.agent, Some(vec![native.clone(), b.clone()]))
            .unwrap();
        let ordinary = state.control_plane_persist_request();
        (candidate, ordinary)
    };
    candidate.save_mcp_candidate().await.unwrap();
    ordinary.save().await.unwrap();
    let persisted = fixture.persisted().await;
    assert_eq!(
        persisted
            .agents
            .iter()
            .find(|row| row.state.id == fixture.agent)
            .unwrap()
            .state
            .config
            .tools,
        Some(vec![native.clone(), b.clone()])
    );
    assert_eq!(
        persisted
            .mcp_connections
            .iter()
            .find(|row| row.id == first.record.id)
            .unwrap()
            .version,
        first.record.version + 2
    );
    assert_eq!(
        persisted
            .mcp_connections
            .iter()
            .find(|row| row.id == second.record.id)
            .unwrap()
            .version,
        second.record.version + 1
    );
    let (candidate, ordinary) = {
        let mut state = fixture.state.write().await;
        state.mcp_registry = McpRegistry::restored(
            persisted.mcp_connections,
            &HashSet::from([fixture.agent.clone()]),
        )
        .unwrap();
        let runtime = state.agents.get_mut(&fixture.agent).unwrap();
        let mut config = runtime.config().clone();
        config.tools = Some(vec![native.clone(), b.clone()]);
        runtime.replace_config(config);
        let mut rows = state.mcp_registry.snapshot();
        rows.iter_mut()
            .find(|row| row.id == second.record.id)
            .unwrap()
            .version += 1;
        let candidate = state
            .control_plane_persist_request()
            .with_mcp_grant_candidate(rows, &fixture.agent, Some(vec![native.clone()]))
            .unwrap();
        // A current-version intentional first-connection grant survives while
        // the second connection's older snapshot receives its acknowledged revoke.
        let runtime = state.agents.get_mut(&fixture.agent).unwrap();
        let mut config = runtime.config().clone();
        config.tools = Some(vec![native.clone(), a.clone(), b.clone()]);
        runtime.replace_config(config);
        let ordinary = state.control_plane_persist_request();
        (candidate, ordinary)
    };
    candidate.save_mcp_candidate().await.unwrap();
    ordinary.save().await.unwrap();
    assert_eq!(
        fixture
            .persisted()
            .await
            .agents
            .iter()
            .find(|row| row.state.id == fixture.agent)
            .unwrap()
            .state
            .config
            .tools,
        Some(vec![native, a])
    );
    fixture.manager.shutdown().await;
}

#[tokio::test]
async fn current_version_generic_settings_revoke_remains_authoritative() {
    let fixture = Fixture::new().await;
    let first = fixture.reviewed().await;
    let second = fixture.reviewed().await;
    let first = fixture.grant(&first, true).await.unwrap().connection;
    let second = fixture.grant(&second, true).await.unwrap().connection;
    fixture.state.write().await.mcp_manager = Some(fixture.manager.clone());
    let app = crate::app::app_with_state_for_owner_test(
        fixture.state.clone(),
        crate::DaemonConfig::default(),
    );
    assert_eq!(
        grant_request(
            &app,
            &format!("/api/agents/{}", fixture.agent),
            Some("http://localhost:4200"),
            json!({"tools":["read_file"]})
        )
        .await
        .0,
        axum::http::StatusCode::OK
    );
    let native = crate::tools::ToolRegistry::new()
        .resolve_descriptors(["read_file"])
        .unwrap();
    assert_eq!(
        fixture.state.read().await.agents[&fixture.agent]
            .config()
            .tools,
        Some(native.clone())
    );
    assert_eq!(
        fixture
            .persisted()
            .await
            .agents
            .iter()
            .find(|row| row.state.id == fixture.agent)
            .unwrap()
            .state
            .config
            .tools,
        Some(native.clone())
    );
    assert_eq!(
        fixture
            .manager
            .get(&fixture.agent, &first.record.id)
            .await
            .unwrap()
            .record
            .version,
        first.record.version
    );
    assert_eq!(
        fixture
            .manager
            .get(&fixture.agent, &second.record.id)
            .await
            .unwrap()
            .record
            .version,
        second.record.version
    );
    let readded = fixture.grant(&second, true).await.unwrap();
    assert!(!fixture.state.read().await.agents[&fixture.agent]
        .config()
        .allows_tool(&first.record.reviewed_tools[0].alias));
    let mut expected = native;
    expected.push(second.record.reviewed_tools[0].tool_descriptor());
    assert_eq!(
        fixture.state.read().await.agents[&fixture.agent]
            .config()
            .tools,
        Some(expected)
    );
    assert_eq!(readded.connection.record.version, second.record.version + 1);
    fixture.manager.shutdown().await;
}

#[tokio::test]
async fn deleted_connection_projection_cannot_restore_grants_and_restart_stays_disconnected() {
    let fixture = Fixture::new().await;
    let reviewed = fixture.reviewed().await;
    let granted = fixture.grant(&reviewed, true).await.unwrap().connection;
    let gate = fixture
        .state
        .write()
        .await
        .install_test_control_plane_save_gate(false);
    let manager = fixture.manager.clone();
    let agent = fixture.agent.clone();
    let id = granted.record.id.clone();
    let version = granted.record.version;
    let pending = tokio::spawn(async move { manager.delete(&agent, &id, version).await });
    timeout(Duration::from_secs(1), gate.entered.acquire())
        .await
        .unwrap()
        .unwrap()
        .forget();
    let ordinary = fixture.state.write().await.control_plane_persist_request();
    gate.release.add_permits(1);
    timeout(Duration::from_secs(1), pending)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    ordinary.save().await.unwrap();
    let persisted = fixture.persisted().await;
    assert!(persisted.mcp_connections.is_empty());
    assert!(!persisted
        .agents
        .iter()
        .find(|row| row.state.id == fixture.agent)
        .unwrap()
        .state
        .config
        .allows_tool(&granted.record.reviewed_tools[0].alias));
    let mut restarted = DaemonState::new();
    restarted.restore_control_plane_snapshot(persisted).unwrap();
    assert!(restarted.mcp_publication.read().unwrap().known.is_empty());
    assert!(restarted.mcp_publication.read().unwrap().live.is_empty());
    assert_eq!(
        fixture.factory.sessions.lock().unwrap()[0]
            .calls
            .load(Ordering::SeqCst),
        0
    );
    fixture.manager.shutdown().await;
}

#[tokio::test]
async fn active_call_revoke_fences_epoch_and_retains_physical_permit_until_close() {
    let fixture = Fixture::new().await;
    fixture.factory.hold_calls.store(true, Ordering::SeqCst);
    let reviewed = fixture.reviewed().await;
    let granted = fixture.grant(&reviewed, true).await.unwrap().connection;
    let stamp = fixture.grant_and_stamp(&granted).await;
    let stale_stamp = stamp.clone();
    let session = fixture.factory.sessions.lock().unwrap()[0].clone();
    session.hold_close.store(true, Ordering::SeqCst);
    let manager = fixture.manager.clone();
    let pending = tokio::spawn(async move {
        manager
            .invoke(stamp, json!({"value":"violet"}), CancelSignal::new())
            .await
    });
    timeout(Duration::from_secs(1), session.entered.acquire())
        .await
        .unwrap()
        .unwrap()
        .forget();
    let revoked = fixture.grant(&granted, false).await.unwrap();
    assert!(!revoked.granted);
    assert!(revoked.connection.physical_calls_active);
    assert!(!fixture.state.read().await.agents[&fixture.agent]
        .config()
        .allows_tool(&granted.record.reviewed_tools[0].alias));
    assert_eq!(
        timeout(Duration::from_secs(1), pending)
            .await
            .unwrap()
            .unwrap()
            .unwrap_err(),
        McpServiceError::OutcomeUnknown
    );
    assert!(fixture
        .manager
        .invoke(stale_stamp, json!({"value":"violet"}), CancelSignal::new())
        .await
        .is_err());
    assert_eq!(session.calls.load(Ordering::SeqCst), 1);
    assert!(
        fixture
            .manager
            .get(&fixture.agent, &granted.record.id)
            .await
            .unwrap()
            .physical_calls_active
    );
    session.close_release.add_permits(1);
    timeout(Duration::from_secs(1), async {
        loop {
            if !fixture
                .manager
                .get(&fixture.agent, &granted.record.id)
                .await
                .unwrap()
                .physical_calls_active
            {
                break;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    fixture.manager.shutdown().await;
}

#[test]
fn reviewed_records_round_trip_validate_and_restore_only_known_ordinary_owners() {
    let id = uuid::Uuid::new_v4().to_string();
    let descriptor = candidate();
    let row = McpConnectionRecord {
        id: id.clone(),
        agent_id: "owner".into(),
        label: "Own".into(),
        endpoint: "https://example.com/mcp".into(),
        stdio: None,
        bearer_credential_ref: None,
        oauth_credential_ref: None,
        enabled: true,
        version: 3,
        reviewed_tools: vec![ReviewedMcpTool {
            alias: alias_for(&id, &descriptor.descriptor_digest).unwrap(),
            descriptor,
        }],
    };
    let encoded = serde_json::to_value(&row).unwrap();
    assert!(
        encoded.get("stdio").is_none(),
        "legacy HTTP rows keep their serialized shape"
    );
    assert!(encoded.get("bearerCredentialRef").is_none());
    assert!(encoded["reviewedTools"][0]["descriptor"].is_object());
    let decoded: McpConnectionRecord = serde_json::from_value(encoded).unwrap();
    assert_eq!(row, decoded);
    let registry =
        McpRegistry::restored(vec![decoded.clone()], &HashSet::from(["owner".into()])).unwrap();
    let published = registry.published();
    assert_eq!(published.read().unwrap().known.len(), 1);
    assert!(published.read().unwrap().live.is_empty());
    assert!(McpRegistry::restored(vec![decoded.clone()], &HashSet::new()).is_err());
    let mut forged = decoded;
    forged.reviewed_tools[0].descriptor.description = "Changed without review".into();
    assert!(McpRegistry::validate(&[forged]).is_err());
}

#[test]
fn anonymous_endpoint_and_optional_patch_fields_are_strict() {
    for endpoint in [
        "http://localhost.evil.test/mcp",
        "http://localhost./mcp",
        "http://192.168.1.2/mcp",
        "http://example.com/mcp",
        "http://0.0.0.0/mcp",
        "http://2130706433/mcp",
        "http://0x7f000001/mcp",
        "http://127.1/mcp",
        "https://user:secret@example.com/mcp",
        "https://example.com/mcp?token=secret",
        "https://example.com/mcp#fragment",
        "file:///mcp",
    ] {
        assert_eq!(
            normalized_endpoint(endpoint).unwrap_err(),
            McpServiceError::InvalidRequest
        );
    }
    assert_eq!(
        normalized_endpoint("http://localhost:5173/mcp").unwrap(),
        "http://localhost:5173/mcp"
    );
    assert!(normalized_endpoint("http://[::1]:1234/mcp").is_ok());
    assert!(normalized_endpoint("https://example.com/mcp").is_ok());
    assert!(serde_json::from_value::<UpdateMcpConnection>(
        json!({"expectedVersion":1,"label":"good","enabled":null})
    )
    .is_err());
    assert!(serde_json::from_value::<ReviewMcpTool>(
        json!({"expectedVersion":1,"candidateDigest":"old"})
    )
    .is_err());
}

#[tokio::test]
async fn configuration_discovery_review_are_separate_from_grant_and_call() {
    let fixture = Fixture::new().await;
    let view = fixture.create().await;
    assert_eq!(view.record.version, 1);
    assert!(!view.record.enabled);
    assert_eq!(view.state, McpConnectionState::Disconnected);
    assert_eq!(fixture.factory.connects.load(Ordering::SeqCst), 0);
    assert_eq!(
        fixture
            .manager
            .connect(&fixture.agent, &view.record.id, 1)
            .await
            .unwrap_err(),
        McpServiceError::Conflict
    );
    let view = fixture.reviewed().await;
    assert_eq!(view.state, McpConnectionState::Ready);
    assert_eq!(view.record.reviewed_tools.len(), 1);
    assert!(fixture.state.read().await.agents[&fixture.agent]
        .config()
        .tools
        .is_none());
    let session = fixture.factory.sessions.lock().unwrap()[0].clone();
    assert_eq!(session.calls.load(Ordering::SeqCst), 0);
    let duplicate = fixture
        .manager
        .review(
            &fixture.agent,
            &view.record.id,
            ReviewMcpTool {
                expected_version: view.record.version,
                discovery_id: view.discovery_id.clone().unwrap(),
                descriptor_digest: view.record.reviewed_tools[0]
                    .descriptor
                    .descriptor_digest
                    .clone(),
            },
        )
        .await
        .unwrap();
    assert_eq!(duplicate.record.version, view.record.version);
    assert_eq!(
        fixture
            .manager
            .review(
                &fixture.agent,
                &view.record.id,
                ReviewMcpTool {
                    expected_version: 2,
                    discovery_id: view.discovery_id.clone().unwrap(),
                    descriptor_digest: view.record.reviewed_tools[0]
                        .descriptor
                        .descriptor_digest
                        .clone()
                }
            )
            .await
            .unwrap_err(),
        McpServiceError::Conflict
    );
    let stamp = fixture.grant_and_stamp(&view).await;
    let content = fixture
        .manager
        .invoke(stamp, json!({"value":"violet"}), CancelSignal::new())
        .await
        .unwrap();
    let result: serde_json::Value = serde_json::from_str(&content.text).unwrap();
    assert_eq!(result["textBlocks"][0], "synthetic violet record");
    assert_eq!(session.calls.load(Ordering::SeqCst), 1);
    fixture
        .manager
        .disconnect(&fixture.agent, &view.record.id, view.record.version)
        .await
        .unwrap();
    assert!(fixture.manager.ready_descriptors(&fixture.agent).is_empty());
    assert!(fixture
        .manager
        .known_descriptor(&fixture.agent, &view.record.reviewed_tools[0].alias)
        .is_some());
    fixture.manager.shutdown().await;
}

#[tokio::test]
async fn stdio_save_list_restore_and_disabled_connect_never_start_transport() {
    let fixture = Fixture::new().await;
    let spec = McpStdioSpec {
        executable: std::env::current_exe()
            .unwrap()
            .to_string_lossy()
            .into_owned(),
        args: Vec::new(),
    };
    let created = fixture
        .manager
        .create_stdio(&fixture.agent, "Synthetic stdio".into(), spec.clone())
        .await
        .unwrap();
    assert_eq!(created.record.endpoint, "");
    assert_eq!(created.record.stdio, Some(spec.clone()));
    assert_eq!(created.state, McpConnectionState::Disconnected);
    assert!(!created.record.enabled);
    assert_eq!(fixture.manager.list(&fixture.agent).await.unwrap().len(), 1);
    assert_eq!(fixture.factory.connects.load(Ordering::SeqCst), 0);
    assert_eq!(
        fixture
            .manager
            .connect(&fixture.agent, &created.record.id, created.record.version)
            .await
            .unwrap_err(),
        McpServiceError::Conflict,
        "a disabled stdio save must not launch its executable"
    );
    assert_eq!(fixture.factory.connects.load(Ordering::SeqCst), 0);

    let snapshot = fixture.persisted().await;
    let mut restored = DaemonState::new();
    restored.restore_control_plane_snapshot(snapshot).unwrap();
    let row = &restored.mcp_registry.connections[&created.record.id];
    assert_eq!(row.stdio, Some(spec.clone()));
    assert!(!row.enabled);
    assert_eq!(restored.mcp_publication.read().unwrap().live.len(), 0);
    assert_eq!(fixture.factory.connects.load(Ordering::SeqCst), 0);

    let enabled = fixture
        .manager
        .update(
            &fixture.agent,
            &created.record.id,
            UpdateMcpConnection {
                expected_version: 1,
                label: None,
                endpoint: None,
                enabled: Some(true),
            },
        )
        .await
        .unwrap();
    let connected = fixture
        .manager
        .connect(&fixture.agent, &created.record.id, enabled.record.version)
        .await
        .unwrap();
    assert_eq!(connected.record.stdio, Some(spec.clone()));
    assert_eq!(fixture.factory.connects.load(Ordering::SeqCst), 1);
    assert_eq!(
        *fixture.factory.stdio_launches.lock().unwrap(),
        vec![(spec, created.record.id)]
    );
    fixture.manager.shutdown().await;
}

#[test]
fn stdio_spec_enforces_argument_bounds_and_rejects_known_launchers() {
    let executable = std::env::current_exe()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let valid = McpStdioSpec {
        executable: executable.clone(),
        args: vec!["x".into(); MAX_STDIO_ARGS],
    };
    assert!(valid.validate().is_ok());

    let too_many = McpStdioSpec {
        args: vec![String::new(); MAX_STDIO_ARGS + 1],
        ..valid.clone()
    };
    assert!(too_many.validate().is_err());

    let oversized_arg = McpStdioSpec {
        args: vec!["x".repeat(MAX_STDIO_ARG_BYTES + 1)],
        ..valid.clone()
    };
    assert!(oversized_arg.validate().is_err());

    let oversized_total = McpStdioSpec {
        args: vec!["x".repeat(MAX_STDIO_ARG_BYTES); MAX_STDIO_ARGS],
        ..valid.clone()
    };
    assert!(oversized_total.validate().is_err());

    let launcher = std::path::Path::new(&executable).with_file_name(if cfg!(windows) {
        "cmd.exe"
    } else {
        "sh"
    });
    let known_launcher = McpStdioSpec {
        executable: launcher.to_string_lossy().into_owned(),
        args: Vec::new(),
    };
    assert!(known_launcher.validate().is_err());
}

#[tokio::test]
async fn failed_candidate_save_keeps_registry_and_published_descriptor_unchanged() {
    let fixture = Fixture::new().await;
    let view = fixture.reviewed().await;
    let before = fixture.state.read().await.mcp_registry.snapshot();
    let known = fixture
        .manager
        .known_descriptor(&fixture.agent, &view.record.reviewed_tools[0].alias);
    let invalid = fixture.folder.join("directory.json");
    std::fs::create_dir(&invalid).unwrap();
    fixture.state.write().await.control_plane_store = Some(ControlPlaneStoreConfig::Json(invalid));
    assert_eq!(
        fixture
            .manager
            .update(
                &fixture.agent,
                &view.record.id,
                UpdateMcpConnection {
                    expected_version: view.record.version,
                    label: Some("Changed".into()),
                    endpoint: None,
                    enabled: None
                }
            )
            .await
            .unwrap_err(),
        McpServiceError::Unavailable
    );
    assert_eq!(fixture.state.read().await.mcp_registry.snapshot(), before);
    assert_eq!(
        fixture
            .manager
            .known_descriptor(&fixture.agent, &view.record.reviewed_tools[0].alias),
        known
    );
    fixture.manager.shutdown().await;
}

#[tokio::test]
async fn foreign_owner_and_removed_then_readded_grant_cannot_reuse_dispatch_stamp() {
    let fixture = Fixture::new().await;
    let view = fixture.reviewed().await;
    let stamp = fixture.grant_and_stamp(&view).await;
    assert_eq!(
        fixture
            .manager
            .get("other", &view.record.id)
            .await
            .unwrap_err(),
        McpServiceError::NotFound
    );
    fixture
        .manager
        .note_agent_permissions_changed(&fixture.agent);
    fixture
        .manager
        .note_agent_permissions_changed(&fixture.agent);
    assert_eq!(
        fixture
            .manager
            .invoke(stamp, json!({"value":"violet"}), CancelSignal::new())
            .await
            .unwrap_err(),
        McpServiceError::Revoked
    );
    assert_eq!(
        fixture.factory.sessions.lock().unwrap()[0]
            .calls
            .load(Ordering::SeqCst),
        0
    );
    fixture.manager.shutdown().await;
}

#[tokio::test]
async fn cancelling_dispatched_call_retains_slot_until_physical_close_joins() {
    let fixture = Fixture::new().await;
    fixture.factory.hold_calls.store(true, Ordering::SeqCst);
    let view = fixture.reviewed().await;
    let stamp = fixture.grant_and_stamp(&view).await;
    let session = fixture.factory.sessions.lock().unwrap()[0].clone();
    session.hold_close.store(true, Ordering::SeqCst);
    let cancel = CancelSignal::new();
    let child_cancel = cancel.clone();
    let manager = fixture.manager.clone();
    let pending = tokio::spawn(async move {
        manager
            .invoke(stamp, json!({"value":"violet"}), child_cancel)
            .await
    });
    timeout(Duration::from_secs(1), session.entered.acquire())
        .await
        .unwrap()
        .unwrap()
        .forget();
    cancel.cancel();
    assert_eq!(
        timeout(Duration::from_secs(1), pending)
            .await
            .unwrap()
            .unwrap()
            .unwrap_err(),
        McpServiceError::OutcomeUnknown
    );
    assert!(
        fixture
            .manager
            .get(&fixture.agent, &view.record.id)
            .await
            .unwrap()
            .physical_calls_active
    );
    assert_eq!(
        fixture
            .manager
            .connect(&fixture.agent, &view.record.id, view.record.version)
            .await
            .unwrap_err(),
        McpServiceError::Busy
    );
    assert_eq!(session.calls.load(Ordering::SeqCst), 1);
    session.close_release.add_permits(1);
    timeout(Duration::from_secs(1), async {
        loop {
            if !fixture
                .manager
                .get(&fixture.agent, &view.record.id)
                .await
                .unwrap()
                .physical_calls_active
            {
                break;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    assert!(fixture.manager.ready_descriptors(&fixture.agent).is_empty());
    fixture.manager.shutdown().await;
}

#[tokio::test]
async fn dropped_caller_settles_candidate_and_never_publishes_staged_configuration() {
    let fixture = Fixture::new().await;
    let view = fixture.reviewed().await;
    let gate = fixture
        .state
        .write()
        .await
        .install_test_control_plane_save_gate(false);
    let (manager, agent, id, version) = (
        fixture.manager.clone(),
        fixture.agent.clone(),
        view.record.id.clone(),
        view.record.version,
    );
    let pending = tokio::spawn(async move {
        manager
            .update(
                &agent,
                &id,
                UpdateMcpConnection {
                    expected_version: version,
                    label: None,
                    endpoint: None,
                    enabled: Some(false),
                },
            )
            .await
    });
    timeout(Duration::from_secs(1), gate.entered.acquire())
        .await
        .unwrap()
        .unwrap()
        .forget();
    assert!(
        fixture
            .manager
            .get(&fixture.agent, &view.record.id)
            .await
            .unwrap()
            .record
            .enabled
    );
    assert_eq!(fixture.manager.ready_descriptors(&fixture.agent).len(), 1);
    pending.abort();
    gate.release.add_permits(1);
    timeout(Duration::from_secs(1), async {
        loop {
            if !fixture
                .manager
                .get(&fixture.agent, &view.record.id)
                .await
                .unwrap()
                .record
                .enabled
            {
                break;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    assert!(fixture.manager.ready_descriptors(&fixture.agent).is_empty());
    assert!(fixture
        .manager
        .known_descriptor(&fixture.agent, &view.record.reviewed_tools[0].alias)
        .is_some());
    fixture.manager.shutdown().await;
}

#[tokio::test]
async fn four_connection_limit_is_workspace_wide_without_discovery_or_grant_side_effects() {
    let fixture = Fixture::new().await;
    for _ in 0..4 {
        fixture.create().await;
    }
    let other = fixture
        .state
        .write()
        .await
        .create_agent(crate::sessions::test_support::agent_config("other owner"))
        .unwrap()
        .state
        .id;
    assert_eq!(
        fixture
            .manager
            .create(
                &other,
                CreateMcpConnection {
                    label: "Fifth".into(),
                    endpoint: "https://example.com/mcp".into()
                }
            )
            .await
            .unwrap_err(),
        McpServiceError::Busy
    );
    assert_eq!(fixture.factory.connects.load(Ordering::SeqCst), 0);
    assert_eq!(fixture.manager.list(&fixture.agent).await.unwrap().len(), 4);
    assert!(fixture.manager.list(&other).await.unwrap().is_empty());
}

#[tokio::test]
async fn repeated_idle_disconnect_preserves_stopping_generation_until_physical_close() {
    let fixture = Fixture::new().await;
    let view = fixture.reviewed().await;
    let session = fixture.factory.sessions.lock().unwrap()[0].clone();
    session.hold_close.store(true, Ordering::SeqCst);
    let first = fixture
        .manager
        .disconnect(&fixture.agent, &view.record.id, view.record.version)
        .await
        .unwrap();
    assert_eq!(first.state, McpConnectionState::Stopping);
    assert!(!first.physical_calls_active);
    let second = fixture
        .manager
        .disconnect(&fixture.agent, &view.record.id, view.record.version)
        .await
        .unwrap();
    assert_eq!(second.state, McpConnectionState::Stopping);
    assert_eq!(second.wire_generation, first.wire_generation);
    assert_eq!(
        fixture
            .manager
            .connect(&fixture.agent, &view.record.id, view.record.version)
            .await
            .unwrap_err(),
        McpServiceError::Busy
    );
    assert_eq!(fixture.factory.connects.load(Ordering::SeqCst), 1);
    session.close_release.add_permits(1);
    timeout(Duration::from_secs(1), async {
        loop {
            if fixture
                .manager
                .get(&fixture.agent, &view.record.id)
                .await
                .unwrap()
                .state
                == McpConnectionState::Disconnected
            {
                break;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    fixture
        .manager
        .connect(&fixture.agent, &view.record.id, view.record.version)
        .await
        .unwrap();
    assert_eq!(fixture.factory.connects.load(Ordering::SeqCst), 2);
    fixture.manager.shutdown().await;
}

#[tokio::test]
async fn agent_retirement_closes_connected_never_reviewed_session() {
    let fixture = Fixture::new().await;
    let created = fixture.create().await;
    let enabled = fixture
        .manager
        .update(
            &fixture.agent,
            &created.record.id,
            UpdateMcpConnection {
                expected_version: 1,
                label: None,
                endpoint: None,
                enabled: Some(true),
            },
        )
        .await
        .unwrap();
    let view = fixture
        .manager
        .connect(&fixture.agent, &enabled.record.id, enabled.record.version)
        .await
        .unwrap();
    assert!(view.record.reviewed_tools.is_empty());
    assert!(fixture.manager.ready_descriptors(&fixture.agent).is_empty());
    let session = fixture.factory.sessions.lock().unwrap()[0].clone();
    session.hold_close.store(true, Ordering::SeqCst);
    fixture.manager.retire_agent(&fixture.agent);
    assert_eq!(
        fixture
            .manager
            .get(&fixture.agent, &view.record.id)
            .await
            .unwrap()
            .state,
        McpConnectionState::Stopping
    );
    session.close_release.add_permits(1);
    timeout(Duration::from_secs(1), fixture.manager.shutdown())
        .await
        .unwrap();
    assert!(session.closed.load(Ordering::SeqCst));
    assert_eq!(session.calls.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn terminal_close_failure_keeps_permits_quarantined_but_shutdown_finishes() {
    let fixture = Fixture::new().await;
    fixture.factory.hold_calls.store(true, Ordering::SeqCst);
    let view = fixture.reviewed().await;
    let stamp = fixture.grant_and_stamp(&view).await;
    let session = fixture.factory.sessions.lock().unwrap()[0].clone();
    session.fail_close.store(true, Ordering::SeqCst);
    let cancel = CancelSignal::new();
    let child = cancel.clone();
    let manager = fixture.manager.clone();
    let pending = tokio::spawn(async move {
        manager
            .invoke(stamp, json!({"value":"violet"}), child)
            .await
    });
    timeout(Duration::from_secs(1), session.entered.acquire())
        .await
        .unwrap()
        .unwrap()
        .forget();
    cancel.cancel();
    assert_eq!(
        timeout(Duration::from_secs(1), pending)
            .await
            .unwrap()
            .unwrap()
            .unwrap_err(),
        McpServiceError::OutcomeUnknown
    );
    timeout(Duration::from_secs(1), fixture.manager.shutdown())
        .await
        .expect("settled unknown cleanup cannot wait for an impossible empty quarantine");
    assert!(
        fixture
            .manager
            .get(&fixture.agent, &view.record.id)
            .await
            .unwrap()
            .physical_calls_active
    );
    assert_eq!(
        fixture
            .manager
            .connect(&fixture.agent, &view.record.id, view.record.version)
            .await
            .unwrap_err(),
        McpServiceError::Unavailable
    );
    assert_eq!(fixture.factory.connects.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn acknowledged_mcp_candidate_survives_a_newer_prepared_stale_ordinary_snapshot() {
    let fixture = Fixture::new().await;
    let view = fixture.reviewed().await;
    let alias = view.record.reviewed_tools[0].alias.clone();
    let (candidate, ordinary) = {
        let mut state = fixture.state.write().await;
        let runtime = state.agents.get_mut(&fixture.agent).unwrap();
        let mut config = runtime.config().clone();
        let read = crate::tools::ToolRegistry::new()
            .resolve_descriptors(["read_file"])
            .unwrap()
            .remove(0);
        config.tools = Some(vec![view.record.reviewed_tools[0].tool_descriptor(), read]);
        runtime.replace_config(config);
        let candidate = state
            .control_plane_persist_request()
            .with_mcp_candidate(
                Vec::new(),
                Some((fixture.agent.clone(), vec![alias.clone()])),
            )
            .unwrap();
        let ordinary = state.control_plane_persist_request();
        (candidate, ordinary)
    };
    candidate.save_mcp_candidate().await.unwrap();
    ordinary.save().await.unwrap();
    let config = fixture.state.read().await.control_plane_store.clone();
    let snapshot =
        crate::control_plane_store::load_control_plane_snapshot(config.as_ref().unwrap())
            .await
            .unwrap()
            .unwrap();
    assert!(snapshot.mcp_connections.is_empty());
    let agent = snapshot
        .agents
        .iter()
        .find(|agent| agent.state.id == fixture.agent)
        .unwrap();
    let names = agent
        .state
        .config
        .tools
        .iter()
        .flatten()
        .map(|tool| tool.name.as_str())
        .collect::<Vec<_>>();
    assert_eq!(names, ["read_file"]);
    assert!(!names.contains(&alias.as_str()));
    fixture.manager.shutdown().await;
}

#[tokio::test]
async fn durability_uncertain_candidate_retains_committed_rows_and_revokes_ready_binding() {
    for deleting in [false, true] {
        let fixture = Fixture::new().await;
        let view = fixture.reviewed().await;
        let alias = view.record.reviewed_tools[0].alias.clone();
        {
            let mut state = fixture.state.write().await;
            let runtime = state.agents.get_mut(&fixture.agent).unwrap();
            let mut config = runtime.config().clone();
            config.tools = Some(vec![view.record.reviewed_tools[0].tool_descriptor()]);
            runtime.replace_config(config);
        }
        let gate = fixture
            .state
            .write()
            .await
            .install_test_control_plane_uncertain_save_gate();
        let (manager, agent, id, version) = (
            fixture.manager.clone(),
            fixture.agent.clone(),
            view.record.id.clone(),
            view.record.version,
        );
        let pending = tokio::spawn(async move {
            if deleting {
                manager.delete(&agent, &id, version).await
            } else {
                manager
                    .update(
                        &agent,
                        &id,
                        UpdateMcpConnection {
                            expected_version: version,
                            label: None,
                            endpoint: None,
                            enabled: Some(false),
                        },
                    )
                    .await
                    .map(|_| ())
            }
        });
        timeout(Duration::from_secs(1), gate.entered.acquire())
            .await
            .unwrap()
            .unwrap()
            .forget();
        assert_eq!(fixture.manager.ready_descriptors(&fixture.agent).len(), 1);
        gate.release.add_permits(1);
        assert_eq!(
            timeout(Duration::from_secs(1), pending)
                .await
                .unwrap()
                .unwrap()
                .unwrap_err(),
            McpServiceError::Unavailable
        );
        assert!(fixture.manager.ready_descriptors(&fixture.agent).is_empty());
        let config = fixture.state.read().await.control_plane_store.clone();
        let snapshot =
            crate::control_plane_store::load_control_plane_snapshot(config.as_ref().unwrap())
                .await
                .unwrap()
                .unwrap();
        if deleting {
            assert_eq!(
                fixture
                    .manager
                    .get(&fixture.agent, &view.record.id)
                    .await
                    .unwrap_err(),
                McpServiceError::NotFound
            );
            assert!(fixture
                .manager
                .known_descriptor(&fixture.agent, &alias)
                .is_none());
            assert!(snapshot.mcp_connections.is_empty());
            assert!(!fixture.state.read().await.agents[&fixture.agent]
                .config()
                .allows_tool(&alias));
            assert!(!snapshot
                .agents
                .iter()
                .find(|agent| agent.state.id == fixture.agent)
                .unwrap()
                .state
                .config
                .allows_tool(&alias));
        } else {
            let current = fixture
                .manager
                .get(&fixture.agent, &view.record.id)
                .await
                .unwrap();
            assert!(!current.record.enabled);
            assert_eq!(current.record.version, view.record.version + 1);
            assert!(fixture
                .manager
                .known_descriptor(&fixture.agent, &alias)
                .is_some());
            assert_eq!(snapshot.mcp_connections[0], current.record);
        }
        fixture.manager.shutdown().await;
    }
}

struct NoTelegram;
#[async_trait::async_trait]
impl crate::connectors::runtime::TelegramTransport for NoTelegram {
    async fn get_me(
        &self,
        _: &crate::connectors::credentials::TelegramBotToken,
    ) -> Result<
        crate::connectors::TelegramBotIdentity,
        crate::connectors::telegram::TelegramTransportError,
    > {
        panic!("agent deletion has no connector transport work")
    }
    async fn get_updates(
        &self,
        _: &crate::connectors::credentials::TelegramBotToken,
        _: i64,
    ) -> Result<
        crate::connectors::telegram::TelegramUpdateBatch,
        crate::connectors::telegram::TelegramTransportError,
    > {
        panic!("agent deletion has no connector transport work")
    }
    async fn send_message(
        &self,
        _: &crate::connectors::credentials::TelegramBotToken,
        _: &str,
        _: &str,
    ) -> Result<
        Vec<crate::connectors::telegram::TelegramSentMessage>,
        crate::connectors::telegram::TelegramTransportError,
    > {
        panic!("agent deletion has no connector transport work")
    }
}
#[tokio::test]
async fn actual_agent_delete_purges_acknowledged_metadata_but_failed_delete_restores_it_disconnected(
) {
    for fail in [false, true] {
        let fixture = Fixture::new().await;
        let view = fixture.reviewed().await;
        {
            let mut state = fixture.state.write().await;
            let runtime = state.agents.get_mut(&fixture.agent).unwrap();
            let mut config = runtime.config().clone();
            config.tools = Some(vec![view.record.reviewed_tools[0].tool_descriptor()]);
            runtime.replace_config(config);
        }
        let session = fixture.factory.sessions.lock().unwrap()[0].clone();
        let runs = crate::agent_runs::AgentRunCoordinator::new(
            fixture.state.clone(),
            Arc::new(Semaphore::new(4)),
        )
        .with_mcp(fixture.manager.clone());
        let connectors = crate::connectors::runtime::ConnectorManager::new(
            fixture.state.clone(),
            runs,
            Arc::new(crate::connectors::credentials::InMemoryCredentialStore::default()),
            Arc::new(NoTelegram),
        );
        if fail {
            let invalid = fixture.folder.join("invalid.json");
            std::fs::create_dir(&invalid).unwrap();
            fixture.state.write().await.control_plane_store =
                Some(ControlPlaneStoreConfig::Json(invalid));
        }
        let result = timeout(
            Duration::from_secs(1),
            connectors.delete_agent(fixture.agent.clone()),
        )
        .await
        .unwrap();
        if fail {
            assert!(result.is_err());
            let state = fixture.state.read().await;
            assert!(state.agents.contains_key(&fixture.agent));
            assert_eq!(state.mcp_registry.snapshot(), vec![view.record.clone()]);
            assert!(state.agents[&fixture.agent]
                .config()
                .allows_tool(&view.record.reviewed_tools[0].alias));
            drop(state);
            assert!(fixture
                .manager
                .known_descriptor(&fixture.agent, &view.record.reviewed_tools[0].alias)
                .is_some());
        } else {
            result.unwrap();
            let state = fixture.state.read().await;
            assert!(!state.agents.contains_key(&fixture.agent));
            assert!(state.mcp_registry.snapshot().is_empty());
            assert!(state.mcp_publication.read().unwrap().known.is_empty());
            drop(state);
            let config = fixture.state.read().await.control_plane_store.clone();
            let snapshot =
                crate::control_plane_store::load_control_plane_snapshot(config.as_ref().unwrap())
                    .await
                    .unwrap()
                    .unwrap();
            assert!(snapshot.mcp_connections.is_empty());
            assert!(snapshot
                .agents
                .iter()
                .all(|agent| agent.state.id != fixture.agent));
        }
        assert!(fixture.manager.ready_descriptors(&fixture.agent).is_empty());
        timeout(Duration::from_secs(1), fixture.manager.shutdown())
            .await
            .unwrap();
        assert!(session.closed.load(Ordering::SeqCst));
        assert_eq!(session.calls.load(Ordering::SeqCst), 0);
        connectors.shutdown().await;
    }
}

#[tokio::test]
async fn rediscovery_changes_require_a_new_review_and_never_transfer_the_old_grant() {
    let fixture = Fixture::new().await;
    let reviewed = fixture.reviewed().await;
    let old = reviewed.record.reviewed_tools[0].clone();
    let stamp = fixture.grant_and_stamp(&reviewed).await;
    let session = fixture.factory.sessions.lock().unwrap()[0].clone();
    session.changed_schema.store(true, Ordering::SeqCst);
    let discovered = fixture
        .manager
        .discover(&fixture.agent, &reviewed.record.id, reviewed.record.version)
        .await
        .unwrap();
    assert_eq!(discovered.state, McpConnectionState::NeedsReview);
    assert!(fixture.manager.ready_descriptors(&fixture.agent).is_empty());
    assert_eq!(
        fixture.manager.known_descriptor(&fixture.agent, &old.alias),
        Some(old.tool_descriptor())
    );
    assert!(fixture.state.read().await.agents[&fixture.agent]
        .config()
        .allows_tool(&old.alias));
    assert!(fixture
        .manager
        .invoke(stamp, json!({"value":"violet"}), CancelSignal::new())
        .await
        .is_err());
    let next = fixture
        .manager
        .review(
            &fixture.agent,
            &reviewed.record.id,
            ReviewMcpTool {
                expected_version: discovered.record.version,
                discovery_id: discovered.discovery_id.unwrap(),
                descriptor_digest: discovered.candidates[0].descriptor_digest.clone(),
            },
        )
        .await
        .unwrap();
    let new = next
        .record
        .reviewed_tools
        .iter()
        .find(|tool| tool.alias != old.alias)
        .unwrap();
    assert!(!fixture.state.read().await.agents[&fixture.agent]
        .config()
        .allows_tool(&new.alias));
    assert_eq!(
        fixture.manager.ready_descriptors(&fixture.agent),
        vec![new.tool_descriptor()]
    );
    assert_eq!(session.calls.load(Ordering::SeqCst), 0);
    fixture.manager.shutdown().await;
}

async fn chat_mcp_readiness(
    runs: &crate::agent_runs::AgentRunCoordinator,
    record: &McpConnectionRecord,
) -> serde_json::Value {
    let view = runs
        .chat_capabilities(&record.agent_id, "chat:mcp-fixture")
        .await
        .unwrap();
    let response = serde_json::to_value(view).unwrap();
    let readiness = &response["readiness"];
    assert!(readiness["checkedAtMs"].as_u64().is_some_and(|ms| ms > 0));
    let payload = readiness.to_string();
    let reviewed = &record.reviewed_tools[0];
    for private in [
        record.endpoint.as_str(),
        reviewed.descriptor.remote_name.as_str(),
        reviewed.descriptor.description.as_str(),
        reviewed.descriptor.descriptor_digest.as_str(),
        "additionalProperties",
    ] {
        assert!(!payload.contains(private), "readiness leaked {private}");
    }
    let row = readiness["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["name"] == reviewed.alias)
        .expect("the reviewed alias must remain visible even when unavailable");
    assert_eq!(row["origin"], "mcp");
    assert_eq!(row["connectionId"], record.id);
    assert!(row["check"].as_str().is_some_and(|s| !s.is_empty()));
    if row["available"] == false {
        assert!(row["reason"].is_string() && row["repair"].is_string());
    }
    row.clone()
}

#[tokio::test]
async fn chat_readiness_rejects_an_identical_mcp_tool_on_a_replaced_connection() {
    use anima_core::ModelToolSelector;
    let f = Fixture::new().await;
    let runs =
        crate::agent_runs::AgentRunCoordinator::new(f.state.clone(), Arc::new(Semaphore::new(1)))
            .with_mcp(f.manager.clone());
    let view = f.reviewed().await;
    let stamp = f.grant_and_stamp(&view).await;
    let catalog = {
        let state = f.state.read().await;
        let control = state.live.runs().register(&stamp.run_id);
        let agent = state.agents[&f.agent].state();
        let catalog = Arc::new(crate::tools::catalog::RunToolCatalog::new(
            &f.state,
            RunLink {
                run_id: stamp.run_id.clone(),
                session_id: stamp.session_id.clone(),
                agent_id: f.agent.clone(),
            },
            control.cancel,
            &agent.config,
            &agent,
            Some(f.manager.clone()),
        ));
        state.live.runs().set_tool_scope(
            &stamp.run_id,
            agent.config.tools.unwrap(),
            Some(&catalog),
        );
        catalog
    };
    let before = chat_mcp_readiness(&runs, &view.record).await;
    assert_eq!(before["available"], true);
    assert!(catalog
        .visible_tool_names_for_request()
        .await
        .contains(&stamp.alias));
    f.manager
        .disconnect(&f.agent, &view.record.id, view.record.version)
        .await
        .unwrap();
    f.manager
        .connect(&f.agent, &view.record.id, view.record.version)
        .await
        .unwrap();
    assert_eq!(
        f.manager.ready_descriptors(&f.agent),
        vec![view.record.reviewed_tools[0].tool_descriptor()]
    );
    let after = chat_mcp_readiness(&runs, &view.record).await;
    assert_eq!(after["available"], false);
    assert_eq!(after["stale"], true);
    assert!(!catalog
        .visible_tool_names_for_request()
        .await
        .contains(&stamp.alias));
    assert!(f
        .manager
        .invoke(stamp, json!({"value":"violet"}), CancelSignal::new())
        .await
        .is_err());
    assert_eq!(f.factory.connects.load(Ordering::SeqCst), 2);
    assert!(f
        .factory
        .sessions
        .lock()
        .unwrap()
        .iter()
        .all(|s| s.calls.load(Ordering::SeqCst) == 0));
    f.manager.shutdown().await;
}

#[tokio::test]
async fn chat_readiness_rechecks_mcp_grants_and_disconnect_without_transport() {
    let f = Fixture::new().await;
    let runs =
        crate::agent_runs::AgentRunCoordinator::new(f.state.clone(), Arc::new(Semaphore::new(1)))
            .with_mcp(f.manager.clone());
    crate::agent_runs::test_support::add_chat(&runs, &f.agent, "chat:mcp-fixture").await;
    let reviewed = f.reviewed().await;
    let granted = f.grant(&reviewed, true).await.unwrap().connection;
    let ready = chat_mcp_readiness(&runs, &granted.record).await;
    assert_eq!(ready["installed"], true);
    assert_eq!(ready["configured"], true);
    assert_eq!(ready["permitted"], true);
    assert_eq!(ready["verified"], true);
    assert_eq!(ready["available"], true);
    assert_eq!(ready["stale"], false);
    let revoked = f.grant(&granted, false).await.unwrap().connection;
    let blocked = chat_mcp_readiness(&runs, &revoked.record).await;
    assert_eq!(blocked["permitted"], false);
    assert_eq!(blocked["available"], false);
    let granted = f.grant(&revoked, true).await.unwrap().connection;
    f.manager
        .disconnect(&f.agent, &granted.record.id, granted.record.version)
        .await
        .unwrap();
    let offline = chat_mcp_readiness(&runs, &granted.record).await;
    assert_eq!(offline["stale"], true);
    assert_eq!(offline["verified"], false);
    assert_eq!(offline["available"], false);
    assert_eq!(f.factory.connects.load(Ordering::SeqCst), 1);
    let session = f.factory.sessions.lock().unwrap()[0].clone();
    assert_eq!(session.discoveries.load(Ordering::SeqCst), 1);
    assert_eq!(session.calls.load(Ordering::SeqCst), 0);
    f.manager.shutdown().await;
}

#[tokio::test]
async fn actual_control_plane_restore_keeps_exact_grants_without_opening_connections() {
    let fixture = Fixture::new().await;
    let reviewed = fixture.reviewed().await;
    fixture.grant_and_stamp(&reviewed).await;
    let snapshot = fixture.state.read().await.control_plane_snapshot();
    let exact = snapshot
        .agents
        .iter()
        .find(|row| row.state.id == fixture.agent)
        .unwrap()
        .state
        .config
        .tools
        .clone();
    let alias = reviewed.record.reviewed_tools[0].alias.clone();
    let mut restarted = DaemonState::new();
    restarted
        .restore_control_plane_snapshot(snapshot.clone())
        .unwrap();
    assert_eq!(restarted.agents[&fixture.agent].config().tools, exact);
    assert_eq!(restarted.mcp_registry.snapshot(), snapshot.mcp_connections);
    assert!(restarted.mcp_publication.read().unwrap().live.is_empty());
    assert_eq!(restarted.mcp_publication.read().unwrap().known.len(), 1);
    let publication = restarted.mcp_publication.clone();
    let state = Arc::new(RwLock::new(restarted));
    let factory = Arc::new(FakeFactory {
        changed_schema_on_connect: true,
        ..Default::default()
    });
    let manager = McpManager::new(
        Arc::downgrade(&state),
        Arc::new(Mutex::new(())),
        publication,
        factory.clone(),
    );
    assert_eq!(
        manager
            .get(&fixture.agent, &reviewed.record.id)
            .await
            .unwrap()
            .state,
        McpConnectionState::Disconnected
    );
    assert_eq!(
        manager.known_descriptor(&fixture.agent, &alias),
        Some(reviewed.record.reviewed_tools[0].tool_descriptor())
    );
    assert!(manager.ready_descriptors(&fixture.agent).is_empty());
    state.write().await.mcp_manager = Some(manager.clone());
    let runs =
        crate::agent_runs::AgentRunCoordinator::new(state.clone(), Arc::new(Semaphore::new(1)))
            .with_mcp(manager.clone());
    crate::agent_runs::test_support::add_chat(&runs, &fixture.agent, "chat:mcp-fixture").await;
    let offline = chat_mcp_readiness(&runs, &reviewed.record).await;
    assert_eq!(offline["permitted"], true);
    assert_eq!(offline["stale"], true);
    assert_eq!(offline["verified"], false);
    assert_eq!(offline["available"], false);
    assert_eq!(factory.connects.load(Ordering::SeqCst), 0);
    let mut invalid = snapshot;
    invalid.mcp_connections[0].agent_id = "foreign-missing-owner".into();
    assert!(state
        .write()
        .await
        .restore_control_plane_snapshot(invalid)
        .is_err());
    assert_eq!(
        state.read().await.agents[&fixture.agent].config().tools,
        exact
    );
    let changed = manager
        .connect(&fixture.agent, &reviewed.record.id, reviewed.record.version)
        .await
        .unwrap();
    assert_eq!(changed.state, McpConnectionState::NeedsReview);
    let stale = chat_mcp_readiness(&runs, &reviewed.record).await;
    assert_eq!(stale["stale"], true);
    assert_eq!(stale["verified"], false);
    assert_eq!(stale["available"], false);
    assert_eq!(factory.connects.load(Ordering::SeqCst), 1);
    let session = factory.sessions.lock().unwrap()[0].clone();
    assert_eq!(session.discoveries.load(Ordering::SeqCst), 1);
    assert_eq!(session.calls.load(Ordering::SeqCst), 0);
    manager.shutdown().await;
    fixture.manager.shutdown().await;
}
