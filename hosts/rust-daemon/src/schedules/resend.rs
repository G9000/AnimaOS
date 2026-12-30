use super::delivery::{DeliveryChannel, DeliveryResult};
use super::{
    validate_target, ScheduleError, ScheduleTarget, ScheduledOutbound, ScheduledPromptRecord,
};
use crate::connectors::{discord::DiscordDeliveryState, OutboundDeliveryState};
use crate::state::DaemonState;
use serde::Deserialize;
use utoipa::ToSchema;

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ResendRequest {
    pub(crate) occurrence_id: String,
    pub(crate) outbound_id: String,
    pub(crate) attempted_at_ms: u64,
    pub(crate) accept_duplicate_risk: bool,
}

const CHANGED: ScheduleError = ScheduleError::Conflict(
    "The delivery changed or no longer needs confirmation. Refresh its receipt.",
);

/// Requeue the existing payload under the original destination. Running the
/// automation again could repeat tools and produce a different report.
pub(super) async fn requeue(
    state: &mut DaemonState,
    agent_id: &str,
    schedule_id: &str,
    request: ResendRequest,
) -> Result<ScheduledPromptRecord, ScheduleError> {
    if !request.accept_duplicate_risk {
        return Err(ScheduleError::Invalid(
            "Check the recipient and confirm the risk of a duplicate first",
        ));
    }
    if state.is_agent_paused(agent_id) {
        return Err(ScheduleError::Conflict(
            "Resume this agent before sending a report",
        ));
    }
    let schedule = state
        .schedules
        .get(schedule_id)
        .filter(|s| s.agent_id == agent_id)
        .ok_or(ScheduleError::NotFound)?;
    let event = schedule
        .delivery_events
        .iter()
        .rev()
        .find(|e| e.occurrence_id == request.occurrence_id)
        .ok_or(CHANGED)?;
    if schedule.needs_recipient_review()
        || event.result != DeliveryResult::Unknown
        || event.attempted_at_ms != Some(request.attempted_at_ms)
        || event.outbound_id.as_ref() != Some(&request.outbound_id)
        || event.recipient.is_none()
        || event.recipient.as_ref() != schedule.target.recipient()
    {
        return Err(CHANGED);
    }
    validate_target(state, agent_id, &schedule.target)?;
    let ScheduleTarget::Connector { connector_id, .. } = &schedule.target else {
        return Err(CHANGED);
    };
    let mut next = event.clone();
    let id = request.outbound_id;
    let previous = match event.channel {
        DeliveryChannel::Telegram => {
            if state
                .outbound
                .values()
                .filter(|row| &row.connector_id == connector_id && !row.delivery_state.is_settled())
                .count()
                >= crate::connectors::runtime::MAX_UNDELIVERED_OUTBOUND
            {
                return Err(ScheduleError::Busy(
                    "Telegram has too many waiting messages",
                ));
            }
            let row = state
                .outbound
                .get_mut(&id)
                .filter(|row| {
                    row.agent_id == agent_id
                        && &row.connector_id == connector_id
                        && !row.message_pruned
                        && row.delivery_state == OutboundDeliveryState::Unconfirmed
                })
                .ok_or(CHANGED)?;
            let previous = row.clone();
            row.delivery_state = OutboundDeliveryState::Pending;
            row.attempted_at_ms = None;
            ScheduledOutbound::Telegram(previous)
        }
        DeliveryChannel::Discord => {
            let home = state
                .discord_connectors
                .get(connector_id)
                .and_then(|c| c.home_destination())
                .ok_or(ScheduleError::TargetUnavailable)?;
            let row = state
                .discord_outbound
                .get_mut(&id)
                .filter(|row| {
                    row.agent_id == agent_id
                        && &row.connector_id == connector_id
                        && row.schedule_id.as_deref() == Some(schedule_id)
                        && row.room_id == home.room_id
                        && !row.message_pruned
                        && !row.stop_requested
                        && row.delivery_state == DiscordDeliveryState::Unknown
                })
                .ok_or(CHANGED)?;
            let previous = row.clone();
            let uncertain = row
                .chunks
                .iter_mut()
                .find(|c| {
                    c.state == DiscordDeliveryState::Unknown && c.provider_message_id.is_none()
                })
                .ok_or(CHANGED)?;
            uncertain.state = DiscordDeliveryState::Pending;
            uncertain.error_category = None;
            row.delivery_state = DiscordDeliveryState::Pending;
            ScheduledOutbound::Discord(previous)
        }
        _ => return Err(CHANGED),
    };
    next.result = DeliveryResult::Queued;
    next.completed_at_ms = None;
    let schedule = state
        .schedules
        .get_mut(schedule_id)
        .expect("already validated");
    let before = schedule.delivery_events.clone();
    schedule.record_delivery_event(next);
    if state.control_plane_persist_request().save().await.is_err() {
        state
            .schedules
            .get_mut(schedule_id)
            .expect("locked")
            .delivery_events = before;
        match previous {
            ScheduledOutbound::Telegram(row) => {
                state.outbound.insert(id, row);
            }
            ScheduledOutbound::Discord(row) => {
                state.discord_outbound.insert(id, row);
            }
        }
        return Err(ScheduleError::Persistence);
    }
    state.publish_automation_updated(agent_id, schedule_id, false);
    Ok(state.schedules[schedule_id].clone())
}
