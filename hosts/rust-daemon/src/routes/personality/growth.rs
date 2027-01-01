use super::*;
use crate::agent_runs::AgentRunCoordinator;
use crate::state::personality_growth::{
    persona_supplied_elsewhere, PersonalityGrowth, PersonalityTrait, MAX_CHARS as GROWTH_CHARS,
};

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GrowthView {
    /// False when M.O.T.H.E.R supplies this companion's personality.
    available: bool,
    evolving: bool,
    traits: Vec<PersonalityTrait>,
    max_chars: usize,
}

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub(in crate::routes) struct SaveGrowth {
    evolving: bool,
}

pub(crate) enum Change {
    Evolving(bool),
    Keep(String),
    ForgetText(String),
    Forget(String),
    Clear,
}

fn view(available: bool, growth: Option<&PersonalityGrowth>) -> GrowthView {
    let growth = growth.cloned().unwrap_or_default();
    GrowthView {
        available,
        evolving: available && growth.evolving,
        traits: growth.traits,
        max_chars: GROWTH_CHARS,
    }
}

fn apply(growth: &mut PersonalityGrowth, change: Change) -> Result<(), ApiError> {
    match change {
        Change::Evolving(evolving) => growth.evolving = evolving,
        Change::Keep(text) => {
            if !growth.evolving {
                return Err(ApiError::conflict(
                    "The owner chose to keep this personality as it is",
                ));
            }
            growth
                .keep(&text, anima_core::primitives::now_millis())
                .map_err(ApiError::bad_request)?;
        }
        Change::ForgetText(text) => growth.forget_text(&text).map_err(ApiError::bad_request)?,
        Change::Forget(id) => {
            let before = growth.traits.len();
            growth.traits.retain(|kept| kept.id != id);
            if growth.traits.len() == before {
                return Err(ApiError::not_found());
            }
        }
        Change::Clear => growth.traits.clear(),
    }
    Ok(())
}

pub(crate) async fn change(
    coordinator: AgentRunCoordinator,
    id: String,
    change: Change,
) -> Result<GrowthView, ApiError> {
    let _transaction = coordinator.control_plane_transaction().await;
    let mut guard = coordinator.personality_state().write().await;
    guard
        .ensure_profile_owned()
        .map_err(|error| ApiError::service_unavailable(error.to_string()))?;
    let config = guard
        .agents
        .get(&id)
        .ok_or_else(ApiError::not_found)?
        .config();
    if crate::agent_runs::is_helper_config(config) || guard.is_agent_paused(&id) {
        return Err(ApiError::conflict(
            "Only an active standalone agent can change its personality",
        ));
    }
    let available = !persona_supplied_elsewhere(config);
    if !available && matches!(change, Change::Evolving(true) | Change::Keep(_)) {
        return Err(ApiError::conflict(
            "M.O.T.H.E.R supplies this companion's personality. Edit it there.",
        ));
    }
    let before = guard.personality_growth.get(&id).cloned();
    let mut next = before.clone().unwrap_or_default();
    apply(&mut next, change)?;
    if before.as_ref() != Some(&next) {
        guard.personality_growth.insert(id.clone(), next);
        if let Err(error) = guard.control_plane_persist_request().save().await {
            if !crate::control_plane_store::is_durability_uncertain(&error) {
                match before {
                    Some(before) => guard.personality_growth.insert(id.clone(), before),
                    None => guard.personality_growth.remove(&id),
                };
            }
            return Err(ApiError::service_unavailable(
                "The change could not be confirmed. Read it again before retrying.",
            ));
        }
    }
    Ok(view(available, guard.personality_growth.get(&id)))
}

fn respond(result: Result<GrowthView, ApiError>) -> Response {
    no_store(match result {
        Ok(view) => json_response(StatusCode::OK, &view),
        Err(error) => error.into_response(),
    })
}

async fn owner_change(state: AppState, id: String, wanted: Change) -> Response {
    respond(
        tokio::spawn(change(state.agent_runs, id, wanted))
            .await
            .unwrap_or_else(|_| {
                Err(ApiError::service_unavailable(
                    "Personality change was interrupted",
                ))
            }),
    )
}

#[utoipa::path(get, path = "/api/agents/{agent_id}/personality/growth", tag = "agents",
    params(("agent_id" = String, Path)),
    responses((status=200, description="Whether the agent grows with its owner, and what it picked up", body=GrowthView), (status=403, description="Local owner required"), (status=404, description="No such agent")))]
pub(in crate::routes) async fn read(
    State(state): State<AppState>,
    Path(id): Path<String>,
    request: Request,
) -> Response {
    if let Err(response) = authorize(&state, &request, true) {
        return response;
    }
    let guard = state.daemon.read().await;
    respond(
        guard
            .agents
            .get(&id)
            .ok_or_else(ApiError::not_found)
            .map(|agent| {
                view(
                    !persona_supplied_elsewhere(agent.config()),
                    guard.personality_growth.get(&id),
                )
            }),
    )
}

#[utoipa::path(put, path = "/api/agents/{agent_id}/personality/growth", tag = "agents",
    params(("agent_id" = String, Path)), request_body=SaveGrowth,
    responses((status=200, description="Saved choice. Turning growth off sets the traits aside without deleting them", body=GrowthView), (status=403, description="Local owner required"), (status=409, description="Not available for this agent"), (status=503, description="Save unavailable")))]
pub(in crate::routes) async fn choose(
    State(state): State<AppState>,
    Path(id): Path<String>,
    request: Request,
) -> Response {
    if let Err(response) = authorize(&state, &request, false) {
        return response;
    }
    match body::<SaveGrowth>(&state, request).await {
        Ok(input) => owner_change(state, id, Change::Evolving(input.evolving)).await,
        Err(response) => response,
    }
}

#[utoipa::path(delete, path = "/api/agents/{agent_id}/personality/growth/traits", tag = "agents",
    params(("agent_id" = String, Path)),
    responses((status=200, description="Every trait removed", body=GrowthView), (status=403, description="Local owner required"), (status=503, description="Save unavailable")))]
pub(in crate::routes) async fn clear(
    State(state): State<AppState>,
    Path(id): Path<String>,
    request: Request,
) -> Response {
    if let Err(response) = authorize(&state, &request, false) {
        return response;
    }
    owner_change(state, id, Change::Clear).await
}

#[utoipa::path(delete, path = "/api/agents/{agent_id}/personality/growth/traits/{trait_id}", tag = "agents",
    params(("agent_id" = String, Path), ("trait_id" = String, Path)),
    responses((status=200, description="Trait removed", body=GrowthView), (status=403, description="Local owner required"), (status=404, description="No such trait"), (status=503, description="Save unavailable")))]
pub(in crate::routes) async fn forget(
    State(state): State<AppState>,
    Path((id, trait_id)): Path<(String, String)>,
    request: Request,
) -> Response {
    if let Err(response) = authorize(&state, &request, false) {
        return response;
    }
    owner_change(state, id, Change::Forget(trait_id)).await
}
