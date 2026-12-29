use super::{
    contracts::{
        TranscriptionRequest, TranscriptionResponse, VoiceCapabilities, VoiceProvider, VoiceReason,
    },
    jobs::{authorize, body, no_store},
    json_response, ApiError, ApiErrorKind, AppState,
};
use crate::{
    attachments::metadata::valid_attachment_id,
    sessions::is_valid_session_id,
    voice::{check_scope, MicrophoneInput, VoiceError},
};
use anima_service_adapters::audio_content::TranscriptionAvailability;
use axum::{
    extract::{Path, Request, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};

fn error(error: VoiceError) -> Response {
    let (status, message) = match error {
        VoiceError::NoSpeech => {
            return no_store(json_response(
                StatusCode::UNPROCESSABLE_ENTITY,
                &serde_json::json!({"code":"no_speech","error":"No speech detected"}),
            ));
        }
        VoiceError::NotFound => (StatusCode::NOT_FOUND, "Voice scope or source was not found"),
        VoiceError::Duplicate => (
            StatusCode::CONFLICT,
            "Voice operation identifier was already used",
        ),
        VoiceError::Busy => (
            StatusCode::TOO_MANY_REQUESTS,
            "Voice operation capacity is busy",
        ),
        VoiceError::Unavailable => (
            StatusCode::SERVICE_UNAVAILABLE,
            "Voice transcription is unavailable",
        ),
        VoiceError::Cancelled => (
            StatusCode::CONFLICT,
            "Voice operation was cancelled locally",
        ),
        VoiceError::TimedOut => (StatusCode::GATEWAY_TIMEOUT, "Voice operation timed out"),
        VoiceError::InvalidSource => (
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "Voice source must be a supported WAV attachment",
        ),
        VoiceError::InvalidAudio => (
            StatusCode::UNPROCESSABLE_ENTITY,
            "WAV audio is malformed or exceeds its duration limit",
        ),
        VoiceError::AudioTooLarge => (
            StatusCode::PAYLOAD_TOO_LARGE,
            "WAV audio exceeds its size limit",
        ),
        VoiceError::Failed => (StatusCode::BAD_GATEWAY, "Voice transcription failed"),
    };
    no_store(
        ApiError {
            kind: ApiErrorKind::General,
            status,
            message: message.into(),
        }
        .into_response(),
    )
}
fn invalid() -> Response {
    no_store(ApiError::bad_request_static("Voice request is invalid").into_response())
}
fn valid_scope(agent: &str, session: &str) -> bool {
    is_valid_session_id(agent) && is_valid_session_id(session)
}
fn operation_id(id: &str) -> Option<uuid::Uuid> {
    let id = uuid::Uuid::parse_str(id).ok()?;
    (id.get_version_num() == 4 && id.get_variant() == uuid::Variant::RFC4122).then_some(id)
}

fn is_wav(request: &Request) -> bool {
    request
        .headers()
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|header| header.to_str().ok())
        == Some("audio/wav")
}

#[derive(serde::Deserialize, utoipa::IntoParams)]
#[serde(deny_unknown_fields)]
#[into_params(parameter_in = Query)]
struct MicrophoneQuery {
    /// Optional two-letter Whisper language code. Omit to detect automatically.
    language: Option<String>,
}

fn microphone_input(request: Request) -> Option<MicrophoneInput> {
    let query = axum::extract::Query::<MicrophoneQuery>::try_from_uri(request.uri()).ok()?;
    let language = match query.language.as_deref() {
        Some(code) => Some(anima_model_adapters::WhisperLanguage::parse(code)?),
        None => None,
    };
    Some(MicrophoneInput {
        body: request.into_body(),
        language,
    })
}

#[utoipa::path(get, path="/api/agents/{agent_id}/sessions/{session_id}/voice", tag="voice", params(("agent_id"=String,Path),("session_id"=String,Path)), responses((status=200, description="Safe configured voice capability; no provider request",body=VoiceCapabilities),(status=403,description="Owner required"),(status=404,description="Own Web Chat scope not found")))]
pub(super) async fn capabilities(
    State(state): State<AppState>,
    Path((agent, session)): Path<(String, String)>,
    request: Request,
) -> Response {
    if let Err(response) = authorize(&state, &request, true) {
        return response;
    }
    if !valid_scope(&agent, &session) {
        return invalid();
    }
    if let Err(e) = check_scope(&*state.daemon.read().await, &agent, &session) {
        return error(e);
    }
    configured_capabilities(&state).await
}

#[utoipa::path(get, path="/api/voice/local/capabilities", tag="voice", responses((status=200,description="Configured provider before starting a chat. Does not load a model.",body=VoiceCapabilities),(status=403,description="Owner required")))]
pub(super) async fn preview_capabilities(
    State(state): State<AppState>,
    request: Request,
) -> Response {
    if let Err(response) = authorize(&state, &request, true) {
        return response;
    }
    configured_capabilities(&state).await
}

async fn configured_capabilities(state: &AppState) -> Response {
    let provider = VoiceProvider::configured(state.voice.local);
    let availability = state.voice.availability().await;
    let reason = match availability {
        TranscriptionAvailability::Available => VoiceReason::Available,
        TranscriptionAvailability::Disabled => VoiceReason::Disabled,
        TranscriptionAvailability::MissingCredentials => VoiceReason::MissingCredentials,
        TranscriptionAvailability::UnsupportedConfiguration => {
            VoiceReason::UnsupportedConfiguration
        }
        TranscriptionAvailability::Unavailable => VoiceReason::Unavailable,
    };
    no_store(json_response(
        StatusCode::OK,
        &VoiceCapabilities {
            version: 1,
            provider,
            model: state.voice.model().into(),
            available: availability == TranscriptionAvailability::Available,
            reason,
        },
    ))
}

#[utoipa::path(post, path="/api/agents/{agent_id}/sessions/{session_id}/voice/transcriptions", tag="voice", params(("agent_id"=String,Path),("session_id"=String,Path)), request_body=TranscriptionRequest, responses((status=200,description="Ephemeral transcript draft; never sent or persisted",body=TranscriptionResponse),(status=400,description="Invalid request"),(status=403,description="Owner required"),(status=404,description="Scope/source changed or absent"),(status=408,description="Outer request deadline expired"),(status=409,description="Duplicate or locally cancelled operation"),(status=413,description="Audio size limit exceeded"),(status=415,description="Unsupported WAV source"),(status=422,description="Invalid WAV source"),(status=429,description="Busy"),(status=502,description="Transcription failed"),(status=503,description="Unavailable"),(status=504,description="Absolute deadline expired")))]
pub(super) async fn transcribe(
    State(state): State<AppState>,
    Path((agent, session)): Path<(String, String)>,
    request: Request,
) -> Response {
    if let Err(response) = authorize(&state, &request, false) {
        return response;
    }
    if !valid_scope(&agent, &session) {
        return invalid();
    }
    if let Err(e) = check_scope(&*state.daemon.read().await, &agent, &session) {
        return error(e);
    }
    let input: TranscriptionRequest = match body(&state, request).await {
        Ok(input) => input,
        Err(response) => return response,
    };
    let Some(operation) = operation_id(&input.operation_id) else {
        return invalid();
    };
    if input.provider != VoiceProvider::configured(state.voice.local)
        || !input.consent
        || !valid_attachment_id(&input.attachment_id)
    {
        return invalid();
    }
    match state
        .voice
        .transcribe(
            state.daemon.clone(),
            agent,
            session,
            operation,
            input.attachment_id.clone(),
        )
        .await
    {
        Ok(text) => no_store(json_response(
            StatusCode::OK,
            &TranscriptionResponse {
                version: 1,
                operation_id: input.operation_id,
                attachment_id: input.attachment_id,
                provider: input.provider,
                model: state.voice.model().into(),
                text,
            },
        )),
        Err(e) => error(e),
    }
}

#[utoipa::path(post, path="/api/agents/{agent_id}/sessions/{session_id}/voice/dictation/{operation_id}", tag="voice", params(("agent_id"=String,Path),("session_id"=String,Path),("operation_id"=String,Path),MicrophoneQuery), request_body(content=Vec<u8>, content_type="audio/wav"), responses((status=200,description="Local microphone draft",body=String),(status=400,description="Invalid request or language"),(status=422,description="Invalid audio or no speech detected"),(status=503,description="Local Whisper unavailable")))]
pub(super) async fn dictate(
    State(state): State<AppState>,
    Path((agent, session, operation)): Path<(String, String, String)>,
    request: Request,
) -> Response {
    if let Err(response) = authorize(&state, &request, false) {
        return response;
    }
    let Some(operation) = operation_id(&operation) else {
        return invalid();
    };
    if !valid_scope(&agent, &session) {
        return invalid();
    }
    if !is_wav(&request) {
        return error(VoiceError::InvalidSource);
    }
    let Some(input) = microphone_input(request) else {
        return invalid();
    };
    if let Err(e) = check_scope(&*state.daemon.read().await, &agent, &session) {
        return error(e);
    }
    match state
        .voice
        .run(
            state.daemon.clone(),
            agent,
            session,
            operation,
            crate::voice::VoiceSource::Microphone(input),
        )
        .await
    {
        Ok(text) => no_store(json_response(StatusCode::OK, &text)),
        Err(e) => error(e),
    }
}

#[utoipa::path(post, path="/api/voice/local/preview/{operation_id}", tag="voice", params(("operation_id"=String,Path),MicrophoneQuery), request_body(content=Vec<u8>, content_type="audio/wav"), responses((status=200,description="Ephemeral Local Whisper preview",body=String),(status=400,description="Invalid request or language"),(status=403,description="Owner required"),(status=422,description="Invalid audio or no speech detected"),(status=503,description="Local Whisper unavailable")))]
pub(super) async fn preview_local(
    State(state): State<AppState>,
    Path(operation): Path<String>,
    request: Request,
) -> Response {
    if let Err(response) = authorize(&state, &request, false) {
        return response;
    }
    let Some(operation) = operation_id(&operation) else {
        return invalid();
    };
    if !is_wav(&request) {
        return error(VoiceError::InvalidSource);
    }
    let Some(input) = microphone_input(request) else {
        return invalid();
    };
    match state.voice.preview(operation, input).await {
        Ok(text) => no_store(json_response(StatusCode::OK, &text)),
        Err(e) => error(e),
    }
}

#[utoipa::path(delete, path="/api/voice/local/preview/{operation_id}", tag="voice", params(("operation_id"=String,Path)), responses((status=204,description="Local preview cancellation acknowledged"),(status=403,description="Owner required")))]
pub(super) async fn cancel_preview(
    State(state): State<AppState>,
    Path(operation): Path<String>,
    request: Request,
) -> Response {
    if let Err(response) = authorize(&state, &request, false) {
        return response;
    }
    let Some(operation) = operation_id(&operation) else {
        return invalid();
    };
    match state.voice.cancel_preview(operation) {
        Ok(()) => no_store(StatusCode::NO_CONTENT.into_response()),
        Err(e) => error(e),
    }
}

#[utoipa::path(post, path="/api/voice/local/preview/{operation_id}/check", tag="voice", params(("operation_id"=String,Path)), responses((status=204,description="Local Whisper loaded successfully"),(status=403,description="Owner required"),(status=503,description="Local Whisper configuration or model files unavailable")))]
pub(super) async fn check_local(
    State(state): State<AppState>,
    Path(operation): Path<String>,
    request: Request,
) -> Response {
    if let Err(response) = authorize(&state, &request, false) {
        return response;
    }
    let Some(operation) = operation_id(&operation) else {
        return invalid();
    };
    match state.voice.check_local(operation).await {
        Ok(()) => no_store(StatusCode::NO_CONTENT.into_response()),
        Err(e) => error(e),
    }
}

#[utoipa::path(delete, path="/api/agents/{agent_id}/sessions/{session_id}/voice/transcriptions/{operation_id}", tag="voice", params(("agent_id"=String,Path),("session_id"=String,Path),("operation_id"=String,Path)), responses((status=204,description="Idempotent local cancellation requested; remote completion/billing uncertain"),(status=400,description="Invalid identifier"),(status=403,description="Owner required"),(status=404,description="Own Web Chat scope not found"),(status=429,description="Operation map busy")))]
pub(super) async fn cancel(
    State(state): State<AppState>,
    Path((agent, session, operation)): Path<(String, String, String)>,
    request: Request,
) -> Response {
    if let Err(response) = authorize(&state, &request, false) {
        return response;
    }
    if !valid_scope(&agent, &session) {
        return invalid();
    }
    let Some(operation) = operation_id(&operation) else {
        return invalid();
    };
    if let Err(e) = check_scope(&*state.daemon.read().await, &agent, &session) {
        return error(e);
    }
    match state.voice.cancel(&agent, &session, operation) {
        Ok(()) => no_store(StatusCode::NO_CONTENT.into_response()),
        Err(e) => error(e),
    }
}
