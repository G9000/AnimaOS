use serde::Serialize;
use utoipa::ToSchema;

#[derive(Clone, Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProviderResponse {
    pub(crate) id: String,
    pub(crate) label: String,
    pub(crate) requires_key: bool,
    pub(crate) configured: bool,
    pub(crate) api_key_envs: Vec<String>,
}

#[derive(Clone, Debug, Serialize, ToSchema)]
pub(crate) struct ProvidersEnvelope {
    pub(crate) providers: Vec<ProviderResponse>,
}

/// `reason` and `message` are present only when `ok` is false.
#[derive(Clone, Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProviderTestResponse {
    pub(crate) ok: bool,
    /// Time to the first word of the reply, or to the failure.
    pub(crate) latency_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) reason: Option<crate::provider_check::CheckReason>,
    /// One plain sentence; never a key or a provider response.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) message: Option<String>,
}

#[derive(Clone, Debug, Serialize, ToSchema)]
pub(crate) struct LocalServersEnvelope {
    pub(crate) servers: Vec<crate::provider_check::LocalServer>,
}
