use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TranscriptionRequest {
    pub(crate) operation_id: String,
    pub(crate) attachment_id: String,
    pub(crate) provider: VoiceProvider,
    pub(crate) consent: bool,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub(crate) enum VoiceProvider {
    Openai,
    Local,
}
impl VoiceProvider {
    pub(crate) fn configured(local: bool) -> Self {
        if local {
            Self::Local
        } else {
            Self::Openai
        }
    }
    pub(crate) fn model(self) -> &'static str {
        match self {
            Self::Local => "faster-whisper",
            Self::Openai => "whisper-1",
        }
    }
}
#[derive(Clone, Copy, Debug, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub(crate) enum VoiceReason {
    Available,
    Disabled,
    MissingCredentials,
    UnsupportedConfiguration,
    Unavailable,
}
#[derive(Debug, Serialize, ToSchema)]
pub(crate) struct VoiceCapabilities {
    pub(crate) version: u8,
    pub(crate) provider: VoiceProvider,
    pub(crate) model: String,
    pub(crate) available: bool,
    pub(crate) reason: VoiceReason,
}
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TranscriptionResponse {
    pub(crate) version: u8,
    pub(crate) operation_id: String,
    pub(crate) attachment_id: String,
    pub(crate) provider: VoiceProvider,
    pub(crate) model: String,
    pub(crate) text: String,
}
