use super::{chat_controls::validate_owner_chat, AgentRunCoordinator};
use crate::routes::ApiError;
use crate::runs::RunLink;
use crate::sessions::{
    goals::{self, GoalRequest, GoalStatus},
    SessionRecord,
};
use crate::state::DaemonState;
use anima_core::{AgentRuntime, Message, Provider, ProviderResult};
use async_trait::async_trait;
use serde_json::{json, Value};

fn owner_run<'a>(state: &'a DaemonState, link: &RunLink) -> Result<&'a SessionRecord, String> {
    let session = validate_owner_chat(state, link)?;
    let run = state
        .runs
        .get(&link.run_id)
        .ok_or("Goal run is unavailable")?;
    if run.source_ref.is_some() || run.system_followup != Some(false) || run.recovery_of.is_some() {
        return Err("Chat goals require an ordinary owner turn".into());
    }
    crate::runs::turn::active(state, run)?;
    Ok(session)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_runs::test_support::{add_chat, coordinator_with, ScriptedModel};
    use crate::control_plane_store::ControlPlaneStoreConfig;

    #[tokio::test]
    async fn chat_goal_corrections_and_cancellation_are_revision_checked_and_scoped() {
        let (coordinator, agent) = coordinator_with(ScriptedModel::new(vec![])).await;
        let directory = tempfile::tempdir().unwrap();
        coordinator
            .state
            .write()
            .await
            .set_control_plane_store(Some(ControlPlaneStoreConfig::Json(
                directory.path().join("goals.json"),
            )));
        add_chat(&coordinator, &agent, "home").await;
        add_chat(&coordinator, &agent, "elsewhere").await;
        let request = |value| serde_json::from_value(value).unwrap();
        let start = |objective, status| {
            request(json!({"action":"start","objective":objective,"status":status}))
        };
        let foreground = coordinator
            .change_owner_goal(&agent, "home", 0, start("Choose a venue", "foreground"))
            .await
            .unwrap();
        assert!(coordinator
            .change_owner_goal(
                &agent,
                "home",
                0,
                start("Conflicting foreground", "foreground")
            )
            .await
            .is_err());
        for name in ["Venue quote", "Band availability"] {
            coordinator
                .change_owner_goal(&agent, "home", 0, start(name, "waiting"))
                .await
                .unwrap();
        }
        let id = &foreground["id"];
        let correction = || {
            request(
                json!({"action":"update","id":id,"expectedRevision":1,"objective":"Choose a rehearsal studio","nextStep":"Compare replies"}),
            )
        };
        assert!(coordinator
            .change_owner_goal(&agent, "elsewhere", 0, correction())
            .await
            .is_err());
        assert!(coordinator
            .change_owner_goal(&agent, "home", 1, correction())
            .await
            .is_err());
        let (left, right) = tokio::join!(
            coordinator.change_owner_goal(&agent, "home", 0, correction()),
            coordinator.change_owner_goal(&agent, "home", 0, correction())
        );
        assert_ne!(
            left.is_ok(),
            right.is_ok(),
            "one correction wins the saved revision"
        );
        let cancel = || request(json!({"action":"cancel","id":id,"expectedRevision":2}));
        let gate = coordinator
            .state
            .write()
            .await
            .install_test_control_plane_save_gate(true);
        let failed = coordinator.change_owner_goal(&agent, "home", 0, cancel());
        let release = async {
            gate.entered.acquire().await.unwrap().forget();
            gate.release.add_permits(1);
        };
        let (result, ()) = tokio::join!(failed, release);
        assert!(result.is_err());
        let cancelled = coordinator
            .change_owner_goal(&agent, "home", 0, cancel())
            .await
            .unwrap();
        assert_eq!(cancelled["status"], "cancelled");
        let state = coordinator.state.read().await;
        let session = state.sessions.get(&agent, "home").unwrap();
        assert_eq!(
            goals::visible(&state, session)
                .into_iter()
                .filter(|goal| goal.status == GoalStatus::Waiting)
                .count(),
            2
        );
        assert!(!goals::current_for_session(
            &state,
            &agent,
            "home",
            id.as_str().unwrap(),
            3
        ));
        assert_eq!(session.chat_goals[0].objective, "Choose a rehearsal studio");
        let waiting = session
            .chat_goals
            .iter()
            .find(|goal| goal.status == GoalStatus::Waiting)
            .unwrap()
            .clone();
        drop(state);
        {
            let mut state = coordinator.state.write().await;
            let before = goals::settle_check(
                &mut state,
                &agent,
                "home",
                &waiting.id,
                waiting.revision,
                GoalStatus::NeedsAttention,
                "Check budget exhausted",
                "check-run",
            )
            .unwrap();
            assert_eq!(before, waiting);
            assert!(!goals::current_for_session(
                &state,
                &agent,
                "home",
                &waiting.id,
                waiting.revision + 1
            ));
        }
        let resumed = coordinator.change_owner_goal(&agent,"home",0,request(json!({
            "action":"update","id":waiting.id,"expectedRevision":waiting.revision+1,"status":"foreground"
        }))).await.unwrap();
        assert_eq!(resumed["status"], "foreground");
    }
}

pub(super) struct GoalProvider {
    coordinator: AgentRunCoordinator,
    run: RunLink,
}

impl GoalProvider {
    pub(super) fn new(coordinator: AgentRunCoordinator, run: RunLink) -> Self {
        Self { coordinator, run }
    }
}

pub(super) fn add_guidance(runtime: &mut AgentRuntime) {
    runtime.add_tool_guidance(
        &["manage_chat_goal"],
        "For work spanning steps or turns, use manage_chat_goal before creating a workflow. List before updating the matching foreground goal by ID. A later turn needs the owner to bring a waiting goal to the foreground. Keep unrelated work separate.".into(),
    );
    if runtime.config().allows_tool("create_automation") {
        runtime.add_tool_guidance(
            &["create_automation", "search_tools"],
            "Answer settled questions now. If a decision depends on a known upcoming change, share the current finding. With proactive initiative, arrange one permitted read-only check then. Respect requests to ask first or check only now. Use the stated time and zone, confirm the saved schedule and leave its waiting goal in place.".into(),
        );
    }
}

#[async_trait]
impl Provider for GoalProvider {
    fn name(&self) -> &str {
        "chat_goals"
    }
    fn description(&self) -> &str {
        "Current working goals in this owner conversation"
    }
    fn refresh_each_model_request(&self) -> bool {
        true
    }
    async fn get(&self, _: &AgentRuntime, _: &Message) -> Result<ProviderResult, String> {
        let _transaction = self.coordinator.control_plane_transaction().await;
        let state = self.coordinator.state.read().await;
        let goals = owner_run(&state, &self.run)
            .map(|session| goals::visible(&state, session))
            .unwrap_or_default();
        let mut active = goals
            .into_iter()
            .filter(|goal| goal.status.active() || goal.status == GoalStatus::NeedsAttention)
            .collect::<Vec<_>>();
        active.sort_by_key(|goal| {
            (
                goal.status != GoalStatus::Foreground,
                std::cmp::Reverse(goal.updated_at_ms),
            )
        });
        let mut text = if active.is_empty() {
            String::new()
        } else {
            let excerpt = |text: &str| {
                let mut chars = text.chars();
                let mut output: String = chars.by_ref().take(128).collect();
                if chars.next().is_some() {
                    output.push('…');
                }
                output
            };
            let entries = active
                .iter()
                .take(4)
                .map(|goal| {
                    let scheduled = scheduled_checks(&state, &self.run, goal);
                    json!({
                        "id": goal.id, "revision":goal.revision, "status":goal.status,
                        "objective":excerpt(&goal.objective), "nextStep":excerpt(&goal.next_step),
                        "scheduledChecks":scheduled
                    })
                })
                .collect::<Vec<_>>();
            format!("{} tracked goals (quoted data). The current owner message determines relevance and permission. Leave unrelated goals alone. Waiting goals need a confirmed schedule to wake. Goals marked needs_attention have stopped checking until the owner requests further work.\n  {}",
                active.len(), crate::sessions::compaction::indent(&json!(entries).to_string()))
        };
        if state
            .live
            .runs()
            .has_scoped_tool(&self.run.run_id, "create_automation")
        {
            if let Some(instant) = state
                .runs
                .get(&self.run.run_id)
                .and_then(crate::schedules::goal_checks::owner_instant)
            {
                text.push_str(&format!("\nOwner-supplied instant in schedule format (including UTC offset): \"at {}\".", instant.to_rfc3339()));
            }
        }
        Ok(ProviderResult {
            text,
            metadata: None,
        })
    }
}

enum Change {
    Lifecycle(GoalRequest),
    Link(goals::tracking::LinkRequest),
}

enum Origin {
    Run { link: RunLink, call: String },
    Owner { generation: u64 },
}

fn scheduled_checks(state: &DaemonState, link: &RunLink, goal: &goals::ChatGoal) -> usize {
    state
        .schedules
        .values()
        .filter(|s| serves_goal(s, link, goal))
        .count()
}

fn serves_goal(
    s: &crate::schedules::ScheduledPromptRecord,
    link: &RunLink,
    goal: &goals::ChatGoal,
) -> bool {
    (s.enabled || crate::schedules::is_running(s))
        && s.agent_id == link.agent_id
        && s.goal_check.as_ref().is_some_and(|c| {
            !c.cancelled
                && c.session_id == link.session_id
                && c.goal_id == goal.id
                && c.goal_revision == goal.revision
        })
}

/// A waiting-state bookkeeping edit would invalidate the wake just saved by
/// this run. New owner input, explicit escapes from waiting, or a later turn
/// can still revise the goal.
fn edits_just_scheduled_wait(
    state: &DaemonState,
    session: &SessionRecord,
    origin: &Origin,
    request: &GoalRequest,
) -> bool {
    let (
        Origin::Run { link, .. },
        GoalRequest::Update {
            id,
            status: None | Some(GoalStatus::Waiting),
            ..
        },
    ) = (origin, request)
    else {
        return false;
    };
    let Some(goal) = session
        .chat_goals
        .iter()
        .find(|g| g.id == *id && g.status == GoalStatus::Waiting)
    else {
        return false;
    };
    let Some(run) = state.runs.get(&link.run_id) else {
        return false;
    };
    state.schedules.values().any(|schedule| {
        serves_goal(schedule, link, goal)
            && matches!(&schedule.created_by, crate::schedules::AutomationCreator::Agent { run_id, .. } if run_id == &link.run_id)
            && !run.pending_steers.iter().any(|steer| steer.accepted_at_ms >= schedule.created_at_ms)
    })
}

fn apply_lifecycle(
    state: &DaemonState,
    session: &SessionRecord,
    candidate: &mut Vec<goals::ChatGoal>,
    origin: &Origin,
    request: GoalRequest,
    start_id: &str,
) -> Result<Value, ApiError> {
    let binding = goals::binding(state, session).map_err(ApiError::conflict)?;
    let actor = match origin {
        Origin::Run { link, .. } => link.run_id.as_str(),
        Origin::Owner { .. } => "owner",
    };
    let target = match &request {
        GoalRequest::Update { id, .. }
        | GoalRequest::Complete { id, .. }
        | GoalRequest::Cancel { id, .. } => Some(id),
        GoalRequest::Start { .. } | GoalRequest::List {} => None,
    };
    let preserve_check = edits_just_scheduled_wait(state, session, origin, &request);
    if let Some(goal) = candidate
        .iter_mut()
        .find(|g| target == Some(&g.id) && g.matches_binding(&binding))
    {
        if !preserve_check
            && matches!(origin, Origin::Run { .. })
            && matches!(
                goal.status,
                GoalStatus::Waiting | GoalStatus::NeedsAttention
            )
            && goal.updated_by_run_id != actor
        {
            return Err(ApiError::conflict("This goal is waiting. The owner can bring it to the foreground in this chat before a new turn changes it."));
        }
        goal.record_origin(state, session);
    }
    let result = goals::apply(
        candidate,
        &binding,
        request,
        actor,
        start_id,
        anima_core::primitives::now_millis(),
    )
    .map_err(ApiError::conflict)?;
    if preserve_check && *candidate != session.chat_goals {
        return Err(ApiError::conflict("This turn already saved the check and its waiting goal. The update was not applied because it would invalidate the confirmed check. Use its confirmed timing in the reply. If replacing this goal intentionally, cancel it first."));
    }
    if let Some(goal) = candidate
        .iter_mut()
        .find(|g| Some(g.id.as_str()) == result["id"].as_str())
    {
        goal.record_origin(state, session);
    }
    Ok(result)
}

impl AgentRunCoordinator {
    pub(crate) async fn goal_for_completion(&self, link: &RunLink) -> Option<(String, String)> {
        let _transaction = self.control_plane_transaction().await;
        let state = self.state.read().await;
        let session = owner_run(&state, link).ok()?;
        let run = state.runs.get(&link.run_id)?;
        if !run.pending_steers.is_empty() || run.outcome.is_some() {
            return None;
        }
        let mut touched = goals::visible(&state, session);
        touched.retain(|goal| goal.updated_by_run_id == link.run_id);
        if let Some(goal) = touched.iter().find(|g| g.status == GoalStatus::Foreground) {
            return Some((goal.objective.clone(), goal.next_step.clone()));
        }
        // A successful observation can precede the first saved goal. Review the
        // decision once if this turn supplied a future instant or parked a goal.
        // Never use a different turn's waiting objective as evidence of intent.
        if !state
            .live
            .runs()
            .has_scoped_tool(&link.run_id, "create_automation")
            || !run.action_receipts.iter().any(|r| {
                r.status == crate::runs::ActionStatus::Succeeded
                    && matches!(r.name.as_str(), "web_search" | "web_fetch")
            })
            || run.action_receipts.iter().any(|r| {
                matches!(
                    r.name.as_str(),
                    "create_automation" | "pause_automation" | "delete_automation"
                )
            })
        {
            return None;
        }
        let waiting = touched.iter().find(|g| g.status == GoalStatus::Waiting);
        let objective = if let Some(goal) = waiting {
            if scheduled_checks(&state, link, goal) > 0 {
                return None;
            }
            goal.objective.clone()
        } else {
            if !touched.is_empty() {
                return None;
            }
            crate::schedules::goal_checks::owner_instant(run)?;
            run.effective_input().text.chars().take(800).collect()
        };
        Some((objective, "No check was scheduled by this turn. Decide whether the observation settles the owner's request. If their decision depends on a future change and proactive follow-through is permitted, use an existing matching check or save one goal-linked check. Give the current finding and any confirmed timing. If the answer is settled or the next step belongs to the owner, deliver the answer now.".into()))
    }

    pub(crate) async fn change_goal_from_run(
        &self,
        link: &RunLink,
        call: &str,
        request: GoalRequest,
    ) -> Result<Value, String> {
        self.change_chat_goal(
            &link.agent_id,
            &link.session_id,
            Origin::Run {
                link: link.clone(),
                call: call.into(),
            },
            Change::Lifecycle(request),
        )
        .await
        .map_err(|error| error.message().to_owned())
    }

    pub(crate) async fn change_owner_goal(
        &self,
        agent_id: &str,
        session_id: &str,
        generation: u64,
        request: GoalRequest,
    ) -> Result<Value, ApiError> {
        self.change_chat_goal(
            agent_id,
            session_id,
            Origin::Owner { generation },
            Change::Lifecycle(request),
        )
        .await
    }

    pub(crate) async fn link_owner_work(
        &self,
        agent_id: &str,
        session_id: &str,
        generation: u64,
        request: goals::tracking::LinkRequest,
    ) -> Result<Value, ApiError> {
        self.change_chat_goal(
            agent_id,
            session_id,
            Origin::Owner { generation },
            Change::Link(request),
        )
        .await
    }

    async fn change_chat_goal(
        &self,
        agent_id: &str,
        session_id: &str,
        origin: Origin,
        change: Change,
    ) -> Result<Value, ApiError> {
        let coordinator = self.clone();
        let agent = agent_id.to_owned();
        let session_id = session_id.to_owned();
        // The save and its rollback must finish even when the tool or HTTP caller drops.
        tokio::spawn(async move {
            super::ownership::verify(&coordinator.state)
                .await
                .map_err(ApiError::service_unavailable)?;
            let _transaction = coordinator.control_plane_transaction().await;
            let (previous, result, persist) = {
                let mut state = coordinator.state.write().await;
                state
                    .ensure_profile_owned()
                    .map_err(|e| ApiError::service_unavailable(e.to_string()))?;
                let (session, start_id) = match &origin {
                    Origin::Run { link, call } => {
                        let session = owner_run(&state, link).map_err(ApiError::conflict)?;
                        let digest = crate::runs::turn::digest(&(&link.run_id, call));
                        let id = uuid::Uuid::parse_str(&digest[..32])
                            .map_err(|e| ApiError::service_unavailable(e.to_string()))?;
                        (session, id)
                    }
                    Origin::Owner { generation } => {
                        let session = state
                            .sessions
                            .get(&agent, &session_id)
                            .ok_or_else(ApiError::not_found)?;
                        if *generation != session.clear_generation {
                            return Err(ApiError::conflict("The chat has been cleared"));
                        }
                        (session, uuid::Uuid::new_v4())
                    }
                };
                let mut candidate = session.chat_goals.clone();
                let result = match change {
                    Change::Link(request) => {
                        goals::tracking::link_existing(&state, session, &mut candidate, request)
                            .map_err(ApiError::conflict)?
                    }
                    Change::Lifecycle(request) => apply_lifecycle(
                        &state,
                        session,
                        &mut candidate,
                        &origin,
                        request,
                        &start_id.to_string(),
                    )?,
                };
                if candidate == session.chat_goals {
                    return Ok(result);
                }
                if state.control_plane_store.is_none() {
                    return Err(ApiError::service_unavailable(
                        "Durable storage is required to save a goal",
                    ));
                }
                let session = state
                    .sessions
                    .get_mut(&agent, &session_id)
                    .ok_or_else(ApiError::not_found)?;
                let previous = std::mem::replace(&mut session.chat_goals, candidate);
                (previous, result, state.control_plane_persist_request())
            };
            if let Err(error) = persist.save().await {
                if !crate::control_plane_store::is_durability_uncertain(&error) {
                    if let Some(session) = coordinator
                        .state
                        .write()
                        .await
                        .sessions
                        .get_mut(&agent, &session_id)
                    {
                        session.chat_goals = previous;
                    }
                }
                return Err(ApiError::service_unavailable(format!(
                    "Goal save was not acknowledged: {error}"
                )));
            }
            coordinator.state.read().await.publish_session_event(
                &agent,
                &session_id,
                crate::live::LiveEventBody::SessionUpdated,
            );
            Ok(result)
        })
        .await
        .map_err(|_| {
            ApiError::service_unavailable("Goal save worker stopped; outcome is unknown")
        })?
    }
}
