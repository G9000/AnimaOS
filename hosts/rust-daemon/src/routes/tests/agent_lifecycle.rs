use super::*;
use crate::control_plane_store::{load_control_plane_snapshot, ControlPlaneStoreConfig};
use crate::memory_store::{load_memory_snapshot, MemoryStoreConfig};
use anima_memory::{MemoryScope, MemoryType, NewMemory};
use serde_json::{json, Value};

struct Fixture {
    workspace: WorkspaceAvatarTemp,
    profile: WorkspaceAvatarTemp,
    app: axum::Router,
    state: Arc<RwLock<DaemonState>>,
    id: String,
    other: String,
    control: ControlPlaneStoreConfig,
    memory: MemoryStoreConfig,
}

impl Fixture {
    async fn new() -> Self {
        let workspace = WorkspaceAvatarTemp::new("agent-lifecycle");
        let profile = WorkspaceAvatarTemp::new("agent-profile");
        let control = ControlPlaneStoreConfig::Json(profile.root.join("profile.json"));
        let memory = MemoryStoreConfig::Json(profile.root.join("memory.json"));
        let state = workspace.state();
        let (id, other) = {
            let mut guard = state.write().await;
            let mut config = test_config("Casey");
            config.system = Some("Prior identity".into());
            config.settings.as_mut().unwrap().additional.insert(
                "workspaceRole".into(),
                anima_core::DataValue::String("lead".into()),
            );
            let id = guard.create_agent(config).unwrap().state.id;
            let other = guard
                .create_agent(test_config("Different"))
                .unwrap()
                .state
                .id;
            guard.set_control_plane_store(Some(control.clone()));
            guard.set_memory_store(Some(memory.clone()));
            (id, other)
        };
        let app = router(state.clone(), DaemonConfig::default());
        Self {
            workspace,
            profile,
            app,
            state,
            id,
            other,
            control,
            memory,
        }
    }

    async fn call(&self, method: &str, path: &str, input: Value, expected: StatusCode) -> Value {
        let uri = path.replace("{id}", &self.id);
        let request = crate::routes::owner_test_support::authenticate(
            Request::builder()
                .method(method)
                .uri(&uri)
                .header("host", "127.0.0.1:8080")
                .header("origin", "http://localhost:4200"),
        )
        .header("content-type", "application/json")
        .body(if input.is_null() {
            Body::empty()
        } else {
            Body::from(input.to_string())
        })
        .unwrap();
        let reply = self.app.clone().oneshot(request).await.unwrap();
        let status = reply.status();
        let bytes = to_bytes(reply.into_body(), usize::MAX).await.unwrap();
        assert_eq!(
            status,
            expected,
            "{method} {uri}: {}",
            String::from_utf8_lossy(&bytes)
        );
        serde_json::from_slice(&bytes).unwrap()
    }

    async fn get(&self, path: &str) -> Value {
        self.call("GET", path, Value::Null, StatusCode::OK).await
    }

    async fn seed(&self, count: usize) {
        let memory = self.state.read().await.memory_handle();
        {
            let mut manager = memory.write().await;
            let mut add = |owner: &str, text: String, scope: MemoryScope| {
                manager
                    .add(NewMemory {
                        agent_id: owner.into(),
                        agent_name: "Test".into(),
                        memory_type: MemoryType::Fact,
                        content: text,
                        importance: 0.5,
                        tags: None,
                        scope: Some(scope),
                        room_id: None,
                        world_id: None,
                        session_id: None,
                    })
                    .unwrap();
            };
            add(
                &self.other,
                "other private fact".into(),
                MemoryScope::Private,
            );
            add(&self.id, "shared project fact".into(), MemoryScope::Shared);
            for n in 0..count {
                add(
                    &self.id,
                    format!("private fact number {n}"),
                    MemoryScope::Private,
                );
            }
        }
        self.core("private pinned note").await;
    }

    async fn core(&self, text: &str) {
        self.call(
            "POST",
            "/api/agents/{id}/core-memory/notes",
            json!({"text":text}),
            StatusCode::OK,
        )
        .await;
    }

    async fn restart(&mut self) {
        let snapshot = load_control_plane_snapshot(&self.control)
            .await
            .unwrap()
            .unwrap();
        let memory = load_memory_snapshot(&self.memory).await.unwrap().unwrap();
        let mut guard = DaemonState::new();
        guard.set_memory_store(Some(self.memory.clone()));
        guard.set_control_plane_store(Some(self.control.clone()));
        guard.memory_handle().write().await.replace_snapshot(memory);
        guard.restore_control_plane_snapshot(snapshot).unwrap();
        self.state = Arc::new(RwLock::new(guard));
        self.app = router(self.state.clone(), DaemonConfig::default());
    }

    async fn preview(&self) -> Value {
        self.get("/api/agents/{id}/lifecycle").await
    }

    async fn reset(&self, preview: &Value, expected: StatusCode) -> Value {
        self.call("POST", "/api/agents/{id}/reset",
            json!({"resetToken": preview["resetToken"], "personalityRevision": preview["personalityRevision"]}),
            expected).await
    }
}

#[tokio::test]
async fn archive_pauses_an_agent_without_losing_history_and_restore_survives_restart() {
    let mut f = Fixture::new().await;
    f.seed(1).await;
    let session = f
        .call(
            "POST",
            "/api/agents/{id}/main-chat",
            json!({}),
            StatusCode::CREATED,
        )
        .await;
    f.call(
        "PUT",
        "/api/agents/{id}/archive",
        json!({"archived":true}),
        StatusCode::OK,
    )
    .await;
    f.restart().await;
    assert!(f.state.read().await.is_agent_paused(&f.id));
    let active = f.get("/api/agents?view=summary").await;
    assert!(active["agents"]
        .as_array()
        .unwrap()
        .iter()
        .all(|a| a["state"]["id"] != f.id));
    assert_eq!(f.get("/api/agents/archived").await["agents"][0]["id"], f.id);
    f.call(
        "POST",
        "/api/agents/{id}/run",
        json!({"text":"Stay paused"}),
        StatusCode::CONFLICT,
    )
    .await;
    f.call(
        "PUT",
        "/api/agents/{id}/archive",
        json!({"archived":false}),
        StatusCode::OK,
    )
    .await;
    assert!(!f.state.read().await.is_agent_paused(&f.id));
    assert_eq!(
        f.call(
            "POST",
            "/api/agents/{id}/main-chat",
            json!({}),
            StatusCode::OK
        )
        .await["session"]["id"],
        session["session"]["id"]
    );
    assert_eq!(f.preview().await["privateMemories"], 2);
}

#[tokio::test]
async fn reset_uses_distinct_ids_across_all_pages_and_a_retry_does_not_clear_new_notes() {
    let mut f = Fixture::new().await;
    f.seed(1001).await;
    let prior = f
        .call(
            "POST",
            "/api/agents/{id}/main-chat",
            json!({}),
            StatusCode::CREATED,
        )
        .await;
    let previous = prior["session"]["id"].as_str().unwrap();
    let preview = f.preview().await;
    assert_eq!(preview["privateMemories"], 1002);
    let result = f.reset(&preview, StatusCode::OK).await;
    assert_ne!(result["mainSessionId"], previous);
    f.restart().await;
    let exported = f.get("/api/memories/export").await.to_string();
    assert!(exported.contains("shared project fact"));
    assert!(exported.contains("other private fact"));
    assert!(!exported.contains("private pinned note"));
    assert!(!exported.contains("private fact number"));
    assert_eq!(
        f.get("/api/agents/{id}/personality").await["content"],
        crate::routes::personality::balanced("Casey")
    );
    assert!(
        !f.state
            .read()
            .await
            .sessions
            .get(&f.id, previous)
            .unwrap()
            .main_chat
    );
    assert_eq!(
        f.call(
            "POST",
            "/api/agents/{id}/main-chat",
            json!({}),
            StatusCode::OK
        )
        .await["session"]["id"],
        result["mainSessionId"]
    );
    f.core("after reset").await;
    assert_eq!(f.reset(&preview, StatusCode::OK).await, result);
    assert_eq!(f.preview().await["privateMemories"], 1);
}

#[tokio::test]
async fn reset_updates_the_personal_profile_and_its_fallback_but_keeps_the_shared_soul() {
    let mut f = Fixture::new().await;
    f.seed(1).await;
    {
        let mut state = f.state.write().await;
        let mut config = state.agents[&f.id].config().clone();
        config.settings.as_mut().unwrap().additional.insert(
            crate::agent_files::runtime::PROFILE_SETTING.into(),
            anima_core::DataValue::Bool(true),
        );
        state.restore_agent_config(&f.id, config);
    }
    let shared = f.workspace.root.join("SOUL.md");
    let personal = f
        .workspace
        .root
        .join(crate::agent_files::profile_relative(&f.id))
        .join("SOUL.md");
    std::fs::write(&shared, "Shared identity").unwrap();
    std::fs::write(&personal, "Personal identity").unwrap();
    let preview = f.preview().await;
    f.reset(&preview, StatusCode::OK).await;
    let balanced = crate::routes::personality::balanced("Casey");
    assert_eq!(std::fs::read_to_string(&personal).unwrap(), balanced);
    assert_eq!(std::fs::read_to_string(&shared).unwrap(), "Shared identity");
    std::fs::remove_file(personal).unwrap();
    f.restart().await;
    assert_eq!(
        f.get("/api/agents/{id}/personality").await["content"],
        balanced
    );
}

#[tokio::test]
async fn reset_refuses_a_shared_soul_and_a_changed_preview_before_erasure() {
    let f = Fixture::new().await;
    f.seed(1).await;
    let preview = f.preview().await;
    f.core("newer memory").await;
    f.reset(&preview, StatusCode::CONFLICT).await;
    let preview = f.preview().await;
    let path = f.workspace.root.join("SOUL.md");
    std::fs::write(&path, "Shared personality").unwrap();
    assert!(f.preview().await["resetBlocked"]
        .as_str()
        .unwrap()
        .contains("shared workspace"));
    f.reset(&preview, StatusCode::CONFLICT).await;
    assert_eq!(f.preview().await["privateMemories"], 3);
    assert_eq!(std::fs::read_to_string(path).unwrap(), "Shared personality");
}

#[tokio::test]
async fn interrupted_reset_resumes_the_approved_cohort_after_restart() {
    let mut f = Fixture::new().await;
    f.seed(1).await;
    let preview = f.preview().await;
    let blocker = f.profile.root.join("file-instead-of-parent");
    std::fs::write(&blocker, "occupied").unwrap();
    f.state
        .write()
        .await
        .set_memory_store(Some(MemoryStoreConfig::Json(blocker.join("memory.json"))));
    f.reset(&preview, StatusCode::SERVICE_UNAVAILABLE).await;
    assert_eq!(f.preview().await["resetStage"], "memory");
    assert!(f.state.read().await.is_agent_paused(&f.id));
    f.restart().await;
    f.core("arrived after interruption").await;
    let resumed = f.preview().await;
    assert_eq!(resumed["resetToken"], preview["resetToken"]);
    f.reset(&resumed, StatusCode::OK).await;
    assert!(!f.state.read().await.is_agent_paused(&f.id));
    let exported = f.get("/api/memories/export").await.to_string();
    assert!(exported.contains("arrived after interruption"));
    assert!(!exported.contains("private pinned note"));
}

#[tokio::test]
async fn permanent_delete_clears_private_exports_copies_and_sessions_but_keeps_shared_data() {
    let mut f = Fixture::new().await;
    f.seed(2).await;
    let main = f
        .call(
            "POST",
            "/api/agents/{id}/main-chat",
            json!({}),
            StatusCode::CREATED,
        )
        .await;
    let file = f
        .workspace
        .root
        .join(crate::agent_files::selection::profile_relative(&f.id))
        .join("MEMORY.md");
    assert!(std::fs::read_to_string(&file)
        .unwrap()
        .contains("private pinned note"));
    let keep = f.workspace.root.join("notes.md");
    std::fs::write(&keep, "project file").unwrap();
    f.call("DELETE", "/api/agents/{id}", Value::Null, StatusCode::OK)
        .await;
    assert!(!std::fs::read_to_string(file)
        .unwrap()
        .contains("private pinned note"));
    assert_eq!(std::fs::read_to_string(keep).unwrap(), "project file");
    f.restart().await;
    let guard = f.state.read().await;
    assert!(guard.get_agent(&f.id).is_none());
    assert!(guard.get_agent(&f.other).is_some());
    assert!(guard
        .sessions
        .get(&f.id, main["session"]["id"].as_str().unwrap())
        .is_none());
    assert!(guard.pending_history_deletions.is_empty());
    drop(guard);
    let export = f.get("/api/memories/export").await.to_string();
    assert!(export.contains("shared project fact"));
    assert!(export.contains("other private fact"));
    assert!(!export.contains("private pinned note"));
    assert!(!export.contains("private fact number"));
}

#[tokio::test]
async fn failed_private_cleanup_is_visible_and_can_be_retried() {
    let mut f = Fixture::new().await;
    f.seed(1).await;
    {
        let mut state = f.state.write().await;
        state.memory_publications_unavailable = Some("offline".into());
        state.agent_lifecycle.archived.insert(f.id.clone());
        state
            .tool_grants_applied
            .extend([f.id.clone(), f.other.clone()]);
        state.published_files = serde_json::from_value(json!({
            "drafts": {
                "mine":{"draft":{"scope":{"agent_id":f.id},"text":"private document draft"}},
                "other":{"draft":{"scope":{"agent_id":f.other},"text":"keep document draft"}}
            },
            "reservations":{}, "publications":{}
        }))
        .unwrap();
    }
    f.call(
        "DELETE",
        "/api/agents/{id}",
        Value::Null,
        StatusCode::SERVICE_UNAVAILABLE,
    )
    .await;
    let pending = f.get("/api/agents/archived").await;
    assert_eq!(pending["agents"][0]["pendingErasure"], true);
    assert_eq!(f.state.read().await.history.pending_count(), 0);
    f.restart().await;
    {
        let state = f.state.read().await;
        assert!(!state.is_agent_archived(&f.id));
        assert!(!state.tool_grants_applied.contains(&f.id));
        assert!(state.tool_grants_applied.contains(&f.other));
        let documents = serde_json::to_string(&state.published_files).unwrap();
        assert!(!documents.contains("private document draft"));
        assert!(documents.contains("keep document draft"));
    }
    assert_eq!(
        f.get("/api/agents/archived").await["agents"][0]["pendingErasure"],
        true
    );
    f.call("DELETE", "/api/agents/{id}", Value::Null, StatusCode::OK)
        .await;
    assert_eq!(f.get("/api/agents/archived").await["agents"], json!([]));
    assert!(!f
        .get("/api/memories/export")
        .await
        .to_string()
        .contains("private pinned note"));
}

#[tokio::test]
async fn removing_one_connected_agent_leaves_another_agents_drafts_and_grants_after_restart() {
    use crate::approvals::autonomy::{AgentAutonomy, AutonomyMode};
    let mut f = Fixture::new().await;
    f.seed(1).await;
    {
        let mut state = f.state.write().await;
        for (key, id) in [("removed", &f.id), ("other", &f.other)] {
            state.autonomy.set(AgentAutonomy {
                agent_id: id.clone(),
                mode: AutonomyMode::Unrestricted,
                ..Default::default()
            });
            state
                .approvals
                .set_policy(id, AutonomyMode::Unrestricted.preset().unwrap());
            let calendar = format!("calendar-{key}");
            let mail = format!("mail-{key}");
            state.calendar_connectors.insert(
                calendar.clone(),
                serde_json::from_value(json!({
                    "id": calendar, "agentId": id, "accountLabel": "same@example.invalid",
                    "calendarIds": ["primary"], "createdAtMs": 1, "updatedAtMs": 1
                }))
                .unwrap(),
            );
            state.calendar_writes.insert(key.into(), serde_json::from_value(json!({
                "id":key, "connectorId": calendar, "agentId":id, "operation":"Create",
                "draft":{"calendarId":"primary","title":key,"start":"2030-01-01T00:00:00Z","end":"2030-01-01T01:00:00Z"},
                "summary": key, "state":"Pending", "createdAtMs":1
            })).unwrap());
            state.mail_records.insert(mail.clone(), serde_json::from_value(json!({
                "connector":{"id":mail, "agentId":id, "type":"gmail", "accountLabel":"same@example.invalid",
                "status":"active","createdAtMs":1, "updatedAtMs":1},
                "messages":[], "deleted":false
            })).unwrap());
            state.mail_drafts.insert(
                key.into(),
                serde_json::from_value(json!({
                    "id":key, "connectorId":mail, "to":["recipient@example.invalid"],
                    "subject":key,"body":format!("draft {key}"),"state":"pending","createdAtMs":1
                }))
                .unwrap(),
            );
        }
    }
    f.call("DELETE", "/api/agents/{id}", Value::Null, StatusCode::OK)
        .await;
    f.restart().await;
    let state = f.state.read().await;
    assert!(state.autonomy.stored(&f.id).is_none());
    assert_eq!(
        state.approvals.policy(&f.id),
        crate::approvals::ApprovalPolicy::default()
    );
    assert_eq!(
        state.autonomy.stored(&f.other).unwrap().mode,
        AutonomyMode::Unrestricted
    );
    assert_eq!(state.calendar_connectors.len(), 1);
    assert_eq!(
        state.calendar_connectors["calendar-other"].agent_id,
        f.other
    );
    assert_eq!(state.calendar_writes.len(), 1);
    assert_eq!(state.calendar_writes["other"].summary, "other");
    assert_eq!(state.mail_records.len(), 1);
    assert_eq!(state.mail_records["mail-other"].connector.agent_id, f.other);
    assert_eq!(state.mail_drafts.len(), 1);
    assert_eq!(state.mail_drafts["other"].body, "draft other");
}

#[tokio::test]
async fn archiving_and_removing_a_companion_includes_only_its_own_helpers() {
    let mut f = Fixture::new().await;
    f.seed(1).await;
    let mut helpers = Vec::new();
    for (name, parent) in [("Mine", &f.id), ("Theirs", &f.other)] {
        let mut config = test_config(name);
        let settings = config.settings.as_mut().unwrap();
        settings.additional.insert(
            "workspaceRole".into(),
            anima_core::DataValue::String("helper".into()),
        );
        settings.additional.insert(
            "parentAgentId".into(),
            anima_core::DataValue::String(parent.clone()),
        );
        helpers.push(f.state.write().await.create_agent(config).unwrap().state.id);
    }
    assert_eq!(f.preview().await["helpers"], 1);
    f.call(
        "PUT",
        "/api/agents/{id}/archive",
        json!({"archived":true}),
        StatusCode::OK,
    )
    .await;
    {
        let state = f.state.read().await;
        assert!(state.is_agent_paused(&helpers[0]));
        assert!(!state.is_agent_paused(&helpers[1]));
    }
    f.call("DELETE", "/api/agents/{id}", Value::Null, StatusCode::OK)
        .await;
    f.restart().await;
    let state = f.state.read().await;
    assert!(state.get_agent(&helpers[0]).is_none());
    assert!(state.get_agent(&helpers[1]).is_some());
    assert!(!state.is_agent_archived(&f.id));
}
