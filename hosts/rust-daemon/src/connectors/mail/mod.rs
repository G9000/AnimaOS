//! Daemon-owned mail with immutable drafts and explicit owner-approved send policies.
pub(crate) mod client;
pub(crate) mod credentials;
pub(crate) mod generic;
#[cfg(test)]
pub(crate) mod generic_tests;
mod mailbox;
mod search;
#[cfg(test)]
mod tests;
use super::gcalendar::{
    now_ms,
    store::{GoogleCredentialStore, GoogleOAuthTokens},
};
use super::oauth_apps::{OAuthAppService, OAuthProvider, ResolvedOAuthApp};
use crate::{
    agent_runs::AgentRunCoordinator, app::SharedDaemonState, runs::RunLink, state::DaemonState,
};
use anima_service_adapters::email::EmailTransport;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use client::MailTransport;
pub(crate) use generic::{GenericEmailSettings, GenericEmailSetup};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    sync::{Arc, Weak},
    time::Duration,
};
use tokio::sync::{Mutex, RwLock};
use zeroize::Zeroizing;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Provider {
    Gmail,
    Outlook,
    Email,
}
impl Provider {
    pub(crate) fn parse(v: &str) -> Result<Self, MailError> {
        match v {
            "gmail" => Ok(Self::Gmail),
            "outlook" => Ok(Self::Outlook),
            "email" => Ok(Self::Email),
            _ => Err(MailError::Invalid),
        }
    }
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Gmail => "gmail",
            Self::Outlook => "outlook",
            Self::Email => "email",
        }
    }
    fn oauth_provider(self) -> Option<OAuthProvider> {
        match self {
            Self::Gmail => Some(OAuthProvider::Google),
            Self::Outlook => Some(OAuthProvider::Microsoft),
            Self::Email => None,
        }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MailConnector {
    pub(crate) id: String,
    pub(crate) agent_id: String,
    #[serde(rename = "type")]
    pub(crate) provider: Provider,
    pub(crate) account_label: Option<String>,
    pub(crate) status: String,
    pub(crate) created_at_ms: u64,
    pub(crate) updated_at_ms: u64,
    pub(crate) last_synced_at_ms: Option<u64>,
    pub(crate) error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) email: Option<GenericEmailSettings>,
}
#[derive(Clone, Debug, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MailMessage {
    pub(crate) id: String,
    pub(crate) from: String,
    pub(crate) subject: String,
    pub(crate) preview: String,
    pub(crate) received_at: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, utoipa::ToSchema)]
pub(crate) struct MailRecord {
    pub(crate) connector: MailConnector,
    pub(crate) messages: Vec<MailMessage>,
    pub(crate) deleted: bool,
    #[serde(default)]
    pub(crate) auth_generation: String,
    #[serde(default)]
    pub(crate) email: Option<mailbox::EmailMailboxState>,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "lowercase")]
pub(crate) enum DraftState {
    Pending,
    Sending,
    Sent,
    Rejected,
    Failed,
    Unknown,
}
impl DraftState {
    fn unresolved(self) -> bool {
        matches!(self, Self::Pending | Self::Sending | Self::Unknown)
    }
}
#[derive(Clone, Debug, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MailDraft {
    pub(crate) id: String,
    /// Only the creating run on the same account grant can send without owner review.
    #[serde(skip)]
    #[schema(ignore)]
    origin: Option<(RunLink, String)>,
    // Keep retired approvals on disk. Their source checks can no longer be performed.
    #[serde(
        default,
        rename = "quoteReview",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(ignore)]
    pub(crate) legacy_review: Option<serde_json::Value>,
    pub(crate) connector_id: String,
    pub(crate) to: Vec<String>,
    pub(crate) subject: String,
    pub(crate) body: String,
    pub(crate) state: DraftState,
    pub(crate) error: Option<String>,
    pub(crate) created_at_ms: u64,
    pub(crate) resolved_at_ms: Option<u64>,
}

enum Decision {
    Reject,
    Approve,
    Unrestricted(RunLink),
    Automatic(String),
}

impl Decision {
    fn authorize(
        &self,
        runs: &AgentRunCoordinator,
        state: &DaemonState,
        record: &MailRecord,
        draft: &MailDraft,
    ) -> Result<(), MailError> {
        let Self::Unrestricted(run) = self else {
            return Ok(());
        };
        if record.connector.status != "active"
            || record.connector.agent_id != run.agent_id
            || !draft.origin.as_ref().is_some_and(|(creator, generation)| {
                creator == run && generation == &record.auth_generation
            })
            || runs.is_being_deleted(&run.agent_id)
            || !crate::permissions::permits_autonomous_account_action(
                state,
                run,
                "mail_create_draft",
            )
        {
            return Err(MailError::Conflict);
        }
        Ok(())
    }

    fn pending(
        &self,
        runs: &AgentRunCoordinator,
        state: &DaemonState,
        record: &MailRecord,
        draft_id: &str,
    ) -> Result<(), MailError> {
        let draft = state
            .mail_drafts
            .get(draft_id)
            .filter(|draft| draft.connector_id == record.connector.id)
            .ok_or(MailError::NotFound)?;
        if draft.state != DraftState::Pending
            || (draft.legacy_review.is_some() && !matches!(self, Self::Reject))
        {
            return Err(MailError::Conflict);
        }
        self.authorize(runs, state, record, draft)
    }
}

#[derive(Clone, Debug, Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct DraftInput {
    pub(crate) to: Vec<String>,
    pub(crate) subject: String,
    pub(crate) body: String,
}
impl DraftInput {
    fn valid(&self) -> bool {
        !self.to.is_empty()
            && self.to.len() <= 20
            && self.to.iter().all(|s| {
                s.len() <= 254
                    && s.split('@').count() == 2
                    && !s.starts_with('@')
                    && !s.ends_with('@')
                    && s.contains('.')
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"@.!#$%&'*+-/=?^_`{|}~".contains(&b))
            })
            && !self.subject.is_empty()
            && self.subject.len() <= 998
            && !self.subject.contains(['\r', '\n', '\0'])
            && self.body.len() <= 100_000
            && !self.body.contains('\0')
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum MailError {
    Invalid,
    NotFound,
    Conflict,
    Unconfigured,
    Unauthorized,
    Persistence,
    Credential,
    Upstream,
    Unknown,
}
impl std::fmt::Display for MailError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Invalid => "Invalid mail request or expired authorization",
            Self::NotFound => "Mail connector or draft was not found",
            Self::Conflict => "Mail operation is no longer available",
            Self::Unconfigured => "Mail OAuth is not configured",
            Self::Unauthorized => "Mail access must be reauthorized",
            Self::Persistence => "Mail persistence is unavailable",
            Self::Credential => "Credential vault is unavailable",
            Self::Upstream => "Mail provider is unavailable",
            Self::Unknown => {
                "Send outcome is unknown; verify Sent mail before creating another draft"
            }
        })
    }
}
/// The step of finishing a sign-in that failed, so the page shown to the
/// owner can say what to check.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ConnectStage {
    /// Reading the app's OAuth credentials.
    Setup,
    /// Matching the redirect to a sign-in attempt this daemon started.
    Attempt,
    /// Trading the provider's code for tokens.
    Exchange,
    /// Reading the signed-in mailbox's address.
    Profile,
    /// Storing the tokens and activating the connector.
    Save,
}
#[derive(Clone)]
pub(crate) struct OAuthConfig {
    pub(crate) provider: Provider,
    pub(crate) client_id: String,
    pub(crate) secret: Zeroizing<String>,
    pub(crate) redirect: String,
    pub(crate) tenant: String,
}
impl OAuthConfig {
    fn from_resolved(provider: Provider, resolved: &ResolvedOAuthApp) -> Self {
        Self {
            provider,
            client_id: resolved.credentials().client_id().to_string(),
            secret: resolved.credentials().client_secret().to_string().into(),
            redirect: resolved.callback_uri(&format!(
                "/api/connectors/mail/{}/callback",
                provider.name()
            )),
            tenant: resolved
                .credentials()
                .tenant()
                .unwrap_or("common")
                .to_string(),
        }
    }
    pub(crate) fn scopes(&self) -> &'static str {
        match self.provider{Provider::Gmail=>"https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send",Provider::Outlook=>"offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.Read https://graph.microsoft.com/Mail.Send",Provider::Email=>""}
    }
    pub(crate) fn token_url(&self) -> String {
        match self.provider {
            Provider::Gmail => "https://oauth2.googleapis.com/token".into(),
            Provider::Outlook => format!(
                "https://login.microsoftonline.com/{}/oauth2/v2.0/token",
                self.tenant
            ),
            Provider::Email => String::new(),
        }
    }
    fn consent(&self, nonce: &str, verifier: &str) -> String {
        let base = match self.provider {
            Provider::Gmail => "https://accounts.google.com/o/oauth2/v2/auth".into(),
            Provider::Outlook => format!(
                "https://login.microsoftonline.com/{}/oauth2/v2.0/authorize",
                self.tenant
            ),
            Provider::Email => unreachable!("generic email has no OAuth flow"),
        };
        let mut url = reqwest::Url::parse(&base).expect("constant OAuth URL");
        url.query_pairs_mut().extend_pairs([
            ("client_id", self.client_id.as_str()),
            ("redirect_uri", &self.redirect),
            ("response_type", "code"),
            ("scope", self.scopes()),
            ("state", nonce),
            ("code_challenge_method", "S256"),
            (
                "code_challenge",
                &URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes())),
            ),
            ("prompt", "consent"),
        ]);
        if self.provider == Provider::Gmail {
            url.query_pairs_mut().append_pair("access_type", "offline");
        }
        url.into()
    }
}
struct Pending {
    id: String,
    agent: String,
    provider: Provider,
    verifier: Zeroizing<String>,
    expires: u64,
    generation: String,
    config_revision: u64,
}
#[derive(Clone)]
pub(crate) struct MailManager(Arc<MailManagerInner>);
pub(crate) struct MailManagerInner {
    state: Weak<RwLock<DaemonState>>,
    transactions: Arc<Mutex<()>>,
    credentials: Arc<dyn GoogleCredentialStore>,
    transport: Arc<dyn MailTransport>,
    pub(crate) oauth_apps: OAuthAppService,
    pending: Arc<Mutex<HashMap<String, Pending>>>,
    locks: Arc<Mutex<HashMap<String, Arc<Mutex<()>>>>>,
    runs: AgentRunCoordinator,
    email_transport: Arc<dyn EmailTransport>,
    email_credentials: Arc<dyn credentials::EmailCredentialStore>,
    closing: tokio_util::sync::CancellationToken,
    worker: std::sync::Mutex<Option<tokio::task::JoinHandle<()>>>,
}
impl Drop for MailManagerInner {
    fn drop(&mut self) {
        self.closing.cancel();
    }
}
impl std::ops::Deref for MailManager {
    type Target = MailManagerInner;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}
#[derive(Clone)]
pub(crate) struct WeakMailManager(Weak<MailManagerInner>);
impl WeakMailManager {
    pub(crate) fn upgrade(&self) -> Option<MailManager> {
        self.0.upgrade().map(MailManager)
    }
}
impl MailManager {
    pub(crate) fn weak(&self) -> WeakMailManager {
        WeakMailManager(Arc::downgrade(&self.0))
    }
    pub(crate) fn request_shutdown(&self) {
        self.closing.cancel();
    }
    pub(crate) async fn shutdown(&self) {
        self.request_shutdown();
        let worker = self.worker.lock().ok().and_then(|mut handle| handle.take());
        if let Some(worker) = worker {
            let _ = worker.await;
        }
    }
    pub(crate) fn new(
        state: &SharedDaemonState,
        runs: AgentRunCoordinator,
        credentials: Arc<dyn GoogleCredentialStore>,
        transport: Arc<dyn MailTransport>,
        oauth_apps: OAuthAppService,
    ) -> Self {
        Self(Arc::new(MailManagerInner {
            state: Arc::downgrade(state),
            transactions: runs.control_plane_transactions(),
            credentials,
            transport,
            oauth_apps,
            pending: Arc::default(),
            locks: Arc::default(),
            runs,
            email_transport: Arc::new(anima_service_adapters::email::EmailClient::new()),
            email_credentials: Arc::new(credentials::OsKeyringEmailCredentialStore::new()),
            closing: tokio_util::sync::CancellationToken::new(),
            worker: std::sync::Mutex::new(None),
        }))
    }
    pub(crate) async fn configured(&self, p: Provider) -> Result<bool, MailError> {
        let Some(provider) = p.oauth_provider() else {
            return Ok(true);
        };
        self.oauth_apps
            .status(provider)
            .await
            .map(|status| status.configured)
            .map_err(|_| MailError::Credential)
    }
    pub(crate) async fn has_provider_dependency(&self, provider: OAuthProvider) -> bool {
        let Some(state) = self.state.upgrade() else {
            return false;
        };
        let in_use = state.read().await.mail_records.values().any(|record| {
            !record.deleted && record.connector.provider.oauth_provider() == Some(provider)
        });
        in_use
    }
    fn shared(&self) -> Result<SharedDaemonState, MailError> {
        self.state.upgrade().ok_or(MailError::Persistence)
    }
    async fn lock(&self, agent: &str, p: Provider) -> Arc<Mutex<()>> {
        self.locks
            .lock()
            .await
            .entry(format!("{agent}:{}", p.name()))
            .or_default()
            .clone()
    }
    async fn edit<T>(
        &self,
        f: impl FnOnce(&mut DaemonState) -> Result<T, MailError>,
    ) -> Result<T, MailError> {
        let shared = self.shared()?;
        let _tx = self.transactions.lock().await;
        let mut s = shared.write().await;
        let old_records = s.mail_records.clone();
        let old_drafts = s.mail_drafts.clone();
        let old_tools = s
            .agents
            .values()
            .map(|runtime| runtime.state())
            .map(|state| (state.id, state.config.tools.unwrap_or_default()))
            .collect::<Vec<_>>();
        let result = match f(&mut s) {
            Ok(result) => result,
            Err(error) => {
                s.mail_records = old_records;
                s.mail_drafts = old_drafts;
                for (id, tools) in old_tools {
                    if s.agents.get(&id).is_none_or(|runtime| {
                        runtime.state().config.tools.unwrap_or_default() == tools
                    }) {
                        continue;
                    }
                    let _ = s.update_agent(
                        &id,
                        anima_core::AgentConfigUpdate {
                            tools: Some(tools),
                            ..Default::default()
                        },
                    );
                }
                return Err(error);
            }
        };
        // Keep all actionable/uncertain drafts and a bounded recent terminal
        // history per connector; snapshot cost must not grow with years of mail.
        let mut terminal = s
            .mail_drafts
            .values()
            .filter(|d| !d.state.unresolved())
            .map(|d| (d.id.clone(), d.connector_id.clone(), d.created_at_ms))
            .collect::<Vec<_>>();
        terminal.sort_by_key(|(_, _, created)| std::cmp::Reverse(*created));
        let mut counts = HashMap::<String, usize>::new();
        for (id, connector, _) in terminal {
            let count = counts.entry(connector).or_default();
            *count += 1;
            if *count > 100 {
                s.mail_drafts.remove(&id);
            }
        }
        let tool_changes = old_tools
            .into_iter()
            .filter_map(|(id, previous)| {
                let applied = s.agents.get(&id)?.state().config.tools.unwrap_or_default();
                (applied != previous).then_some((id, previous, applied))
            })
            .collect::<Vec<_>>();
        let persist = s.control_plane_persist_request();
        drop(s);
        if persist.save().await.is_err() {
            let mut s = shared.write().await;
            s.mail_records = old_records;
            s.mail_drafts = old_drafts;
            for (id, tools, applied) in tool_changes {
                if s.agents.get(&id).is_none_or(|runtime| {
                    runtime.state().config.tools.unwrap_or_default() != applied
                }) {
                    continue;
                }
                let _ = s.update_agent(
                    &id,
                    anima_core::AgentConfigUpdate {
                        tools: Some(tools),
                        ..Default::default()
                    },
                );
            }
            return Err(MailError::Persistence);
        }
        Ok(result)
    }
    fn record<'a>(
        s: &'a DaemonState,
        agent: &str,
        id: &str,
        p: Provider,
    ) -> Result<&'a MailRecord, MailError> {
        if s.get_agent(agent).is_none() {
            return Err(MailError::NotFound);
        }
        s.mail_records
            .get(id)
            .filter(|r| !r.deleted && r.connector.agent_id == agent && r.connector.provider == p)
            .ok_or(MailError::NotFound)
    }
    pub(crate) async fn connector_for_agent(
        &self,
        agent: &str,
        p: Provider,
    ) -> Result<Option<MailConnector>, MailError> {
        let shared = self.shared()?;
        let s = shared.read().await;
        if s.get_agent(agent).is_none() {
            return Err(MailError::NotFound);
        }
        Ok(s.mail_records
            .values()
            .find(|r| !r.deleted && r.connector.agent_id == agent && r.connector.provider == p)
            .map(|r| r.connector.clone()))
    }
    pub(crate) async fn begin_connect(
        &self,
        agent: &str,
        p: Provider,
    ) -> Result<(MailConnector, String), MailError> {
        let oauth_lease = self
            .oauth_apps
            .locked_config(p.oauth_provider().ok_or(MailError::Invalid)?)
            .await
            .map_err(|_| MailError::Credential)?;
        let config = oauth_lease
            .config()
            .map(|resolved| OAuthConfig::from_resolved(p, resolved))
            .ok_or(MailError::Unconfigured)?;
        let config_revision = oauth_lease.revision();
        let lock = self.lock(agent, p).await;
        let _g = lock.lock().await;
        let old = self.connector_for_agent(agent, p).await?;
        let now = now_ms();
        let c = MailConnector {
            id: old
                .as_ref()
                .map(|c| c.id.clone())
                .unwrap_or_else(|| format!("mail-{}", uuid::Uuid::new_v4())),
            agent_id: agent.into(),
            provider: p,
            account_label: old.as_ref().and_then(|c| c.account_label.clone()),
            status: "pairing".into(),
            created_at_ms: old.map(|c| c.created_at_ms).unwrap_or(now),
            updated_at_ms: now,
            last_synced_at_ms: None,
            error: None,
            email: None,
        };
        let generation = uuid::Uuid::new_v4().to_string();
        self.edit(|s| {
            s.mail_records.insert(
                c.id.clone(),
                MailRecord {
                    connector: c.clone(),
                    messages: vec![],
                    deleted: false,
                    auth_generation: generation.clone(),
                    email: None,
                },
            );
            Ok(())
        })
        .await?;
        let nonce = uuid::Uuid::new_v4().to_string();
        let verifier = Zeroizing::new(format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        ));
        let url = config.consent(&nonce, &verifier);
        let mut pending = self.pending.lock().await;
        pending.retain(|_, v| v.expires > now && !(v.agent == agent && v.provider == p));
        pending.insert(
            nonce,
            Pending {
                id: c.id.clone(),
                agent: agent.into(),
                provider: p,
                verifier,
                expires: now + 600_000,
                generation,
                config_revision,
            },
        );
        Ok((c, url))
    }
    #[cfg(test)]
    pub(crate) async fn complete_connect(
        &self,
        p: Provider,
        nonce: &str,
        code: &str,
    ) -> Result<MailConnector, MailError> {
        self.complete_connect_staged(p, nonce, code)
            .await
            .map_err(|(_, error)| error)
    }
    /// `complete_connect`, reporting the step that failed.
    pub(crate) async fn complete_connect_staged(
        &self,
        p: Provider,
        nonce: &str,
        code: &str,
    ) -> Result<MailConnector, (ConnectStage, MailError)> {
        let mut stage = ConnectStage::Setup;
        match self.finish_connect(p, nonce, code, &mut stage).await {
            Ok(connector) => Ok(connector),
            Err(error) => {
                tracing::warn!(
                    provider = ?p,
                    stage = ?stage,
                    error = %error,
                    "could not finish the mail sign-in"
                );
                Err((stage, error))
            }
        }
    }
    async fn finish_connect(
        &self,
        p: Provider,
        nonce: &str,
        code: &str,
        stage: &mut ConnectStage,
    ) -> Result<MailConnector, MailError> {
        *stage = ConnectStage::Setup;
        let oauth_lease = self
            .oauth_apps
            .locked_config(p.oauth_provider().ok_or(MailError::Invalid)?)
            .await
            .map_err(|_| MailError::Credential)?;
        let config = oauth_lease
            .config()
            .map(|resolved| OAuthConfig::from_resolved(p, resolved))
            .ok_or(MailError::Unconfigured)?;
        *stage = ConnectStage::Attempt;
        let pending = {
            let mut pending = self.pending.lock().await;
            if !pending.get(nonce).is_some_and(|v| {
                v.provider == p && oauth_lease.revision_is_current(v.config_revision)
            }) {
                return Err(MailError::Invalid);
            }
            pending.remove(nonce).ok_or(MailError::Invalid)?
        };
        let lock = self.lock(&pending.agent, p).await;
        let _g = lock.lock().await;
        if pending.expires <= now_ms() || code.is_empty() {
            return Err(MailError::Invalid);
        }
        {
            let state = self.shared()?;
            let s = state.read().await;
            let r = Self::record(&s, &pending.agent, &pending.id, p)?;
            if r.connector.status != "pairing" || r.auth_generation != pending.generation {
                return Err(MailError::Conflict);
            }
        }
        *stage = ConnectStage::Exchange;
        let tokens = self
            .transport
            .exchange(&config, code, &pending.verifier)
            .await?;
        *stage = ConnectStage::Profile;
        let label = self.transport.account(p, tokens.access_token()).await?;
        *stage = ConnectStage::Save;
        let previous = self
            .credentials
            .load(&pending.id)
            .await
            .map_err(|_| MailError::Credential)?;
        self.credentials
            .put(&pending.id, tokens)
            .await
            .map_err(|_| MailError::Credential)?;
        let result = self
            .edit(|s| {
                Self::record(s, &pending.agent, &pending.id, p)?;
                let r = s
                    .mail_records
                    .get_mut(&pending.id)
                    .ok_or(MailError::NotFound)?;
                if r.auth_generation != pending.generation {
                    return Err(MailError::Conflict);
                }
                // A draft approved for a different account must never become sendable silently.
                if r.connector
                    .account_label
                    .as_ref()
                    .is_some_and(|old| !old.eq_ignore_ascii_case(&label))
                {
                    for d in s
                        .mail_drafts
                        .values_mut()
                        .filter(|d| d.connector_id == pending.id && d.state == DraftState::Pending)
                    {
                        d.state = DraftState::Rejected;
                        d.error = Some(
                            "Connected account changed; create a new draft for this account".into(),
                        );
                        d.resolved_at_ms = Some(now_ms());
                    }
                }
                r.connector.status = "active".into();
                r.connector.account_label = Some(label);
                r.connector.updated_at_ms = now_ms();
                let result = r.connector.clone();
                update_tools(s, &pending.agent, true)?;
                Ok(result)
            })
            .await;
        if result.is_err() {
            let cleanup = if let Some(previous) = previous {
                self.credentials.put(&pending.id, previous).await
            } else {
                self.credentials.delete(&pending.id).await
            };
            if cleanup.is_err() {
                return Err(MailError::Credential);
            }
        }
        result
    }
    async fn token(
        &self,
        agent: &str,
        id: &str,
        p: Provider,
        config: &OAuthConfig,
    ) -> Result<GoogleOAuthTokens, MailError> {
        {
            let shared = self.shared()?;
            let s = shared.read().await;
            let r = Self::record(&s, agent, id, p)?;
            if r.connector.status != "active" {
                return Err(MailError::Unauthorized);
            }
        }
        let tokens = self
            .credentials
            .load(id)
            .await
            .map_err(|_| MailError::Credential)?;
        let Some(tokens) = tokens else {
            self.record_error(agent, id, p, MailError::Unauthorized)
                .await?;
            return Err(MailError::Unauthorized);
        };
        if tokens.expires_at_ms() > now_ms() + 60_000 {
            return Ok(tokens);
        }
        let refreshed = self.transport.refresh(config, tokens.refresh_token()).await;
        match refreshed {
            Ok(tokens) => {
                self.credentials
                    .put(id, tokens.clone())
                    .await
                    .map_err(|_| MailError::Credential)?;
                Ok(tokens)
            }
            Err(e) => {
                self.record_error(agent, id, p, e).await?;
                Err(e)
            }
        }
    }
    async fn record_error(
        &self,
        agent: &str,
        id: &str,
        p: Provider,
        e: MailError,
    ) -> Result<(), MailError> {
        self.edit(|s| {
            Self::record(s, agent, id, p)?;
            let r = s.mail_records.get_mut(id).ok_or(MailError::NotFound)?;
            r.connector.error = Some(e.to_string());
            if e == MailError::Unauthorized {
                r.connector.status = "reauthRequired".into()
            }
            r.connector.updated_at_ms = now_ms();
            Ok(())
        })
        .await
    }
    pub(crate) async fn messages(
        &self,
        agent: &str,
        id: &str,
        p: Provider,
        refresh: bool,
    ) -> Result<Vec<MailMessage>, MailError> {
        if p == Provider::Email {
            return self.email_messages(agent, id, refresh).await;
        }
        let oauth_lease = self
            .oauth_apps
            .locked_config(p.oauth_provider().ok_or(MailError::Invalid)?)
            .await
            .map_err(|_| MailError::Credential)?;
        let config = oauth_lease
            .config()
            .map(|resolved| OAuthConfig::from_resolved(p, resolved))
            .ok_or(MailError::Unconfigured)?;
        let lock = self.lock(agent, p).await;
        let _g = lock.lock().await;
        if refresh {
            let token = self.token(agent, id, p, &config).await?;
            let result = self.transport.inbox(p, token.access_token()).await;
            match result {
                Ok(mut messages) => {
                    messages.truncate(25);
                    self.edit(|s| {
                        Self::record(s, agent, id, p)?;
                        let r = s.mail_records.get_mut(id).ok_or(MailError::NotFound)?;
                        r.messages = messages;
                        r.connector.last_synced_at_ms = Some(now_ms());
                        r.connector.error = None;
                        Ok(())
                    })
                    .await?
                }
                Err(e) => {
                    self.record_error(agent, id, p, e).await?;
                    return Err(e);
                }
            }
        }
        let shared = self.shared()?;
        let s = shared.read().await;
        Ok(Self::record(&s, agent, id, p)?.messages.clone())
    }
    pub(crate) async fn drafts(
        &self,
        agent: &str,
        id: &str,
        p: Provider,
    ) -> Result<Vec<MailDraft>, MailError> {
        let shared = self.shared()?;
        let s = shared.read().await;
        Self::record(&s, agent, id, p)?;
        let mut drafts = s
            .mail_drafts
            .values()
            .filter(|d| d.connector_id == id)
            .cloned()
            .collect::<Vec<_>>();
        drafts.sort_by_key(|d| (!d.state.unresolved(), std::cmp::Reverse(d.created_at_ms)));
        let unresolved = drafts.iter().filter(|d| d.state.unresolved()).count();
        drafts.truncate(100.max(unresolved));
        Ok(drafts)
    }
    pub(crate) async fn create_draft(
        &self,
        agent: &str,
        id: &str,
        p: Provider,
        input: DraftInput,
    ) -> Result<MailDraft, MailError> {
        self.create_draft_checked(agent, id, p, input, None, |_| Ok(()))
            .await
    }

    /// `authorize` runs under the same state lock that saves the draft.
    pub(crate) async fn create_draft_checked(
        &self,
        agent: &str,
        id: &str,
        p: Provider,
        input: DraftInput,
        run: Option<&RunLink>,
        authorize: impl FnOnce(&DaemonState) -> Result<(), MailError>,
    ) -> Result<MailDraft, MailError> {
        if !input.valid() {
            return Err(MailError::Invalid);
        }
        let lock = self.lock(agent, p).await;
        let _g = lock.lock().await;
        self.edit(|s| {
            let r = Self::record(s, agent, id, p)?;
            if r.connector.status != "active" {
                return Err(MailError::Unauthorized);
            }
            if s.mail_drafts
                .values()
                .filter(|d| d.connector_id == id && d.state.unresolved())
                .count()
                >= 50
            {
                return Err(MailError::Conflict);
            }
            let draft = MailDraft {
                id: uuid::Uuid::new_v4().to_string(),
                legacy_review: None,
                origin: run.map(|run| (run.clone(), r.auth_generation.clone())),
                connector_id: id.into(),
                to: input.to,
                subject: input.subject,
                body: input.body,
                state: DraftState::Pending,
                error: None,
                created_at_ms: now_ms(),
                resolved_at_ms: None,
            };
            authorize(s)?;
            s.mail_drafts.insert(draft.id.clone(), draft.clone());
            Ok(draft)
        })
        .await
    }
    fn mark_sending(state: &mut DaemonState, draft_id: &str) -> Result<MailDraft, MailError> {
        let draft = state
            .mail_drafts
            .get_mut(draft_id)
            .ok_or(MailError::NotFound)?;
        draft.state = DraftState::Sending;
        Ok(draft.clone())
    }

    pub(crate) async fn resolve(
        &self,
        agent: &str,
        id: &str,
        p: Provider,
        draft_id: &str,
        approve: bool,
    ) -> Result<MailDraft, MailError> {
        let decision = if approve {
            Decision::Approve
        } else {
            Decision::Reject
        };
        self.decide(agent, id, p, draft_id, decision).await
    }

    pub(crate) async fn send_unrestricted(
        &self,
        run: &RunLink,
        change_id: &str,
    ) -> Result<MailDraft, MailError> {
        let shared = self.shared()?;
        let (connector_id, provider) = {
            let state = shared.read().await;
            let draft = state
                .mail_drafts
                .get(change_id)
                .ok_or(MailError::NotFound)?;
            let record = state
                .mail_records
                .get(&draft.connector_id)
                .filter(|r| !r.deleted && r.connector.agent_id == run.agent_id)
                .ok_or(MailError::NotFound)?;
            (draft.connector_id.clone(), record.connector.provider)
        };
        self.decide(
            &run.agent_id,
            &connector_id,
            provider,
            change_id,
            Decision::Unrestricted(run.clone()),
        )
        .await
    }

    async fn decide(
        &self,
        agent: &str,
        id: &str,
        p: Provider,
        draft_id: &str,
        decision: Decision,
    ) -> Result<MailDraft, MailError> {
        // Once accepted, the daemon owns claim/send/finalization even if the
        // browser closes or the HTTP deadline expires. Never retry a send.
        let manager = self.clone();
        let agent = agent.to_string();
        let id = id.to_string();
        let draft_id = draft_id.to_string();
        tokio::spawn(async move {
            manager
                .resolve_owned(&agent, &id, p, &draft_id, decision)
                .await
        })
        .await
        .map_err(|_| MailError::Unknown)?
    }
    async fn resolve_owned(
        &self,
        agent: &str,
        id: &str,
        p: Provider,
        draft_id: &str,
        decision: Decision,
    ) -> Result<MailDraft, MailError> {
        if matches!(decision, Decision::Reject) {
            let lock = self.lock(agent, p).await;
            let _guard = lock.lock().await;
            return self
                .edit(|s| {
                    let record = Self::record(s, agent, id, p)?;
                    decision.pending(&self.runs, s, record, draft_id)?;
                    let draft = s.mail_drafts.get_mut(draft_id).ok_or(MailError::NotFound)?;
                    draft.state = DraftState::Rejected;
                    draft.resolved_at_ms = Some(now_ms());
                    Ok(draft.clone())
                })
                .await;
        }
        if p == Provider::Email {
            return self
                .resolve_email_owned(agent, id, draft_id, &decision)
                .await;
        }
        let oauth_lease = self
            .oauth_apps
            .locked_config(p.oauth_provider().ok_or(MailError::Invalid)?)
            .await
            .map_err(|_| MailError::Credential)?;
        let config = oauth_lease
            .config()
            .map(|resolved| OAuthConfig::from_resolved(p, resolved))
            .ok_or(MailError::Unconfigured)?;
        let lock = self.lock(agent, p).await;
        let _g = lock.lock().await;
        let shared = self.shared()?;
        {
            let s = shared.read().await;
            let record = Self::record(&s, agent, id, p)?;
            decision.pending(&self.runs, &s, record, draft_id)?;
        }
        let token = self.token(agent, id, p, &config).await?;
        let claimed = self
            .edit(|s| {
                let record = Self::record(s, agent, id, p)?;
                decision.pending(&self.runs, s, record, draft_id)?;
                Self::mark_sending(s, draft_id)
            })
            .await?;
        let result = match self
            .dispatch_guard(&shared, agent, p, &claimed, &decision)
            .await
        {
            Ok(_guard) => self.transport.send(p, token.access_token(), &claimed).await,
            Err(e) => Err(e),
        };
        self.finish_send(agent, id, p, draft_id, result).await
    }

    // Keep the lifecycle read lock through the single transport call.
    async fn dispatch_guard<'a>(
        &self,
        shared: &'a SharedDaemonState,
        agent: &str,
        provider: Provider,
        claimed: &MailDraft,
        decision: &Decision,
    ) -> Result<tokio::sync::RwLockReadGuard<'a, DaemonState>, MailError> {
        let guard = shared.read().await;
        let record = Self::record(&guard, agent, &claimed.connector_id, provider)?;
        let current = guard
            .mail_drafts
            .get(&claimed.id)
            .ok_or(MailError::NotFound)?;
        if current.state != DraftState::Sending
            || current.connector_id != claimed.connector_id
            || current.legacy_review.is_some()
        {
            return Err(MailError::Conflict);
        }
        decision.authorize(&self.runs, &guard, record, current)?;
        Ok(guard)
    }

    async fn finish_send(
        &self,
        agent: &str,
        id: &str,
        p: Provider,
        draft_id: &str,
        result: Result<(), MailError>,
    ) -> Result<MailDraft, MailError> {
        let (status, error) = match result {
            Ok(()) => (DraftState::Sent, None),
            Err(MailError::Unknown) => (DraftState::Unknown, Some(MailError::Unknown.to_string())),
            Err(e) => (DraftState::Failed, Some(e.to_string())),
        };
        let saved = self
            .edit(|s| {
                Self::record(s, agent, id, p)?;
                if result == Err(MailError::Unauthorized) {
                    let r = s.mail_records.get_mut(id).ok_or(MailError::NotFound)?;
                    r.connector.status = "reauthRequired".into();
                    r.connector.error = Some(MailError::Unauthorized.to_string());
                }
                let d = s.mail_drafts.get_mut(draft_id).ok_or(MailError::NotFound)?;
                if d.connector_id != id || d.state != DraftState::Sending {
                    return Err(MailError::Conflict);
                }
                d.state = status;
                d.error = error;
                d.resolved_at_ms = Some(now_ms());
                Ok(d.clone())
            })
            .await;
        if !matches!(saved, Err(MailError::Persistence)) {
            return saved;
        }
        // The durable claim survives a failed receipt write. Match restart recovery
        // in the running daemon too, without issuing another transport request.
        let shared = self.shared()?;
        let _tx = self.transactions.lock().await;
        let mut state = shared.write().await;
        if let Some(d) = state
            .mail_drafts
            .get_mut(draft_id)
            .filter(|d| d.connector_id == id && d.state == DraftState::Sending)
        {
            d.state = DraftState::Unknown;
            d.error = Some(MailError::Unknown.to_string());
            d.resolved_at_ms = Some(now_ms());
        }
        Err(MailError::Unknown)
    }
    pub(crate) async fn disconnect(
        &self,
        agent: &str,
        id: &str,
        p: Provider,
    ) -> Result<(), MailError> {
        let _oauth_lease = if let Some(provider) = p.oauth_provider() {
            Some(
                self.oauth_apps
                    .locked_config(provider)
                    .await
                    .map_err(|_| MailError::Credential)?,
            )
        } else {
            None
        };
        let lock = self.lock(agent, p).await;
        let _g = lock.lock().await;
        self.edit(|s| {
            Self::record(s, agent, id, p)?;
            s.mail_records
                .get_mut(id)
                .ok_or(MailError::NotFound)?
                .deleted = true;
            for d in s
                .mail_drafts
                .values_mut()
                .filter(|d| d.connector_id == id && d.state == DraftState::Pending)
            {
                d.state = DraftState::Rejected;
                d.resolved_at_ms = Some(now_ms())
            }
            if !super::account_tools::has_mail(s, agent) {
                update_tools(s, agent, false)?
            }
            Ok(())
        })
        .await?;
        self.clear_local_credential(id, p).await
    }

    async fn clear_local_credential(&self, id: &str, p: Provider) -> Result<(), MailError> {
        self.pending.lock().await.retain(|_, v| v.id != id);
        if p == Provider::Email {
            self.email_credentials
                .delete(id)
                .await
                .map_err(|_| MailError::Credential)
        } else {
            self.credentials
                .delete(id)
                .await
                .map_err(|_| MailError::Credential)
        }
    }

    pub(crate) async fn disconnect_for_removal(&self, agent: &str) -> Result<(), MailError> {
        let connectors: Vec<_> = self
            .shared()?
            .read()
            .await
            .mail_records
            .values()
            .filter(|row| row.connector.agent_id == agent)
            .map(|row| {
                (
                    row.connector.id.clone(),
                    row.connector.provider,
                    row.deleted,
                )
            })
            .collect();
        for (id, provider, deleted) in connectors {
            if deleted {
                // A disconnect can commit before its vault cleanup is acknowledged.
                self.clear_local_credential(&id, provider).await?;
            } else {
                self.disconnect(agent, &id, provider).await?;
            }
        }
        Ok(())
    }
    pub(crate) fn start(&self) {
        let mut worker = self.worker.lock().expect("mail worker lock");
        if worker.is_some() || self.closing.is_cancelled() {
            return;
        }
        let weak = self.weak();
        let closing = self.closing.clone();
        *worker = Some(tokio::spawn(async move {
            loop {
                let Some(manager) = weak.upgrade() else {
                    break;
                };
                if closing.is_cancelled() || manager.runs.is_draining() {
                    break;
                }
                if let Ok(state) = manager.shared() {
                    state.write().await.mail_manager = Some(manager.weak());
                }
                // Agent deletion shares this transaction gate. Reconcile only after
                // deletion has either durably committed or rolled back.
                let _ = manager
                    .edit(|s| {
                        let orphaned = s
                            .mail_records
                            .values()
                            .filter(|r| !r.deleted && s.get_agent(&r.connector.agent_id).is_none())
                            .map(|r| r.connector.id.clone())
                            .collect::<Vec<_>>();
                        for id in orphaned {
                            if let Some(r) = s.mail_records.get_mut(&id) {
                                r.deleted = true;
                                r.messages.clear();
                            }
                            for d in s
                                .mail_drafts
                                .values_mut()
                                .filter(|d| d.connector_id == id && d.state == DraftState::Pending)
                            {
                                d.state = DraftState::Rejected;
                                d.resolved_at_ms = Some(now_ms());
                            }
                        }
                        Ok(())
                    })
                    .await;
                let records = match manager.shared() {
                    Ok(s) => {
                        let state = s.read().await;
                        state
                            .mail_records
                            .values()
                            .filter(|r| r.deleted || !state.is_agent_paused(&r.connector.agent_id))
                            .cloned()
                            .collect::<Vec<_>>()
                    }
                    Err(_) => break,
                };
                for r in records {
                    if closing.is_cancelled() || manager.runs.is_draining() {
                        break;
                    }
                    if r.deleted {
                        if r.connector.provider == Provider::Email {
                            let _ = manager.email_credentials.delete(&r.connector.id).await;
                        } else {
                            let _ = manager.credentials.delete(&r.connector.id).await;
                        }
                    } else if r.connector.status == "active" {
                        if r.connector.provider == Provider::Email {
                            let _ = manager
                                .poll_email_mailbox(&r.connector.agent_id, &r.connector.id)
                                .await;
                            continue;
                        }
                        if let Ok(shared) = manager.shared() {
                            let state = shared.read().await;
                            if crate::connected_search::source_authority(
                                &state,
                                &r.connector.agent_id,
                                &r.connector.id,
                            )
                            .is_some_and(|a| a.enabled)
                            {
                                continue;
                            }
                        }
                        let _ = manager
                            .messages(
                                &r.connector.agent_id,
                                &r.connector.id,
                                r.connector.provider,
                                true,
                            )
                            .await;
                    }
                }
                drop(manager);
                tokio::select! { _ = closing.cancelled() => break, _ = tokio::time::sleep(Duration::from_secs(120)) => {} }
            }
        }));
    }
}

fn update_tools(s: &mut DaemonState, agent: &str, connected: bool) -> Result<(), MailError> {
    use super::account_tools::{update, MAIL};
    update(s, agent, MAIL, connected).map_err(|error| match error {
        crate::state::UpdateAgentError::NotFound => MailError::NotFound,
        crate::state::UpdateAgentError::InvalidTools(_) => MailError::Persistence,
    })
}
