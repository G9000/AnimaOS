//! Explicit, ephemeral owner draft operations. No operation payload is persisted.
mod whisper;

use crate::speech::local::{VoicePackState, VoicePackStatus};
use crate::{
    app::SharedDaemonState,
    attachments::{
        documents::{
            admission::{read_source_with_slots, SourceReader},
            source_read::shared_read_slots,
            worker::WorkerFailure,
        },
        files::read_attachment_bytes,
        AttachmentKind, AttachmentRecord,
    },
    sessions::{SessionKind, SessionOrigin},
};
use anima_core::CancelSignal;
use anima_model_adapters::{LocalTranscriptionAdapter, WhisperLanguage};
use anima_service_adapters::audio_content::{
    validate_transcript_text, AudioValidationError, TranscriptionAvailability, TranscriptionError,
    TranscriptionPort, WavAudio,
};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

const MAX_OPERATIONS: usize = 64;
const MAX_ACTIVE: usize = 2;
const TOMBSTONE_TTL: Duration = Duration::from_secs(300);
const OPERATION_BUDGET: Duration = Duration::from_secs(45);

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct OperationKey {
    agent: String,
    session: String,
    operation: uuid::Uuid,
}
struct Entry {
    cancel: CancelSignal,
    terminal: Option<Instant>,
}
type Operations = Arc<Mutex<HashMap<OperationKey, Entry>>>;

pub(crate) enum VoiceSource {
    Attachment(String),
    Microphone(MicrophoneInput),
}

pub(crate) struct MicrophoneInput {
    pub(crate) body: axum::body::Body,
    pub(crate) language: Option<WhisperLanguage>,
}

#[derive(Clone)]
enum Backend {
    Configured {
        availability: TranscriptionAvailability,
        port: Option<Arc<dyn TranscriptionPort>>,
    },
    FasterWhisper(Option<Arc<LocalTranscriptionAdapter>>),
    Whisper(Arc<whisper::Whisper>),
}

#[derive(Clone)]
pub(crate) struct VoiceService {
    backend: Backend,
    pub(crate) local: bool,
    operations: Operations,
    reader: SourceReader,
    read_slots: Arc<tokio::sync::Semaphore>,
    budget: Duration,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum VoiceError {
    NotFound,
    Duplicate,
    Busy,
    Unavailable,
    Cancelled,
    TimedOut,
    InvalidSource,
    InvalidAudio,
    NoSpeech,
    AudioTooLarge,
    Failed,
}

/// Retained by the owned operation task, never by the HTTP future alone.
struct ActiveOperation {
    operations: Operations,
    key: OperationKey,
    cancel: CancelSignal,
}
impl Drop for ActiveOperation {
    fn drop(&mut self) {
        let mut map = self.operations.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = map.get_mut(&self.key) {
            entry.terminal = Some(Instant::now());
        }
    }
}
/// A lost HTTP await requests local cancellation; it cannot release active work.
struct AwaitOwner(CancelSignal);
impl Drop for AwaitOwner {
    fn drop(&mut self) {
        self.0.cancel();
    }
}

fn prune(map: &mut HashMap<OperationKey, Entry>, now: Instant) {
    map.retain(|_, entry| {
        entry
            .terminal
            .is_none_or(|at| now.saturating_duration_since(at) < TOMBSTONE_TTL)
    });
}
fn make_room(map: &mut HashMap<OperationKey, Entry>) -> Result<(), VoiceError> {
    if map.len() < MAX_OPERATIONS {
        return Ok(());
    }
    let oldest = map
        .iter()
        .filter_map(|(key, entry)| entry.terminal.map(|at| (key.clone(), at)))
        .min_by_key(|(_, at)| *at)
        .map(|(key, _)| key);
    match oldest {
        Some(key) => {
            map.remove(&key);
            Ok(())
        }
        None => Err(VoiceError::Busy),
    }
}

impl VoiceService {
    /// Covers body and scope waits without cutting off the45s operation budget.
    pub(crate) fn request_timeout(&self) -> Duration {
        self.budget.saturating_add(Duration::from_secs(1))
    }
    pub(crate) fn disabled() -> Self {
        Self::configured(TranscriptionAvailability::Disabled, None)
    }
    pub(crate) fn configured(
        availability: TranscriptionAvailability,
        port: Option<Arc<dyn TranscriptionPort>>,
    ) -> Self {
        Self::new(Backend::Configured { availability, port })
    }
    fn new(backend: Backend) -> Self {
        Self {
            local: !matches!(backend, Backend::Configured { .. }),
            backend,
            operations: Arc::new(Mutex::new(HashMap::new())),
            reader: Arc::new(read_attachment_bytes),
            read_slots: shared_read_slots(),
            budget: OPERATION_BUDGET,
        }
    }
    pub(crate) fn configured_local(adapter: Option<LocalTranscriptionAdapter>) -> Self {
        Self::new(Backend::FasterWhisper(adapter.map(Arc::new)))
    }

    pub(crate) fn with_whisper(root: Option<PathBuf>) -> Self {
        Self::new(Backend::Whisper(Arc::new(whisper::Whisper::new(root))))
    }

    pub(crate) fn model(&self) -> &'static str {
        match self.backend {
            Backend::Whisper(_) => whisper::PACK.name,
            Backend::FasterWhisper(_) => "faster-whisper",
            Backend::Configured { .. } => "whisper-1",
        }
    }

    pub(crate) async fn whisper_status(&self) -> VoicePackStatus {
        match &self.backend {
            Backend::Whisper(model) => model.status().await,
            _ => whisper::PACK.status(VoicePackState::Managed, 0),
        }
    }

    pub(crate) async fn install_whisper(
        &self,
    ) -> Result<VoicePackStatus, crate::speech::ServiceError> {
        match &self.backend {
            Backend::Whisper(model) => model.install().await,
            _ => Err(crate::speech::ServiceError::Unavailable),
        }
    }

    pub(crate) async fn check_local(&self, operation: uuid::Uuid) -> Result<(), VoiceError> {
        let backend = self.backend.clone();
        self.run_operation(
            Self::key("", "", operation),
            move |cancel, deadline| async move {
                match backend {
                    Backend::FasterWhisper(Some(adapter)) => adapter
                        .check_ready(cancel, deadline)
                        .await
                        .map(|()| String::new())
                        .map_err(transcription_error),
                    Backend::Whisper(model) => model
                        .run(None, cancel, deadline)
                        .await
                        .map_err(transcription_error),
                    _ => Err(VoiceError::Unavailable),
                }
            },
        )
        .await
        .map(|_| ())
    }
    pub(crate) async fn availability(&self) -> TranscriptionAvailability {
        match &self.backend {
            Backend::Configured { availability, port } => {
                port.as_ref().map_or(*availability, |p| p.availability())
            }
            Backend::FasterWhisper(adapter) => adapter
                .as_ref()
                .map_or(TranscriptionAvailability::UnsupportedConfiguration, |p| {
                    p.availability()
                }),
            Backend::Whisper(model) => model.availability().await,
        }
    }

    async fn transcribe_audio(
        &self,
        audio: WavAudio,
        language: Option<WhisperLanguage>,
        cancel: &CancelSignal,
        deadline: Instant,
    ) -> Result<String, VoiceError> {
        let text = match &self.backend {
            Backend::Whisper(model) => {
                model
                    .run(Some((audio, language)), cancel.clone(), deadline)
                    .await
            }
            Backend::FasterWhisper(Some(adapter)) => {
                adapter
                    .transcribe_with_language(audio, language, cancel.clone(), deadline)
                    .await
            }
            Backend::Configured {
                port: Some(port), ..
            } if language.is_none() => port.transcribe(audio, cancel.clone(), deadline).await,
            _ => return Err(VoiceError::Unavailable),
        }
        .map_err(transcription_error)?;
        validate_transcript_text(&text).map_err(transcription_error)
    }
    fn key(agent: &str, session: &str, operation: uuid::Uuid) -> OperationKey {
        OperationKey {
            agent: agent.into(),
            session: session.into(),
            operation,
        }
    }
    fn admit(&self, key: OperationKey) -> Result<ActiveOperation, VoiceError> {
        let mut map = self.operations.lock().unwrap_or_else(|e| e.into_inner());
        prune(&mut map, Instant::now());
        if map.contains_key(&key) {
            return Err(VoiceError::Duplicate);
        }
        if map
            .values()
            .filter(|entry| entry.terminal.is_none())
            .count()
            >= MAX_ACTIVE
        {
            return Err(VoiceError::Busy);
        }
        make_room(&mut map)?;
        let cancel = CancelSignal::new();
        map.insert(
            key.clone(),
            Entry {
                cancel: cancel.clone(),
                terminal: None,
            },
        );
        Ok(ActiveOperation {
            operations: Arc::clone(&self.operations),
            key,
            cancel,
        })
    }
    pub(crate) fn cancel(
        &self,
        agent: &str,
        session: &str,
        operation: uuid::Uuid,
    ) -> Result<(), VoiceError> {
        let key = Self::key(agent, session, operation);
        let mut map = self.operations.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        prune(&mut map, now);
        if let Some(entry) = map.get_mut(&key) {
            entry.cancel.cancel();
            return Ok(());
        }
        make_room(&mut map)?;
        let cancel = CancelSignal::new();
        cancel.cancel();
        map.insert(
            key,
            Entry {
                cancel,
                terminal: Some(now),
            },
        );
        Ok(())
    }
    pub(crate) async fn transcribe(
        &self,
        state: SharedDaemonState,
        agent: String,
        session: String,
        operation: uuid::Uuid,
        attachment: String,
    ) -> Result<String, VoiceError> {
        self.run(
            state,
            agent,
            session,
            operation,
            VoiceSource::Attachment(attachment),
        )
        .await
    }

    pub(crate) async fn run(
        &self,
        state: SharedDaemonState,
        agent: String,
        session: String,
        operation: uuid::Uuid,
        source: VoiceSource,
    ) -> Result<String, VoiceError> {
        let key = Self::key(&agent, &session, operation);
        let service = self.clone();
        self.run_operation(key, move |cancel, deadline| async move {
            match source {
                VoiceSource::Attachment(id) => {
                    service
                        .perform(&state, &agent, &session, &id, &cancel, deadline)
                        .await
                }
                VoiceSource::Microphone(body) => {
                    service
                        .dictate(&state, &agent, &session, body, &cancel, deadline)
                        .await
                }
            }
        })
        .await
    }

    pub(crate) async fn preview(
        &self,
        operation: uuid::Uuid,
        body: MicrophoneInput,
    ) -> Result<String, VoiceError> {
        let service = self.clone();
        // Empty identifiers are outside the valid chat scope namespace.
        self.run_operation(
            Self::key("", "", operation),
            move |cancel, deadline| async move {
                service.transcribe_microphone(body, &cancel, deadline).await
            },
        )
        .await
    }

    pub(crate) fn cancel_preview(&self, operation: uuid::Uuid) -> Result<(), VoiceError> {
        self.cancel("", "", operation)
    }

    async fn run_operation<F, Work>(&self, key: OperationKey, work: F) -> Result<String, VoiceError>
    where
        F: FnOnce(CancelSignal, Instant) -> Work + Send + 'static,
        Work: std::future::Future<Output = Result<String, VoiceError>> + Send,
    {
        let deadline = Instant::now() + self.budget;
        // Admission precedes every file or provider await and survives lost clients.
        let active = self.admit(key)?;
        let await_owner = AwaitOwner(active.cancel.clone());
        let task = tokio::spawn(async move {
            let cancel = active.cancel.clone();
            let result = tokio::select! { biased;
                () = cancel.cancelled() => Err(VoiceError::Cancelled),
                () = tokio::time::sleep_until(tokio::time::Instant::from_std(deadline)) => Err(VoiceError::TimedOut),
                result = work(cancel.clone(), deadline) => result,
            };
            // Linearize known cancellation against publication under the same map lock.
            let mut map = active.operations.lock().unwrap_or_else(|e| e.into_inner());
            let result = if cancel.is_cancelled() {
                Err(VoiceError::Cancelled)
            } else if Instant::now() >= deadline {
                Err(VoiceError::TimedOut)
            } else {
                result
            };
            if let Some(entry) = map.get_mut(&active.key) {
                entry.terminal = Some(Instant::now());
            }
            drop(map);
            drop(active);
            result
        });
        let result = task.await.map_err(|_| VoiceError::Failed)?;
        drop(await_owner);
        result
    }
    async fn dictate(
        &self,
        state: &SharedDaemonState,
        agent: &str,
        session: &str,
        body: MicrophoneInput,
        cancel: &CancelSignal,
        deadline: Instant,
    ) -> Result<String, VoiceError> {
        let scope = |guard: &crate::state::DaemonState| {
            check_scope(guard, agent, session)?;
            let chat = guard
                .sessions
                .get(agent, session)
                .ok_or(VoiceError::NotFound)?;
            Ok((
                chat.created_at_ms,
                chat.clear_generation,
                guard.workspace.as_ref().map(|w| w.root_path.clone()),
            ))
        };
        let initial = scope(&*state.read().await)?;
        let text = self.transcribe_microphone(body, cancel, deadline).await?;
        if scope(&*state.read().await)? != initial {
            return Err(VoiceError::NotFound);
        }
        Ok(text)
    }

    async fn transcribe_microphone(
        &self,
        input: MicrophoneInput,
        cancel: &CancelSignal,
        deadline: Instant,
    ) -> Result<String, VoiceError> {
        if !self.local || self.availability().await != TranscriptionAvailability::Available {
            return Err(VoiceError::Unavailable);
        }
        let bytes = axum::body::to_bytes(
            input.body,
            anima_service_adapters::audio_content::MAX_AUDIO_INPUT_BYTES,
        )
        .await
        .map_err(|_| VoiceError::AudioTooLarge)?;
        let audio = parse_wav(bytes.to_vec())?;
        self.transcribe_audio(audio, input.language, cancel, deadline)
            .await
    }

    async fn perform(
        &self,
        state: &SharedDaemonState,
        agent: &str,
        session: &str,
        attachment: &str,
        cancel: &CancelSignal,
        deadline: Instant,
    ) -> Result<String, VoiceError> {
        if self.availability().await != TranscriptionAvailability::Available {
            return Err(VoiceError::Unavailable);
        }
        let (root, created, store) = {
            let guard = state.read().await;
            check_scope(&guard, agent, session)?;
            let root = guard
                .workspace
                .as_ref()
                .ok_or(VoiceError::NotFound)?
                .root_path
                .clone();
            (
                root,
                guard
                    .sessions
                    .get(agent, session)
                    .ok_or(VoiceError::NotFound)?
                    .created_at_ms,
                guard.history.store(),
            )
        };
        let record = store
            .get_attachment(agent, attachment)
            .await
            .map_err(|_| VoiceError::Unavailable)?
            .filter(|r| r.id == attachment && r.agent_id == agent && r.session_id == session)
            .ok_or(VoiceError::NotFound)?;
        if record.kind != AttachmentKind::Audio || record.mime != "audio/wav" {
            return Err(VoiceError::InvalidSource);
        }
        let bytes = self
            .read(root.clone(), record.clone(), cancel, deadline)
            .await?;
        let audio = parse_wav(bytes)?;
        if store
            .get_attachment(agent, attachment)
            .await
            .map_err(|_| VoiceError::Unavailable)?
            .as_ref()
            != Some(&record)
        {
            return Err(VoiceError::NotFound);
        }
        {
            let guard = state.read().await;
            check_scope(&guard, agent, session)?;
            if guard.workspace.as_ref().map(|w| &w.root_path) != Some(&root)
                || guard.sessions.get(agent, session).map(|s| s.created_at_ms) != Some(created)
            {
                return Err(VoiceError::NotFound);
            }
        }
        if cancel.is_cancelled() {
            return Err(VoiceError::Cancelled);
        }
        if Instant::now() >= deadline {
            return Err(VoiceError::TimedOut);
        }
        let text = self.transcribe_audio(audio, None, cancel, deadline).await?;
        // Recheck the private immutable record and current physical source.
        let current = store
            .get_attachment(agent, attachment)
            .await
            .map_err(|_| VoiceError::Unavailable)?;
        if current.as_ref() != Some(&record) {
            return Err(VoiceError::NotFound);
        }
        drop(
            self.read(root.clone(), record.clone(), cancel, deadline)
                .await?,
        );
        if store
            .get_attachment(agent, attachment)
            .await
            .map_err(|_| VoiceError::Unavailable)?
            .as_ref()
            != Some(&record)
        {
            return Err(VoiceError::NotFound);
        }
        let guard = state.read().await;
        check_scope(&guard, agent, session)?;
        if guard.workspace.as_ref().map(|w| &w.root_path) != Some(&root)
            || guard.sessions.get(agent, session).map(|s| s.created_at_ms) != Some(created)
        {
            return Err(VoiceError::NotFound);
        }
        if cancel.is_cancelled() {
            return Err(VoiceError::Cancelled);
        }
        if Instant::now() >= deadline {
            return Err(VoiceError::TimedOut);
        }
        Ok(text)
    }
    async fn read(
        &self,
        root: PathBuf,
        record: AttachmentRecord,
        cancel: &CancelSignal,
        deadline: Instant,
    ) -> Result<Vec<u8>, VoiceError> {
        read_source_with_slots(
            root,
            record,
            Arc::clone(&self.reader),
            cancel,
            tokio::time::Instant::from_std(deadline),
            Arc::clone(&self.read_slots),
        )
        .await
        .map_err(|error| match error {
            WorkerFailure::Busy => VoiceError::Busy,
            WorkerFailure::Cancelled => VoiceError::Cancelled,
            WorkerFailure::TimedOut => VoiceError::TimedOut,
            _ => VoiceError::NotFound,
        })
    }
}

pub(crate) fn check_scope(
    state: &crate::state::DaemonState,
    agent: &str,
    session: &str,
) -> Result<(), VoiceError> {
    let scoped = state
        .sessions
        .get(agent, session)
        .filter(|s| s.kind == SessionKind::Chat && s.origin == SessionOrigin::Web);
    if !state.agents.contains_key(agent)
        || scoped.is_none()
        || state
            .pending_history_deletions
            .iter()
            .any(|d| d.agent_id == agent && d.session_id.as_ref().is_none_or(|id| id == session))
    {
        return Err(VoiceError::NotFound);
    }
    Ok(())
}
fn parse_wav(bytes: Vec<u8>) -> Result<WavAudio, VoiceError> {
    WavAudio::parse(bytes).map_err(|error| match error {
        AudioValidationError::Unsupported => VoiceError::InvalidSource,
        AudioValidationError::TooLarge => VoiceError::AudioTooLarge,
        AudioValidationError::Malformed | AudioValidationError::TooLong => VoiceError::InvalidAudio,
    })
}

fn transcription_error(error: TranscriptionError) -> VoiceError {
    match error {
        TranscriptionError::Busy => VoiceError::Busy,
        TranscriptionError::NoSpeech => VoiceError::NoSpeech,
        TranscriptionError::Unavailable => VoiceError::Unavailable,
        TranscriptionError::Cancelled => VoiceError::Cancelled,
        TranscriptionError::TimedOut => VoiceError::TimedOut,
        TranscriptionError::InvalidResponse | TranscriptionError::Failed => VoiceError::Failed,
    }
}

#[cfg(test)]
mod tests;
