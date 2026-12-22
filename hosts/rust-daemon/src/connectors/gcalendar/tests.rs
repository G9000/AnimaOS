use std::sync::{Arc, Mutex};

use anima_core::AgentConfig;
use async_trait::async_trait;
use tokio::sync::{RwLock, Semaphore};
use zeroize::Zeroizing;

use crate::agent_runs::AgentRunCoordinator;
use crate::app::SharedDaemonState;
use crate::connectors::gcalendar::client::{GoogleCalendarTransport, GoogleTransportError};
use crate::connectors::gcalendar::store::{
    GoogleCredentialStore, GoogleOAuthTokens, InMemoryGoogleCredentialStore,
};
use crate::connectors::gcalendar::{
    now_ms, CalendarError, CalendarManager, CalendarWriteRecord, GoogleOAuthConfig,
};
use crate::connectors::oauth_apps::{
    InMemoryOAuthAppVault, OAuthAppCredentials, OAuthAppService, OAuthEnvironment, OAuthProvider,
};
use crate::state::DaemonState;

struct EmptyEnvironment;

impl OAuthEnvironment for EmptyEnvironment {
    fn get(&self, _name: &str) -> Option<String> {
        None
    }
}

fn oauth_apps() -> OAuthAppService {
    OAuthAppService::with_backends(
        Arc::new(InMemoryOAuthAppVault::default()),
        Arc::new(EmptyEnvironment),
    )
}

struct FakeGoogleTransport {
    account: Mutex<String>,
    exchanges: std::sync::atomic::AtomicUsize,
    tokens: Mutex<Option<Result<GoogleOAuthTokens, GoogleTransportError>>>,
    refreshed: Mutex<Option<Result<GoogleOAuthTokens, GoogleTransportError>>>,
    searched: Mutex<Vec<String>>,
    exchange_entered: Mutex<Option<Arc<Semaphore>>>,
    exchange_gate: Mutex<Option<Arc<Semaphore>>>,
    primary_error: Mutex<Option<GoogleTransportError>>,
}

impl FakeGoogleTransport {
    fn new() -> Self {
        Self {
            account: Mutex::new("owner@example.com".to_string()),
            exchanges: std::sync::atomic::AtomicUsize::new(0),
            tokens: Mutex::new(Some(Ok(GoogleOAuthTokens::new(
                Zeroizing::new("access-initial".to_string()),
                Zeroizing::new("refresh-initial".to_string()),
                now_ms() + 3_600_000,
            )))),
            refreshed: Mutex::new(None),
            searched: Mutex::new(Vec::new()),
            exchange_entered: Mutex::new(None),
            exchange_gate: Mutex::new(None),
            primary_error: Mutex::new(None),
        }
    }
}

#[async_trait]
impl GoogleCalendarTransport for FakeGoogleTransport {
    async fn exchange_code(
        &self,
        _config: &GoogleOAuthConfig,
        _code: &str,
    ) -> Result<GoogleOAuthTokens, GoogleTransportError> {
        self.exchanges
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        if let Some(entered) = self.exchange_entered.lock().unwrap().clone() {
            entered.add_permits(1);
        }
        let gate = self.exchange_gate.lock().unwrap().clone();
        if let Some(gate) = gate {
            gate.acquire().await.unwrap().forget();
        }
        self.tokens
            .lock()
            .unwrap()
            .take()
            .unwrap_or(Err(GoogleTransportError::Unavailable))
    }

    async fn refresh_tokens(
        &self,
        _config: &GoogleOAuthConfig,
        _refresh_token: &str,
    ) -> Result<GoogleOAuthTokens, GoogleTransportError> {
        self.refreshed
            .lock()
            .unwrap()
            .take()
            .unwrap_or(Err(GoogleTransportError::Unavailable))
    }

    async fn primary_calendar(&self, _access_token: &str) -> Result<String, GoogleTransportError> {
        if let Some(error) = self.primary_error.lock().unwrap().take() {
            return Err(error);
        }
        Ok(self.account.lock().unwrap().clone())
    }

    async fn search_events(
        &self,
        _access_token: &str,
        calendar_id: &str,
        _time_min: &str,
        _time_max: &str,
    ) -> Result<Vec<crate::connected_search::IndexedDocument>, GoogleTransportError> {
        self.searched.lock().unwrap().push(calendar_id.to_owned());
        Ok(Vec::new())
    }
}

struct Fixture {
    state: SharedDaemonState,
    manager: CalendarManager,
    transport: Arc<FakeGoogleTransport>,
    credentials: Arc<InMemoryGoogleCredentialStore>,
    agent_id: String,
}

async fn fixture(oauth: Option<GoogleOAuthConfig>) -> Fixture {
    fixture_with_transport(oauth, Arc::new(FakeGoogleTransport::new())).await
}

async fn fixture_with_transport(
    oauth: Option<GoogleOAuthConfig>,
    transport: Arc<FakeGoogleTransport>,
) -> Fixture {
    let state: SharedDaemonState = Arc::new(RwLock::new(DaemonState::new()));
    let agent_id = state
        .write()
        .await
        .create_agent(test_config("calendar-owner"))
        .expect("agent should be created")
        .state
        .id;
    let agent_runs = AgentRunCoordinator::new(Arc::clone(&state), Arc::new(Semaphore::new(2)));
    let credentials = Arc::new(InMemoryGoogleCredentialStore::default());
    let oauth_apps = oauth_apps();
    if let Some(config) = oauth {
        let client_secret = config.client_secret().to_string();
        oauth_apps
            .put(
                OAuthProvider::Google,
                OAuthAppCredentials::new(
                    OAuthProvider::Google,
                    config.client_id,
                    client_secret,
                    None,
                )
                .unwrap(),
            )
            .await
            .unwrap();
    }
    let manager = CalendarManager::new(
        &state,
        agent_runs,
        credentials.clone(),
        transport.clone(),
        oauth_apps,
    );
    Fixture {
        state,
        manager,
        transport,
        credentials,
        agent_id,
    }
}

#[tokio::test]
async fn profile_owner_calendar_registration_releases_state_after_final_manager_drops() {
    let private = tempfile::tempdir().unwrap();
    let payload = private.path().join("control-plane.json");
    let fixture = fixture(None).await;
    fixture.state.write().await.profile_owner =
        Some(crate::profile_owner::ProfileOwner::acquire([payload.clone()]).unwrap());
    let state = Arc::downgrade(&fixture.state);

    drop(fixture);

    assert!(
        state.upgrade().is_none(),
        "calendar registration retained daemon state"
    );
    assert!(crate::profile_owner::ProfileOwner::acquire([payload]).is_ok());
}

#[tokio::test]
async fn profile_owner_active_calendar_manager_retains_custody_until_its_final_drop() {
    let private = tempfile::tempdir().unwrap();
    let payload = private.path().join("control-plane.json");
    let fixture = fixture(None).await;
    fixture.state.write().await.profile_owner =
        Some(crate::profile_owner::ProfileOwner::acquire([payload.clone()]).unwrap());
    let state = Arc::downgrade(&fixture.state);
    let active_manager = fixture.manager.clone();

    drop(fixture);
    assert!(
        state.upgrade().is_some(),
        "active calendar work lost its daemon state"
    );
    assert!(crate::profile_owner::ProfileOwner::acquire([payload.clone()]).is_err());

    drop(active_manager);

    assert!(
        state.upgrade().is_none(),
        "retired calendar work retained daemon state"
    );
    assert!(crate::profile_owner::ProfileOwner::acquire([payload]).is_ok());
}

#[tokio::test]
async fn saving_google_oauth_config_enables_calendar_without_restart() {
    let fixture = fixture(None).await;
    assert!(!fixture.manager.oauth_configured().await.unwrap());

    fixture
        .manager
        .oauth_apps
        .put(
            OAuthProvider::Google,
            OAuthAppCredentials::new(OAuthProvider::Google, "live-client", "live-secret", None)
                .unwrap(),
        )
        .await
        .unwrap();

    assert!(fixture.manager.oauth_configured().await.unwrap());
    assert!(fixture
        .manager
        .begin_connect(&fixture.agent_id)
        .await
        .unwrap()
        .1
        .contains("live-client"));
}

#[tokio::test]
async fn callback_rejects_oauth_config_revision_changed_after_begin() {
    let fixture = fixture(Some(GoogleOAuthConfig::for_tests())).await;
    let (pairing, _) = fixture
        .manager
        .begin_connect(&fixture.agent_id)
        .await
        .unwrap();
    fixture
        .manager
        .oauth_apps
        .put(
            OAuthProvider::Google,
            OAuthAppCredentials::new(OAuthProvider::Google, "new-client", "new-secret", None)
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(
        fixture
            .manager
            .complete_connect(&pairing.pending_auth.unwrap().nonce, "code")
            .await
            .unwrap_err(),
        CalendarError::PairingNotFound
    );
    assert_eq!(
        fixture
            .transport
            .exchanges
            .load(std::sync::atomic::Ordering::SeqCst),
        0
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn google_config_mutation_waits_for_calendar_oauth_callback() {
    let fixture = fixture(Some(GoogleOAuthConfig::for_tests())).await;
    let (pairing, _) = fixture
        .manager
        .begin_connect(&fixture.agent_id)
        .await
        .unwrap();
    let entered = Arc::new(Semaphore::new(0));
    let release = Arc::new(Semaphore::new(0));
    *fixture.transport.exchange_entered.lock().unwrap() = Some(entered.clone());
    *fixture.transport.exchange_gate.lock().unwrap() = Some(release.clone());

    let callback = {
        let manager = fixture.manager.clone();
        let nonce = pairing.pending_auth.unwrap().nonce;
        tokio::spawn(async move { manager.complete_connect(&nonce, "code").await })
    };
    entered.acquire().await.unwrap().forget();
    let mutation = {
        let service = fixture.manager.oauth_apps.clone();
        tokio::spawn(async move {
            service
                .put(
                    OAuthProvider::Google,
                    OAuthAppCredentials::new(
                        OAuthProvider::Google,
                        "replacement-client",
                        "replacement-secret",
                        None,
                    )
                    .unwrap(),
                )
                .await
        })
    };
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(50), async {
            while !mutation.is_finished() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .is_err()
    );
    release.add_permits(1);
    callback.await.unwrap().unwrap();
    mutation.await.unwrap().unwrap();
}

#[tokio::test]
async fn every_non_deleted_calendar_connector_blocks_google_config_changes() {
    let fixture = fixture(Some(GoogleOAuthConfig::for_tests())).await;
    let (pairing, _) = fixture
        .manager
        .begin_connect(&fixture.agent_id)
        .await
        .unwrap();
    assert!(
        fixture
            .manager
            .has_provider_dependency(OAuthProvider::Google)
            .await
    );

    {
        let mut state = fixture.state.write().await;
        let record = state.calendar_connectors.get_mut(&pairing.id).unwrap();
        record.pending_auth = None;
        record.reauth_required = true;
        record.enabled = false;
    }
    assert!(
        fixture
            .manager
            .has_provider_dependency(OAuthProvider::Google)
            .await
    );
    assert!(
        !fixture
            .manager
            .has_provider_dependency(OAuthProvider::Microsoft)
            .await
    );

    fixture
        .state
        .write()
        .await
        .calendar_connectors
        .get_mut(&pairing.id)
        .unwrap()
        .deleted_at_ms = Some(now_ms());
    assert!(
        !fixture
            .manager
            .has_provider_dependency(OAuthProvider::Google)
            .await
    );
}

fn test_config(name: &str) -> AgentConfig {
    AgentConfig {
        name: name.to_string(),
        model: "deterministic".into(),
        provider: None,
        bio: None,
        lore: None,
        knowledge: None,
        topics: None,
        adjectives: None,
        style: None,
        system: None,
        tools: None,
        plugins: None,
        settings: None,
        fallbacks: Vec::new(),
    }
}

async fn archived_write(fixture: &Fixture, id: &str) -> CalendarWriteRecord {
    let record: CalendarWriteRecord = serde_json::from_value(serde_json::json!({
        "id": "old-write", "connectorId": id, "agentId": fixture.agent_id,
        "operation": "Create", "summary": "Saved event", "state": "Pending", "createdAtMs": 1,
        "draft": {"calendarId": "primary", "title": "Saved event", "start": "2026-09-02T12:00:00Z", "end": "2026-09-02T13:00:00Z"}
    })).unwrap();
    fixture
        .state
        .write()
        .await
        .calendar_writes
        .insert(record.id.clone(), record.clone());
    record
}

async fn enable_search(fixture: &Fixture, id: &str) -> String {
    let mut state = fixture.state.write().await;
    let tools = state
        .tool_registry
        .resolve_descriptors(["connected_search"])
        .unwrap();
    state
        .update_agent(
            &fixture.agent_id,
            anima_core::AgentConfigUpdate {
                tools: Some(tools),
                ..Default::default()
            },
        )
        .unwrap();
    let source = crate::connected_search::source_authority(&state, &fixture.agent_id, id).unwrap();
    state.connected_search.sources.insert(
        id.into(),
        crate::connected_search::SourceIndex::new(&source),
    );
    source.generation
}

async fn connect(fixture: &Fixture) -> crate::connectors::gcalendar::GoogleCalendarConnectorRecord {
    let (record, _url) = fixture
        .manager
        .begin_connect(&fixture.agent_id)
        .await
        .expect("connect should begin");
    let nonce = record
        .pending_auth
        .as_ref()
        .expect("pending auth present")
        .nonce
        .clone();
    fixture
        .manager
        .complete_connect(&nonce, "auth-code")
        .await
        .expect("connect should complete")
}

#[tokio::test]
async fn begin_connect_creates_pairing_record_and_consent_url() {
    let fixture = fixture(Some(GoogleOAuthConfig::for_tests())).await;
    let (record, consent_url) = fixture
        .manager
        .begin_connect(&fixture.agent_id)
        .await
        .expect("connect should begin");
    assert!(record.pending_auth.is_some());
    assert!(!record.is_active());
    assert!(consent_url.starts_with("https://accounts.google.com/o/oauth2/v2/auth?"));
    assert!(consent_url.contains("access_type=offline"));
    assert!(consent_url.contains("state="));
    let scope = consent_url
        .split("scope=")
        .nth(1)
        .unwrap()
        .split('&')
        .next()
        .unwrap();
    assert_eq!(scope, super::url_encode("https://www.googleapis.com/auth/calendar.events.readonly https://www.googleapis.com/auth/calendar.calendars.readonly"));

    let duplicate = fixture.manager.begin_connect(&fixture.agent_id).await;
    let duplicate = duplicate.expect("pairing can restart").0;
    assert_eq!(duplicate.id, record.id);
    assert_ne!(duplicate.pending_auth, record.pending_auth);

    let missing = fixture.manager.begin_connect("agent-missing").await;
    assert_eq!(missing.unwrap_err(), CalendarError::AgentNotFound);
}

#[tokio::test]
async fn begin_connect_requires_oauth_configuration() {
    let fixture = fixture(None).await;
    let result = fixture.manager.begin_connect(&fixture.agent_id).await;
    assert_eq!(result.unwrap_err(), CalendarError::Unconfigured);
}

#[tokio::test]
async fn reconnect_preserves_identity_and_read_only_history_and_invalidates_old_nonce() {
    let fixture = fixture(Some(GoogleOAuthConfig::for_tests())).await;
    let original = connect(&fixture).await;
    let write = archived_write(&fixture, &original.id).await;
    fixture
        .state
        .write()
        .await
        .calendar_connectors
        .get_mut(&original.id)
        .unwrap()
        .reauth_required = true;
    let (first, _) = fixture
        .manager
        .begin_connect(&fixture.agent_id)
        .await
        .unwrap();
    let (second, _) = fixture
        .manager
        .begin_connect(&fixture.agent_id)
        .await
        .unwrap();
    assert_eq!(second.id, original.id);
    assert_eq!(second.created_at_ms, original.created_at_ms);
    assert_eq!(
        fixture
            .manager
            .complete_connect(&first.pending_auth.unwrap().nonce, "old")
            .await
            .unwrap_err(),
        CalendarError::PairingNotFound
    );
    *fixture.transport.tokens.lock().unwrap() = Some(Ok(GoogleOAuthTokens::new(
        Zeroizing::new("new-access".into()),
        Zeroizing::new("new-refresh".into()),
        now_ms() + 3_600_000,
    )));
    let nonce = second.pending_auth.unwrap().nonce;
    let active = fixture
        .manager
        .complete_connect(&nonce, "new")
        .await
        .unwrap();
    assert!(!active.reauth_required);
    assert!(active.is_active());
    assert_eq!(
        fixture
            .manager
            .list_writes(&fixture.agent_id, &active.id)
            .await
            .unwrap(),
        vec![write]
    );
    assert_eq!(
        fixture
            .manager
            .complete_connect(&nonce, "replay")
            .await
            .unwrap_err(),
        CalendarError::PairingNotFound
    );
    assert_eq!(
        fixture
            .transport
            .exchanges
            .load(std::sync::atomic::Ordering::SeqCst),
        2
    );
}

#[tokio::test]
async fn reconnect_cannot_switch_to_another_account() {
    let fixture = fixture(Some(GoogleOAuthConfig::for_tests())).await;
    let original = connect(&fixture).await;
    fixture
        .state
        .write()
        .await
        .calendar_connectors
        .get_mut(&original.id)
        .unwrap()
        .reauth_required = true;
    let (pairing, _) = fixture
        .manager
        .begin_connect(&fixture.agent_id)
        .await
        .unwrap();
    *fixture.transport.account.lock().unwrap() = "other@example.com".into();
    *fixture.transport.tokens.lock().unwrap() = Some(Ok(GoogleOAuthTokens::new(
        Zeroizing::new("other-access".into()),
        Zeroizing::new("other-refresh".into()),
        now_ms() + 3_600_000,
    )));
    assert_eq!(
        fixture
            .manager
            .complete_connect(&pairing.pending_auth.unwrap().nonce, "other")
            .await
            .unwrap_err(),
        CalendarError::ReauthRequired
    );
    assert_eq!(
        fixture
            .credentials
            .load(&original.id)
            .await
            .unwrap()
            .unwrap()
            .access_token(),
        "access-initial"
    );
}

#[tokio::test]
async fn unreadable_primary_calendar_is_reported_apart_from_a_failed_exchange() {
    let fixture = fixture(Some(GoogleOAuthConfig::for_tests())).await;
    let (pairing, _) = fixture
        .manager
        .begin_connect(&fixture.agent_id)
        .await
        .unwrap();
    *fixture.transport.primary_error.lock().unwrap() = Some(GoogleTransportError::Unavailable);
    let nonce = pairing.pending_auth.unwrap().nonce;
    assert_eq!(
        fixture
            .manager
            .complete_connect(&nonce, "code")
            .await
            .unwrap_err(),
        CalendarError::AccountLookup
    );
}

#[tokio::test]
async fn failed_exchange_consumes_nonce_and_restart_can_issue_a_new_one() {
    let fixture = fixture(Some(GoogleOAuthConfig::for_tests())).await;
    let (pairing, _) = fixture
        .manager
        .begin_connect(&fixture.agent_id)
        .await
        .unwrap();
    *fixture.transport.tokens.lock().unwrap() = Some(Err(GoogleTransportError::Unavailable));
    let nonce = pairing.pending_auth.unwrap().nonce;
    assert_eq!(
        fixture
            .manager
            .complete_connect(&nonce, "failed")
            .await
            .unwrap_err(),
        CalendarError::Transport
    );
    assert_eq!(
        fixture
            .manager
            .complete_connect(&nonce, "replay")
            .await
            .unwrap_err(),
        CalendarError::PairingNotFound
    );
    assert_eq!(
        fixture
            .transport
            .exchanges
            .load(std::sync::atomic::Ordering::SeqCst),
        1
    );
    assert!(fixture
        .manager
        .begin_connect(&fixture.agent_id)
        .await
        .is_ok());
}

#[tokio::test]
async fn concurrent_pairing_starts_share_one_connector_and_only_latest_nonce_completes() {
    let fixture = fixture(Some(GoogleOAuthConfig::for_tests())).await;
    let (first, second) = tokio::join!(
        fixture.manager.begin_connect(&fixture.agent_id),
        fixture.manager.begin_connect(&fixture.agent_id)
    );
    let first = first.unwrap().0;
    let second = second.unwrap().0;
    assert_eq!(first.id, second.id);
    assert_eq!(fixture.state.read().await.calendar_connectors.len(), 1);
    let current = fixture
        .manager
        .connector_for_agent(&fixture.agent_id)
        .await
        .unwrap();
    let nonce = current.pending_auth.unwrap().nonce;
    let (first, second) = tokio::join!(
        fixture.manager.complete_connect(&nonce, "same"),
        fixture.manager.complete_connect(&nonce, "same")
    );
    assert_eq!(usize::from(first.is_ok()) + usize::from(second.is_ok()), 1);
    assert_eq!(
        fixture
            .transport
            .exchanges
            .load(std::sync::atomic::Ordering::SeqCst),
        1
    );
}

#[tokio::test]
async fn complete_connect_rejects_unknown_or_expired_nonce() {
    let fixture = fixture(Some(GoogleOAuthConfig::for_tests())).await;
    let result = fixture
        .manager
        .complete_connect("bogus-nonce", "auth-code")
        .await;
    assert_eq!(result.unwrap_err(), CalendarError::PairingNotFound);
}

#[tokio::test]
async fn complete_connect_stores_tokens_without_changing_tool_grants() {
    let fixture = fixture(Some(GoogleOAuthConfig::for_tests())).await;
    let record = connect(&fixture).await;
    assert!(record.is_active());
    assert_eq!(record.account_label.as_deref(), Some("owner@example.com"));

    let stored = fixture
        .credentials
        .load(&record.id)
        .await
        .expect("vault read")
        .expect("tokens stored");
    assert_eq!(stored.access_token(), "access-initial");
    assert_eq!(stored.refresh_token(), "refresh-initial");

    let snapshot = fixture
        .state
        .read()
        .await
        .get_agent(&fixture.agent_id)
        .expect("agent snapshot");
    assert!(!snapshot
        .state
        .config
        .tools
        .iter()
        .flatten()
        .any(|t| t.name.starts_with("calendar_")));
}

#[tokio::test]
async fn search_reads_only_current_selected_calendars_after_owner_opt_in() {
    let fixture = fixture(Some(GoogleOAuthConfig::for_tests())).await;
    let record = connect(&fixture).await;
    fixture
        .state
        .write()
        .await
        .calendar_connectors
        .get_mut(&record.id)
        .unwrap()
        .calendar_ids = vec!["selected".into()];
    let generation = enable_search(&fixture, &record.id).await;
    let search = |generation| {
        fixture
            .manager
            .search_documents(&fixture.agent_id, &record.id, generation)
    };
    assert_eq!(
        search("stale").await.unwrap_err(),
        CalendarError::NotConnected
    );
    assert!(fixture.transport.searched.lock().unwrap().is_empty());
    search(&generation).await.unwrap();
    assert_eq!(
        *fixture.transport.searched.lock().unwrap(),
        vec!["selected"]
    );
    fixture
        .state
        .write()
        .await
        .calendar_connectors
        .get_mut(&record.id)
        .unwrap()
        .calendar_ids = vec!["another".into()];
    assert_eq!(
        search(&generation).await.unwrap_err(),
        CalendarError::NotConnected
    );
    assert_eq!(
        *fixture.transport.searched.lock().unwrap(),
        vec!["selected"]
    );
}

#[tokio::test]
async fn expired_tokens_refresh_and_rejected_refresh_flags_reauth() {
    let fixture = fixture(Some(GoogleOAuthConfig::for_tests())).await;
    let record = connect(&fixture).await;
    let generation = enable_search(&fixture, &record.id).await;
    fixture
        .credentials
        .put(
            &record.id,
            GoogleOAuthTokens::new(
                Zeroizing::new("access-stale".to_string()),
                Zeroizing::new("refresh-stale".to_string()),
                now_ms().saturating_sub(1_000),
            ),
        )
        .await
        .unwrap();
    *fixture.transport.refreshed.lock().unwrap() = Some(Ok(GoogleOAuthTokens::new(
        Zeroizing::new("access-fresh".to_string()),
        Zeroizing::new("refresh-fresh".to_string()),
        now_ms() + 3_600_000,
    )));
    fixture
        .manager
        .search_documents(&fixture.agent_id, &record.id, &generation)
        .await
        .expect("refresh should recover access");
    assert_eq!(
        fixture
            .credentials
            .load(&record.id)
            .await
            .unwrap()
            .unwrap()
            .access_token(),
        "access-fresh"
    );

    // Now make the refresh get rejected: the connector must flag reauth.
    fixture
        .credentials
        .put(
            &record.id,
            GoogleOAuthTokens::new(
                Zeroizing::new("access-stale".to_string()),
                Zeroizing::new("refresh-stale".to_string()),
                now_ms().saturating_sub(1_000),
            ),
        )
        .await
        .unwrap();
    *fixture.transport.refreshed.lock().unwrap() = Some(Err(GoogleTransportError::Unauthorized));
    let result = fixture
        .manager
        .search_documents(&fixture.agent_id, &record.id, &generation)
        .await;
    assert_eq!(result.unwrap_err(), CalendarError::ReauthRequired);
    let flagged = fixture
        .state
        .read()
        .await
        .calendar_connectors
        .get(&record.id)
        .expect("connector present")
        .reauth_required;
    assert!(flagged, "rejected refresh should flag reauthorization");
}

#[tokio::test]
async fn disconnect_removes_access_but_preserves_inert_history_across_restart() {
    let fixture = fixture(Some(GoogleOAuthConfig::for_tests())).await;
    let record = connect(&fixture).await;
    let write = archived_write(&fixture, &record.id).await;

    fixture
        .manager
        .disconnect(&fixture.agent_id, &record.id)
        .await
        .expect("disconnect should succeed");

    let guard = fixture.state.read().await;
    let tombstoned = guard
        .calendar_connectors
        .get(&record.id)
        .expect("connector retained as tombstone");
    assert!(!tombstoned.enabled);
    assert!(tombstoned.deleted_at_ms.is_some());
    assert_eq!(guard.calendar_writes.get(&write.id), Some(&write));
    let snapshot = guard.control_plane_snapshot();
    drop(guard);
    let mut restored = DaemonState::new();
    restored.restore_control_plane_snapshot(snapshot).unwrap();
    assert_eq!(restored.calendar_writes.get(&write.id), Some(&write));
    assert_eq!(
        fixture
            .manager
            .list_writes(&fixture.agent_id, &record.id)
            .await
            .unwrap(),
        vec![write]
    );
    assert_eq!(
        fixture
            .manager
            .list_writes("another-agent", &record.id)
            .await
            .unwrap_err(),
        CalendarError::ConnectorNotFound
    );
    assert!(fixture.transport.searched.lock().unwrap().is_empty());
    assert!(fixture
        .credentials
        .load(&record.id)
        .await
        .expect("vault read")
        .is_none());
}

#[tokio::test]
async fn calendar_state_round_trips_through_the_control_plane_snapshot() {
    const SENTINEL: &str = "google-refresh-sentinel";
    let fixture = fixture(Some(GoogleOAuthConfig::for_tests())).await;
    let record = connect(&fixture).await;
    fixture
        .credentials
        .put(
            &record.id,
            GoogleOAuthTokens::new(
                Zeroizing::new("access".to_string()),
                Zeroizing::new(SENTINEL.to_string()),
                now_ms() + 3_600_000,
            ),
        )
        .await
        .unwrap();
    let saved = archived_write(&fixture, &record.id).await;

    let snapshot = fixture.state.read().await.control_plane_snapshot();
    let serialized = serde_json::to_string(&snapshot).expect("snapshot serializes");
    assert!(
        !serialized.contains(SENTINEL),
        "snapshot must never contain OAuth tokens"
    );
    let restored: crate::control_plane_store::ControlPlaneSnapshot =
        serde_json::from_str(&serialized).expect("snapshot deserializes");

    let mut target = DaemonState::new();
    target
        .restore_control_plane_snapshot(restored)
        .expect("calendar state should restore");
    assert!(target.calendar_connectors.contains_key(&record.id));
    assert_eq!(target.calendar_writes.get(&saved.id), Some(&saved));
}

#[tokio::test]
async fn legacy_calendar_followup_origin_is_restored_without_changing_source_refs() {
    let fixture = fixture(Some(GoogleOAuthConfig::for_tests())).await;
    let mut snapshot = fixture.state.read().await.control_plane_snapshot();
    let now = now_ms();
    for (reference, origin) in [
        ("calendar-write:legacy", None),
        ("ordinary-api", None),
        ("calendar-write:ordinary-api", Some(false)),
        ("calendar-write:trusted", Some(true)),
    ] {
        let mut run = crate::runs::RunRecord::running(
            crate::runs::RunStart {
                agent_id: fixture.agent_id.clone(),
                session_id: format!("direct:{reference}"),
                source: crate::runs::RunSource::Api,
                source_ref: Some(reference.into()),
                idempotency_key: None,
                text: "Stored input".into(),
                model: "test".into(),
                provider: None,
                parent_run_id: None,
            },
            now,
        );
        run.system_followup = origin;
        snapshot.runs.push(run);
    }
    let mut json = serde_json::to_value(&snapshot).unwrap();
    for run in json["runs"].as_array_mut().unwrap() {
        if matches!(
            run["sourceRef"].as_str(),
            Some("calendar-write:legacy" | "ordinary-api")
        ) {
            run.as_object_mut().unwrap().remove("systemFollowup");
        }
    }
    let mut restored = DaemonState::new();
    restored
        .restore_control_plane_snapshot(serde_json::from_value(json).unwrap())
        .unwrap();
    let restored = restored.control_plane_snapshot();
    assert_eq!(restored.runs.len(), 4);
    for run in &restored.runs {
        assert_eq!(
            run.system_followup,
            Some(matches!(
                run.source_ref.as_deref(),
                Some("calendar-write:legacy" | "calendar-write:trusted")
            ))
        );
    }
    // Saving and restoring the upgraded snapshot must retain explicit false,
    // even when the ordinary run's reference resembles a legacy follow-up.
    let mut second = DaemonState::new();
    second
        .restore_control_plane_snapshot(
            serde_json::from_str(&serde_json::to_string(&restored).unwrap()).unwrap(),
        )
        .unwrap();
    assert_eq!(second.control_plane_snapshot().runs, restored.runs);
}
