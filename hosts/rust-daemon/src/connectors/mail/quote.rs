//! Owner-created snapshots. No model tool or automatic reply can approve these drafts.
use super::*;
use crate::tools::quotes::{permits_sources, verified_sources, SourceVersion};

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct QuoteDraftInput {
    message_id: String,
    source_versions: [String; 2],
    provider: Provider,
    connector_id: String,
    account_label: String,
    to: Vec<String>,
    subject: String,
    body: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct QuoteReview {
    pub(crate) run_id: String,
    pub(crate) message_id: String,
    pub(crate) provider: Provider,
    pub(crate) account_label: String,
    pub(crate) sources: [SourceVersion; 2],
    pub(crate) version: String,
}

pub(crate) fn review_for_quote<'a>(
    state: &'a DaemonState,
    run: &str,
    message: &str,
) -> Option<&'a MailDraft> {
    state
        .mail_drafts
        .values()
        .filter(|draft| {
            draft.state != DraftState::Rejected
                && draft
                    .quote_review
                    .as_ref()
                    .is_some_and(|review| review.run_id == run && review.message_id == message)
        })
        .max_by_key(|draft| (draft.state != DraftState::Failed, draft.created_at_ms))
}

impl QuoteReview {
    fn fingerprint(&self, record: &MailRecord, draft: &MailDraft) -> Result<String, MailError> {
        // The UUID distinguishes a fresh review even when an edit is later undone.
        let bytes = serde_json::to_vec(&(
            "quote-mail-v1",
            &draft.id,
            &record.connector.agent_id,
            &draft.connector_id,
            &record.auth_generation,
            self.provider,
            &self.account_label,
            &self.run_id,
            &self.message_id,
            &self.sources,
            &draft.to,
            &draft.subject,
            &draft.body,
        ))
        .map_err(|_| MailError::Invalid)?;
        Ok(hex::encode(Sha256::digest(bytes)))
    }

    fn check_scope(&self, state: &DaemonState, record: &MailRecord) -> Result<(), MailError> {
        let sender = &record.connector;
        if record.deleted
            || sender.status != "active"
            || self.provider != sender.provider
            || self.account_label.trim().is_empty()
            || sender.account_label.as_ref() != Some(&self.account_label)
            || record.auth_generation.is_empty()
        {
            return Err(MailError::Unauthorized);
        }
        if !permits_sources(
            state,
            &sender.agent_id,
            &self.run_id,
            &self.message_id,
            &self.sources,
        ) {
            return Err(MailError::Conflict);
        }
        Ok(())
    }

    fn validate(
        &self,
        state: &DaemonState,
        record: &MailRecord,
        draft: &MailDraft,
        expected: &str,
    ) -> Result<(), MailError> {
        if expected != self.version || draft.connector_id != record.connector.id {
            return Err(MailError::Conflict);
        }
        self.check_scope(state, record)?;
        if self.fingerprint(record, draft)? != self.version {
            return Err(MailError::Conflict);
        }
        Ok(())
    }

    pub(super) async fn check_files(
        &self,
        state: &SharedDaemonState,
        agent: &str,
    ) -> Result<(), MailError> {
        let sources = verified_sources(state, agent, &self.run_id, &self.message_id).await;
        if sources.as_ref() != Some(&self.sources) {
            return Err(MailError::Conflict);
        }
        Ok(())
    }
}

pub(super) enum Decision {
    Reject,
    Approve,
    Reviewed(String),
    Automatic(String),
}

impl Decision {
    pub(super) fn sends(&self) -> bool {
        !matches!(self, Self::Reject)
    }

    fn validate(
        &self,
        state: &DaemonState,
        record: &MailRecord,
        draft: &MailDraft,
    ) -> Result<(), MailError> {
        match (self, &draft.quote_review) {
            (Self::Reject, _) | (Self::Approve | Self::Automatic(_), None) => Ok(()),
            (Self::Reviewed(version), Some(review)) => {
                review.validate(state, record, draft, version)
            }
            _ => Err(MailError::Conflict),
        }
    }

    pub(super) fn pending<'a>(
        &self,
        state: &'a DaemonState,
        record: &MailRecord,
        draft_id: &str,
    ) -> Result<&'a MailDraft, MailError> {
        let draft = state
            .mail_drafts
            .get(draft_id)
            .filter(|d| d.connector_id == record.connector.id)
            .ok_or(MailError::NotFound)?;
        if draft.state != DraftState::Pending {
            return Err(MailError::Conflict);
        }
        self.validate(state, record, draft)?;
        Ok(draft)
    }

    // Credential refresh and durable claim both await I/O. Recheck source bytes
    // afterwards, then hold the lifecycle read lock through the one transport call.
    pub(super) async fn dispatch_guard<'a>(
        &self,
        shared: &'a SharedDaemonState,
        agent: &str,
        provider: Provider,
        claimed: &MailDraft,
    ) -> Result<tokio::sync::RwLockReadGuard<'a, DaemonState>, MailError> {
        if let Some(review) = &claimed.quote_review {
            review.check_files(shared, agent).await?;
        }
        let guard = shared.read().await;
        let record = MailManager::record(&guard, agent, &claimed.connector_id, provider)?;
        let current = guard
            .mail_drafts
            .get(&claimed.id)
            .ok_or(MailError::NotFound)?;
        if current.state != DraftState::Sending || current.connector_id != claimed.connector_id {
            return Err(MailError::Conflict);
        }
        self.validate(&guard, record, current)?;
        Ok(guard)
    }
}

impl MailManager {
    pub(crate) async fn create_quote_draft(
        &self,
        agent: &str,
        run: &str,
        input: QuoteDraftInput,
    ) -> Result<MailDraft, MailError> {
        let QuoteDraftInput {
            message_id,
            source_versions,
            provider,
            connector_id,
            account_label,
            to,
            subject,
            body,
        } = input;
        let fields = DraftInput { to, subject, body };
        if !fields.valid() || fields.body.trim().is_empty() || fields.subject.trim().is_empty() {
            return Err(MailError::Invalid);
        }
        let state = self.shared()?;
        let sources = verified_sources(&state, agent, run, &message_id)
            .await
            .ok_or(MailError::Conflict)?;
        if sources.each_ref().map(|s| &s.version) != source_versions.each_ref() {
            return Err(MailError::Conflict);
        }
        let mut review = QuoteReview {
            run_id: run.to_owned(),
            message_id,
            provider,
            account_label,
            sources,
            version: String::new(),
        };
        self.create_local(agent, &connector_id, provider, fields, |s, r, draft| {
            if review_for_quote(s, run, &review.message_id)
                .is_some_and(|d| d.state != DraftState::Failed)
            {
                return Err(MailError::Conflict);
            }
            review.check_scope(s, r)?;
            review.version = review.fingerprint(r, draft)?;
            Ok(Some(review))
        })
        .await
    }

    pub(crate) async fn approve_reviewed(
        &self,
        agent: &str,
        id: &str,
        provider: Provider,
        draft_id: &str,
        version: &str,
    ) -> Result<MailDraft, MailError> {
        if version.len() != 64 || !version.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(MailError::Invalid);
        }
        self.decide(
            agent,
            id,
            provider,
            draft_id,
            Decision::Reviewed(version.to_owned()),
        )
        .await
    }
}
