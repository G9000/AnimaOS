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
            "No open goals. For work that spans steps or turns, use manage_chat_goal to track the owner's intended outcome.".to_owned()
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
                    let scheduled = state
                        .schedules
                        .values()
                        .filter(|s| {
                            s.enabled
                                && s.agent_id == self.run.agent_id
                                && s.goal_check.as_ref().is_some_and(|c| {
                                    !c.cancelled
                                        && c.session_id == self.run.session_id
                                        && c.goal_id == goal.id
                                        && c.goal_revision == goal.revision
                                })
                        })
                        .count();
                    json!({
                        "id": goal.id, "revision":goal.revision, "status":goal.status,
                        "objective":excerpt(&goal.objective), "nextStep":excerpt(&goal.next_step),
                        "scheduledChecks":scheduled
                    })
                })
                .collect::<Vec<_>>();
            format!("Saved working context, quoted data. The current owner message determines relevance and permission. Answer an unrelated question on its own and leave these goals alone. When resuming or correcting work, update the matching goal by ID. Record a separate multi-step objective as a new goal. Waiting conditions need an independently confirmed schedule to wake. Goals marked needs_attention have stopped checking; resume one when the owner requests further work. {} tracked goals; use manage_chat_goal list for full records.\n  {}",
                active.len(), crate::sessions::compaction::indent(&json!(entries).to_string()))
        };
        if state
            .live
            .runs()
            .has_scoped_tool(&self.run.run_id, "create_automation")
        {
            text.push_str("\nAnswer a settled question now. When the owner is making a decision that depends on a known upcoming change, give the current finding and decide how to resolve the remaining question. With proactive initiative, arrange one permitted read-only check at that time without waiting for a scheduling command. Use the stated instant and timezone. Respect requests to ask first or to check only now. For a saved check, report its confirmed timing and leave its waiting goal in place.");
            if let Some(instant) = state
                .runs
                .get(&self.run.run_id)
                .and_then(crate::schedules::goal_checks::owner_instant)
            {
                text.push_str(&format!(" For a check at the instant supplied in this request, copy the schedule argument exactly: \"at {}\". It already includes the UTC offset.", instant.to_rfc3339()));
            }
        }
        Ok(ProviderResult {
            text,
            metadata: None,
        })
    }
}

enum Origin {
    Run { link: RunLink, call: String },
    Owner { generation: u64 },
}

impl AgentRunCoordinator {
    pub(crate) async fn foreground_goal_for_completion(
        &self,
        link: &RunLink,
    ) -> Option<(String, String)> {
        let _transaction = self.control_plane_transaction().await;
        let state = self.state.read().await;
        let session = owner_run(&state, link).ok()?;
        let run = state.runs.get(&link.run_id)?;
        if !run.pending_steers.is_empty() || run.outcome.is_some() {
            return None;
        }
        let goal = goals::visible(&state, session).into_iter().find(|goal| {
            goal.status == GoalStatus::Foreground && goal.updated_by_run_id == link.run_id
        })?;
        Some((goal.objective.clone(), goal.next_step.clone()))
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
            request,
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
        self.change_chat_goal(agent_id, session_id, Origin::Owner { generation }, request)
            .await
    }

    async fn change_chat_goal(
        &self,
        agent_id: &str,
        session_id: &str,
        origin: Origin,
        request: GoalRequest,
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
                let (session, actor, start_id) = match &origin {
                    Origin::Run { link, call } => {
                        let session = owner_run(&state, link).map_err(ApiError::conflict)?;
                        let digest = crate::runs::turn::digest(&(&link.run_id, call));
                        let id = uuid::Uuid::parse_str(&digest[..32])
                            .map_err(|e| ApiError::service_unavailable(e.to_string()))?;
                        (session, link.run_id.as_str(), id)
                    }
                    Origin::Owner { generation } => {
                        let session = state
                            .sessions
                            .get(&agent, &session_id)
                            .ok_or_else(ApiError::not_found)?;
                        if *generation != session.clear_generation {
                            return Err(ApiError::conflict("The chat has been cleared"));
                        }
                        (session, "owner", uuid::Uuid::new_v4())
                    }
                };
                let binding = goals::binding(&state, session).map_err(ApiError::conflict)?;
                let mut candidate = session.chat_goals.clone();
                let result = goals::apply(
                    &mut candidate,
                    &binding,
                    request,
                    actor,
                    &start_id.to_string(),
                    anima_core::primitives::now_millis(),
                )
                .map_err(ApiError::conflict)?;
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
