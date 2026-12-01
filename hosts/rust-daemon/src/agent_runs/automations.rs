//! Automations from the coordinator (spec §9.3): the service the
//! companion's tools change them through, under this coordinator's
//! control-plane transaction.

use std::sync::Arc;

use super::AgentRunCoordinator;
use crate::schedules::{AutomationService, ScheduleError, ScheduledPromptRecord, SchedulerTrigger};

impl AgentRunCoordinator {
    pub(crate) async fn visible_automations(
        &self,
        link: Option<&crate::runs::RunLink>,
        records: &mut Vec<ScheduledPromptRecord>,
    ) {
        if !records.iter().any(|s| s.goal_check.is_some()) {
            return;
        }
        let state = self.state.read().await;
        let origin = link.and_then(|l| super::chat_controls::validate_owner_chat(&state, l).ok());
        records.retain(|r| {
            r.goal_check.as_ref().is_none_or(|check| {
                origin.is_some_and(|s| {
                    s.agent_id == r.agent_id
                        && s.id == check.session_id
                        && s.clear_generation == check.clear_generation
                        && s.project_binding_revision == check.project_binding_revision
                        && crate::sessions::goals::visible(&state, s)
                            .iter()
                            .any(|g| g.id == check.goal_id)
                })
            })
        });
    }
    pub(crate) async fn check_goal_lookup(
        &self,
        link: &crate::runs::RunLink,
        call: &anima_core::ToolCall,
    ) -> Result<(), &'static str> {
        let state = self.state.read().await;
        let stale = crate::schedules::goal_checks::STALE;
        let run = state
            .runs
            .get(&link.run_id)
            .filter(|r| {
                r.agent_id == link.agent_id
                    && r.session_id == link.session_id
                    && r.source == crate::runs::RunSource::Schedule
                    && r.stop.is_none()
            })
            .ok_or(stale)?;
        let check = crate::schedules::goal_checks::claimed(
            &state,
            &link.agent_id,
            run.source_ref.as_deref(),
            run.idempotency_key.as_deref(),
        )
        .map_err(|_| stale)?;
        let agent = state.get_agent(&link.agent_id).ok_or(stale)?.state;
        if !check.lookup_tools.contains(&call.name)
            || !agent.config.allows_tool(&call.name)
            || !matches!(
                state.approval_verdict(&agent, &check.session_id, call),
                crate::approvals::Verdict::Allow
            )
        {
            return Err("The goal check does not have autonomous permission for this lookup");
        }
        Ok(())
    }
    pub(crate) fn workflows(&self) -> crate::jobs::JobService {
        crate::jobs::JobService::new(Arc::clone(&self.state), self.clone())
    }

    pub(crate) async fn is_reminder_verification_run(&self, link: &crate::runs::RunLink) -> bool {
        let state = self.state.read().await;
        state
            .runs
            .get(&link.run_id)
            .filter(|run| {
                run.agent_id == link.agent_id && run.source == crate::runs::RunSource::Schedule
            })
            .and_then(|run| run.source_ref.as_ref())
            .and_then(|id| state.schedules.get(id))
            .is_some_and(|schedule| schedule.verification_for.is_some())
    }

    pub(crate) fn bind_scheduler_trigger(&self, trigger: SchedulerTrigger) {
        *self
            .scheduler_trigger
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = Some(trigger);
    }

    pub(crate) async fn trigger_automation_from_run(
        &self,
        agent_id: &str,
        authority: crate::schedules::automations::AutomationRunAuthority,
        schedule_id: &str,
    ) -> Result<ScheduledPromptRecord, ScheduleError> {
        let trigger = self
            .scheduler_trigger
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
            .ok_or(ScheduleError::Rejected(
                "Automation scheduler is unavailable".into(),
            ))?;
        trigger.from_run(agent_id, schedule_id, authority).await
    }

    pub(crate) fn automations(&self) -> AutomationService {
        AutomationService::new(Arc::clone(&self.state), self.control_plane_transactions())
    }
}
