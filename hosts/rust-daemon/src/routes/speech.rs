use super::{
    contracts::{
        valid_live_model, LiveInput, LiveModels, LiveStart, LocalSpeechRequest, SpeechCapabilities,
        SpeechReason, SpeechRequest, TalkRequest, TalkWarmRequest, VoicePackInstallRequest,
        VoicePackStatus, VoicePreviewRequest, VoiceProvider,
    },
    jobs::{authorize, no_store},
    json_response, ApiError, ApiErrorKind, AppState,
};
use crate::{
    sessions::is_valid_session_id,
    speech::{check_scope, local::Model, ServiceError, SpeechOutput},
};
use anima_service_adapters::{
    SpeechAvailability, SpeechText, MAX_SPEECH_DURATION_MS, MAX_SPEECH_INPUT_BYTES,
    MAX_SPEECH_INPUT_CHARS, MAX_SPEECH_WAV_BYTES,
};
use axum::{
    body::{to_bytes, Body},
    extract::{Path, Request, State},
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
};

fn error(error: ServiceError) -> Response {
    let (status, message) = match error {
        ServiceError::NotFound => (
            StatusCode::NOT_FOUND,
            "Speech scope or source was not found",
        ),
        ServiceError::Duplicate => (
            StatusCode::CONFLICT,
            "Speech operation identifier was already used",
        ),
        ServiceError::Busy => (StatusCode::TOO_MANY_REQUESTS, "Speech capacity is busy"),
        ServiceError::Unavailable => (
            StatusCode::SERVICE_UNAVAILABLE,
            "Speech generation is unavailable",
        ),
        ServiceError::Cancelled => (
            StatusCode::CONFLICT,
            "Speech operation was cancelled locally",
        ),
        ServiceError::TimedOut => (StatusCode::GATEWAY_TIMEOUT, "Speech operation timed out"),
        ServiceError::InvalidInput => (StatusCode::BAD_REQUEST, "Speech request is invalid"),
        ServiceError::Failed => (StatusCode::BAD_GATEWAY, "Speech generation failed"),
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
    error(ServiceError::InvalidInput)
}
fn valid_scope(agent: &str, session: &str) -> bool {
    is_valid_session_id(agent) && is_valid_session_id(session)
}
fn operation_id(id: &str) -> Option<uuid::Uuid> {
    let id = uuid::Uuid::parse_str(id).ok()?;
    (id.get_version_num() == 4 && id.get_variant() == uuid::Variant::RFC4122).then_some(id)
}

#[utoipa::path(get, path="/api/voice/kokoro", tag="voice",
    responses((status=200,description="Local voice pack status, without downloading or starting inference",body=VoicePackStatus),
    (status=403,description="Owner required")))]
pub(super) async fn kokoro_status(State(state): State<AppState>, request: Request) -> Response {
    pack_status(state, request, Model::Kokoro).await
}

#[utoipa::path(get, path="/api/voice/ming", tag="voice",
    responses((status=200,description="Local voice pack status, without downloading or starting inference",body=VoicePackStatus),
    (status=403,description="Owner required")))]
pub(super) async fn ming_status(State(state): State<AppState>, request: Request) -> Response {
    pack_status(state, request, Model::Ming).await
}

#[utoipa::path(get, path="/api/voice/whisper", tag="voice",
    responses((status=200,description="Whisper pack status without downloading or loading the models",body=VoicePackStatus),
    (status=403,description="Owner required")))]
pub(super) async fn whisper_status(State(state): State<AppState>, request: Request) -> Response {
    if let Err(response) = authorize(&state, &request, true) {
        return response;
    }
    no_store(json_response(
        StatusCode::OK,
        &state.voice.whisper_status().await,
    ))
}

async fn pack_status(state: AppState, request: Request, model: Model) -> Response {
    if let Err(response) = authorize(&state, &request, true) {
        return response;
    }
    let status = match &state.speech.models {
        Some(models) => models.pack(model).status().await,
        None => model.unavailable(),
    };
    no_store(json_response(StatusCode::OK, &status))
}

#[utoipa::path(post, path="/api/voice/kokoro", tag="voice", request_body=VoicePackInstallRequest,
    responses((status=200,description="Pinned voice pack installed",body=VoicePackStatus),
    (status=400,description="Consent required"),(status=403,description="Owner required"),
    (status=429,description="Already installing"),(status=502,description="Download failed"),
    (status=503,description="Model cache unavailable")))]
pub(super) async fn install_kokoro(State(state): State<AppState>, request: Request) -> Response {
    install_pack(state, request, Model::Kokoro).await
}

#[utoipa::path(post, path="/api/voice/ming", tag="voice", request_body=VoicePackInstallRequest,
    responses((status=200,description="Pinned voice pack installed",body=VoicePackStatus),
    (status=400,description="Consent required"),(status=403,description="Owner required"),
    (status=429,description="Already installing"),(status=502,description="Download failed"),
    (status=503,description="Model cache unavailable")))]
pub(super) async fn install_ming(State(state): State<AppState>, request: Request) -> Response {
    install_pack(state, request, Model::Ming).await
}

#[utoipa::path(post, path="/api/voice/whisper", tag="voice", request_body=VoicePackInstallRequest,
    responses((status=200,description="Verified local Whisper pack installed",body=VoicePackStatus),
    (status=400,description="Consent required"),(status=403,description="Owner required"),
    (status=429,description="Already installing"),(status=502,description="Download failed"),
    (status=503,description="Unavailable cache or transcription managed externally")))]
pub(super) async fn install_whisper(State(state): State<AppState>, request: Request) -> Response {
    if let Err(response) = authorize_install(&state, request).await {
        return response;
    }
    match state.voice.install_whisper().await {
        Ok(status) => no_store(json_response(StatusCode::OK, &status)),
        Err(e) => error(e),
    }
}

async fn authorize_install(state: &AppState, request: Request) -> Result<(), Response> {
    authorize(state, &request, false)?;
    let Ok(bytes) = to_bytes(request.into_body(), 256).await else {
        return Err(invalid());
    };
    if !matches!(
        serde_json::from_slice(&bytes),
        Ok(VoicePackInstallRequest { consent: true })
    ) {
        return Err(invalid());
    }
    Ok(())
}

async fn install_pack(state: AppState, request: Request, model: Model) -> Response {
    if let Err(response) = authorize_install(&state, request).await {
        return response;
    }
    let Some(models) = &state.speech.models else {
        return error(ServiceError::Unavailable);
    };
    match models.pack(model).install().await {
        Ok(status) => no_store(json_response(StatusCode::OK, &status)),
        Err(e) => error(e),
    }
}

#[utoipa::path(post, path="/api/voice/kokoro/preview", tag="voice", request_body=VoicePreviewRequest,
    responses((status=200,description="Fixed local voice sample",body=Vec<u8>,content_type="audio/wav"),
    (status=400,description="Invalid request"),(status=403,description="Owner required"),
    (status=409,description="Duplicate or cancelled"),(status=429,description="Busy"),
    (status=503,description="Model unavailable"),(status=504,description="Timed out")))]
pub(super) async fn preview_kokoro(State(state): State<AppState>, request: Request) -> Response {
    preview_local(state, request, Model::Kokoro).await
}

#[utoipa::path(post, path="/api/voice/ming/preview", tag="voice", request_body=VoicePreviewRequest,
    responses((status=200,description="Fixed local Ming sample at 44.1 kHz",body=Vec<u8>,content_type="audio/wav"),
    (status=400,description="Invalid request"),(status=403,description="Owner required"),
    (status=409,description="Duplicate or cancelled"),(status=429,description="Busy"),
    (status=503,description="Model unavailable"),(status=504,description="Timed out")))]
pub(super) async fn preview_ming(State(state): State<AppState>, request: Request) -> Response {
    preview_local(state, request, Model::Ming).await
}

async fn preview_local(state: AppState, request: Request, model: Model) -> Response {
    if let Err(response) = authorize(&state, &request, false) {
        return response;
    }
    let Ok(bytes) = to_bytes(request.into_body(), 512).await else {
        return invalid();
    };
    let Ok(input) = serde_json::from_slice::<VoicePreviewRequest>(&bytes) else {
        return invalid();
    };
    let Some(operation) = operation_id(&input.operation_id) else {
        return invalid();
    };
    if input.voice.model() != model {
        return invalid();
    }
    audio_response(state.speech.preview(operation, input.voice).await)
}

#[utoipa::path(delete, path="/api/voice/kokoro/preview/{operation_id}", tag="voice",
    params(("operation_id"=String,Path)),
    responses((status=204,description="Cancel a local sample"),(status=400,description="Invalid operation"),
    (status=403,description="Owner required"),(status=429,description="Busy")))]
pub(super) async fn cancel_kokoro_preview(
    State(state): State<AppState>,
    Path(operation): Path<String>,
    request: Request,
) -> Response {
    cancel_local_preview(state, operation, request, Model::Kokoro).await
}

#[utoipa::path(delete, path="/api/voice/ming/preview/{operation_id}", tag="voice",
    params(("operation_id"=String,Path)),
    responses((status=204,description="Cancel a local sample"),(status=400,description="Invalid operation"),
    (status=403,description="Owner required"),(status=429,description="Busy")))]
pub(super) async fn cancel_ming_preview(
    State(state): State<AppState>,
    Path(operation): Path<String>,
    request: Request,
) -> Response {
    cancel_local_preview(state, operation, request, Model::Ming).await
}

async fn cancel_local_preview(
    state: AppState,
    operation: String,
    request: Request,
    model: Model,
) -> Response {
    if let Err(response) = authorize(&state, &request, false) {
        return response;
    }
    let Some(operation) = operation_id(&operation) else {
        return invalid();
    };
    match state.speech.cancel_preview(model, operation) {
        Ok(()) => no_store(StatusCode::NO_CONTENT.into_response()),
        Err(e) => error(e),
    }
}

#[utoipa::path(get, path="/api/agents/{agent_id}/sessions/{session_id}/voice/speech", tag="voice", params(("agent_id"=String,Path),("session_id"=String,Path)), responses((status=200,description="Safe speech capability; no provider request",body=SpeechCapabilities),(status=400,description="Invalid scope"),(status=403,description="Owner required"),(status=404,description="Own Web Chat not found"),(status=408,description="Outer deadline expired")))]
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
    let availability = state.speech.availability();
    let reason = match availability {
        SpeechAvailability::Available => SpeechReason::Available,
        SpeechAvailability::Disabled => SpeechReason::Disabled,
        SpeechAvailability::MissingCredentials => SpeechReason::MissingCredentials,
        SpeechAvailability::UnsupportedConfiguration => SpeechReason::UnsupportedConfiguration,
        SpeechAvailability::Unavailable => SpeechReason::Unavailable,
    };
    no_store(json_response(
        StatusCode::OK,
        &SpeechCapabilities {
            version: 1,
            provider: VoiceProvider::Openai,
            model: "gpt-4o-mini-tts".into(),
            voice: "alloy".into(),
            format: "wav".into(),
            available: availability == SpeechAvailability::Available,
            reason,
            max_input_chars: MAX_SPEECH_INPUT_CHARS,
            max_input_bytes: MAX_SPEECH_INPUT_BYTES,
            max_audio_bytes: MAX_SPEECH_WAV_BYTES,
            max_duration_ms: MAX_SPEECH_DURATION_MS,
        },
    ))
}

#[utoipa::path(post, path="/api/agents/{agent_id}/sessions/{session_id}/voice/speech", tag="voice", params(("agent_id"=String,Path),("session_id"=String,Path)), request_body=SpeechRequest, responses((status=200,description="Ephemeral canonical PCM24k mono16 WAV; manual playback only",body=Vec<u8>,content_type="audio/wav",headers(("Content-Length"=u64,description="Exact WAV byte length"),("X-Anima-Speech-Duration-Ms"=u32,description="Audio duration in milliseconds"))),(status=400,description="Invalid request or input limit"),(status=403,description="Owner required"),(status=404,description="Scope/source changed or absent"),(status=408,description="Outer deadline expired"),(status=409,description="Duplicate or locally cancelled"),(status=429,description="Busy"),(status=502,description="Invalid provider response or failure"),(status=503,description="Unavailable"),(status=504,description="Absolute operation deadline expired")))]
pub(super) async fn generate(
    State(state): State<AppState>,
    Path((agent, session)): Path<(String, String)>,
    request: Request,
) -> Response {
    generate_reply(state, agent, session, request, None).await
}

#[utoipa::path(post, path="/api/agents/{agent_id}/sessions/{session_id}/voice/kokoro", tag="voice",
    params(("agent_id"=String,Path),("session_id"=String,Path)), request_body=LocalSpeechRequest,
    responses((status=200,description="Locally synthesized reply",body=Vec<u8>,content_type="audio/wav"),
    (status=400,description="Invalid request"), (status=403,description="Owner required"),
    (status=404,description="Source unavailable"),(status=409,description="Duplicate or cancelled"),
    (status=429,description="Busy"), (status=503,description="Model unavailable"), (status=504,description="Timed out")))]
pub(super) async fn generate_kokoro(
    State(state): State<AppState>,
    Path((agent, session)): Path<(String, String)>,
    request: Request,
) -> Response {
    generate_reply(state, agent, session, request, Some(Model::Kokoro)).await
}

#[utoipa::path(post, path="/api/agents/{agent_id}/sessions/{session_id}/voice/ming", tag="voice",
    params(("agent_id"=String,Path),("session_id"=String,Path)), request_body=LocalSpeechRequest,
    responses((status=200,description="Local Ming speech at 44.1 kHz",body=Vec<u8>,content_type="audio/wav"),
    (status=400,description="Invalid request"), (status=403,description="Owner required"),
    (status=404,description="Source unavailable"),(status=409,description="Duplicate or cancelled"),
    (status=429,description="Busy"), (status=503,description="Model unavailable"), (status=504,description="Timed out")))]
pub(super) async fn generate_ming(
    State(state): State<AppState>,
    Path((agent, session)): Path<(String, String)>,
    request: Request,
) -> Response {
    generate_reply(state, agent, session, request, Some(Model::Ming)).await
}

async fn talk_request<T: serde::de::DeserializeOwned, const LIMIT: usize>(
    state: &AppState,
    agent: &str,
    session: &str,
    request: Request,
) -> Result<T, Response> {
    authorize(state, &request, false)?;
    if !valid_scope(agent, session) {
        return Err(invalid());
    }
    check_scope(&*state.daemon.read().await, agent, session).map_err(error)?;
    let bytes = to_bytes(request.into_body(), LIMIT)
        .await
        .map_err(|_| invalid())?;
    serde_json::from_slice(&bytes).map_err(|_| invalid())
}

#[utoipa::path(post, path="/api/agents/{agent_id}/sessions/{session_id}/voice/talk/warm", tag="voice",
    params(("agent_id"=String,Path),("session_id"=String,Path)), request_body=TalkWarmRequest,
    responses((status=204,description="Local Ming ready for Talk"),
    (status=400,description="Invalid request"), (status=403,description="Owner required"),
    (status=404,description="Scope unavailable"),(status=409,description="Duplicate or cancelled"),
    (status=429,description="Busy"), (status=503,description="Model unavailable"), (status=504,description="Timed out")))]
pub(super) async fn warm_talk(
    State(state): State<AppState>,
    Path((agent, session)): Path<(String, String)>,
    request: Request,
) -> Response {
    let input: TalkWarmRequest =
        match talk_request::<_, 1024>(&state, &agent, &session, request).await {
            Ok(input) => input,
            Err(response) => return response,
        };
    let Some(operation) = operation_id(&input.operation_id) else {
        return invalid();
    };
    match state
        .speech
        .warm_ming(state.daemon, agent, session, operation)
        .await
    {
        Ok(()) => no_store(StatusCode::NO_CONTENT.into_response()),
        Err(e) => error(e),
    }
}

#[utoipa::path(post, path="/api/agents/{agent_id}/sessions/{session_id}/voice/talk", tag="voice",
    params(("agent_id"=String,Path),("session_id"=String,Path)), request_body=TalkRequest,
    responses((status=200,description="Short saved reply, optional base64 mono PCM16-LE frames and a terminal byte count or error",content_type="text/event-stream"),
    (status=400,description="Invalid request"), (status=403,description="Owner required"),
    (status=404,description="Source unavailable"),(status=409,description="Duplicate or cancelled"),
    (status=429,description="Busy"), (status=503,description="Model unavailable"), (status=504,description="Timed out")))]
pub(super) async fn talk(
    State(state): State<AppState>,
    Path((agent, session)): Path<(String, String)>,
    request: Request,
) -> Response {
    use axum::response::sse::{Event, Sse};
    use futures::StreamExt;
    let input: TalkRequest = match talk_request::<_, 1024>(&state, &agent, &session, request).await
    {
        Ok(input) => input,
        Err(response) => return response,
    };
    let Some(operation) = operation_id(&input.operation_id) else {
        return invalid();
    };
    let mut expected = [0; 32];
    if !input.consent
        || input.message_id.len() > 128
        || !is_valid_session_id(&input.message_id)
        || hex::decode_to_slice(input.text_sha256, &mut expected).is_err()
    {
        return invalid();
    }
    match state
        .speech
        .talk(
            state.daemon,
            agent,
            session,
            operation,
            input.message_id,
            expected,
            input.voice,
        )
        .await
    {
        Ok(stream) => no_store(
            Sse::new(stream.map(|frame| Event::default().json_data(frame))).into_response(),
        ),
        Err(e) => error(e),
    }
}

#[utoipa::path(get, path="/api/voice/live/models", tag="voice",
    responses((status=200,description="Voice models the local engine host can run. Empty without a host or while Live is off. Loads nothing",body=LiveModels),
    (status=403,description="Owner required")))]
pub(super) async fn live_models(State(state): State<AppState>, request: Request) -> Response {
    if let Err(response) = authorize(&state, &request, true) {
        return response;
    }
    no_store(json_response(
        StatusCode::OK,
        &state.speech.live_models().await,
    ))
}

#[utoipa::path(post, path="/api/agents/{agent_id}/sessions/{session_id}/voice/live/{operation_id}", tag="voice",
    params(("agent_id"=String,Path),("session_id"=String,Path),("operation_id"=String,Path)), request_body=LiveStart,
    responses((status=200,description="Local duplex voice, captions and proposed tasks",content_type="text/event-stream"),
    (status=400,description="Invalid request"), (status=403,description="Owner required"),
    (status=404,description="Scope unavailable or Live is off"),(status=409,description="Duplicate or cancelled"),
    (status=429,description="Busy")))]
pub(super) async fn open_live(
    State(state): State<AppState>,
    Path((agent, session, id)): Path<(String, String, String)>,
    request: Request,
) -> Response {
    use axum::response::sse::{Event, KeepAlive, Sse};
    use futures::StreamExt;
    let start = match talk_request::<LiveStart, 1024>(&state, &agent, &session, request).await {
        Ok(start) if start.consent && start.model.as_deref().is_none_or(valid_live_model) => start,
        Ok(_) => return invalid(),
        Err(response) => return response,
    };
    let Some(operation) = operation_id(&id) else {
        return invalid();
    };
    match state
        .speech
        .open_live(state.daemon, agent, session, operation, start)
        .await
    {
        Ok(stream) => no_store(
            Sse::new(stream.map(|frame| Event::default().json_data(frame)))
                .keep_alive(KeepAlive::default())
                .into_response(),
        ),
        Err(e) => error(e),
    }
}

#[utoipa::path(put, path="/api/agents/{agent_id}/sessions/{session_id}/voice/live/{operation_id}", tag="voice",
    params(("agent_id"=String,Path),("session_id"=String,Path),("operation_id"=String,Path)), request_body=LiveInput,
    responses((status=204,description="Accepted one second of 16 kHz mono PCM16-LE with one bounded JPEG in screen mode, or a task disposition"),
    (status=400,description="Invalid input"), (status=403,description="Owner required"),
    (status=404,description="Scope unavailable"), (status=409,description="Cancelled"), (status=429,description="Busy")))]
pub(super) async fn live_input(
    State(state): State<AppState>,
    Path((agent, session, id)): Path<(String, String, String)>,
    request: Request,
) -> Response {
    let input = match talk_request::<LiveInput, 393216>(&state, &agent, &session, request).await {
        Ok(input) => input,
        Err(response) => return response,
    };
    let Some(operation) = operation_id(&id) else {
        return invalid();
    };
    match &input {
        LiveInput::Audio { pcm, .. } if pcm.len() != 42668 => return invalid(),
        LiveInput::Resolve { key, .. } if operation_id(key).is_none() => return invalid(),
        _ => {}
    }
    match state.speech.live_input(&agent, &session, operation, input) {
        Ok(()) => no_store(StatusCode::NO_CONTENT.into_response()),
        Err(e) => error(e),
    }
}

async fn generate_reply(
    state: AppState,
    agent: String,
    session: String,
    request: Request,
    model: Option<Model>,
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
    // This bound applies to actual streamed bytes, independently of global body configuration.
    let bytes = match to_bytes(request.into_body(), 16 * 1024).await {
        Ok(bytes) => bytes,
        Err(_) => return invalid(),
    };
    let (input, voice) = match model {
        None => {
            let Ok(input) = serde_json::from_slice::<SpeechRequest>(&bytes) else {
                return invalid();
            };
            (input, None)
        }
        Some(model) => {
            let Ok(input) = serde_json::from_slice::<LocalSpeechRequest>(&bytes) else {
                return invalid();
            };
            if input.voice.model() != model {
                return invalid();
            }
            (
                SpeechRequest {
                    operation_id: input.operation_id,
                    message_id: input.message_id,
                    text: input.text,
                    consent: input.consent,
                },
                Some(input.voice),
            )
        }
    };
    let Some(operation) = operation_id(&input.operation_id) else {
        return invalid();
    };
    if !input.consent
        || input.message_id.len() > 128
        || !is_valid_session_id(&input.message_id)
        || SpeechText::new(input.text.clone()).is_err()
    {
        return invalid();
    }
    let service = match voice {
        Some(voice) => match state.speech.local(voice) {
            Ok(service) => service,
            Err(e) => return error(e),
        },
        None => state.speech,
    };
    audio_response(
        service
            .generate(
                state.daemon.clone(),
                agent,
                session,
                operation,
                input.message_id,
                input.text,
            )
            .await,
    )
}

fn audio_response(result: Result<SpeechOutput, ServiceError>) -> Response {
    match result {
        Ok(output) => {
            let duration = output.duration_ms();
            let bytes = output.into_bytes();
            let length = bytes.len();
            let mut response = Body::from(bytes).into_response();
            response
                .headers_mut()
                .insert(header::CONTENT_TYPE, HeaderValue::from_static("audio/wav"));
            response.headers_mut().insert(
                header::CONTENT_LENGTH,
                HeaderValue::from_str(&length.to_string()).expect("bounded numeric length"),
            );
            response.headers_mut().insert(
                "x-anima-speech-duration-ms",
                HeaderValue::from_str(&duration.to_string()).expect("bounded numeric duration"),
            );
            no_store(response)
        }
        Err(e) => error(e),
    }
}

#[utoipa::path(delete, path="/api/agents/{agent_id}/sessions/{session_id}/voice/speech/{operation_id}", tag="voice", params(("agent_id"=String,Path),("session_id"=String,Path),("operation_id"=String,Path)), responses((status=204,description="Local cancel acknowledged; remote inference and billing uncertain"),(status=400,description="Invalid identifier"),(status=403,description="Owner required"),(status=404,description="Own Web Chat not found"),(status=408,description="Outer deadline expired"),(status=429,description="Operation map busy")))]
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
    match state.speech.cancel(&agent, &session, operation) {
        Ok(()) => no_store(StatusCode::NO_CONTENT.into_response()),
        Err(e) => error(e),
    }
}
