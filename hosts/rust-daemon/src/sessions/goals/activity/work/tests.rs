use super::super::History;
use super::*;
use crate::runs::{RunSource, RunStart};
use crate::state::DaemonState;
use serde_json::json;

fn accepted() -> AgentJobRecord {
    let mut job: AgentJobRecord = serde_json::from_value(json!({
        "id": "draft", "agentId": "writer", "title": "Draft report",
        "prompt": "Private instructions", "requestKey": "request", "status": "completed",
        "revision": 4, "attempt": 1, "createdAtMs": 1, "startedAtMs": 2,
        "finishedAtMs": 3, "updatedAtMs": 4, "result": "Saved report"
    }))
    .unwrap();
    job.preserve_legacy_attempt();
    job.attempts[0].review = Some(crate::jobs::JobOutputReview {
        decision: JobReviewDecision::Accepted,
        note: String::new(),
        reviewed_at_ms: 4,
        final_output_generation: None,
        final_output_sha256: None,
    });
    job.validate().unwrap();
    job
}

fn activity(state: &DaemonState, agent: &str) -> Activity {
    let link = WorkLink::Job { id: "draft".into() };
    let mut activity = Activity::default();
    let history = History::new(state, agent);
    project(&history, &link, &mut activity);
    project(&history, &link, &mut activity);
    activity
}

#[test]
fn only_the_exact_reviewed_job_output_is_checked_once() {
    let mut state = DaemonState::new();
    state.jobs.insert("draft".into(), accepted());
    assert!(activity(&state, "other").timeline.is_empty());
    let saved = activity(&state, "writer");
    assert_eq!(saved.timeline.len(), 2);
    let job = &saved.timeline[0];
    assert_eq!(job.id, "job:draft");
    assert!(job.checked && !job.current && !job.needs_decision);
    assert_eq!(job.result.as_deref(), Some("Saved report"));
    assert_eq!(saved.timeline[1].kind, "decision");
    assert!(!saved.timeline[1].checked);

    state.jobs.get_mut("draft").unwrap().attempts[0].result_truncated = true;
    let truncated = activity(&state, "writer");
    assert!(truncated.timeline[0].needs_decision);
    assert!(truncated
        .timeline
        .iter()
        .all(|e| !e.checked && e.result.is_none()));
}

#[test]
fn an_older_review_cannot_verify_a_retry_or_unreviewed_output() {
    let mut job = accepted();
    job.attempt = 2;
    job.started_at_ms = Some(5);
    job.finished_at_ms = Some(6);
    job.updated_at_ms = 6;
    job.result = Some("Changed report".into());
    job.preserve_legacy_attempt();
    job.validate().unwrap();
    let mut state = DaemonState::new();
    state.jobs.insert(job.id.clone(), job);
    let retry = activity(&state, "writer");
    assert_eq!(retry.timeline[0].status, "awaiting_review");
    assert!(retry.timeline[0].current && retry.timeline[0].needs_decision);
    assert!(!retry.timeline.iter().any(|event| event.checked));
}

fn draft_run() -> RunRecord {
    RunRecord::running(
        RunStart {
            agent_id: "writer".into(),
            session_id: "job:draft".into(),
            source: RunSource::Job,
            source_ref: Some("draft:1".into()),
            idempotency_key: Some("job:draft:attempt:1".into()),
            text: "Private instructions".into(),
            model: "test".into(),
            provider: None,
            parent_run_id: None,
        },
        2,
    )
}

#[test]
fn a_run_in_another_room_or_an_ambiguous_attempt_cannot_confirm_a_job() {
    let mut state = DaemonState::new();
    state.jobs.insert("draft".into(), accepted());
    let mut run = draft_run();
    run.finish(RunStatus::Completed, None, 3);
    let other = "job:unrelated";
    run.session_id = other.into();
    state.runs.insert(run.clone());
    let wrong = activity(&state, "writer");
    assert_eq!(wrong.timeline[0].status, "needs_review");
    assert!(!wrong.timeline[0].checked);

    run.session_id = "job:draft".into();
    state.runs.insert(run.clone());
    assert!(activity(&state, "writer").timeline[0].checked);
    run.id = uuid::Uuid::new_v4().to_string();
    state.runs.insert(run);
    let duplicate = activity(&state, "writer");
    assert_eq!(duplicate.timeline[0].status, "needs_review");
    assert!(!duplicate.timeline[0].checked);
}

#[test]
fn an_interrupted_attempt_or_unconfirmed_action_blocks_checked_output() {
    let mut state = DaemonState::new();
    state.jobs.insert("draft".into(), accepted());
    let mut run = draft_run();
    for status in [
        RunStatus::Running,
        RunStatus::Interrupted,
        RunStatus::Completed,
    ] {
        if status.is_terminal() {
            run.finish(status, None, 3);
        }
        if status == RunStatus::Completed {
            run.note_tool_started("send");
        }
        state.runs.insert(run.clone());
        let view = activity(&state, "writer");
        assert_eq!(view.timeline[0].status, "needs_review");
        assert!(view.timeline.iter().all(|e| !e.checked));
    }
}

#[test]
fn only_a_matching_workflow_attempt_can_verify_a_step_once() {
    use anima_core::workflows::{WorkflowInput, WorkflowResumeRequest, WorkflowStepSpec};

    let mut job = accepted();
    job.attempts[0].review = None;
    job.max_attempts = 1;
    job.request_key = "workflow:report:0:1".into();
    job.workflow = Some(
        serde_json::from_value(json!({
            "workflowId": "report", "stepId": "write", "stepIndex": 0, "attempt": 1
        }))
        .unwrap(),
    );
    let mut workflow = WorkflowRun::new(
        "report",
        "writer",
        WorkflowInput {
            title: "Report".into(),
            request_key: "report".into(),
            steps: vec![WorkflowStepSpec {
                id: "write".into(),
                title: job.title.clone(),
                kind: WorkflowStepKind::Task,
                prompt: "Write the report".into(),
            }],
        },
        1,
    )
    .unwrap();
    workflow.attach_job(job.id.clone(), 1).unwrap();
    let mut resolved = workflow.clone();
    workflow.complete_task("Saved report", 5).unwrap();
    let mut state = DaemonState::new();
    state.jobs.insert(job.id.clone(), job);
    state.workflows.insert(workflow.id.clone(), workflow);
    let view = |state: &DaemonState| {
        let mut result = activity(state, "writer");
        let link = WorkLink::Workflow {
            id: "report".into(),
        };
        project(&History::new(state, "writer"), &link, &mut result);
        result
    };
    let saved = view(&state);
    assert_eq!(saved.timeline.iter().filter(|e| e.kind == "job").count(), 1);
    let checked: Vec<_> = saved.timeline.iter().filter(|e| e.checked).collect();
    assert_eq!(checked.len(), 1);
    assert_eq!(checked[0].id, "step:report:write");
    assert_eq!(checked[0].result.as_deref(), Some("Saved report"));

    resolved.needs_review("Review prior effects", 5).unwrap();
    resolved
        .resume(
            WorkflowResumeRequest {
                revision: resolved.revision,
                action: WorkflowResumeAction::Resolve,
                value: Some("Saved report".into()),
                acknowledge_uncertain: true,
            },
            6,
        )
        .unwrap();
    let completed = state
        .workflows
        .insert(resolved.id.clone(), resolved)
        .unwrap();
    let owner = view(&state);
    assert!(owner
        .timeline
        .iter()
        .any(|e| e.kind == "decision" && e.status == "resolved"));
    assert!(!owner.timeline.iter().any(|e| e.checked));

    state.workflows.insert(completed.id.clone(), completed);
    state
        .jobs
        .get_mut("draft")
        .unwrap()
        .workflow
        .as_mut()
        .unwrap()
        .attempt = 2;
    let inconsistent = view(&state);
    assert!(!inconsistent
        .timeline
        .iter()
        .any(|e| e.checked || e.kind == "job"));
    assert!(inconsistent.timeline.iter().any(|e| e.needs_decision));
}
