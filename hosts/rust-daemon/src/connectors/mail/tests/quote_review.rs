use super::*;
use crate::agent_runs::test_support::chat_request;
use crate::control_plane_store::{
    load_control_plane_snapshot, ControlPlaneStoreConfig, WorkspaceConfig,
};
use crate::tools::quotes::owner_report;
use serde_json::{json, Value};

const FIRST: &str = "Quartz Print | Q-103 | Mira\nItem: programs\nQuantity: 80\nUnit price: RM 6.80 each\nDelivery: RM38\nTax: included\nExpiry: 2099-03-01";
const SECOND: &str = "Cedar Press | C-906 | Pat\n80 programs at MYR 7.04 each.\nFree delivery from 75 units, otherwise RM29 per order.\nTax included.\nValid through 2099-12-10";

struct Comparison {
    dir: tempfile::TempDir,
    state: SharedDaemonState,
    mail: MailManager,
    agent: String,
    run: String,
    account: MailConnector,
    request: Value,
}

impl Comparison {
    async fn gmail(ambiguous: bool) -> (Self, Arc<Fake>) {
        let (state, mail, fake, agent) = fixture(ambiguous).await;
        (Self::new(state, mail, agent, Provider::Gmail).await, fake)
    }

    async fn new(
        state: SharedDaemonState,
        mail: MailManager,
        agent: String,
        provider: Provider,
    ) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("workspace");
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("first.txt"), FIRST).unwrap();
        std::fs::write(root.join("second.txt"), SECOND).unwrap();
        {
            let mut s = state.write().await;
            s.workspace = Some(WorkspaceConfig {
                root_path: root,
                company_name: "Print".into(),
                mission: "Compare quotes".into(),
                values: vec![],
            });
            let mut config = s.agents[&agent].config().clone();
            config.tools = Some(s.tool_registry.resolve_descriptors(["read_file"]).unwrap());
            s.restore_agent_config(&agent, config);
            s.set_control_plane_store(Some(ControlPlaneStoreConfig::Json(
                dir.path().join("state.json"),
            )));
        }
        let command = "Compare supplier quotes first.txt and second.txt";
        let reply = mail
            .runs
            .run(chat_request(&agent, "chat:quotes", command))
            .await
            .unwrap();
        assert_eq!(reply.result.status, "success", "{:?}", reply.result.error);
        let run = state.read().await.runs.for_agent(&agent)[0].id.clone();
        let view = owner_report(&state, agent.clone(), run.clone())
            .await
            .unwrap();
        assert!(view["draft"].as_str().unwrap().contains("MYR 563.20"));
        assert!(state.read().await.mail_drafts.is_empty());
        match provider {
            Provider::Gmail => {
                connect(&mail, &agent).await;
            }
            Provider::Email => {
                let setup = serde_json::from_value(generic_tests::setup_json(false)).unwrap();
                mail.connect_email(&agent, setup).await.unwrap();
            }
            Provider::Outlook => unreachable!(),
        }
        let account = mail
            .connector_for_agent(&agent, provider)
            .await
            .unwrap()
            .unwrap();
        let request = json!({
            "messageId": view["messageId"],
            "sourceVersions": [view["sources"][0]["version"], view["sources"][1]["version"]],
            "provider": provider, "connectorId": account.id, "accountLabel": account.account_label,
            "to": ["pat@example.com"], "subject": "C-906", "body": view["draft"],
        });
        Self {
            dir,
            state,
            mail,
            agent,
            run,
            account,
            request,
        }
    }

    async fn stage(&self) -> Result<MailDraft, MailError> {
        let input = serde_json::from_value(self.request.clone()).unwrap();
        self.mail
            .create_quote_draft(&self.agent, &self.run, input)
            .await
    }

    async fn approve(&self, draft: &MailDraft, version: &str) -> Result<MailDraft, MailError> {
        self.mail
            .approve_reviewed(
                &self.agent,
                &self.account.id,
                self.account.provider,
                &draft.id,
                version,
            )
            .await
    }

    async fn resolve(&self, draft: &MailDraft, approve: bool) -> Result<MailDraft, MailError> {
        self.mail
            .resolve(
                &self.agent,
                &self.account.id,
                self.account.provider,
                &draft.id,
                approve,
            )
            .await
    }
}

fn version(draft: &MailDraft) -> &str {
    &draft.quote_review.as_ref().unwrap().version
}

#[tokio::test]
async fn quote_review_http_requires_owner_and_exact_confirmation() {
    use axum::{
        body::{to_bytes, Body},
        http::{Request, StatusCode},
    };
    use tower::ServiceExt;
    let (c, fake) = Comparison::gmail(false).await;
    let app = crate::routes::mail_test_router(c.state.clone(), c.mail.clone());
    let post = |uri: &str, owner: bool, body: String| {
        let mut request = Request::builder()
            .method("POST")
            .uri(uri)
            .header("host", "127.0.0.1:8080")
            .header("content-type", "application/json");
        if owner {
            request = crate::routes::owner_test_support::authenticate(request);
        }
        app.clone().oneshot(request.body(Body::from(body)).unwrap())
    };
    let url = format!(
        "/api/agents/{}/runs/{}/quote-comparison/draft",
        c.agent, c.run
    );
    let create = |owner| post(&url, owner, c.request.to_string());
    assert_eq!(create(false).await.unwrap().status(), StatusCode::FORBIDDEN);
    let mut extra = c.request.clone();
    extra["send"] = json!(true);
    assert_eq!(
        post(&url, true, extra.to_string()).await.unwrap().status(),
        StatusCode::BAD_REQUEST
    );
    let response = create(true).await.unwrap();
    assert_eq!(response.status(), StatusCode::CREATED);
    assert_eq!(response.headers()["cache-control"], "no-store");
    let bytes = to_bytes(response.into_body(), 32_768).await.unwrap();
    let saved: Value = serde_json::from_slice(&bytes).unwrap();
    let draft = &saved["draft"];
    assert_eq!(draft["state"], "pending");
    assert_eq!(draft["body"], c.request["body"]);
    let approval = format!(
        "/api/agents/{}/connectors/mail/gmail/{}/drafts/{}/approve",
        c.agent,
        c.account.id,
        draft["id"].as_str().unwrap()
    );
    let exact = json!({"reviewVersion": draft["quoteReview"]["version"]}).to_string();
    for (owner, body, expected) in [
        (false, exact.clone(), StatusCode::FORBIDDEN),
        (true, String::new(), StatusCode::CONFLICT),
        (true, "malformed".to_owned(), StatusCode::BAD_REQUEST),
        (
            true,
            json!({"reviewVersion":"f".repeat(64)}).to_string(),
            StatusCode::CONFLICT,
        ),
    ] {
        assert_eq!(
            post(&approval, owner, body).await.unwrap().status(),
            expected
        );
    }
    assert_eq!(fake.sends.load(Ordering::SeqCst), 0);
    let send = || post(&approval, true, exact.clone());
    assert_eq!(send().await.unwrap().status(), StatusCode::OK);
    assert_eq!(send().await.unwrap().status(), StatusCode::CONFLICT);
    assert_eq!(create(true).await.unwrap().status(), StatusCode::CONFLICT);
    assert_eq!(fake.sends.load(Ordering::SeqCst), 1);
    c.mail.shutdown().await;
}

#[tokio::test]
async fn reject_then_edit_requires_new_review_and_only_one_click_can_send() {
    let (mut c, fake) = Comparison::gmail(false).await;
    let first = c.stage().await.unwrap();
    assert_eq!(first.state, DraftState::Pending);
    let review = first.quote_review.as_ref().unwrap();
    assert_eq!(review.run_id, c.run);
    assert_eq!(review.message_id, c.request["messageId"].as_str().unwrap());
    assert_eq!(review.provider, Provider::Gmail);
    assert_eq!(review.account_label, "owner@example.com");
    for (source, (path, contents)) in review
        .sources
        .iter()
        .zip([("first.txt", FIRST), ("second.txt", SECOND)])
    {
        assert_eq!(source.path, path);
        assert_eq!(source.version, hex::encode(Sha256::digest(contents)));
    }
    assert!(c.resolve(&first, true).await.is_err());
    c.request["to"] = json!(["sales@example.com"]);
    c.request["subject"] = json!("Updated C-906");
    c.request["body"] = json!("Please confirm Tuesday delivery.");
    assert!(c.stage().await.is_err());
    assert_eq!(
        c.resolve(&first, false).await.unwrap().state,
        DraftState::Rejected
    );
    let edited = c.stage().await.unwrap();
    assert_ne!(first.id, edited.id);
    assert_ne!(version(&first), version(&edited));
    assert!(c.approve(&first, version(&first)).await.is_err());
    assert!(c.approve(&edited, version(&first)).await.is_err());
    assert_eq!(fake.sends.load(Ordering::SeqCst), 0);
    let click = || c.approve(&edited, version(&edited));
    let (a, b) = tokio::join!(click(), click());
    assert_ne!(a.is_ok(), b.is_ok());
    let sent = a.or(b).unwrap();
    assert_eq!(sent.state, DraftState::Sent);
    assert_eq!(sent.to, ["sales@example.com"]);
    assert_eq!(sent.subject, "Updated C-906");
    assert_eq!(sent.body, "Please confirm Tuesday delivery.");
    assert_eq!(fake.sends.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn same_draft_id_cannot_authorize_different_stored_content() {
    let (c, fake) = Comparison::gmail(false).await;
    let draft = c.stage().await.unwrap();
    for field in ["to", "subject", "body"] {
        let mut changed = draft.clone();
        match field {
            "to" => changed.to.push("extra@example.com".into()),
            "subject" => changed.subject.push('!'),
            _ => changed.body.push('!'),
        }
        c.state
            .write()
            .await
            .mail_drafts
            .insert(draft.id.clone(), changed);
        assert!(c.approve(&draft, version(&draft)).await.is_err(), "{field}");
    }
    assert_eq!(fake.sends.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn changed_quote_revoked_access_or_same_account_reconnect_invalidates_review() {
    for change in ["source", "permission", "disconnect", "reconnect"] {
        let (c, fake) = Comparison::gmail(false).await;
        let draft = c.stage().await.unwrap();
        match change {
            "source" => std::fs::write(
                c.dir.path().join("workspace/first.txt"),
                FIRST.replace("RM38", "RM08"),
            )
            .unwrap(),
            "permission" => {
                let mut s = c.state.write().await;
                let mut config = s.agents[&c.agent].config().clone();
                config
                    .tools
                    .as_mut()
                    .unwrap()
                    .retain(|t| t.name != "read_file");
                s.restore_agent_config(&c.agent, config);
            }
            "disconnect" => c
                .mail
                .disconnect(&c.agent, &c.account.id, Provider::Gmail)
                .await
                .unwrap(),
            _ => assert_eq!(connect(&c.mail, &c.agent).await.id, c.account.id),
        }
        assert!(
            c.approve(&draft, version(&draft)).await.is_err(),
            "{change}"
        );
        assert_eq!(fake.sends.load(Ordering::SeqCst), 0, "{change}");
        if change == "source" {
            let view = owner_report(&c.state, c.agent.clone(), c.run.clone())
                .await
                .unwrap();
            assert_eq!(view["mailDraft"]["id"], draft.id);
            assert_eq!(view["mailDraft"]["to"], json!([]));
            assert_eq!(view["mailDraft"]["subject"], "");
            assert_eq!(view["mailDraft"]["body"], "");
            assert!(view["sources"][0]["version"].is_null());
            assert_eq!(
                c.resolve(&draft, false).await.unwrap().state,
                DraftState::Rejected
            );
        }
    }
}

#[tokio::test]
async fn smtp_delivers_only_the_reviewed_snapshot_without_automatic_reply() {
    let (state, mail, fake, _, agent) = generic_tests::fixture(false).await;
    let mut c = Comparison::new(state, mail, agent, Provider::Email).await;
    c.request["accountLabel"] = json!("other@example.com");
    assert!(c.stage().await.is_err());
    c.request["accountLabel"] = json!(c.account.account_label);
    c.request["sourceVersions"]
        .as_array_mut()
        .unwrap()
        .swap(0, 1);
    assert!(c.stage().await.is_err());
    c.request["sourceVersions"]
        .as_array_mut()
        .unwrap()
        .swap(0, 1);
    c.request["body"] = json!("Pat,\nCan you deliver by noon?\nThanks.");
    let draft = c.stage().await.unwrap();
    assert!(c.resolve(&draft, true).await.is_err());
    assert!(c.approve(&draft, &"0".repeat(64)).await.is_err());
    assert_eq!(fake.sends.load(Ordering::SeqCst), 0);
    assert_eq!(
        c.approve(&draft, version(&draft)).await.unwrap().state,
        DraftState::Sent
    );
    let outgoing = fake.outgoing.lock().unwrap();
    assert_eq!(outgoing.len(), 1);
    assert_eq!(outgoing[0].id, draft.id);
    assert_eq!(outgoing[0].to, ["pat@example.com"]);
    assert_eq!(outgoing[0].subject, "C-906");
    assert_eq!(outgoing[0].body, c.request["body"].as_str().unwrap());
    assert!(!outgoing[0].automatic);
}

#[tokio::test]
async fn receipt_write_failure_keeps_a_single_durable_claim_and_shows_uncertainty() {
    let (c, fake) = Comparison::gmail(false).await;
    let draft = c.stage().await.unwrap();
    let gate = Arc::new(Semaphore::new(0));
    *fake.gate.lock().unwrap() = Some(gate.clone());
    let path = c.dir.path().join("state.json");
    let claim = c.dir.path().join("claim.json");
    let block_receipt = async {
        tokio::time::timeout(Duration::from_secs(5), async {
            while fake.sends.load(Ordering::SeqCst) == 0 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("provider received the send");
        std::fs::rename(&path, &claim).unwrap();
        std::fs::create_dir(&path).unwrap();
        gate.add_permits(1);
    };
    let (sent, ()) = tokio::join!(c.approve(&draft, version(&draft)), block_receipt);
    assert_eq!(sent.unwrap_err(), MailError::Unknown);
    let saved = load_control_plane_snapshot(&ControlPlaneStoreConfig::Json(claim))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(saved.mail_drafts[0].state, DraftState::Sending);
    let view = owner_report(&c.state, c.agent.clone(), c.run.clone())
        .await
        .unwrap();
    assert_eq!(view["mailDraft"]["state"], "unknown");
    assert_eq!(
        c.approve(&draft, version(&draft)).await.unwrap_err(),
        MailError::Conflict
    );
    assert_eq!(c.stage().await.unwrap_err(), MailError::Conflict);
    assert_eq!(fake.sends.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn lost_acknowledgement_and_inflight_restart_both_block_replay() {
    let (mut c, fake) = Comparison::gmail(true).await;
    let draft = c.stage().await.unwrap();
    let gate = Arc::new(Semaphore::new(0));
    *fake.gate.lock().unwrap() = Some(gate.clone());
    let wait = Duration::from_secs(5);
    tokio::select! {
        early = c.approve(&draft, version(&draft)) => panic!("unexpected completion: {early:?}"),
        result = tokio::time::timeout(wait, async {
            while fake.sends.load(Ordering::SeqCst) == 0 {
                tokio::task::yield_now().await;
            }
        }) => result.expect("send started before dropping the HTTP waiter"),
    }
    let store = ControlPlaneStoreConfig::Json(c.dir.path().join("state.json"));
    let inflight = load_control_plane_snapshot(&store).await.unwrap().unwrap();
    assert_eq!(inflight.mail_drafts[0].state, DraftState::Sending);
    gate.add_permits(1);
    let lock = c.mail.lock(&c.agent, Provider::Gmail).await;
    let _guard = tokio::time::timeout(wait, lock.lock())
        .await
        .expect("daemon finalized the send");
    let settled = load_control_plane_snapshot(&store).await.unwrap().unwrap();
    assert_eq!(settled.mail_drafts[0].state, DraftState::Unknown);
    let mut restored = DaemonState::new();
    restored.restore_control_plane_snapshot(inflight).unwrap();
    restored.set_control_plane_store(Some(store));
    assert_eq!(restored.mail_drafts[&draft.id].state, DraftState::Unknown);
    c.state = Arc::new(RwLock::new(restored));
    c.mail = MailManager::new(
        &c.state,
        AgentRunCoordinator::new(c.state.clone(), Arc::new(Semaphore::new(1))),
        c.mail.credentials.clone(),
        fake.clone(),
        c.mail.oauth_apps.clone(),
    );
    let view = owner_report(&c.state, c.agent.clone(), c.run.clone())
        .await
        .unwrap();
    assert_eq!(view["mailDraft"]["state"], "unknown");
    assert_eq!(
        c.approve(&draft, version(&draft)).await.unwrap_err(),
        MailError::Conflict
    );
    assert_eq!(c.stage().await.unwrap_err(), MailError::Conflict);
    assert_eq!(fake.sends.load(Ordering::SeqCst), 1);
}
