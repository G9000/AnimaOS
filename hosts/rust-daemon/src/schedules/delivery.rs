//! Send evidence is independent of model execution and user receipt.
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::{ScheduleOutcomeStatus, ScheduleRecipient, ScheduleTrigger, ScheduledPromptRecord};

const MAX_DELIVERY_EVENTS: usize = 100;

pub(crate) fn telegram_send_result(
    result: &Result<
        Vec<crate::connectors::telegram::TelegramSentMessage>,
        crate::connectors::telegram::TelegramTransportError,
    >,
    chat_id: &str,
    text: &str,
) -> (DeliveryResult, Vec<String>) {
    use crate::connectors::telegram::{chunk_telegram_text, TelegramTransportError as Error};
    match result {
        Ok(receipts) => {
            let ids = receipts
                .iter()
                .map(|receipt| receipt.message_id.clone())
                .collect();
            let complete = receipts.len() == chunk_telegram_text(text).len()
                && !receipts.is_empty()
                && receipts.iter().all(|receipt| {
                    receipt.chat.id == chat_id && !receipt.message_id.trim().is_empty()
                })
                && receipts
                    .iter()
                    .map(|receipt| &receipt.message_id)
                    .collect::<std::collections::BTreeSet<_>>()
                    .len()
                    == receipts.len();
            (
                if complete {
                    DeliveryResult::Sent
                } else {
                    DeliveryResult::Unknown
                },
                ids,
            )
        }
        Err(Error::HttpStatus { status: 408 } | Error::UpstreamApi { code: Some(408) }) => {
            (DeliveryResult::Unknown, Vec::new())
        }
        Err(
            Error::HttpStatus { status: 400..=499 }
            | Error::UpstreamApi {
                code: Some(400..=499),
            }
            | Error::Configuration
            | Error::InvalidChatId
            | Error::InvalidOffset
            | Error::InvalidMessage
            | Error::InvalidRequestBounds
            | Error::PollConflict,
        ) => (
            if chunk_telegram_text(text).len() > 1 {
                DeliveryResult::Unknown
            } else {
                DeliveryResult::Failed
            },
            Vec::new(),
        ),
        Err(_) => (DeliveryResult::Unknown, Vec::new()),
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) enum DeliveryChannel {
    Workspace,
    Telegram,
    Discord,
    Unknown,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) enum DeliveryResult {
    Queued,
    Sending,
    Sent,
    Failed,
    Unknown,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReminderVerification {
    pub(crate) automation_id: String,
    pub(crate) scheduled_at_ms: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DeliveryEvent {
    pub(crate) occurrence_id: String,
    pub(crate) outbound_id: Option<String>,
    pub(crate) scheduled_at_ms: Option<u64>,
    pub(crate) channel: DeliveryChannel,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) recipient: Option<ScheduleRecipient>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) destination_name: Option<String>,
    pub(crate) attempted_at_ms: Option<u64>,
    pub(crate) completed_at_ms: Option<u64>,
    pub(crate) result: DeliveryResult,
    /// Provider send acknowledgements, never device-delivery or read receipts.
    pub(crate) provider_message_ids: Vec<String>,
}

pub(crate) fn recover_deliveries(snapshot: &mut crate::control_plane_store::ControlPlaneSnapshot) {
    use crate::connectors::OutboundDeliveryState;
    for row in &mut snapshot.outbound {
        if row.delivery_state == OutboundDeliveryState::Sending {
            row.delivery_state = OutboundDeliveryState::Unconfirmed;
        }
    }
    for schedule in &mut snapshot.schedules {
        let mut seen = std::collections::BTreeSet::new();
        for event in schedule.delivery_events.iter_mut().rev() {
            if !seen.insert(event.occurrence_id.clone()) {
                continue;
            }
            if event.result == DeliveryResult::Sending {
                event.result = DeliveryResult::Unknown;
            }
            let Some(id) = &event.outbound_id else {
                continue;
            };
            if event.channel == DeliveryChannel::Discord {
                if let Some(row) = snapshot
                    .discord_outbound
                    .iter_mut()
                    .find(|row| row.id == *id)
                {
                    row.schedule_id.get_or_insert_with(|| schedule.id.clone());
                }
            } else if event.channel == DeliveryChannel::Telegram
                && event.result == DeliveryResult::Unknown
                && event.attempted_at_ms.is_some()
            {
                if let Some(row) = snapshot
                    .outbound
                    .iter_mut()
                    .find(|row| row.id == *id && row.delivery_state.awaits_delivery())
                {
                    row.delivery_state = OutboundDeliveryState::Unconfirmed;
                }
            }
        }
    }
}

impl DeliveryEvent {
    pub(crate) fn confirmed(&self) -> bool {
        self.result == DeliveryResult::Sent
            && self.completed_at_ms.is_some()
            && (self.channel == DeliveryChannel::Workspace
                || (self.attempted_at_ms.is_some()
                    && self.outbound_id.is_some()
                    && !self.provider_message_ids.is_empty()
                    && self
                        .provider_message_ids
                        .iter()
                        .all(|id| !id.trim().is_empty())))
    }
}

impl ScheduledPromptRecord {
    pub(crate) fn latest_deliveries(&self) -> Vec<DeliveryEvent> {
        let mut seen = std::collections::BTreeSet::new();
        self.delivery_events
            .iter()
            .rev()
            .filter(|e| {
                matches!(
                    e.channel,
                    DeliveryChannel::Telegram | DeliveryChannel::Discord
                ) && seen.insert(&e.occurrence_id)
            })
            .map(|event| {
                let mut copy = event.clone();
                if event.result == DeliveryResult::Sent && !event.confirmed() {
                    copy.result = DeliveryResult::Unknown;
                }
                copy
            })
            .collect()
    }

    pub(crate) fn record_delivery_event(&mut self, event: DeliveryEvent) {
        self.delivery_events.push(event);
        while self.delivery_events.len() > MAX_DELIVERY_EVENTS {
            // An attempt adds several transitions. Keep the last evidence of
            // each occurrence ahead of older transitions for the same report.
            let mut seen = std::collections::BTreeSet::new();
            let mut superseded = None;
            for (index, event) in self.delivery_events.iter().enumerate().rev() {
                if !seen.insert(&event.occurrence_id) {
                    superseded = Some(index);
                }
            }
            let discard = superseded.or_else(|| {
                self.delivery_events[..self.delivery_events.len() - 1]
                    .iter()
                    .position(|event| {
                        !matches!(
                            event.result,
                            DeliveryResult::Queued | DeliveryResult::Sending
                        ) && (event.result != DeliveryResult::Unknown
                            || event.outbound_id.is_none())
                    })
            });
            self.delivery_events.remove(discard.unwrap_or(0));
        }
    }
}

#[derive(Clone, Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReminderStatus {
    pub(crate) automation_id: String,
    pub(crate) scheduled_at_ms: Option<u64>,
    pub(crate) next_due_at_ms: Option<u64>,
    pub(crate) checked_at_ms: u64,
    pub(crate) status: String,
    pub(crate) explanation: String,
    /// Current native channels do not supply device-delivery/read receipts.
    pub(crate) receipt_verified: bool,
    pub(crate) delivery_events: Vec<DeliveryEvent>,
}

impl ReminderStatus {
    pub(crate) fn from_record(record: &ScheduledPromptRecord, now: u64) -> Self {
        let fired = record.last_fired.as_ref();
        let events: Vec<_> = record
            .delivery_events
            .iter()
            .filter(|event| fired.is_some_and(|f| event.occurrence_id == f.run_idempotency_key))
            .cloned()
            .collect();
        let scheduled_at_ms =
            fired
                .and_then(|f| f.scheduled_at_ms)
                .or_else(|| match record.trigger {
                    ScheduleTrigger::Once { at_ms } if fired.is_none() => Some(at_ms),
                    _ if fired.is_none()
                        && !matches!(record.trigger, ScheduleTrigger::Event { .. }) =>
                    {
                        Some(record.next_due_at_ms)
                    }
                    _ => None,
                });
        let (status, explanation) = match events.last() {
            _ if fired.is_some_and(|f| record.pending_reports.iter().any(|r| r.occurrence_id == f.run_idempotency_key)) => (
                "deferred", "The watch finished. Its report is saved and waiting for delivery.",
            ),
            Some(event) if event.result == DeliveryResult::Queued => (
                "queued", "The report is waiting for its destination to accept it.",
            ),
            Some(event) if event.result == DeliveryResult::Sending => (
                "sending", "An attempt is in progress. No final channel acknowledgement is available.",
            ),
            Some(event) if event.confirmed() => (
                "sent",
                if event.channel == DeliveryChannel::Workspace {
                    "Posted in the console's main chat (saved there); receipt cannot be verified. This does not confirm device delivery or that the user saw it."
                } else {
                    "The channel acknowledged sending the message; receipt cannot be verified. This does not confirm device delivery or that the user saw it."
                },
            ),
            Some(event) if event.result == DeliveryResult::Failed => (
                "failed", "Sending failed or the reminder could not run. No successful delivery is confirmed.",
            ),
            None if record.last_safe_outcome.as_ref().is_some_and(|outcome| outcome.status == ScheduleOutcomeStatus::Failed) => (
                "failed", "The reminder run failed. No successful delivery is confirmed.",
            ),
            _ if fired.is_none() && record.enabled && (scheduled_at_ms.is_some_and(|due| due > now) || matches!(record.trigger, ScheduleTrigger::Event { .. })) => (
                "scheduled", "The reminder is scheduled and has no send evidence yet.",
            ),
            _ => (
                "delivery_unconfirmed", "Delivery unconfirmed: running or producing a reply does not confirm sending, device delivery, or that the user saw it. No conclusive channel acknowledgement is available.",
            ),
        };
        Self {
            automation_id: record.id.clone(),
            scheduled_at_ms,
            next_due_at_ms: (record.enabled
                && !matches!(record.trigger, ScheduleTrigger::Event { .. }))
            .then_some(record.next_due_at_ms),
            checked_at_ms: now,
            status: status.into(),
            explanation: explanation.into(),
            receipt_verified: false,
            delivery_events: events,
        }
    }
}
