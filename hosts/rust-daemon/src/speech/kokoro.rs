//! A single on-demand CPU session, shared by previews and saved replies.
pub(super) mod assets;

use super::{
    assets::Asset,
    local::{keep_warm, Model, VoicePack, Worker},
};
use anima_core::CancelSignal;
use anima_model_adapters::KokoroEngine;
use anima_service_adapters::{
    SpeechAudio, SpeechAvailability, SpeechError, SpeechPort, SpeechText,
};
use serde::Deserialize;
use std::{path::PathBuf, sync::Arc, time::Instant};
use utoipa::ToSchema;

#[derive(Clone, Copy, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub(crate) enum KokoroVoice {
    AfHeart,
    AmMichael,
    BfEmma,
    BmGeorge,
}

impl KokoroVoice {
    fn asset(self) -> Asset {
        match self {
            Self::AfHeart => assets::HEART,
            Self::AmMichael => assets::MICHAEL,
            Self::BfEmma => assets::EMMA,
            Self::BmGeorge => assets::GEORGE,
        }
    }
}

pub(super) struct Kokoro {
    pub(super) pack: VoicePack,
    session: Worker<KokoroEngine>,
}

impl Kokoro {
    pub(super) fn new(directory: PathBuf) -> Self {
        Self {
            pack: VoicePack::new(Model::Kokoro, directory),
            session: Arc::default(),
        }
    }

    pub(super) fn port(self: &Arc<Self>, voice: KokoroVoice) -> Arc<dyn SpeechPort> {
        Arc::new(LocalSpeech {
            model: self.clone(),
            voice,
        })
    }

    fn load(&self) -> Result<KokoroEngine, SpeechError> {
        let read = |asset: Asset| {
            asset
                .read(&self.pack.directory)
                .map_err(|_| SpeechError::Unavailable)
        };
        KokoroEngine::new(&read(assets::MODEL)?, &read(assets::TOKENIZER)?)
    }
}

struct LocalSpeech {
    model: Arc<Kokoro>,
    voice: KokoroVoice,
}

#[async_trait::async_trait]
impl SpeechPort for LocalSpeech {
    fn availability(&self) -> SpeechAvailability {
        SpeechAvailability::Available
    }

    async fn synthesize(
        &self,
        text: SpeechText,
        cancel: CancelSignal,
        deadline: Instant,
    ) -> Result<SpeechAudio, SpeechError> {
        // The physical lease follows blocking inference even if its HTTP owner goes away.
        let model = self.model.clone();
        let mut slot = model
            .session
            .clone()
            .try_lock_owned()
            .map_err(|_| SpeechError::Busy)?;
        let voice = self.voice;
        let worker_cancel = cancel.clone();
        let task = tokio::task::spawn_blocking(move || {
            if worker_cancel.is_cancelled() {
                return Err(SpeechError::Cancelled);
            }
            let styles = voice
                .asset()
                .read(&model.pack.directory)
                .map_err(|_| SpeechError::Unavailable)?;
            if slot.is_none() {
                *slot = Some((Instant::now(), model.load()?));
            }
            let (_, engine) = slot.as_mut().ok_or(SpeechError::Unavailable)?;
            let audio = engine.synthesize(
                &text,
                &styles,
                matches!(voice, KokoroVoice::BfEmma | KokoroVoice::BmGeorge),
                &worker_cancel,
                deadline,
            );
            keep_warm(&model.session, &mut slot);
            audio
        });
        tokio::select! {
            biased;
            () = cancel.cancelled() => Err(SpeechError::Cancelled),
            () = tokio::time::sleep_until(deadline.into()) => Err(SpeechError::TimedOut),
            result = task => result.map_err(|_| SpeechError::Failed)?,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[tokio::test]
    async fn voices_share_one_physical_worker_and_cancel_before_loading_assets() {
        let directory = tempfile::tempdir().unwrap();
        let model = Arc::new(Kokoro::new(directory.path().to_owned()));
        let voice = model.port(KokoroVoice::BfEmma);
        let say = |cancel| {
            voice.synthesize(
                SpeechText::new("Hello".into()).unwrap(),
                cancel,
                Instant::now() + Duration::from_secs(5),
            )
        };
        let owner = model.session.lock().await;
        assert!(matches!(
            say(CancelSignal::new()).await,
            Err(SpeechError::Busy)
        ));
        drop(owner);
        let cancel = CancelSignal::new();
        cancel.cancel();
        assert!(matches!(say(cancel).await, Err(SpeechError::Cancelled)));
        assert!(model.session.lock().await.is_none());
    }
}
