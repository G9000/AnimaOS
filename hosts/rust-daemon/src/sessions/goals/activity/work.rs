//! Project saved work under the caller's control-plane read transaction.
use super::{excerpt, Activity, Actor, Event, WorkLink};
use crate::{
    jobs::{workflows, AgentJobRecord, AgentJobStatus, JobReviewDecision},
    runs::{recovery, ActionStatus, RunRecord, RunStatus},
};
use anima_core::workflows::{
    WorkflowResumeAction, WorkflowRun, WorkflowStatus, WorkflowStepKind, WorkflowStepStatus,
};

#[cfg(test)]
mod tests;

pub(super) fn project(history: &super::History<'_>, link: &WorkLink, activity: &mut Activity) {
    let state = history.state;
    let agent = history.agent;
    match link {
        WorkLink::Job { id } => {
            let Some(job) = state.jobs.get(id).filter(|job| {
                job.agent_id == agent
                    && job.id == *id
                    && !workflows::is_workflow_job(state, id)
                    && job.validate().is_ok()
            }) else {
                return;
            };
            if activity
                .timeline
                .iter()
                .any(|event| event.job_id.as_ref() == Some(id))
            {
                return;
            }
            activity.timeline.push(job_event(history, job));
            job_decisions(job, activity);
        }
        WorkLink::Workflow { id } => {
            let Some(workflow) = state.workflows.get(id).filter(|workflow| {
                workflow.agent_id == agent && workflow.id == *id && workflow.validate().is_ok()
            }) else {
                return;
            };
            if activity
                .timeline
                .iter()
                .any(|event| event.workflow_id.as_ref() == Some(id))
            {
                return;
            }
            workflow_events(history, workflow, activity);
        }
    }
}

// A saved result can outlive its run. Retained evidence must agree with it.
fn completed_output(job: &AgentJobRecord, run: Option<&RunRecord>) -> bool {
    job.error.is_none()
        && job
            .result
            .as_deref()
            .is_some_and(|value| !value.trim().is_empty())
        && job.attempts.last().is_some_and(|attempt| {
            attempt.attempt == job.attempt
                && attempt.status == AgentJobStatus::Completed
                && !attempt.result_truncated
                && attempt.result == job.result
        })
        && run.is_none_or(|run| {
            run.status == RunStatus::Completed
                && run.stop.is_none()
                && run.error.is_none()
                && !run
                    .action_receipts
                    .iter()
                    .any(|receipt| receipt.status == ActionStatus::Started)
                && recovery::unconfirmed_tools(run).next().is_none()
        })
}

fn job_status(history: &super::History<'_>, job: &AgentJobRecord) -> &'static str {
    use AgentJobStatus::*;
    let latest = job.attempts.last().filter(|a| a.attempt == job.attempt);
    let run = if matches!(job.status, Running | PendingDelegations | Completed) {
        let Ok(run) = history.attempt(&job.id, job.attempt) else {
            return "needs_review";
        };
        run
    } else {
        None
    };
    match job.status {
        Cancelled => "cancelled",
        Running | PendingDelegations if job.stop_requested_at_ms.is_some() => "stopping",
        NeedsReview if latest.is_some_and(|a| a.status == Stopped) => "stopped",
        _ if job.stop_requested_at_ms.is_some() => "needs_review",
        AwaitingApproval => "awaiting_approval",
        Queued
            if job.goal_id.as_ref().is_some_and(|id| {
                history
                    .state
                    .goals
                    .get(id)
                    .is_none_or(|goal| goal.status != crate::jobs::GoalStatus::Active)
            }) =>
        {
            "paused"
        }
        Queued => "queued",
        Running | PendingDelegations => match run.map(|r| r.status) {
            Some(RunStatus::Interrupted | RunStatus::Cancelled | RunStatus::Failed) => {
                "needs_review"
            }
            Some(RunStatus::AwaitingApproval) => "awaiting_approval",
            _ if job.status == PendingDelegations => "pending_delegations",
            _ => "running",
        },
        Failed => "failed",
        NeedsReview | Stopped => "needs_review",
        Completed if !completed_output(job, run) => "needs_review",
        Completed => match latest.and_then(|a| a.review.as_ref()) {
            Some(_) if job.workflow.is_some() => "needs_review",
            Some(review) if review.decision == JobReviewDecision::Accepted => "accepted",
            Some(_) => "changes_requested",
            None if job.workflow.is_some() => "completed",
            None => "awaiting_review",
        },
    }
}

fn job_event(history: &super::History<'_>, job: &AgentJobRecord) -> Event {
    let status = job_status(history, job);
    let mut event = Event::new(
        format!("job:{}", job.id),
        "job",
        excerpt(&job.title),
        status,
        job.updated_at_ms,
        Actor::Agent,
    );
    event.job_id = Some(job.id.clone());
    event.workflow_id = job
        .workflow
        .as_ref()
        .map(|binding| binding.workflow_id.clone());
    if job.workflow.is_none() {
        event.checked = status == "accepted";
        event.current = !matches!(status, "accepted" | "cancelled");
        event.needs_decision = job.status == AgentJobStatus::AwaitingApproval
            || matches!(
                status,
                "awaiting_review"
                    | "needs_review"
                    | "changes_requested"
                    | "paused"
                    | "stopped"
                    | "failed"
            );
        if event.checked {
            event.result = job.result.as_deref().map(excerpt);
        }
    }
    event
}

fn job_decisions(job: &AgentJobRecord, activity: &mut Activity) {
    if let Some(at) = job.approved_at_ms {
        let attempt = job.attempt + u32::from(job.started_at_ms.is_none());
        activity.timeline.push(Event::new(
            format!("decision:job:{}:{attempt}:approval", job.id),
            "decision",
            excerpt(&job.title),
            "approved",
            at,
            Actor::Owner,
        ));
    }
    for attempt in &job.attempts {
        if let Some(review) = &attempt.review {
            let status = match review.decision {
                JobReviewDecision::Accepted => "accepted",
                JobReviewDecision::ChangesRequested => "changes_requested",
            };
            activity.timeline.push(Event::new(
                format!("decision:job:{}:{}:review", job.id, attempt.attempt),
                "decision",
                excerpt(&job.title),
                status,
                review.reviewed_at_ms,
                Actor::Owner,
            ));
        }
    }
}

fn workflow_events(history: &super::History<'_>, workflow: &WorkflowRun, activity: &mut Activity) {
    let id = &workflow.id;
    let status = match workflow.status {
        WorkflowStatus::Completed => "completed",
        WorkflowStatus::Cancelled => "cancelled",
        _ if workflow.paused => "paused",
        WorkflowStatus::Running => "running",
        WorkflowStatus::AwaitingInput => "awaiting_input",
        WorkflowStatus::AwaitingApproval => "awaiting_approval",
        WorkflowStatus::NeedsReview => "needs_review",
    };
    let mut event = Event::new(
        format!("workflow:{id}"),
        "workflow",
        excerpt(&workflow.title),
        status,
        workflow.updated_at_ms,
        Actor::System,
    );
    event.workflow_id = Some(id.clone());
    activity.timeline.push(event);
    for decision in &workflow.decisions {
        let mut event = Event::new(
            format!("decision:workflow:{id}:{}", decision.request.revision),
            "decision",
            excerpt(&workflow.steps[decision.step_index].title),
            decision_status(decision.request.action),
            decision.decided_at_ms,
            Actor::Owner,
        );
        event.workflow_id = Some(id.clone());
        activity.timeline.push(event);
    }
    for (index, step) in workflow.steps.iter().enumerate() {
        if index > workflow.current_step {
            if workflow.status != WorkflowStatus::Cancelled
                && step.status == WorkflowStepStatus::Pending
            {
                activity.remaining.push(excerpt(&step.title));
            }
            continue;
        }
        step_events(history, workflow, index, activity);
    }
}

fn decision_status(action: WorkflowResumeAction) -> &'static str {
    match action {
        WorkflowResumeAction::Approve => "approved",
        WorkflowResumeAction::Answer => "answered",
        WorkflowResumeAction::Retry => "retry",
        WorkflowResumeAction::Resolve => "resolved",
        WorkflowResumeAction::Pause => "paused",
        WorkflowResumeAction::Continue => "continued",
    }
}

fn step_events(
    history: &super::History<'_>,
    workflow: &WorkflowRun,
    index: usize,
    activity: &mut Activity,
) {
    use WorkflowStepStatus::*;
    let step = &workflow.steps[index];
    let mut latest = None;
    for (i, id) in step.attempts.iter().enumerate() {
        let Some(job) = history.state.jobs.get(id).filter(|job| {
            job.id == *id
                && job.agent_id == workflow.agent_id
                && job.max_attempts == 1
                && job.goal_id.is_none()
                && !job.requires_approval
                && job.title == step.title
                && job.created_at_ms >= workflow.created_at_ms
                && job.request_key == format!("workflow:{}:{index}:{}", workflow.id, i + 1)
                && job.workflow.as_ref().is_some_and(|binding| {
                    binding.workflow_id == workflow.id
                        && binding.step_id == step.id
                        && binding.step_index == index
                        && binding.attempt as usize == i + 1
                })
                && job.validate().is_ok()
        }) else {
            continue;
        };
        let event = job_event(history, job);
        if step.job_id.as_ref() == Some(id) {
            latest = Some((job, event.status.clone()));
        }
        activity.timeline.push(event);
    }
    let decision = workflow.decisions.iter().find(|decision| {
        decision.step_index == index
            && matches!(
                decision.request.action,
                WorkflowResumeAction::Resolve
                    | WorkflowResumeAction::Approve
                    | WorkflowResumeAction::Answer
            )
    });
    let checked = step.kind == WorkflowStepKind::Task
        && step.status == Completed
        && decision.is_none()
        && latest
            .as_ref()
            .is_some_and(|(job, status)| status == "completed" && job.result == step.result);
    let status = match step.status {
        Cancelled => "cancelled",
        Completed if checked => "completed",
        Completed => decision.map_or("needs_review", |d| decision_status(d.request.action)),
        _ if workflow.paused => "paused",
        Pending => "pending",
        AwaitingApproval => "awaiting_approval",
        AwaitingInput => "awaiting_input",
        NeedsReview => "needs_review",
        Running => match latest.as_ref().map(|(_, status)| status.as_str()) {
            Some("completed") => "settling",
            Some(s @ ("running" | "queued" | "stopping" | "awaiting_approval")) => s,
            _ => "needs_review",
        },
    };
    let job_time = latest.as_ref().map(|(job, _)| job.updated_at_ms);
    let at = if step.status == Completed {
        decision
            .map(|d| d.decided_at_ms)
            .or(job_time)
            .unwrap_or(workflow.updated_at_ms)
    } else {
        workflow.updated_at_ms.max(job_time.unwrap_or_default())
    };
    let mut event = Event::new(
        format!("step:{}:{}", workflow.id, step.id),
        "step",
        excerpt(&step.title),
        status,
        at,
        if step.kind == WorkflowStepKind::Task {
            Actor::Agent
        } else {
            Actor::Owner
        },
    );
    event.workflow_id = Some(workflow.id.clone());
    event.current =
        status == "needs_review" || (index == workflow.current_step && step.status != Cancelled);
    event.needs_decision = event.current
        && (matches!(status, "awaiting_input" | "needs_review" | "paused")
            || (status == "awaiting_approval" && step.status == AwaitingApproval));
    event.checked = checked;
    if checked {
        event.result = step.result.as_deref().map(excerpt);
    }
    activity.timeline.push(event);
}
