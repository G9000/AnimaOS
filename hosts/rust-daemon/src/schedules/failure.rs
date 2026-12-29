//! What the owner is told when an automation could not finish. A one-time
//! reminder is never lost: its saved text is posted in place of the reply. A
//! repeating automation says so once per failure streak, so an outage does not
//! fill the chat, and always when an interruption turned it off.
use super::*;
use crate::connectors::TelegramChatKind;
use crate::control_plane_store::ControlPlaneSnapshot;
use crate::state::DaemonState;

const INTERRUPTED: &str = "schedule_run_interrupted";
const TARGET_UNAVAILABLE: &str = "schedule_target_unavailable";

/// Waits before a failed reminder runs again, one per retry.
#[cfg(not(test))]
pub(super) const RETRY_DELAYS: [Duration; 2] = [Duration::from_secs(5), Duration::from_secs(20)];
#[cfg(test)]
pub(super) const RETRY_DELAYS: [Duration; 2] = [Duration::from_millis(5); 2];

/// A one-time reminder the owner is waiting for: it always says something.
/// Goal checks and reminder status checks have their own reporting rules.
pub(super) fn must_speak(record: &ScheduledPromptRecord) -> bool {
    main_chat::is_reminder(record) && record.verification_for.is_none()
}

/// The saved reminder, for a run that ended without words for the owner.
pub(super) fn saved_reminder(record: &ScheduledPromptRecord, reason: &str) -> String {
    format!(
        "This reminder is due{reason}. Here is what was saved:\n\n{}",
        record.prompt.trim()
    )
}

/// Whether a failed reminder may run again: only when no tool started, so a
/// retry can never repeat an action, and not after it used up its deadline.
pub(super) fn may_retry(state: &DaemonState, outcome: &RunOutcome) -> bool {
    outcome.result.error.as_deref() != Some(anima_core::EXECUTION_DEADLINE_ERROR)
        && state
            .runs
            .get(&outcome.run_id)
            .is_some_and(|run| run.tools_started.is_empty() && run.action_receipts.is_empty())
}

/// Waits out a retry delay. `false` when the daemon is stopping or draining,
/// or the reminder is gone: the caller then settles it at once.
pub(super) async fn wait_to_retry(inner: &SchedulerInner, id: &str, delay: Duration) -> bool {
    let until = tokio::time::Instant::now() + delay;
    loop {
        let closing = *inner
            .closing
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if closing
            || inner.runs.is_draining()
            || !inner.state.read().await.schedules.contains_key(id)
        {
            return false;
        }
        let left = until.saturating_duration_since(tokio::time::Instant::now());
        if left.is_zero() {
            return true;
        }
        tokio::time::sleep(left.min(WORKER_TICK)).await;
    }
}

fn notice_body(record: &ScheduledPromptRecord, code: Option<&str>) -> String {
    if must_speak(record) {
        return saved_reminder(
            record,
            if code == Some(INTERRUPTED) {
                ", but Anima stopped while preparing it, so part of it may already be done"
            } else {
                ", but Anima could not prepare it"
            },
        );
    }
    let what = match code {
        Some(INTERRUPTED) => {
            return "Anima stopped during this automation's last run, so the automation is now off. Check what it already did, then turn it back on in Automations.".into()
        }
        Some(TARGET_UNAVAILABLE) => {
            "This automation could not run because its destination is not connected."
        }
        _ => "This automation's last run failed.",
    };
    if record.enabled {
        format!("{what} It stays on and will run again on its schedule. If it keeps failing, you will not get another message until it has worked again.")
    } else {
        what.into()
    }
}

/// Where a reminder's copy can still go: its Discord home, or (`true`) the
/// owner's private Telegram chat.
fn copy_route(
    state: &DaemonState,
    record: &ScheduledPromptRecord,
) -> Option<(Option<DiscordConnectorRecord>, bool)> {
    let ScheduleTarget::Connector { connector_id } = &record.target else {
        return None;
    };
    if let Some(connector) = state.discord_connectors.get(connector_id) {
        return (connector.is_active() && connector.agent_id == record.agent_id)
            .then(|| connector.home_destination())
            .flatten()
            .map(|home| (Some(home), false));
    }
    state
        .connectors
        .get(connector_id)
        .filter(|connector| {
            connector.is_active()
                && connector.agent_id == record.agent_id
                && connector
                    .approved_chat
                    .as_ref()
                    .is_some_and(|chat| chat.kind == TelegramChatKind::Private)
        })
        .map(|_| (None, true))
}

/// What `stage_notice` left behind.
#[derive(Default)]
pub(crate) struct Notice {
    /// A reminder's queued copy, for the undo.
    pub(crate) copy: Option<ScheduledOutbound>,
    /// A reminder's text reached the main chat.
    pub(crate) reminded: bool,
}

/// Stages the main chat's notice of a failed occurrence of `record`, and a
/// reminder's copy to its connector. `streak` counts failures in a row, this
/// one included.
pub(crate) fn stage_notice(
    state: &mut DaemonState,
    record: &ScheduledPromptRecord,
    run_id: Option<&str>,
    code: Option<&str>,
    streak: u64,
    now: u64,
) -> Notice {
    let Some(fired) = &record.last_fired else {
        return Notice::default();
    };
    let reminder = must_speak(record);
    let worth_saying = reminder || streak == 1 || fired.manual || code == Some(INTERRUPTED);
    // A goal check reports its own failures, in the chat it came from.
    if record.goal_check.is_some() || !worth_saying {
        return Notice::default();
    }
    let Some(main_chat) = state
        .main_chat_session(&record.agent_id)
        .map(|session| (session.id.clone(), session.room_id().to_owned()))
    else {
        return Notice::default();
    };
    let mut report = deferred::Report {
        occurrence_id: fired.run_idempotency_key.clone(),
        run_id: run_id.unwrap_or(&fired.run_idempotency_key).to_owned(),
        fired_at_ms: fired.fired_at_ms,
        reply_id: format!("failed:{}", fired.run_idempotency_key),
        reply_in_watch_room: false,
        body: notice_body(record, code),
        target: record.target.clone(),
        main_chat: Some(main_chat),
        telegram_via_main: false,
        telegram_chat: None,
        discord_authority: None,
        failed: true,
    };
    if let Some((home, telegram)) = reminder.then(|| copy_route(state, record)).flatten() {
        report.telegram_via_main = telegram;
        // It refuses before it posts anything, so going on still posts once.
        if let Ok(copy) = deferred::stage(state, record, &report, home.as_ref(), now) {
            return Notice {
                copy,
                reminded: true,
            };
        }
        report.telegram_via_main = false;
    }
    let mut here = record.clone();
    here.target = ScheduleTarget::Workspace;
    let posted = stage_main_chat_posts(state, &here, &report, None, now);
    Notice {
        copy: None,
        reminded: reminder && posted,
    }
}

/// The agent of a stored connector, and whether an automation can use it.
/// `None` when the snapshot has no such connector.
pub(crate) fn stored_target<'a>(
    snapshot: &'a ControlPlaneSnapshot,
    connector_id: &str,
) -> Option<(&'a str, bool)> {
    use crate::connectors::discord::DiscordCredentialOperation::Replace;
    if let Some(connector) = snapshot
        .connectors
        .iter()
        .find(|connector| connector.id == connector_id)
    {
        return Some((&connector.agent_id, connector.is_active()));
    }
    snapshot
        .discord_connectors
        .iter()
        .find(|connector| connector.id == connector_id)
        .map(|connector| {
            // Replacement journals a disabled generation before the
            // credential store write. Preserve its schedule through a
            // crash; execution still requires an active connector.
            let replacing = !connector.enabled
                && connector.deleted_at_ms.is_none()
                && snapshot.discord_credential_intents.iter().any(|intent| {
                    intent.connector_id == connector.id
                        && intent.generation == connector.credential_generation
                        && intent.operation == Replace
                });
            (
                connector.agent_id.as_str(),
                (connector.is_active() || replacing) && connector.home_destination().is_some(),
            )
        })
}

/// An enabled automation whose connector was removed must not keep the daemon
/// from starting: a reminder moves to the main chat, the rest are turned off.
pub(crate) fn repair_lost_targets(snapshot: &mut ControlPlaneSnapshot) {
    let mut lost = Vec::new();
    for (index, schedule) in snapshot.schedules.iter().enumerate() {
        let ScheduleTarget::Connector { connector_id } = &schedule.target else {
            continue;
        };
        if schedule.enabled
            && stored_target(snapshot, connector_id)
                .is_some_and(|(agent, usable)| agent == schedule.agent_id && !usable)
        {
            let has_agent = snapshot
                .agents
                .iter()
                .any(|agent| agent.state.id == schedule.agent_id);
            lost.push((index, has_agent));
        }
    }
    for (index, has_agent) in lost {
        let schedule = &mut snapshot.schedules[index];
        if has_agent && main_chat::is_reminder(schedule) {
            tracing::warn!(schedule_id = %schedule.id, "a reminder's connector is gone; it will come in the main chat");
            schedule.target = ScheduleTarget::Workspace;
        } else {
            tracing::warn!(schedule_id = %schedule.id, "an automation's connector is gone; it was turned off");
            schedule.enabled = false;
            schedule.last_safe_outcome = Some(ScheduleSafeOutcome {
                status: ScheduleOutcomeStatus::Failed,
                occurred_at_ms: schedule.updated_at_ms,
                error_code: Some(TARGET_UNAVAILABLE.into()),
            });
        }
    }
}

/// What losing a connector changed, kept until the removal is saved.
pub(crate) struct Detached {
    changed: Vec<(ScheduledPromptRecord, ScheduledPromptRecord)>,
    posts: Vec<crate::state::SidePost>,
}

impl Detached {
    /// The save failed: puts back each automation nobody changed since.
    pub(crate) fn rollback(self, state: &mut DaemonState) {
        state.revert_side_posts(self.posts);
        for (before, after) in self.changed {
            if state.schedules.get(&after.id) == Some(&after) {
                state.schedules.insert(before.id.clone(), before);
            }
        }
    }

    /// The removal is saved: tells the open console.
    pub(crate) fn publish(self, state: &DaemonState) {
        for (_, after) in &self.changed {
            state.publish_automation_updated(&after.agent_id, &after.id, false);
        }
        state.publish_saved_side_posts(self.posts);
    }
}

/// Moves every automation off a connector the owner removed. An upcoming
/// reminder comes in the main chat instead, the rest are turned off, and the
/// main chat says which is which. The caller holds the control-plane
/// transaction and saves this with the removal.
pub(crate) fn detach_connector(
    state: &mut DaemonState,
    connector_id: &str,
    service: &str,
    now: u64,
) -> Detached {
    let mut lost: Vec<_> = state
        .schedules
        .values()
        .filter(|schedule| {
            schedule.enabled
                && matches!(
                    &schedule.target,
                    ScheduleTarget::Connector { connector_id: target } if target == connector_id
                )
        })
        .cloned()
        .collect();
    lost.sort_by(|left, right| {
        (left.created_at_ms, &left.id).cmp(&(right.created_at_ms, &right.id))
    });
    let mut changed = Vec::new();
    for before in lost {
        let mut after = before.clone();
        if main_chat::is_reminder(&before) {
            after.target = ScheduleTarget::Workspace;
        } else {
            after.enabled = false;
            after.last_safe_outcome = Some(ScheduleSafeOutcome {
                status: ScheduleOutcomeStatus::Failed,
                occurred_at_ms: now,
                error_code: Some(TARGET_UNAVAILABLE.into()),
            });
        }
        after.updated_at_ms = now.max(before.updated_at_ms);
        state.schedules.insert(after.id.clone(), after.clone());
        changed.push((before, after));
    }
    let mut agents: Vec<_> = changed.iter().map(|(_, after)| &after.agent_id).collect();
    agents.dedup();
    for agent_id in agents {
        let names = |enabled: bool| {
            changed
                .iter()
                .filter(|(_, after)| {
                    after.agent_id == *agent_id
                        && after.enabled == enabled
                        && after.verification_for.is_none()
                })
                .map(|(_, after)| format!("- {}", automations::display_name(after)))
                .collect::<Vec<_>>()
                .join("\n")
        };
        let (moved, off) = (names(true), names(false));
        let mut parts = Vec::new();
        if !moved.is_empty() {
            parts.push(format!("These reminders will now come here:\n{moved}"));
        }
        if !off.is_empty() {
            parts.push(format!("These automations are now off. To use them again, choose another destination in Automations and turn them back on:\n{off}"));
        }
        let Some((session_id, room_id)) = state
            .main_chat_session(agent_id)
            .filter(|_| !parts.is_empty())
            .map(|session| (session.id.clone(), session.room_id().to_owned()))
        else {
            continue;
        };
        let message = anima_core::Message {
            id: format!("connector-removed:{connector_id}:{now}"),
            agent_id: agent_id.clone(),
            room_id,
            content: Content {
                text: format!(
                    "{service} is no longer connected for automations.\n\n{}",
                    parts.join("\n\n")
                ),
                ..Content::default()
            },
            role: anima_core::MessageRole::Assistant,
            created_at_ms: now,
        };
        state.stage_side_post(agent_id, &session_id, message);
    }
    Detached {
        changed,
        posts: state.take_side_posts(),
    }
}
