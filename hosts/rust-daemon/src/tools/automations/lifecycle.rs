//! Scoped lifecycle operations reuse the existing automation transaction.
use super::*;
use crate::agent_runs::AgentRunCoordinator;
use crate::schedules::automations::{
    AutomationRunAuthority, AutomationRunTool, SNOOZE_MINUTES_INVALID,
};
use crate::schedules::AutomationPatch;

fn coordinator(
    context: &ToolExecutionContext,
    agent: &AgentState,
) -> Result<AgentRunCoordinator, String> {
    if is_helper_config(&agent.config) {
        return Err(HELPERS_CANNOT_MANAGE_AUTOMATIONS.into());
    }
    context
        .team
        .clone()
        .ok_or_else(|| AUTOMATIONS_UNAVAILABLE.into())
}

pub(super) fn authority(
    context: &ToolExecutionContext,
    tool: AutomationRunTool,
    call: &ToolCall,
) -> Result<AutomationRunAuthority, String> {
    context
        .run_link
        .clone()
        .map(|link| {
            AutomationRunAuthority::new(
                link,
                tool,
                call.clone(),
                context.action_approved,
                context.cancel.clone(),
            )
        })
        .ok_or_else(|| AUTOMATIONS_UNAVAILABLE.into())
}

fn id<'a>(call: &'a ToolCall, fields: &[&str]) -> Result<&'a str, String> {
    if call.args.keys().any(|key| !fields.contains(&key.as_str())) {
        return Err(format!("{} contains an unsupported field", call.name));
    }
    text_arg(call, "id")
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .ok_or_else(|| format!("{} needs an id string", call.name))
}

fn optional_text<'a>(call: &'a ToolCall, key: &str) -> Result<Option<&'a str>, String> {
    match call.args.get(key) {
        None => Ok(None),
        Some(DataValue::String(value)) if !value.trim().is_empty() => Ok(Some(value.trim())),
        _ => Err(format!("{key} must be a non-empty string")),
    }
}

fn optional_bool(call: &ToolCall, key: &str) -> Result<Option<bool>, String> {
    match call.args.get(key) {
        None => Ok(None),
        Some(DataValue::Bool(value)) => Ok(Some(*value)),
        _ => Err(format!("{key} must be a boolean")),
    }
}

fn patch(
    call: &ToolCall,
    record: &ScheduledPromptRecord,
    owner_zone: chrono_tz::Tz,
) -> Result<AutomationPatch, String> {
    let zone = optional_text(call, "timeZone")?;
    if zone.is_some()
        && !call.args.contains_key("schedule")
        && !matches!(call.args.get("activeHours"), Some(DataValue::Object(_)))
        && !matches!(call.args.get("deliveryHours"), Some(DataValue::Object(_)))
    {
        return Err("timeZone requires schedule or activeHours".into());
    }
    let existing_zone = match &record.trigger {
        ScheduleTrigger::Daily { time_zone, .. } | ScheduleTrigger::Cron { time_zone, .. } => {
            time_zone.as_str()
        }
        _ => record
            .active_hours
            .as_ref()
            .map_or(owner_zone.name(), |hours| hours.time_zone.as_str()),
    };
    let zone = zone.unwrap_or(existing_zone);
    let clear_hours = optional_bool(call, "clearActiveHours")?.unwrap_or(false);
    if clear_hours && call.args.contains_key("activeHours") {
        return Err("Use activeHours or clearActiveHours, not both".into());
    }
    let clear_delivery = optional_bool(call, "clearDeliveryHours")?.unwrap_or(false);
    if clear_delivery && call.args.contains_key("deliveryHours") {
        return Err("Choose deliveryHours or clearDeliveryHours".into());
    }
    Ok(AutomationPatch {
        name: optional_text(call, "name")?.map(str::to_owned),
        prompt: optional_text(call, "prompt")?.map(str::to_owned),
        trigger: optional_text(call, "schedule")?
            .map(|text| parse_schedule(text, zone))
            .transpose()
            .map_err(str::to_owned)?,
        active_hours: if clear_hours {
            Some(None)
        } else if call.args.contains_key("activeHours") {
            Some(hours_arg(call, "activeHours", zone).map_err(str::to_owned)?)
        } else {
            None
        },
        delivery_hours: if clear_delivery {
            Some(None)
        } else if call.args.contains_key("deliveryHours") {
            let zone = optional_text(call, "timeZone")?
                .or_else(|| record.delivery_hours.as_ref().map(|h| h.time_zone.as_str()))
                .unwrap_or(zone);
            Some(hours_arg(call, "deliveryHours", zone).map_err(|_| "Invalid deliveryHours")?)
        } else {
            None
        },
        enabled: optional_bool(call, "enabled")?,
        target: None,
    })
}

pub(crate) fn update_automation(
    context: ToolExecutionContext,
    agent: AgentState,
    _message: Message,
    call: ToolCall,
) -> BoxFuture<'static, TaskResult<Content>> {
    Box::pin(async move {
        let result: Result<String, String> = async {
            let coordinator = coordinator(&context, &agent)?;
            let authority = authority(&context, AutomationRunTool::Update, &call)?;
            let id = id(
                &call,
                &[
                    "id",
                    "name",
                    "prompt",
                    "schedule",
                    "timeZone",
                    "activeHours",
                    "clearActiveHours",
                    "deliveryHours",
                    "clearDeliveryHours",
                    "target",
                    "telegramChatId",
                    "enabled",
                ],
            )?;
            let service = coordinator.automations();
            let record = service.get(&agent.id, id).await.map_err(refusal)?;
            let mut patch = patch(&call, &record, context.owner_time_zone.effective())?;
            let target = optional_text(&call, "target")?;
            if call.args.contains_key("telegramChatId") && target != Some("telegram") {
                return Err(TELEGRAM_NOT_READY.into());
            }
            if let Some(target) = target {
                patch.target = Some(match target {
                    "thread" => ScheduleTarget::Workspace,
                    "telegram" => service
                        .telegram_target(&agent.id, optional_text(&call, "telegramChatId")?)
                        .await
                        .ok_or_else(|| TELEGRAM_NOT_READY.to_string())?,
                    "discord" => return Err(DISCORD_NOT_READY.into()),
                    _ => return Err(TARGET_ARG_INVALID.into()),
                });
            }
            let saved = service
                .update_from_run(&agent.id, id, patch, now_millis(), authority)
                .await
                .map_err(refusal)?;
            Ok(format!(
                "Updated the automation \"{}\" ({}), {}. {}",
                display_name(&saved),
                saved.id,
                describe(
                    &saved,
                    display_zone(&saved, context.owner_time_zone.effective())
                ),
                if saved.enabled { "On." } else { "Paused." }
            ))
        }
        .await;
        match result {
            Ok(reply) => text(reply),
            Err(error) => TaskResult::error(error, 0),
        }
    })
}

pub(crate) fn resume_automation(
    context: ToolExecutionContext,
    agent: AgentState,
    _message: Message,
    call: ToolCall,
) -> BoxFuture<'static, TaskResult<Content>> {
    Box::pin(async move {
        let result: Result<String, String> = async {
            let coordinator = coordinator(&context, &agent)?;
            let authority = authority(&context, AutomationRunTool::Resume, &call)?;
            let id = id(&call, &["id"])?;
            let saved = coordinator
                .automations()
                .update_from_run(
                    &agent.id,
                    id,
                    AutomationPatch {
                        enabled: Some(true),
                        ..Default::default()
                    },
                    now_millis(),
                    authority,
                )
                .await
                .map_err(refusal)?;
            Ok(format!(
                "Resumed the automation \"{}\" ({}), {}.",
                display_name(&saved),
                saved.id,
                describe(
                    &saved,
                    display_zone(&saved, context.owner_time_zone.effective())
                )
            ))
        }
        .await;
        match result {
            Ok(reply) => text(reply),
            Err(error) => TaskResult::error(error, 0),
        }
    })
}

pub(crate) fn delete_automation(
    context: ToolExecutionContext,
    agent: AgentState,
    _message: Message,
    call: ToolCall,
) -> BoxFuture<'static, TaskResult<Content>> {
    Box::pin(async move {
        let result: Result<String, String> = async {
            let coordinator = coordinator(&context, &agent)?;
            let authority = authority(&context, AutomationRunTool::Delete, &call)?;
            let id = id(&call, &["id"])?;
            coordinator.automations().delete_from_run(&agent.id, id, authority).await.map_err(refusal)?;
            Ok(format!("Deleted the automation ({id}). Already claimed work retains its existing cancellation and outcome handling."))
        }.await;
        match result {
            Ok(reply) => text(reply),
            Err(error) => TaskResult::error(error, 0),
        }
    })
}

/// `minutes` as a whole number; the service enforces the 1..=1440 range.
fn minutes_arg(call: &ToolCall) -> Result<u64, String> {
    match call.args.get("minutes") {
        Some(DataValue::Number(minutes))
            if minutes.is_finite() && minutes.fract() == 0.0 && *minutes >= 0.0 =>
        {
            Ok(*minutes as u64)
        }
        _ => Err(SNOOZE_MINUTES_INVALID.into()),
    }
}

pub(crate) fn complete_reminder(
    context: ToolExecutionContext,
    agent: AgentState,
    _message: Message,
    call: ToolCall,
) -> BoxFuture<'static, TaskResult<Content>> {
    Box::pin(async move {
        let result: Result<String, String> = async {
            let coordinator = coordinator(&context, &agent)?;
            let authority = authority(&context, AutomationRunTool::CompleteReminder, &call)?;
            let id = id(&call, &["id"])?;
            let saved = coordinator
                .automations()
                .complete(&agent.id, id, now_millis(), Some(authority))
                .await
                .map_err(refusal)?;
            Ok(format!(
                "Marked \"{}\" ({}) done.",
                display_name(&saved),
                saved.id
            ))
        }
        .await;
        match result {
            Ok(reply) => text(reply),
            Err(error) => TaskResult::error(error, 0),
        }
    })
}

pub(crate) fn snooze_reminder(
    context: ToolExecutionContext,
    agent: AgentState,
    _message: Message,
    call: ToolCall,
) -> BoxFuture<'static, TaskResult<Content>> {
    Box::pin(async move {
        let result: Result<String, String> = async {
            let coordinator = coordinator(&context, &agent)?;
            let authority = authority(&context, AutomationRunTool::SnoozeReminder, &call)?;
            let id = id(&call, &["id", "minutes"])?;
            let minutes = minutes_arg(&call)?;
            let saved = coordinator
                .automations()
                .snooze(&agent.id, id, minutes, now_millis(), Some(authority))
                .await
                .map_err(refusal)?;
            let zone = context.owner_time_zone.effective();
            Ok(format!(
                "Snoozed \"{}\" ({}) until {} ({zone})",
                display_name(&saved),
                saved.id,
                at(saved.next_due_at_ms, zone)
            ))
        }
        .await;
        match result {
            Ok(reply) => text(reply),
            Err(error) => TaskResult::error(error, 0),
        }
    })
}

pub(crate) fn trigger_automation(
    context: ToolExecutionContext,
    agent: AgentState,
    _message: Message,
    call: ToolCall,
) -> BoxFuture<'static, TaskResult<Content>> {
    Box::pin(async move {
        let result: Result<String, String> = async {
            let coordinator = coordinator(&context, &agent)?;
            let id = id(&call, &["id"])?;
            let authority = authority(&context, AutomationRunTool::Trigger, &call)?;
            let claimed = coordinator.trigger_automation_from_run(&agent.id, authority, id).await.map_err(refusal)?;
            Ok(format!("Admitted one manual occurrence of \"{}\" ({}). Its final outcome is not yet known; use list_automations to inspect it. The schedule and enabled state are unchanged.", display_name(&claimed), claimed.id))
        }.await;
        match result {
            Ok(reply) => text(reply),
            Err(error) => TaskResult::error(error, 0),
        }
    })
}
