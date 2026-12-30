use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::{
    ScheduleError, ScheduleOutcomeStatus, ScheduleSafeOutcome, ScheduleTarget,
    ScheduledPromptRecord,
};
use crate::connectors::{
    discord::DiscordConnectorRecord, TelegramChatKind, TelegramConnectorRecord,
};
use crate::state::DaemonState;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ScheduleRecipient {
    pub(crate) bot_id: String,
    pub(crate) chat_id: String,
    pub(crate) kind: RecipientKind,
    /// Only an owner selecting a shared destination can opt in.
    #[serde(default)]
    pub(crate) allow_group: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) enum RecipientKind {
    Private,
    Group,
    Supergroup,
    Channel,
    DiscordChannel,
}

impl ScheduleRecipient {
    pub(crate) fn telegram(connector: &TelegramConnectorRecord) -> Option<Self> {
        let chat = connector.approved_chat.as_ref()?;
        let kind = match chat.kind {
            TelegramChatKind::Private => RecipientKind::Private,
            TelegramChatKind::Group => RecipientKind::Group,
            TelegramChatKind::Supergroup => RecipientKind::Supergroup,
            TelegramChatKind::Channel => RecipientKind::Channel,
        };
        Some(Self {
            bot_id: connector.bot.id.clone(),
            chat_id: chat.id.clone(),
            kind,
            allow_group: kind != RecipientKind::Private,
        })
    }

    pub(crate) fn discord(connector: &DiscordConnectorRecord) -> Option<Self> {
        Some(Self {
            bot_id: connector.bot.id.clone(),
            chat_id: connector.home_destination()?.channel.id,
            kind: RecipientKind::DiscordChannel,
            allow_group: true,
        })
    }

    pub(crate) fn label(&self) -> String {
        let kind = match self.kind {
            RecipientKind::Private => "Private",
            RecipientKind::Group | RecipientKind::Supergroup => "Group",
            RecipientKind::Channel | RecipientKind::DiscordChannel => "Channel",
        };
        format!("{kind} · {}", self.chat_id)
    }
}

impl ScheduleTarget {
    pub(crate) fn recipient(&self) -> Option<&ScheduleRecipient> {
        match self {
            Self::Workspace => None,
            Self::Connector { recipient, .. } => recipient.as_ref(),
        }
    }

    pub(crate) fn destination_name(&self, state: &DaemonState, agent_id: &str) -> Option<String> {
        let Self::Connector { connector_id, .. } = self else {
            return None;
        };
        if !self.matches_recipient(state, agent_id) {
            return None;
        }
        if let Some(connector) = state.connectors.get(connector_id) {
            let chat = connector.approved_chat.as_ref()?;
            return chat
                .title
                .clone()
                .or_else(|| chat.username.as_ref().map(|name| format!("@{name}")));
        }
        state
            .discord_connectors
            .get(connector_id)?
            .home_destination()?
            .channel
            .name
            .map(|name| format!("#{name}"))
    }

    // An interrupted token replacement keeps the exact saved home. It still
    // fails the active-connector check at dispatch, without revoking consent.
    pub(super) fn recipient_changed(&self, state: &DaemonState, agent_id: &str) -> bool {
        if self.matches_recipient(state, agent_id) {
            return false;
        }
        let Self::Connector {
            connector_id,
            recipient: Some(expected),
        } = self
        else {
            return true;
        };
        !state.discord_connectors.get(connector_id).is_some_and(|c| {
            !c.enabled
                && c.deleted_at_ms.is_none()
                && c.agent_id == agent_id
                && ScheduleRecipient::discord(c).as_ref() == Some(expected)
                && state
                    .discord_credential_intents
                    .get(&(c.id.clone(), c.credential_generation))
                    .is_some_and(|intent| {
                        intent.operation
                            == crate::connectors::discord::DiscordCredentialOperation::Replace
                    })
        })
    }

    pub(crate) fn matches_recipient(&self, state: &DaemonState, agent_id: &str) -> bool {
        match self {
            Self::Workspace => true,
            Self::Connector {
                connector_id,
                recipient,
            } => {
                let Some(expected) = recipient else {
                    return false;
                };
                let current = if let Some(connector) = state.connectors.get(connector_id) {
                    if connector.agent_id != agent_id || !connector.is_active() {
                        return false;
                    }
                    ScheduleRecipient::telegram(connector)
                } else {
                    state
                        .discord_connectors
                        .get(connector_id)
                        .filter(|c| c.agent_id == agent_id && c.is_active())
                        .and_then(ScheduleRecipient::discord)
                };
                current.as_ref() == Some(expected)
            }
        }
    }
}

impl ScheduledPromptRecord {
    pub(crate) fn needs_recipient_review(&self) -> bool {
        self.last_safe_outcome
            .as_ref()
            .and_then(|o| o.error_code.as_deref())
            == Some("schedule_recipient_changed")
    }

    pub(super) fn pause_for_recipient(&mut self, now: u64) {
        self.enabled = false;
        self.updated_at_ms = now.max(self.updated_at_ms);
        self.last_safe_outcome = Some(ScheduleSafeOutcome {
            status: ScheduleOutcomeStatus::Failed,
            occurred_at_ms: self.updated_at_ms,
            error_code: Some("schedule_recipient_changed".into()),
        });
    }

    pub(super) fn cancel_pending_reports(&mut self, now: u64) {
        for report in self.pending_reports.drain(..) {
            if let Some(event) = self
                .delivery_events
                .iter_mut()
                .rev()
                .find(|e| e.occurrence_id == report.occurrence_id)
            {
                event.result = super::delivery::DeliveryResult::Failed;
                event.completed_at_ms = Some(now);
            }
        }
    }
}

pub(super) fn validate_target(
    state: &DaemonState,
    agent_id: &str,
    target: &ScheduleTarget,
) -> Result<(), ScheduleError> {
    if matches!(
        target,
        ScheduleTarget::Connector {
            recipient: None,
            ..
        }
    ) {
        return Err(ScheduleError::Invalid(
            "Choose the exact delivery recipient in Automations",
        ));
    }
    if let Some(recipient) = target.recipient() {
        if recipient.kind != RecipientKind::Private && !recipient.allow_group {
            return Err(ScheduleError::Invalid(
                "Confirm this shared destination in Automations",
            ));
        }
    }
    if !target.matches_recipient(state, agent_id) {
        return Err(ScheduleError::TargetUnavailable);
    }
    Ok(())
}
