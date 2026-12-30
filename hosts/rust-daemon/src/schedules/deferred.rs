//! A completed watch report waits here until the owner's delivery window opens.
use super::*;
use crate::state::DaemonState;

pub(super) const MAX_PENDING: usize = 64;
pub(super) const MAX_REPORT_BYTES: usize = 256 * 1024;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Report {
    pub(super) occurrence_id: String,
    pub(super) run_id: String,
    pub(super) fired_at_ms: u64,
    pub(crate) reply_id: String,
    pub(super) reply_in_watch_room: bool,
    pub(super) body: String,
    pub(super) target: ScheduleTarget,
    pub(super) main_chat: Option<(String, String)>,
    pub(super) telegram_via_main: bool,
    pub(super) telegram_chat: Option<(String, String)>,
    pub(super) discord_authority: Option<(u64, u64, String)>,
    /// A notice that the run failed, not the run's own words.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(super) failed: bool,
}

pub(super) fn validate(record: &ScheduledPromptRecord) -> Result<(), String> {
    if let Some(hours) = &record.delivery_hours {
        if matches!(record.trigger, ScheduleTrigger::Once { .. }) {
            return Err("Delivery hours require a repeating or event automation".into());
        }
        timing::ActiveWindow::parse(hours)?;
    }
    let mut ids = BTreeSet::new();
    if record.pending_reports.len() > MAX_PENDING
        || record.pending_reports.iter().any(|r| {
            r.body.len() > MAX_REPORT_BYTES
                || r.run_id.is_empty()
                || r.reply_id.is_empty()
                || r.occurrence_id.is_empty()
                || !ids.insert(&r.occurrence_id)
        })
    {
        return Err("Invalid stored deferred reports".into());
    }
    Ok(())
}

pub(super) fn open(record: &ScheduledPromptRecord, now: u64) -> bool {
    record
        .delivery_hours
        .as_ref()
        .is_none_or(|h| timing::ActiveWindow::parse(h).is_ok_and(|w| w.contains(now)))
}

pub(super) fn stage(
    state: &mut DaemonState,
    record: &ScheduledPromptRecord,
    report: &Report,
    discord_home: Option<&DiscordConnectorRecord>,
    now: u64,
) -> Result<Option<ScheduledOutbound>, ApiError> {
    if record.target != report.target || !record.target.matches_recipient(state, &record.agent_id) {
        return Err(ApiError::conflict("The delivery recipient changed"));
    }
    let schedule_id = &record.id;
    let mut outbound = None;
    if let Some(home) = discord_home {
        let mut item = outbound_for(home, &report.reply_id, &report.body, false);
        item.schedule_id = Some(schedule_id.clone());
        if let Some(previous) = state.discord_outbound.get(&item.id) {
            if previous.text != item.text || previous.room_id != item.room_id {
                return Err(ApiError::conflict("Discord scheduled output changed"));
            }
        } else {
            if state
                .discord_outbound
                .values()
                .filter(|item| item.connector_id == home.id && !item.delivery_state.is_settled())
                .count()
                >= crate::connectors::discord::MAX_OUTBOUND
            {
                return Err(ApiError::service_unavailable(
                    "Discord outbox capacity is exhausted",
                ));
            }
            state.discord_outbound.insert(item.id.clone(), item.clone());
            outbound = Some(ScheduledOutbound::Discord(item));
        }
    } else if let ScheduleTarget::Connector { connector_id, .. } = &record.target {
        let connector = state
            .connectors
            .get(connector_id)
            .filter(|item| item.is_active() && item.approved_chat.is_some())
            .ok_or_else(ApiError::not_found)?;
        let reply_id = &report.reply_id;
        let item = TelegramOutboundRecord {
            id: format!(
                "telegram:{}:schedule:{}:{}",
                connector_id, schedule_id, &report.reply_id
            ),
            connector_id: connector_id.clone(),
            agent_id: connector.agent_id.clone(),
            // Via the main chat, the copy is of its card.
            room_id: match (&report.main_chat, report.telegram_via_main) {
                (Some((_, main_room)), true) => main_room.clone(),
                _ if report.reply_in_watch_room => crate::sessions::schedule_room_id(schedule_id),
                _ => connector.room_id.clone(),
            },
            assistant_message_id: if report.telegram_via_main && report.main_chat.is_some() {
                format!("automation:{schedule_id}:{reply_id}")
            } else {
                report.reply_id.clone()
            },
            text: report.body.clone(),
            created_at_ms: now,
            attempted_at_ms: None,
            delivered_at_ms: None,
            attempts: 0,
            delivery_state: OutboundDeliveryState::Pending,
            message_pruned: false,
        };
        if !state.outbound.contains_key(&item.id) {
            if state
                .outbound
                .values()
                .filter(|item| {
                    item.connector_id == *connector_id && !item.delivery_state.is_settled()
                })
                .count()
                >= crate::connectors::runtime::MAX_UNDELIVERED_OUTBOUND
            {
                return Err(ApiError::service_unavailable(
                    "Telegram outbox capacity is exhausted",
                ));
            }
            state.outbound.insert(item.id.clone(), item.clone());
            outbound = Some(ScheduledOutbound::Telegram(item));
        }
    }
    let posted = stage_main_chat_posts(state, record, report, discord_home, now);
    if record.goal_check.is_some() && !posted {
        return Err(ApiError::conflict("The originating chat is unavailable"));
    }
    Ok(outbound)
}

// A connector can be re-paired or its home changed while a report is waiting.
fn destination(
    state: &DaemonState,
    record: &ScheduledPromptRecord,
    report: &Report,
) -> Result<Option<DiscordConnectorRecord>, ()> {
    if record.target != report.target || !report.target.matches_recipient(state, &record.agent_id) {
        return Err(());
    }
    match &report.target {
        ScheduleTarget::Workspace => Ok(None),
        ScheduleTarget::Connector { connector_id, .. } => {
            if let Some((credentials, revision, room)) = &report.discord_authority {
                let connector = state
                    .discord_connectors
                    .get(connector_id)
                    .filter(|c| {
                        c.agent_id == record.agent_id
                            && c.is_active()
                            && c.credential_generation == *credentials
                            && c.configuration_revision == *revision
                    })
                    .ok_or(())?;
                return connector
                    .home_destination()
                    .filter(|h| h.room_id == *room)
                    .map(Some)
                    .ok_or(());
            }
            let (bot, chat) = report.telegram_chat.as_ref().ok_or(())?;
            state
                .connectors
                .get(connector_id)
                .filter(|c| {
                    c.agent_id == record.agent_id
                        && c.is_active()
                        && c.bot.id == *bot
                        && c.approved_chat.as_ref().is_some_and(|a| a.id == *chat)
                })
                .map(|_| None)
                .ok_or(())
        }
    }
}

pub(super) async fn flush_due(inner: &SchedulerInner, now: u64) -> Result<(), ScheduleError> {
    let ids: Vec<_> = inner
        .state
        .read()
        .await
        .schedules
        .values()
        .filter(|r| r.enabled && !r.pending_reports.is_empty() && open(r, now))
        .map(|r| r.id.clone())
        .collect();
    for id in ids {
        flush_one(inner, &id, now).await?;
    }
    Ok(())
}

async fn flush_one(inner: &SchedulerInner, id: &str, now: u64) -> Result<(), ScheduleError> {
    let _transaction = inner.runs.control_plane_transaction().await;
    let mut state = inner.state.write().await;
    let Some(record) = state
        .schedules
        .get(id)
        .filter(|r| r.enabled && !r.pending_reports.is_empty() && open(r, now))
        .cloned()
    else {
        return Ok(());
    };
    if state.is_agent_paused(&record.agent_id) {
        return Ok(());
    }
    let mut report = record.pending_reports[0].clone();
    report.main_chat = report_chat(&state, &record);
    if matches!(record.target, ScheduleTarget::Workspace) && report.main_chat.is_none() {
        return Ok(());
    }
    let destination = destination(&state, &record, &report);
    let changed = destination.is_err();
    let (outbound, result) = match destination {
        Ok(home) => match stage(&mut state, &record, &report, home.as_ref(), now) {
            Ok(item) => (
                item,
                if matches!(record.target, ScheduleTarget::Workspace) {
                    delivery::DeliveryResult::Sent
                } else {
                    delivery::DeliveryResult::Queued
                },
            ),
            // A full outbox can drain before the next tick.
            Err(e) if e.status() == axum::http::StatusCode::SERVICE_UNAVAILABLE => return Ok(()),
            Err(_) => (None, delivery::DeliveryResult::Failed),
        },
        Err(()) => (None, delivery::DeliveryResult::Failed),
    };
    let schedule = state.schedules.get_mut(id).expect("locked watch");
    if changed {
        schedule.pause_for_recipient(now);
    }
    schedule.pending_reports.remove(0);
    if let Some(event) = schedule
        .delivery_events
        .iter_mut()
        .rev()
        .find(|e| e.occurrence_id == report.occurrence_id)
    {
        event.result = result;
        event.outbound_id = match &outbound {
            Some(ScheduledOutbound::Discord(item)) => Some(item.id.clone()),
            Some(ScheduledOutbound::Telegram(item)) => Some(item.id.clone()),
            None => None,
        };
        if outbound.is_none() {
            event.completed_at_ms = Some(now);
            if event.result == delivery::DeliveryResult::Sent {
                event.attempted_at_ms = Some(now);
            }
        }
    }
    let posts = state.take_side_posts();
    let persist = state.control_plane_persist_request();
    // Keep the staged cards and outbound items private until save succeeds.
    if persist.save().await.is_err() {
        state.revert_side_posts(posts);
        match outbound {
            Some(ScheduledOutbound::Telegram(item)) => {
                state.outbound.remove(&item.id);
            }
            Some(ScheduledOutbound::Discord(item)) => {
                state.discord_outbound.remove(&item.id);
            }
            None => {}
        }
        state.schedules.insert(id.into(), record);
        return Err(ScheduleError::Persistence);
    }
    state.publish_saved_side_posts(posts);
    state.publish_automation_updated(&record.agent_id, id, false);
    Ok(())
}
