pub(crate) use crate::speech::{
    kokoro::KokoroVoice,
    live::{
        models::{valid_id as valid_live_model, LiveModel, LiveModels},
        LiveInput, LiveOutcome, LiveStart,
    },
    local::{LocalVoice, VoicePackState, VoicePackStatus},
    ming::MingVoice,
    talk::{BrowserVoice, TalkVoice},
};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct VoicePackInstallRequest {
    pub(crate) consent: bool,
}

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TalkWarmRequest {
    pub(crate) operation_id: String,
}

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TalkRequest {
    pub(crate) operation_id: String,
    pub(crate) message_id: String,
    pub(crate) text_sha256: String,
    pub(crate) consent: bool,
    pub(crate) voice: TalkVoice,
}

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct VoicePreviewRequest {
    pub(crate) operation_id: String,
    pub(crate) voice: LocalVoice,
}

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct LocalSpeechRequest {
    pub(crate) operation_id: String,
    pub(crate) message_id: String,
    pub(crate) text: String,
    pub(crate) consent: bool,
    pub(crate) voice: LocalVoice,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SpeechRequest {
    pub(crate) operation_id: String,
    pub(crate) message_id: String,
    pub(crate) text: String,
    pub(crate) consent: bool,
}
#[derive(Clone, Copy, Debug, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SpeechReason {
    Available,
    Disabled,
    MissingCredentials,
    UnsupportedConfiguration,
    Unavailable,
}
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SpeechCapabilities {
    pub(crate) version: u8,
    pub(crate) provider: super::VoiceProvider,
    pub(crate) model: String,
    pub(crate) voice: String,
    pub(crate) format: String,
    pub(crate) available: bool,
    pub(crate) reason: SpeechReason,
    pub(crate) max_input_chars: usize,
    pub(crate) max_input_bytes: usize,
    pub(crate) max_audio_bytes: usize,
    pub(crate) max_duration_ms: u32,
}
