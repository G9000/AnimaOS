//! Google Calendar connection, scoped search and read-only history.

pub(crate) mod client;
mod search;
pub(crate) mod store;
#[cfg(test)]
mod tests;

use std::fmt;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Weak};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tokio::sync::RwLock;
use zeroize::Zeroizing;

use crate::agent_runs::AgentRunCoordinator;

use crate::app::SharedDaemonState;
use crate::connectors::oauth_apps::{OAuthAppService, OAuthProvider, ResolvedOAuthApp};
use crate::state::DaemonState;

use self::client::{GoogleCalendarTransport, GoogleTransportError};
use self::store::GoogleCredentialStore;

const PENDING_AUTH_TTL_MS: u64 = 10 * 60 * 1000;
const TOKEN_REFRESH_SKEW_MS: u64 = 60 * 1000;
const MAX_CALENDAR_ID_LENGTH: usize = 256;

static CONNECTOR_ID_SEQUENCE: AtomicU64 = AtomicU64::new(1);

/// Preserve the origin of older runs that predate the explicit follow-up flag.
pub(crate) fn restore_followup_origins(records: &mut [crate::runs::RunRecord]) {
    for record in records {
        if record.system_followup.is_none() {
            record.system_followup = Some(
                record
                    .source_ref
                    .as_deref()
                    .is_some_and(|reference| reference.starts_with("calendar-write:")),
            );
        }
    }
}

pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

// ---------------------------------------------------------------------------
// Durable records (never contain secrets)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GoogleCalendarConnectorRecord {
    pub(crate) id: String,
    pub(crate) agent_id: String,
    #[serde(default)]
    pub(crate) authorization_generation: String,
    /// Non-secret account label (usually the Google account email) shown in
    /// the console. Verified after OAuth completes; older records may lack it.
    #[serde(default)]
    pub(crate) account_label: Option<String>,
    #[serde(default = "default_calendar_ids")]
    pub(crate) calendar_ids: Vec<String>,
    #[serde(default)]
    pub(crate) pending_auth: Option<GooglePendingAuth>,
    #[serde(default)]
    pub(crate) reauth_required: bool,
    #[serde(default = "default_enabled")]
    pub(crate) enabled: bool,
    #[serde(default)]
    pub(crate) deleted_at_ms: Option<u64>,
    pub(crate) created_at_ms: u64,
    pub(crate) updated_at_ms: u64,
}

impl GoogleCalendarConnectorRecord {
    pub(crate) fn is_active(&self) -> bool {
        self.enabled && self.deleted_at_ms.is_none() && self.pending_auth.is_none()
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GooglePendingAuth {
    pub(crate) nonce: String,
    pub(crate) expires_at_ms: u64,
    #[serde(default)]
    pub(crate) config_revision: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CalendarEventDraft {
    pub(crate) calendar_id: String,
    #[serde(default)]
    pub(crate) event_id: Option<String>,
    pub(crate) title: String,
    pub(crate) start: String,
    pub(crate) end: String,
    #[serde(default)]
    pub(crate) location: Option<String>,
    #[serde(default)]
    pub(crate) description: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) enum CalendarWriteOperation {
    Create,
    Update,
    Delete,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) enum CalendarWriteState {
    Pending,
    Applied,
    Rejected,
    Failed,
}

impl CalendarWriteState {
    pub(crate) fn is_terminal(self) -> bool {
        !matches!(self, Self::Pending)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CalendarWriteRecord {
    pub(crate) id: String,
    pub(crate) connector_id: String,
    pub(crate) agent_id: String,
    pub(crate) operation: CalendarWriteOperation,
    pub(crate) draft: CalendarEventDraft,
    pub(crate) summary: String,
    pub(crate) state: CalendarWriteState,
    #[serde(default)]
    pub(crate) error: Option<String>,
    pub(crate) created_at_ms: u64,
    #[serde(default)]
    pub(crate) resolved_at_ms: Option<u64>,
}

fn default_calendar_ids() -> Vec<String> {
    vec!["primary".to_string()]
}

fn default_enabled() -> bool {
    true
}

// ---------------------------------------------------------------------------
// OAuth configuration (daemon-level, from environment)
// ---------------------------------------------------------------------------

const DEFAULT_REDIRECT_URI: &str = "http://127.0.0.1:8080/api/connectors/gcalendar/callback";

#[derive(Clone)]
pub(crate) struct GoogleOAuthConfig {
    pub(crate) client_id: String,
    client_secret: Zeroizing<String>,
    pub(crate) redirect_uri: String,
}

impl GoogleOAuthConfig {
    fn from_resolved(resolved: &ResolvedOAuthApp) -> Self {
        Self {
            client_id: resolved.credentials().client_id().to_string(),
            client_secret: Zeroizing::new(resolved.credentials().client_secret().to_string()),
            redirect_uri: resolved.callback_uri("/api/connectors/gcalendar/callback"),
        }
    }
    #[cfg(test)]
    pub(crate) fn for_tests() -> Self {
        Self {
            client_id: "test-client-id".to_string(),
            client_secret: Zeroizing::new("test-client-secret".to_string()),
            redirect_uri: DEFAULT_REDIRECT_URI.to_string(),
        }
    }

    pub(crate) fn client_secret(&self) -> &str {
        self.client_secret.as_str()
    }

    pub(crate) fn consent_url(&self, nonce: &str) -> String {
        let scope = "https://www.googleapis.com/auth/calendar.events.readonly https://www.googleapis.com/auth/calendar.calendars.readonly";
        format!(
            "https://accounts.google.com/o/oauth2/v2/auth?client_id={}&redirect_uri={}&response_type=code&scope={}&access_type=offline&prompt=consent&state={}",
            url_encode(&self.client_id),
            url_encode(&self.redirect_uri),
            url_encode(scope),
            url_encode(nonce),
        )
    }
}

impl fmt::Debug for GoogleOAuthConfig {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("GoogleOAuthConfig")
            .field("client_id", &self.client_id)
            .field("client_secret", &"[REDACTED]")
            .field("redirect_uri", &self.redirect_uri)
            .finish()
    }
}

pub(crate) fn url_encode(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            encoded.push(byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CalendarError {
    AgentNotFound,
    ConnectorNotFound,
    /// OAuth client credentials are not configured on the daemon.
    Unconfigured,
    PairingNotFound,
    NotConnected,
    ReauthRequired,
    SearchLimit,
    Transport,
    /// Google signed the owner in, but the primary calendar could not be read,
    /// for example because the Calendar API is off for the project.
    AccountLookup,
    Credential,
    Persistence,
    InvalidCalendarId,
}

// ---------------------------------------------------------------------------
// Manager
// ---------------------------------------------------------------------------

#[derive(Clone)]
pub(crate) struct CalendarManager(Arc<CalendarManagerInner>);

pub(crate) struct CalendarManagerInner {
    state: Weak<RwLock<DaemonState>>,
    agent_runs: AgentRunCoordinator,
    credentials: Arc<dyn GoogleCredentialStore>,
    transport: Arc<dyn GoogleCalendarTransport>,
    pub(crate) oauth_apps: OAuthAppService,
}

impl std::ops::Deref for CalendarManager {
    type Target = CalendarManagerInner;

    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl CalendarManager {
    pub(crate) fn new(
        state: &SharedDaemonState,
        agent_runs: AgentRunCoordinator,
        credentials: Arc<dyn GoogleCredentialStore>,
        transport: Arc<dyn GoogleCalendarTransport>,
        oauth_apps: OAuthAppService,
    ) -> Self {
        Self(Arc::new(CalendarManagerInner {
            state: Arc::downgrade(state),
            agent_runs,
            credentials,
            transport,
            oauth_apps,
        }))
    }

    pub(crate) async fn oauth_configured(&self) -> Result<bool, CalendarError> {
        self.oauth_apps
            .status(OAuthProvider::Google)
            .await
            .map(|status| status.configured)
            .map_err(|_| CalendarError::Credential)
    }

    pub(crate) async fn has_provider_dependency(&self, provider: OAuthProvider) -> bool {
        if provider != OAuthProvider::Google {
            return false;
        }
        let Some(state) = self.state.upgrade() else {
            return false;
        };
        let in_use = state
            .read()
            .await
            .calendar_connectors
            .values()
            .any(|record| record.deleted_at_ms.is_none());
        in_use
    }

    fn shared_state(&self) -> Result<SharedDaemonState, CalendarError> {
        self.state.upgrade().ok_or(CalendarError::Persistence)
    }

    pub(crate) async fn connector_for_agent(
        &self,
        agent_id: &str,
    ) -> Option<GoogleCalendarConnectorRecord> {
        let state = self.state.upgrade()?;
        let guard = state.read().await;
        guard
            .calendar_connectors
            .values()
            .find(|connector| connector.agent_id == agent_id && connector.deleted_at_ms.is_none())
            .cloned()
    }

    /// Starts or restarts OAuth, preserving connector identity and selected calendars.
    /// A new nonce invalidates all previously issued consent links.
    pub(crate) async fn begin_connect(
        &self,
        agent_id: &str,
    ) -> Result<(GoogleCalendarConnectorRecord, String), CalendarError> {
        let oauth_lease = self
            .oauth_apps
            .locked_config(OAuthProvider::Google)
            .await
            .map_err(|_| CalendarError::Credential)?;
        let oauth = oauth_lease
            .config()
            .map(GoogleOAuthConfig::from_resolved)
            .ok_or(CalendarError::Unconfigured)?;
        let config_revision = oauth_lease.revision();
        let state = self.shared_state()?;
        let now = now_ms();
        let _transaction = self.agent_runs.control_plane_transaction().await;
        let mut record = {
            let guard = state.read().await;
            if guard.get_agent(agent_id).is_none() {
                return Err(CalendarError::AgentNotFound);
            }
            if let Some(existing) = guard.calendar_connectors.values().find(|connector| {
                connector.agent_id == agent_id && connector.deleted_at_ms.is_none()
            }) {
                existing.clone()
            } else {
                let sequence = CONNECTOR_ID_SEQUENCE.fetch_add(1, Ordering::Relaxed);
                GoogleCalendarConnectorRecord {
                    id: format!("gcalendar-{now}-{sequence}"),
                    agent_id: agent_id.to_string(),
                    authorization_generation: uuid::Uuid::new_v4().to_string(),
                    account_label: None,
                    calendar_ids: default_calendar_ids(),
                    pending_auth: Some(GooglePendingAuth {
                        nonce: uuid::Uuid::new_v4().to_string(),
                        expires_at_ms: now + PENDING_AUTH_TTL_MS,
                        config_revision,
                    }),
                    reauth_required: false,
                    enabled: true,
                    deleted_at_ms: None,
                    created_at_ms: now,
                    updated_at_ms: now,
                }
            }
        };
        record.authorization_generation = uuid::Uuid::new_v4().to_string();
        record.pending_auth = Some(GooglePendingAuth {
            nonce: uuid::Uuid::new_v4().to_string(),
            expires_at_ms: now + PENDING_AUTH_TTL_MS,
            config_revision,
        });
        record.updated_at_ms = now;
        let consent_url = oauth.consent_url(
            &record
                .pending_auth
                .as_ref()
                .expect("pending auth was just set")
                .nonce,
        );

        let persist = {
            let mut guard = state.write().await;
            guard
                .calendar_connectors
                .insert(record.id.clone(), record.clone());
            guard.control_plane_persist_request()
        };
        persist
            .save()
            .await
            .map_err(|_| CalendarError::Persistence)?;
        Ok((record, consent_url))
    }

    /// Completes OAuth from the Google redirect callback. The `nonce` is the
    /// CSRF `state` parameter issued by [`CalendarManager::begin_connect`].
    pub(crate) async fn complete_connect(
        &self,
        nonce: &str,
        code: &str,
    ) -> Result<GoogleCalendarConnectorRecord, CalendarError> {
        let oauth_lease = self
            .oauth_apps
            .locked_config(OAuthProvider::Google)
            .await
            .map_err(|_| CalendarError::Credential)?;
        let oauth = oauth_lease
            .config()
            .map(GoogleOAuthConfig::from_resolved)
            .ok_or(CalendarError::Unconfigured)?;
        let state = self.shared_state()?;
        let now = now_ms();
        // Consume the nonce durably before contacting Google. Keep an expired
        // pending record so a failed exchange cannot accidentally activate old tokens.
        let (connector_id, original_account) = {
            let _transaction = self.agent_runs.control_plane_transaction().await;
            let mut guard = state.write().await;
            let record = guard
                .calendar_connectors
                .values_mut()
                .find(|connector| {
                    connector.enabled
                        && connector.deleted_at_ms.is_none()
                        && connector.pending_auth.as_ref().is_some_and(|pending| {
                            pending.nonce == nonce
                                && pending.expires_at_ms >= now
                                && oauth_lease.revision_is_current(pending.config_revision)
                        })
                })
                .ok_or(CalendarError::PairingNotFound)?;
            let identity = (record.id.clone(), record.account_label.clone());
            record
                .pending_auth
                .as_mut()
                .expect("validated nonce")
                .expires_at_ms = 0;
            record.reauth_required = true;
            record.updated_at_ms = now;
            let persist = guard.control_plane_persist_request();
            drop(guard);
            persist
                .save()
                .await
                .map_err(|_| CalendarError::Persistence)?;
            identity
        };

        let tokens = self
            .transport
            .exchange_code(&oauth, code)
            .await
            .map_err(|_| CalendarError::Transport)?;
        let account_label = self
            .transport
            .primary_calendar(tokens.access_token())
            .await
            .map_err(|_| CalendarError::AccountLookup)?;
        if original_account
            .as_ref()
            .is_some_and(|original| original != &account_label)
        {
            return Err(CalendarError::ReauthRequired);
        }

        let _transaction = self.agent_runs.control_plane_transaction().await;
        // Revalidate after network awaits, including deletion outside this manager.
        {
            let guard = state.read().await;
            let valid = guard
                .calendar_connectors
                .get(&connector_id)
                .is_some_and(|record| {
                    record.enabled
                        && record.deleted_at_ms.is_none()
                        && guard.get_agent(&record.agent_id).is_some()
                        && record.pending_auth.as_ref().is_some_and(|pending| {
                            pending.nonce == nonce && pending.expires_at_ms == 0
                        })
                });
            if !valid {
                return Err(CalendarError::PairingNotFound);
            }
        }
        self.credentials
            .put(&connector_id, tokens)
            .await
            .map_err(|_| CalendarError::Credential)?;
        let persist = {
            let mut guard = state.write().await;
            let Some(record) = guard.calendar_connectors.get_mut(&connector_id) else {
                return Err(CalendarError::ConnectorNotFound);
            };
            record.pending_auth = None;
            record.account_label = Some(account_label);
            record.reauth_required = false;
            record.updated_at_ms = now_ms();
            let agent_id = record.agent_id.clone();
            guard
                .get_agent(&agent_id)
                .ok_or(CalendarError::AgentNotFound)?;
            guard.control_plane_persist_request()
        };
        persist
            .save()
            .await
            .map_err(|_| CalendarError::Persistence)?;

        let guard = state.read().await;
        guard
            .calendar_connectors
            .get(&connector_id)
            .cloned()
            .ok_or(CalendarError::ConnectorNotFound)
    }

    pub(crate) async fn disconnect(
        &self,
        agent_id: &str,
        connector_id: &str,
    ) -> Result<(), CalendarError> {
        let _oauth_lease = self
            .oauth_apps
            .locked_config(OAuthProvider::Google)
            .await
            .map_err(|_| CalendarError::Credential)?;
        let state = self.shared_state()?;
        {
            let guard = state.read().await;
            let owned = guard
                .calendar_connectors
                .get(connector_id)
                .is_some_and(|connector| {
                    connector.agent_id == agent_id && connector.deleted_at_ms.is_none()
                });
            if !owned {
                return Err(CalendarError::ConnectorNotFound);
            }
        }
        self.credentials
            .delete(connector_id)
            .await
            .map_err(|_| CalendarError::Credential)?;

        let now = now_ms();
        let _transaction = self.agent_runs.control_plane_transaction().await;
        let persist = {
            let mut guard = state.write().await;
            let now_record = guard.calendar_connectors.get_mut(connector_id);
            let Some(record) = now_record else {
                return Err(CalendarError::ConnectorNotFound);
            };
            record.enabled = false;
            record.pending_auth = None;
            record.deleted_at_ms = Some(now);
            record.updated_at_ms = now;
            guard.control_plane_persist_request()
        };
        persist
            .save()
            .await
            .map_err(|_| CalendarError::Persistence)?;
        Ok(())
    }

    /// This historical read must never update records or contact the provider.
    pub(crate) async fn list_writes(
        &self,
        agent_id: &str,
        connector_id: &str,
    ) -> Result<Vec<CalendarWriteRecord>, CalendarError> {
        let state = self.shared_state()?;
        let guard = state.read().await;
        if guard
            .calendar_connectors
            .get(connector_id)
            .is_none_or(|connector| connector.agent_id != agent_id)
        {
            return Err(CalendarError::ConnectorNotFound);
        }
        let mut writes = guard
            .calendar_writes
            .values()
            .filter(|write| write.agent_id == agent_id && write.connector_id == connector_id)
            .cloned()
            .collect::<Vec<_>>();
        writes.sort_by(|left, right| {
            right
                .created_at_ms
                .cmp(&left.created_at_ms)
                .then_with(|| right.id.cmp(&left.id))
        });
        Ok(writes)
    }

    /// Loads tokens from the vault and refreshes them when expired. On a
    /// rejected refresh the connector is flagged `reauth_required`.
    async fn fresh_access_token(
        &self,
        connector: &GoogleCalendarConnectorRecord,
    ) -> Result<String, CalendarError> {
        let tokens = self
            .credentials
            .load(&connector.id)
            .await
            .map_err(|_| CalendarError::Credential)?
            .ok_or(CalendarError::ReauthRequired)?;
        let now = now_ms();
        if tokens.expires_at_ms() > now + TOKEN_REFRESH_SKEW_MS {
            return Ok(tokens.access_token().to_string());
        }
        let oauth_lease = self
            .oauth_apps
            .locked_config(OAuthProvider::Google)
            .await
            .map_err(|_| CalendarError::Credential)?;
        let oauth = oauth_lease
            .config()
            .map(GoogleOAuthConfig::from_resolved)
            .ok_or(CalendarError::ReauthRequired)?;
        let refreshed = match self
            .transport
            .refresh_tokens(&oauth, tokens.refresh_token())
            .await
        {
            Ok(refreshed) => refreshed,
            Err(GoogleTransportError::Unauthorized) => {
                self.flag_reauth_required(&connector.id).await;
                return Err(CalendarError::ReauthRequired);
            }
            Err(_) => return Err(CalendarError::Transport),
        };
        let access_token = refreshed.access_token().to_string();
        self.credentials
            .put(&connector.id, refreshed)
            .await
            .map_err(|_| CalendarError::Credential)?;
        Ok(access_token)
    }

    /// Marks the connector as needing reauthorization (best-effort persist).
    async fn flag_reauth_required(&self, connector_id: &str) {
        let Some(state) = self.state.upgrade() else {
            return;
        };
        let _transaction = self.agent_runs.control_plane_transaction().await;
        let persist = {
            let mut guard = state.write().await;
            let now = now_ms();
            match guard.calendar_connectors.get_mut(connector_id) {
                Some(record) if !record.reauth_required => {
                    record.reauth_required = true;
                    record.updated_at_ms = now;
                    Some(guard.control_plane_persist_request())
                }
                _ => None,
            }
        };
        if let Some(persist) = persist {
            let _ = persist.save().await;
        }
    }
}

fn map_transport_error(error: GoogleTransportError) -> CalendarError {
    match error {
        GoogleTransportError::Unauthorized => CalendarError::ReauthRequired,
        _ => CalendarError::Transport,
    }
}

fn validate_calendar_id(calendar_id: &str) -> Result<(), CalendarError> {
    let valid = !calendar_id.is_empty()
        && calendar_id.len() <= MAX_CALENDAR_ID_LENGTH
        && calendar_id.chars().all(|ch| !ch.is_control());
    if valid {
        Ok(())
    } else {
        Err(CalendarError::InvalidCalendarId)
    }
}
