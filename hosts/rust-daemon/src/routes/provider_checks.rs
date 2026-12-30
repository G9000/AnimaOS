//! Whether a provider really answers, and which local model servers are up.
//! These routes require the local owner and answer `Cache-Control: no-store`.
use axum::extract::{Path, Request, State};
use axum::http::StatusCode;
use axum::response::Response;
use serde::Deserialize;

use super::contracts::{ErrorBody, LocalServersEnvelope, ProviderTestResponse};
use super::http::json_response;
use super::jobs::{authorize, body, no_store};
use super::sessions::rejected;
use super::{ApiError, AppState};
use crate::provider_check::catalog::{Discovery, ModelCatalog, ProviderCatalog};
use crate::provider_check::{CheckContext, ProviderChecks, MAX_MODEL_CHARS};
use crate::runtime_model::canonical_provider;

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct TestProviderRequest {
    /// Trimmed, 1 to 200 characters.
    model: String,
}

#[utoipa::path(post, path = "/api/providers/{provider}/test", tag = "providers",
    params(("provider" = String, Path, description = "Provider id, for example openai, ollama or chatgpt")),
    request_body = TestProviderRequest,
    responses(
        (status = 200, description = "Whether the model answered one tiny request; a failure carries a reason and a plain sentence", body = ProviderTestResponse),
        (status = 400, description = "An unknown provider, or an empty or overlong model", body = ErrorBody),
        (status = 403, description = "Local owner required", body = ErrorBody)
    ))]
pub(super) async fn test_provider(
    State(state): State<AppState>,
    Path(provider): Path<String>,
    request: Request,
) -> Response {
    if let Err(response) = authorize(&state, &request, false) {
        return response;
    }
    let input: TestProviderRequest = match body(&state, request).await {
        Ok(input) => input,
        Err(response) => return response,
    };
    let Some(provider) = ProviderChecks::known(&provider) else {
        return rejected(ApiError::bad_request_static("that provider is not known"));
    };
    let model = input.model.trim();
    if model.is_empty()
        || model.chars().count() > MAX_MODEL_CHARS
        || model.chars().any(char::is_control)
    {
        return rejected(ApiError::bad_request_static(
            "model must contain 1 to 200 characters",
        ));
    }
    let (checks, context) = {
        let guard = state.daemon.read().await;
        (
            guard.provider_checks.clone(),
            CheckContext {
                keys: guard.provider_keys.clone(),
                chatgpt: guard.chatgpt_auth.clone(),
                owner: guard.profile_owner(),
            },
        )
    };
    let outcome = checks.check(&provider, model, context).await;
    let failure = outcome.result.err();
    no_store(json_response(
        StatusCode::OK,
        &ProviderTestResponse {
            ok: failure.is_none(),
            latency_ms: u64::try_from(outcome.latency.as_millis()).unwrap_or(u64::MAX),
            reason: failure.as_ref().map(|failure| failure.reason),
            message: failure.map(|failure| failure.message),
        },
    ))
}

#[utoipa::path(get, path = "/api/providers/catalog", tag = "providers",
    responses(
        (status = 200, description = "Local server discovery, cached hosted listings and reported rate limits", body = ModelCatalog),
        (status = 403, description = "Local owner required", body = ErrorBody)
    ))]
pub(super) async fn catalog(State(state): State<AppState>, request: Request) -> Response {
    if let Err(response) = authorize(&state, &request, true) {
        return response;
    }
    let (checks, keys, auth) = {
        let guard = state.daemon.read().await;
        (
            guard.provider_checks.clone(),
            guard.provider_keys.clone(),
            guard.chatgpt_auth.clone(),
        )
    };
    let catalog = checks.catalog(&keys, &auth).await;
    no_store(json_response(StatusCode::OK, &catalog))
}

#[derive(Deserialize, utoipa::ToSchema)]
#[serde(deny_unknown_fields)]
struct RefreshCatalogRequest {}

#[utoipa::path(post, path = "/api/providers/{provider}/catalog/refresh", tag = "providers",
    params(("provider" = String, Path, description = "Local or API-key provider. ChatGPT uses its own account-scoped refresh.")),
    request_body = RefreshCatalogRequest,
    responses(
        (status = 200, description = "Result of a model listing without generation", body = ProviderCatalog),
        (status = 400, description = "Unknown provider or unexpected input", body = ErrorBody),
        (status = 403, description = "Local owner required", body = ErrorBody)
    ))]
pub(super) async fn refresh_catalog(
    State(state): State<AppState>,
    Path(provider): Path<String>,
    request: Request,
) -> Response {
    if let Err(response) = authorize(&state, &request, false) {
        return response;
    }
    if let Err(response) = body::<RefreshCatalogRequest>(&state, request).await {
        return response;
    }
    let id = canonical_provider(&provider);
    let Some(definition) = anima_model_adapters::provider_definitions()
        .iter()
        .find(|def| def.id == id)
    else {
        return rejected(ApiError::bad_request_static(
            "Choose a local or API-key provider",
        ));
    };
    let (checks, keys) = {
        let guard = state.daemon.read().await;
        (guard.provider_checks.clone(), guard.provider_keys.clone())
    };
    let row = checks
        .provider_catalog(definition, &keys, Discovery::Refresh)
        .await;
    no_store(json_response(StatusCode::OK, &row))
}

#[utoipa::path(get, path = "/api/providers/local", tag = "providers",
    responses(
        (status = 200, description = "Every provider that needs no key, with whether its server is running and its chat models", body = LocalServersEnvelope),
        (status = 403, description = "Local owner required", body = ErrorBody)
    ))]
pub(super) async fn local_providers(State(state): State<AppState>, request: Request) -> Response {
    if let Err(response) = authorize(&state, &request, true) {
        return response;
    }
    let (checks, keys) = {
        let guard = state.daemon.read().await;
        (guard.provider_checks.clone(), guard.provider_keys.clone())
    };
    let servers = checks.local_servers(&keys).await;
    no_store(json_response(
        StatusCode::OK,
        &LocalServersEnvelope { servers },
    ))
}
