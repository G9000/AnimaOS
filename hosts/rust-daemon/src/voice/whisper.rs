use crate::speech::{
    assets::Asset,
    local::{keep_warm, PackSpec, VoicePack, VoicePackState, VoicePackStatus, Worker},
    ServiceError,
};
use anima_core::CancelSignal;
use anima_model_adapters::{WhisperEngine, WhisperLanguage};
use anima_service_adapters::audio_content::{
    TranscriptionAvailability, TranscriptionError, WavAudio,
};
use std::{path::PathBuf, sync::Arc, time::Instant};

const WEIGHTS: Asset = Asset {
    source: "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1",
    name: "ggml-base-q8_0.bin",
    size: 81_768_585,
    digest: "c577b9a86e7e048a0b7eada054f4dd79a56bbfa911fbdacf900ac5b567cbb7d9",
};
const DETECTOR: Asset = Asset {
    source: "https://huggingface.co/ggml-org/whisper-vad/resolve/9ffd54a1e1ee413ddf265af9913beaf518d1639b",
    name: "ggml-silero-v6.2.0.bin",
    size: 885_098,
    digest: "2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987",
};
pub(super) const PACK: PackSpec = PackSpec {
    name: "whisper-base",
    files: &[WEIGHTS, DETECTOR],
};

pub(super) struct Whisper {
    pack: Option<VoicePack>,
    worker: Worker<WhisperEngine>,
}

impl Whisper {
    pub(super) fn new(root: Option<PathBuf>) -> Self {
        Self {
            pack: root.map(|root| VoicePack::from_spec(PACK, root.join("whisper-base-q8_0"))),
            worker: Arc::default(),
        }
    }

    pub(super) async fn status(&self) -> VoicePackStatus {
        match &self.pack {
            Some(pack) => pack.status().await,
            None => PACK.unavailable(),
        }
    }

    pub(super) async fn availability(&self) -> TranscriptionAvailability {
        match self.status().await.status {
            VoicePackState::Ready => return TranscriptionAvailability::Available,
            VoicePackState::NotInstalled => {}
            _ => return TranscriptionAvailability::Unavailable,
        }
        let Some(pack) = &self.pack else {
            return TranscriptionAvailability::Unavailable;
        };
        // A broken installation must never look like a first-time browser fallback.
        for file in PACK.files {
            match tokio::fs::symlink_metadata(file.path(&pack.directory)).await {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                _ => return TranscriptionAvailability::Unavailable,
            }
        }
        TranscriptionAvailability::Disabled
    }

    pub(super) async fn install(&self) -> Result<VoicePackStatus, ServiceError> {
        let pack = self.pack.as_ref().ok_or(ServiceError::Unavailable)?;
        pack.install().await
    }

    fn load(&self) -> Result<WhisperEngine, TranscriptionError> {
        let root = &self
            .pack
            .as_ref()
            .ok_or(TranscriptionError::Unavailable)?
            .directory;
        let weights = WEIGHTS
            .read(root)
            .map_err(|_| TranscriptionError::Unavailable)?;
        if !DETECTOR.verify(root) {
            return Err(TranscriptionError::Unavailable);
        }
        WhisperEngine::new(&weights, &DETECTOR.path(root))
    }

    pub(super) async fn run(
        self: &Arc<Self>,
        recording: Option<(WavAudio, Option<WhisperLanguage>)>,
        cancel: CancelSignal,
        deadline: Instant,
    ) -> Result<String, TranscriptionError> {
        if self.availability().await != TranscriptionAvailability::Available {
            return Err(TranscriptionError::Unavailable);
        }
        let model = self.clone();
        let mut slot = self
            .worker
            .clone()
            .try_lock_owned()
            .map_err(|_| TranscriptionError::Busy)?;
        // Keep the physical lease until the CPU call exits, even if the HTTP request is lost.
        tokio::task::spawn_blocking(move || {
            if cancel.is_cancelled() {
                return Err(TranscriptionError::Cancelled);
            }
            if Instant::now() >= deadline {
                return Err(TranscriptionError::TimedOut);
            }
            if slot.is_none() {
                *slot = Some((Instant::now(), model.load()?));
            }
            let (_, engine) = slot.as_mut().ok_or(TranscriptionError::Unavailable)?;
            let result = match recording {
                Some((audio, language)) => engine.transcribe(&audio, language, &cancel, deadline),
                None => Ok(String::new()),
            };
            keep_warm(&model.worker, &mut slot);
            result
        })
        .await
        .map_err(|_| TranscriptionError::Failed)?
    }
}
