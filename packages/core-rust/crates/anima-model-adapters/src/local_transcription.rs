//! Persistent, local-only faster-whisper worker. Its pipes carry a length-prefixed
//! WAV request with a two-byte language hint, and a length-prefixed UTF-8 reply.
//! Losing a request drops the child and its pipes.
use anima_core::CancelSignal;
use anima_service_adapters::audio_content::{
    validate_transcript_text, TranscriptionAvailability, TranscriptionError, TranscriptionPort,
    WavAudio, MAX_TRANSCRIPT_BYTES,
};
use async_trait::async_trait;
use std::{
    path::PathBuf,
    process::Stdio,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, Command},
    sync::Mutex,
};

const IDLE: Duration = Duration::from_secs(300);

/// Supported microphone language hints. An absent hint lets Whisper detect it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WhisperLanguage([u8; 2]);

impl WhisperLanguage {
    #[cfg(feature = "whisper")]
    pub(super) fn code(&self) -> &str {
        std::str::from_utf8(&self.0).expect("validated ASCII language code")
    }

    pub fn parse(code: &str) -> Option<Self> {
        match code {
            "ar" | "de" | "en" | "es" | "fr" | "hi" | "id" | "it" | "ja" | "ko" | "ms" | "nl"
            | "pl" | "pt" | "ru" | "sv" | "ta" | "th" | "tl" | "tr" | "uk" | "vi" | "zh" => {
                Some(Self(code.as_bytes().try_into().ok()?))
            }
            _ => None,
        }
    }
}

pub struct LocalTranscriptionAdapter {
    python: PathBuf,
    model: PathBuf,
    idle: Arc<Mutex<Option<(Instant, Child)>>>,
}

impl LocalTranscriptionAdapter {
    pub fn new(python: PathBuf, model: PathBuf) -> Result<Self, TranscriptionError> {
        if !python.is_absolute() || !model.is_absolute() {
            return Err(TranscriptionError::Unavailable);
        }
        Ok(Self {
            python,
            model,
            idle: Arc::default(),
        })
    }

    pub async fn check_ready(
        &self,
        cancel: CancelSignal,
        deadline: Instant,
    ) -> Result<(), TranscriptionError> {
        tokio::select! { biased;
            _ = cancel.cancelled() => Err(TranscriptionError::Cancelled),
            _ = tokio::time::sleep_until(deadline.into()) => Err(TranscriptionError::TimedOut),
            result = self.request(None) => result.map(|_| ()),
        }
    }

    pub async fn transcribe_with_language(
        &self,
        audio: WavAudio,
        language: Option<WhisperLanguage>,
        cancel: CancelSignal,
        deadline: Instant,
    ) -> Result<String, TranscriptionError> {
        let text = tokio::select! { biased;
            _ = cancel.cancelled() => return Err(TranscriptionError::Cancelled),
            _ = tokio::time::sleep_until(deadline.into()) => return Err(TranscriptionError::TimedOut),
            result = self.request(Some((audio, language))) => result?,
        };
        // Only the local worker emits an empty frame for a silent clip. Empty
        // cloud responses and malformed text remain invalid provider responses.
        if text.is_empty() {
            return Err(TranscriptionError::NoSpeech);
        }
        validate_transcript_text(&text)
    }

    async fn request(
        &self,
        audio: Option<(WavAudio, Option<WhisperLanguage>)>,
    ) -> Result<String, TranscriptionError> {
        if self.availability() != TranscriptionAvailability::Available {
            return Err(TranscriptionError::Unavailable);
        }
        let mut slot = self.idle.try_lock().map_err(|_| TranscriptionError::Busy)?;
        let cached = match slot.take() {
            Some((_, mut child)) => child
                .try_wait()
                .map_err(|_| TranscriptionError::Failed)?
                .is_none()
                .then_some(child),
            None => None,
        };
        let mut child = match cached {
            Some(child) => child,
            None => {
                let mut child = Command::new(&self.python)
                    .args(["-I", "-B", "-u", "-c", include_str!("whisper_worker.py")])
                    .arg(&self.model)
                    .env("HF_HUB_OFFLINE", "1")
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::null())
                    .kill_on_drop(true)
                    .spawn()
                    .map_err(|_| TranscriptionError::Unavailable)?;
                let stdout = child.stdout.as_mut().ok_or(TranscriptionError::Failed)?;
                if stdout
                    .read_u32_le()
                    .await
                    .map_err(|_| TranscriptionError::Failed)?
                    != 0
                {
                    return Err(TranscriptionError::InvalidResponse);
                }
                child
            }
        };
        let mut text = Vec::new();
        if let Some((audio, language)) = audio {
            let bytes = audio.into_bytes();
            let stdin = child.stdin.as_mut().ok_or(TranscriptionError::Failed)?;
            let io_error = |_| TranscriptionError::Failed;
            stdin
                .write_u32_le(bytes.len() as u32)
                .await
                .map_err(io_error)?;
            let hint = language.map_or([0; 2], |code| code.0);
            stdin.write_all(&hint).await.map_err(io_error)?;
            stdin.write_all(&bytes).await.map_err(io_error)?;
            stdin.flush().await.map_err(io_error)?;
            let stdout = child.stdout.as_mut().ok_or(TranscriptionError::Failed)?;
            let len = stdout.read_u32_le().await.map_err(io_error)? as usize;
            if len > MAX_TRANSCRIPT_BYTES {
                return Err(TranscriptionError::InvalidResponse);
            }
            text.resize(len, 0);
            stdout.read_exact(&mut text).await.map_err(io_error)?;
        }
        let stamp = Instant::now();
        *slot = Some((stamp, child));
        let idle = Arc::downgrade(&self.idle);
        tokio::spawn(async move {
            tokio::time::sleep(IDLE).await;
            if let Some(idle) = idle.upgrade() {
                let mut slot = idle.lock().await;
                if slot.as_ref().is_some_and(|(last, _)| *last == stamp) {
                    slot.take();
                }
            }
        });
        Ok(String::from_utf8(text).map_err(|_| TranscriptionError::InvalidResponse)?)
    }
}

#[async_trait]
impl TranscriptionPort for LocalTranscriptionAdapter {
    fn availability(&self) -> TranscriptionAvailability {
        if self.python.is_file()
            && self.model.join("model.bin").is_file()
            && self.model.join("tokenizer.json").is_file()
        {
            TranscriptionAvailability::Available
        } else {
            TranscriptionAvailability::UnsupportedConfiguration
        }
    }

    async fn transcribe(
        &self,
        audio: WavAudio,
        cancel: CancelSignal,
        deadline: Instant,
    ) -> Result<String, TranscriptionError> {
        self.transcribe_with_language(audio, None, cancel, deadline)
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[ignore = "uses an installed faster-whisper model and a speech sample"]
    async fn local_whisper_reuses_worker_for_two_recordings() {
        let path = |name| PathBuf::from(std::env::var_os(name).expect(name));
        let adapter = LocalTranscriptionAdapter::new(
            path("ANIMAOS_STT_PYTHON"),
            path("ANIMAOS_STT_MODEL_DIR"),
        )
        .unwrap();
        let recording = std::fs::read(path("ANIMAOS_STT_TEST_WAV")).unwrap();
        let mut previous = None;
        for _ in 0..2 {
            let started = Instant::now();
            let text = adapter
                .transcribe(
                    WavAudio::parse(recording.clone()).unwrap(),
                    CancelSignal::new(),
                    started + Duration::from_secs(45),
                )
                .await
                .unwrap();
            let pid = adapter.idle.lock().await.as_ref().unwrap().1.id().unwrap();
            println!(
                "Transcription in {:.2}s: {text}",
                started.elapsed().as_secs_f64()
            );
            if let Some(previous) = previous {
                assert_eq!(previous, (pid, text.clone()));
            }
            previous = Some((pid, text));
        }
    }
}
