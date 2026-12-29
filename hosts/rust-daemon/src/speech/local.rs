use super::{
    assets::{self, Asset, Verification},
    kokoro::{self, Kokoro, KokoroVoice},
    ming::{self, Ming, MingVoice},
    ServiceError,
};
use anima_service_adapters::SpeechPort;
use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tokio::sync::Mutex;
use utoipa::ToSchema;

pub(crate) type Worker<T> = Arc<Mutex<Option<(Instant, T)>>>;

// Refresh the idle deadline only after the previous physical operation has ended.
pub(crate) fn keep_warm<T: Send + 'static>(worker: &Worker<T>, slot: &mut Option<(Instant, T)>) {
    let Some((last, _)) = slot else { return };
    let stamp = Instant::now();
    *last = stamp;
    let worker = Arc::downgrade(worker);
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(300)).await;
        if let Some(worker) = worker.upgrade() {
            let mut slot = worker.lock().await;
            if slot.as_ref().is_some_and(|(last, _)| *last == stamp) {
                let retired = slot.take();
                tokio::task::spawn_blocking(move || drop(retired));
            }
        }
    });
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Model {
    Kokoro,
    Ming,
}

#[derive(Clone, Copy, Deserialize, ToSchema)]
#[serde(untagged)]
pub(crate) enum LocalVoice {
    Kokoro(KokoroVoice),
    Ming(MingVoice),
}

impl LocalVoice {
    pub(crate) fn model(self) -> Model {
        match self {
            Self::Kokoro(_) => Model::Kokoro,
            Self::Ming(_) => Model::Ming,
        }
    }
}

pub(crate) struct LocalModels {
    kokoro: Arc<Kokoro>,
    pub(super) ming: Arc<Ming>,
}

impl LocalModels {
    pub(crate) fn new(kokoro: PathBuf, ming: PathBuf) -> Self {
        Self {
            kokoro: Arc::new(Kokoro::new(kokoro)),
            ming: Arc::new(Ming::new(ming)),
        }
    }

    pub(crate) fn pack(&self, model: Model) -> &VoicePack {
        match model {
            Model::Kokoro => &self.kokoro.pack,
            Model::Ming => &self.ming.pack,
        }
    }

    pub(super) fn port(&self, voice: LocalVoice) -> Arc<dyn SpeechPort> {
        match voice {
            LocalVoice::Kokoro(voice) => self.kokoro.port(voice),
            LocalVoice::Ming(voice) => self.ming.port(voice),
        }
    }
}

#[derive(Clone, Copy, Serialize, ToSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum VoicePackState {
    NotInstalled,
    Installing,
    Ready,
    Unavailable,
    Managed,
}

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VoicePackStatus {
    model: &'static str,
    pub(crate) status: VoicePackState,
    download_bytes: usize,
    downloaded_bytes: usize,
}

impl Model {
    pub(super) fn scope(self) -> &'static str {
        match self {
            Self::Ming => "ming",
            Self::Kokoro => "kokoro",
        }
    }

    fn files(self) -> &'static [Asset] {
        match self {
            Self::Kokoro => &kokoro::assets::PACK,
            Self::Ming => ming::assets::pack(),
        }
    }

    fn spec(self) -> PackSpec {
        PackSpec {
            name: match self {
                Self::Kokoro => "Kokoro-82M-v1.0",
                Self::Ming => "Ming-3.0-TTS-0.5B",
            },
            files: self.files(),
        }
    }

    pub(crate) fn unavailable(self) -> VoicePackStatus {
        self.spec().unavailable()
    }
}

#[derive(Clone, Copy)]
pub(crate) struct PackSpec {
    pub(crate) name: &'static str,
    pub(crate) files: &'static [Asset],
}

impl PackSpec {
    fn total(self) -> usize {
        self.files.iter().map(|file| file.size).sum()
    }

    pub(crate) fn status(self, status: VoicePackState, downloaded_bytes: usize) -> VoicePackStatus {
        VoicePackStatus {
            model: self.name,
            status,
            download_bytes: self.total(),
            downloaded_bytes,
        }
    }

    pub(crate) fn unavailable(self) -> VoicePackStatus {
        self.status(VoicePackState::Unavailable, 0)
    }
}

pub(crate) struct VoicePack {
    pub(crate) directory: PathBuf,
    model: PackSpec,
    installing: Mutex<()>,
    received: AtomicUsize,
    verification: Arc<Mutex<Verification>>,
}

impl VoicePack {
    pub(super) fn new(model: Model, directory: PathBuf) -> Self {
        Self::from_spec(model.spec(), directory)
    }

    pub(crate) fn from_spec(model: PackSpec, directory: PathBuf) -> Self {
        Self {
            model,
            directory,
            installing: Mutex::new(()),
            received: AtomicUsize::new(0),
            verification: Arc::default(),
        }
    }

    pub(crate) async fn status(&self) -> VoicePackStatus {
        let model = self.model;
        let files = model.files;
        if files.is_empty() {
            return model.unavailable();
        }
        if self.installing.try_lock().is_err() {
            return model.status(
                VoicePackState::Installing,
                self.received.load(Ordering::Relaxed),
            );
        }
        let root = self.directory.clone();
        let mut verification = self.verification.clone().lock_owned().await;
        match tokio::task::spawn_blocking(move || verification.ready(files, &root)).await {
            Ok(true) => model.status(VoicePackState::Ready, model.total()),
            Ok(false) => model.status(VoicePackState::NotInstalled, 0),
            Err(_) => model.unavailable(),
        }
    }

    pub(crate) async fn install(&self) -> Result<VoicePackStatus, ServiceError> {
        let files = self.model.files;
        if files.is_empty() {
            return Err(ServiceError::Unavailable);
        }
        let _guard = self.installing.try_lock().map_err(|_| ServiceError::Busy)?;
        self.received.store(0, Ordering::Relaxed);
        assets::install(files, &self.directory, &self.received).await?;
        *self.verification.lock().await = Verification::default();
        Ok(self.model.status(VoicePackState::Ready, self.model.total()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn progress_and_installation_locks_are_per_pack() {
        let dir = tempfile::tempdir().unwrap();
        let packs = LocalModels::new(dir.path().join("kokoro"), dir.path().join("ming"));
        for model in [Model::Kokoro, Model::Ming] {
            let pack = packs.pack(model);
            if model.files().is_empty() {
                assert!(matches!(
                    pack.install().await,
                    Err(ServiceError::Unavailable)
                ));
                continue;
            }
            let owner = pack.installing.lock().await;
            pack.received.store(100, Ordering::Relaxed);
            let status = pack.status().await;
            assert!(matches!(status.status, VoicePackState::Installing));
            assert_eq!(status.downloaded_bytes, 100);
            let other = if model == Model::Kokoro {
                Model::Ming
            } else {
                Model::Kokoro
            };
            assert_eq!(packs.pack(other).status().await.downloaded_bytes, 0);
            assert!(matches!(pack.install().await, Err(ServiceError::Busy)));
            drop(owner);
            let status = pack.status().await;
            assert!(matches!(status.status, VoicePackState::NotInstalled));
            assert_eq!(status.downloaded_bytes, 0);
        }
    }
}
