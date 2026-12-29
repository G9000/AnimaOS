//! A shared Ming lease for the offline CLI and conversational streaming worker.
pub(super) mod assets;
mod audio;
mod runtime;
mod stream;

use super::local::{keep_warm, Model, VoicePack, VoicePackState, Worker};
use anima_core::CancelSignal;
use anima_service_adapters::{
    SpeechAudio, SpeechAvailability, SpeechError, SpeechPort, SpeechText,
};
use serde::{Deserialize, Serialize};
use std::{path::PathBuf, sync::Arc, time::Instant};
use utoipa::ToSchema;

#[derive(Clone, Copy, Deserialize, Serialize, ToSchema)]
pub(crate) enum MingVoice {
    #[serde(rename = "US_Emma")]
    UsEmma,
    #[serde(rename = "US_James")]
    UsJames,
    #[serde(rename = "UK_George")]
    UkGeorge,
    #[serde(rename = "UK_Charlotte")]
    UkCharlotte,
}

pub(super) struct Ming {
    pub(super) pack: VoicePack,
    worker: Worker<Cached>,
    warming: tokio::sync::Mutex<()>,
}

enum Cached {
    Offline(runtime::Runtime),
    Talk(stream::Session),
}

impl Ming {
    pub(super) fn new(directory: PathBuf) -> Self {
        Self {
            pack: VoicePack::new(Model::Ming, directory),
            worker: Arc::default(),
            warming: tokio::sync::Mutex::new(()),
        }
    }

    pub(super) fn port(self: &Arc<Self>, voice: MingVoice) -> Arc<dyn SpeechPort> {
        Arc::new(MingSpeech {
            model: self.clone(),
            voice,
        })
    }

    async fn run(
        &self,
        slot: &mut Option<(Instant, Cached)>,
        voice: MingVoice,
        text: SpeechText,
        cancel: CancelSignal,
        deadline: Instant,
    ) -> Result<SpeechAudio, SpeechError> {
        if cancel.is_cancelled() {
            return Err(SpeechError::Cancelled);
        }
        if self.pack.status().await.status != VoicePackState::Ready {
            return Err(SpeechError::Unavailable);
        }
        let [weights, archive] = assets::pack() else {
            return Err(SpeechError::Unavailable);
        };
        let directory = self.pack.directory.clone();
        let model = weights.path(&directory);
        let cached = match slot.take() {
            Some((_, Cached::Offline(runtime))) => Some(runtime),
            Some((_, Cached::Talk(session))) => {
                session.stop().await;
                None
            }
            None => None,
        };
        let (runtime, work, count) = tokio::task::spawn_blocking(move || {
            let work =
                runtime::Scratch::new("anima-ming-").map_err(|_| SpeechError::Unavailable)?;
            let count = audio::write_requests(&work.directory, &text, voice)?;
            let runtime = match cached.filter(runtime::Runtime::intact) {
                Some(runtime) => runtime,
                None => {
                    let bytes = archive
                        .read(&directory)
                        .map_err(|_| SpeechError::Unavailable)?;
                    runtime::Runtime::prepare(&bytes, archive.name.ends_with(".zip"))
                        .map_err(|_| SpeechError::Unavailable)?
                }
            };
            Ok((runtime, work, count))
        })
        .await
        .map_err(|_| SpeechError::Failed)??;
        let mut command = runtime.command(&model, &work.directory);
        *slot = Some((Instant::now(), Cached::Offline(runtime)));
        if cancel.is_cancelled() {
            return Err(SpeechError::Cancelled);
        }
        if Instant::now() >= deadline {
            return Err(SpeechError::TimedOut);
        }
        let mut child = command.spawn().map_err(|_| SpeechError::Unavailable)?;
        let stop = tokio::select! {
            biased;
            () = cancel.cancelled() => Some(SpeechError::Cancelled),
            () = tokio::time::sleep_until(deadline.into()) => Some(SpeechError::TimedOut),
            result = child.wait() => {
                if !result.map_err(|_| SpeechError::Failed)?.success() {
                    return Err(SpeechError::Failed);
                }
                None
            }
        };
        if let Some(reason) = stop {
            let _ = child.kill().await;
            return Err(reason);
        }
        tokio::task::spawn_blocking(move || audio::read_audio(&work.directory, count))
            .await
            .map_err(|_| SpeechError::Failed)?
    }
}

struct MingSpeech {
    model: Arc<Ming>,
    voice: MingVoice,
}

#[async_trait::async_trait]
impl SpeechPort for MingSpeech {
    fn availability(&self) -> SpeechAvailability {
        if assets::pack().is_empty() {
            SpeechAvailability::Unavailable
        } else {
            SpeechAvailability::Available
        }
    }

    async fn synthesize(
        &self,
        text: SpeechText,
        cancel: CancelSignal,
        deadline: Instant,
    ) -> Result<SpeechAudio, SpeechError> {
        let mut lease = self
            .model
            .worker
            .clone()
            .try_lock_owned()
            .map_err(|_| SpeechError::Busy)?;
        let model = self.model.clone();
        let voice = self.voice;
        // Even if HTTP stops listening, retain the lease until the child has exited.
        tokio::spawn(async move {
            let result = model.run(&mut lease, voice, text, cancel, deadline).await;
            keep_warm(&model.worker, &mut lease);
            result
        })
        .await
        .map_err(|_| SpeechError::Failed)?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[tokio::test]
    async fn cancelled_and_concurrent_requests_never_start_a_second_worker() {
        let temp = tempfile::tempdir().unwrap();
        let model = Arc::new(Ming::new(temp.path().into()));
        let port = model.port(MingVoice::UkGeorge);
        let say = |cancel| {
            port.synthesize(
                SpeechText::new("Hi".into()).unwrap(),
                cancel,
                Instant::now() + Duration::from_secs(5),
            )
        };
        let owner = model.worker.lock().await;
        assert!(matches!(
            say(CancelSignal::new()).await,
            Err(SpeechError::Busy)
        ));
        drop(owner);
        let cancel = CancelSignal::new();
        cancel.cancel();
        assert!(matches!(say(cancel).await, Err(SpeechError::Cancelled)));
        assert_eq!(std::fs::read_dir(temp.path()).unwrap().count(), 0);
    }
}
