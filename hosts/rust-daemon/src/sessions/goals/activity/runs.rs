use super::{excerpt, Activity, Actor, Event};
use crate::clarifications::ClarificationStatus;
use crate::runs::{recovery, ActionStatus, RunRecord, RunSource, RunStatus};
use crate::sessions::{goals::ChatGoal, SessionRecord};
use anima_core::outcomes::OutcomeStatus;
use std::collections::HashMap;

pub(super) fn project(
    history: &super::History<'_>,
    session: &SessionRecord,
    goal: &ChatGoal,
    activity: &mut Activity,
) {
    let state = history.state;
    let mut linked: HashMap<_, _> = history
        .runs
        .iter()
        .copied()
        .filter(|r| goal.includes(r, session))
        .map(|r| (r.id.as_str(), r))
        .collect();
    for id in activity
        .timeline
        .iter()
        .filter_map(|event| event.job_id.as_deref())
    {
        let Some(job) = state
            .jobs
            .get(id)
            .filter(|job| job.agent_id == session.agent_id)
        else {
            continue;
        };
        for attempt in 1..=job.attempt.min(job.max_attempts) {
            if let Ok(Some(run)) = history.attempt(id, attempt) {
                linked.insert(&run.id, run);
            }
        }
    }
    let events = &mut activity.timeline;
    let mut pending = std::collections::HashSet::new();
    for question in state.clarifications.records() {
        let Some(run) = linked.get(question.run_id.as_str()) else {
            continue;
        };
        if question.agent_id != run.agent_id || question.session_id != run.session_id {
            continue;
        }
        let status = match question.status {
            ClarificationStatus::Pending => "pending",
            ClarificationStatus::Answered => "answered",
            ClarificationStatus::Cancelled => "cancelled",
        };
        for item in &question.questions {
            let mut event = Event::new(
                format!("question:{}:{}", question.id, item.id),
                "question",
                excerpt(&item.question),
                status,
                question
                    .response
                    .as_ref()
                    .map_or(question.created_at_ms, |r| r.answered_at_ms),
                Actor::Owner,
            );
            event.run_id = Some(run.id.clone());
            event.needs_decision = question.status == ClarificationStatus::Pending;
            if event.needs_decision {
                pending.insert(run.id.as_str());
            }
            event.current = event.needs_decision;
            events.push(event);
        }
    }
    for request in state.approvals.records() {
        let Some(run) = linked.get(request.run_id.as_str()) else {
            continue;
        };
        if request.agent_id != run.agent_id || request.session_id != run.session_id {
            continue;
        }
        let mut event = Event::new(
            format!("approval:{}", request.id),
            "approval",
            format!("Review {}", excerpt(&request.tool)),
            request.status.as_str(),
            request
                .resolution
                .as_ref()
                .map_or(request.created_at_ms, |r| r.resolved_at_ms),
            Actor::Owner,
        );
        event.run_id = Some(run.id.clone());
        event.needs_decision =
            request.is_pending() && run.status.is_in_flight() && run.stop.is_none();
        if event.needs_decision {
            pending.insert(run.id.as_str());
        }
        event.current = event.needs_decision;
        events.push(event);
    }
    for run in linked.values() {
        project_run(run, pending.contains(run.id.as_str()), events);
    }
}

fn project_run(run: &RunRecord, has_pending_decision: bool, events: &mut Vec<Event>) {
    let job = run.source == RunSource::Job;
    let label = if job {
        "Job attempt"
    } else if run.recovery_of.is_some() {
        "Reviewed continuation"
    } else {
        "Chat turn"
    };
    let mut event = Event::new(
        format!("run:{}", run.id),
        "run",
        label,
        run.status.as_str(),
        run.finished_at_ms.unwrap_or(run.created_at_ms),
        Actor::Agent,
    );
    event.run_id = Some(run.id.clone());
    event.current = !job && !has_pending_decision && !run.status.is_terminal();
    let uncertain = run
        .action_receipts
        .iter()
        .any(|r| r.status == ActionStatus::Started)
        || recovery::unconfirmed_tools(run).next().is_some();
    if !job && !has_pending_decision && run.recovery.is_none() && run.stop.is_none() {
        let report = run.outcome.as_ref().filter(|r| {
            r.validate().is_ok()
                && r.root_run_id == run.id
                && r.task_sha256 == crate::outcomes::task_hash(run)
        });
        let matches_reply = report.is_some_and(|r| {
            r.terminal_reply_sha256.is_some() && r.terminal_reply_sha256 == run.reply_sha256
        });
        match report.map(|r| r.status) {
            // Owner review gates downstream work. Accepting the evidence
            // updates the report, leaving the original run status intact.
            Some(OutcomeStatus::Accepted)
                if !uncertain
                    && matches!(run.status, RunStatus::Completed | RunStatus::Failed)
                    && matches_reply
                    && run.reply_message_id.is_some() =>
            {
                event.status = "accepted".into();
                event.checked = true;
                event.result = Some("Owner accepted the checked reply".into());
            }
            Some(OutcomeStatus::CriteriaMet)
                if !uncertain && matches_reply && run.status == RunStatus::Completed =>
            {
                event.checked = true;
                event.result = Some("Recorded outcome checks passed".into());
            }
            Some(
                status @ (OutcomeStatus::AwaitingOwner
                | OutcomeStatus::NeedsReview
                | OutcomeStatus::NeedsInput),
            ) => {
                event.status = match status {
                    OutcomeStatus::AwaitingOwner => "awaiting_owner",
                    OutcomeStatus::NeedsInput => "needs_input",
                    _ => "needs_review",
                }
                .into();
                event.label = "Review the recorded outcome".into();
                event.needs_decision = true;
            }
            Some(OutcomeStatus::Stopped) if !uncertain => event.status = "stopped".into(),
            _ if matches!(run.status, RunStatus::Interrupted | RunStatus::Failed)
                || (run.status == RunStatus::Completed && uncertain) =>
            {
                event.label = "Review interrupted work".into();
                event.needs_decision = true;
            }
            _ => {}
        }
    }
    events.push(event);
    for receipt in &run.action_receipts {
        let status = match receipt.status {
            ActionStatus::Started if run.status.is_terminal() => "unconfirmed",
            ActionStatus::Started => "started",
            ActionStatus::Failed => "failed",
            ActionStatus::Succeeded => "succeeded",
        };
        let mut event = Event::new(
            format!("action:{}:{}", run.id, receipt.tool_call_id),
            "action",
            excerpt(&receipt.name),
            status,
            receipt.finished_at_ms.unwrap_or(receipt.started_at_ms),
            Actor::Agent,
        );
        event.run_id = Some(run.id.clone());
        event.current = !job
            && !has_pending_decision
            && receipt.status == ActionStatus::Started
            && run.status.is_in_flight();
        events.push(event);
    }
}
