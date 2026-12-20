use super::*;
use crate::{
    agent_runs::test_support::{chat_request, coordinator_with, ScriptedModel, Step},
    connectors::{
        gcalendar::store::{GoogleCredentialStore, GoogleOAuthTokens},
        mail::{client::MailTransport, MailDraft, MailError, MailMessage, OAuthConfig},
        oauth_apps::{OAuthAppCredentials, OAuthProvider},
    },
};

const LIST: &str = "mail_list_messages";
const BOTH: &[Provider] = &[Provider::Gmail, Provider::Outlook];

#[derive(Default)]
struct OfflineInbox(std::sync::Mutex<Vec<Provider>>);

#[async_trait::async_trait]
impl MailTransport for OfflineInbox {
    async fn exchange(
        &self,
        _: &OAuthConfig,
        _: &str,
        _: &str,
    ) -> Result<GoogleOAuthTokens, MailError> {
        panic!("offline accounts are already connected")
    }

    async fn refresh(&self, _: &OAuthConfig, _: &str) -> Result<GoogleOAuthTokens, MailError> {
        panic!("offline credentials do not expire")
    }

    async fn account(&self, _: Provider, _: &str) -> Result<String, MailError> {
        panic!("the account is already known")
    }

    async fn inbox(&self, provider: Provider, _: &str) -> Result<Vec<MailMessage>, MailError> {
        self.0.lock().unwrap().push(provider);
        Ok(vec![MailMessage {
            id: "message".into(),
            from: "sender@example.test".into(),
            subject: format!("{} private subject", provider.name()),
            preview: "offline message".into(),
            received_at: "2026-12-19T00:00:00Z".into(),
        }])
    }

    async fn send(&self, _: Provider, _: &str, _: &MailDraft) -> Result<(), MailError> {
        panic!("reading mail must never send anything")
    }
}

struct InboxRun {
    visible: Vec<bool>,
    reads: Vec<Provider>,
    result: String,
}

impl InboxRun {
    fn assert_refused(&self) {
        assert!(
            self.reads.is_empty(),
            "unexpected inbox accesses: {:?}",
            self.reads
        );
        assert!(!self.result.contains("private subject"));
        let refusal: serde_json::Value = serde_json::from_str(&self.result).unwrap();
        assert_eq!(
            refusal["status"],
            TaskStatus::Error.as_str(),
            "{}",
            self.result
        );
    }
}

async fn run_inbox(
    prompt: &str,
    attempted: Provider,
    active: &[Provider],
    discovery: bool,
) -> InboxRun {
    let model = ScriptedModel::new(vec![
        Step::Tools(vec![call("list", LIST, &[("provider", attempted.name())])]),
        Step::Text(vec!["Done."]),
    ]);
    let (coordinator, agent) = coordinator_with(model.clone()).await;
    let credentials = Arc::new(InMemoryGoogleCredentialStore::default());
    let transport = Arc::new(OfflineInbox::default());
    let apps = OAuthAppService::in_memory();
    for &provider in active {
        let (id, app) = match provider {
            Provider::Gmail => (CONNECTOR, OAuthProvider::Google),
            Provider::Outlook => ("offline-outlook", OAuthProvider::Microsoft),
            Provider::Email => unreachable!(),
        };
        apps.put(
            app,
            OAuthAppCredentials::new(app, "offline-client", "offline-secret", None).unwrap(),
        )
        .await
        .unwrap();
        credentials
            .put(
                id,
                GoogleOAuthTokens::new(
                    "offline-access".to_string().into(),
                    "offline-refresh".to_string().into(),
                    u64::MAX,
                ),
            )
            .await
            .unwrap();
        coordinator
            .state
            .write()
            .await
            .mail_records
            .insert(id.into(), active_mail_record(&agent, id, provider));
    }
    let manager = MailManager::new(
        &coordinator.state,
        coordinator.clone(),
        credentials,
        transport.clone(),
        apps,
    );
    {
        let mut state = coordinator.state.write().await;
        state.mail_manager = Some(manager.weak());
        let mut config = state.agents[&agent].config().clone();
        config.tools = Some(
            state
                .tool_registry
                .resolve_descriptors(["calculate", LIST])
                .unwrap(),
        );
        config
            .settings
            .as_mut()
            .unwrap()
            .additional
            .insert("toolDiscovery".into(), DataValue::Bool(discovery));
        state.restore_agent_config(&agent, config);
        state.approvals.set_policy(
            &agent,
            ApprovalPolicy::default().with(RiskClass::Read, PolicyAction::Allow),
        );
    }
    coordinator
        .run(chat_request(&agent, "chat:inbox", prompt))
        .await
        .unwrap();
    let requests = model.requests();
    assert_eq!(requests.len(), 2);
    let result = requests[1]
        .messages
        .iter()
        .find(|m| m.role == anima_core::MessageRole::Tool)
        .expect("direct inbox attempt must have a paired tool result");
    let reads = transport.0.lock().unwrap().clone();
    InboxRun {
        visible: model
            .configs()
            .iter()
            .map(|config| config.allows_tool(LIST))
            .collect(),
        reads,
        result: result.content.text.clone(),
    }
}

#[tokio::test]
async fn gmail_request_refuses_outlook_even_when_both_are_connected() {
    let run = run_inbox("Read my Gmail inbox.", Provider::Outlook, BOTH, false).await;
    assert!(run.visible[0]);
    run.assert_refused();
}

#[tokio::test]
async fn unavailable_outlook_hides_inbox_and_refuses_direct_gmail_fallback() {
    for discovery in [false, true] {
        let run = run_inbox(
            "Read my Outlook inbox.",
            Provider::Gmail,
            &[Provider::Gmail],
            discovery,
        )
        .await;
        assert!(
            run.visible.iter().all(|visible| !visible),
            "discovery={discovery}"
        );
        run.assert_refused();
    }
}

#[tokio::test]
async fn excluded_and_ambiguous_inboxes_are_never_contacted() {
    for goal in [
        "List my inbox but do not use Outlook.",
        "List Gmail, not Outlook.",
    ] {
        let wrong = run_inbox(goal, Provider::Outlook, BOTH, true).await;
        wrong.assert_refused();
        let selected = run_inbox(goal, Provider::Gmail, BOTH, true).await;
        assert_eq!(selected.reads, [Provider::Gmail]);
    }
    for goal in ["Read my inbox.", "Read Gmail or Outlook."] {
        let ambiguous = run_inbox(goal, Provider::Gmail, BOTH, false).await;
        assert!(!ambiguous.visible[0]);
        ambiguous.assert_refused();
    }
}

#[tokio::test]
async fn gmail_request_reads_only_the_connected_gmail_inbox() {
    let run = run_inbox("Read my Gmail inbox.", Provider::Gmail, BOTH, false).await;
    assert!(run.visible[0]);
    assert_eq!(run.reads, [Provider::Gmail]);
    assert!(
        run.result.contains("gmail private subject"),
        "{}",
        run.result
    );
}
