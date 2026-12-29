use super::{
    check_scope, local::LocalVoice, speech_error, spoken, ActiveOperation, AwaitOwner,
    ServiceError, Source, SpeechService, MING_BUDGET,
};
use crate::app::SharedDaemonState;
use anima_core::CancelSignal;
use anima_service_adapters::{SpeechText, MAX_SPEECH_DURATION_MS};
use axum::body::Bytes;
use base64::{engine::general_purpose::STANDARD, Engine};
use futures::{stream, Stream};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{future::Future, time::Instant};
use tokio::{sync::mpsc, task::JoinHandle};
use utoipa::ToSchema;

const MAX_CHUNK: usize = 64 * 1024;

#[derive(Clone, Copy, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub(crate) enum BrowserVoice {
    Browser,
}

#[derive(Clone, Copy, Deserialize, ToSchema)]
#[serde(untagged)]
pub(crate) enum TalkVoice {
    Local(LocalVoice),
    Browser(BrowserVoice),
}

#[derive(Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum TalkFrame {
    Start {
        text: String,
        sample_rate: Option<usize>,
    },
    Audio {
        pcm: String,
    },
    Done {
        bytes: usize,
    },
    Error,
}

struct Playback {
    service: SpeechService,
    state: SharedDaemonState,
    active: ActiveOperation,
    _owner: AwaitOwner,
    source: Source,
    deadline: Instant,
    producer: JoinHandle<Result<(), ServiceError>>,
    input: mpsc::Receiver<Bytes>,
    first: Option<TalkFrame>,
    bytes: usize,
    limit: usize,
}

async fn bounded<T>(
    cancel: &CancelSignal,
    deadline: Instant,
    task: impl Future<Output = Result<T, ServiceError>>,
) -> Result<T, ServiceError> {
    tokio::select! { biased;
        () = cancel.cancelled() => Err(ServiceError::Cancelled),
        () = tokio::time::sleep_until(deadline.into()) => Err(ServiceError::TimedOut),
        result = task => result,
    }
}

impl SpeechService {
    pub(crate) async fn warm_ming(
        &self,
        state: SharedDaemonState,
        agent: String,
        session: String,
        operation: uuid::Uuid,
    ) -> Result<(), ServiceError> {
        let models = self.models.as_ref().ok_or(ServiceError::Unavailable)?;
        let active = self.admit(Self::key(&agent, &session, operation))?;
        let _owner = AwaitOwner(active.cancel.clone());
        let deadline = Instant::now() + MING_BUDGET;
        bounded(&active.cancel, deadline, async {
            check_scope(&*state.read().await, &agent, &session)?;
            models
                .ming
                .warm(active.cancel.clone(), deadline)
                .await
                .map_err(speech_error)?;
            check_scope(&*state.read().await, &agent, &session)
        })
        .await
    }

    pub(crate) async fn talk(
        &self,
        state: SharedDaemonState,
        agent: String,
        session: String,
        operation: uuid::Uuid,
        message: String,
        expected: [u8; 32],
        voice: TalkVoice,
    ) -> Result<impl Stream<Item = TalkFrame> + Send + 'static, ServiceError> {
        let rate = match voice {
            TalkVoice::Local(LocalVoice::Ming(_)) => Some(44_100),
            TalkVoice::Local(LocalVoice::Kokoro(_)) => Some(24_000),
            TalkVoice::Browser(_) => None,
        };
        if rate.is_some() && self.models.is_none() {
            return Err(ServiceError::Unavailable);
        }
        let deadline = Instant::now()
            + if rate == Some(44_100) {
                MING_BUDGET
            } else {
                self.budget
            };
        let active = self.admit(Self::key(&agent, &session, operation))?;
        let owner = AwaitOwner(active.cancel.clone());
        let source = bounded(
            &active.cancel,
            deadline,
            Self::saved_reply(&state, &agent, &session, &message, |text| {
                <[u8; 32]>::from(Sha256::digest(text.as_bytes())) == expected
            }),
        )
        .await?;
        let text = spoken::reply(&source.record.message.content.text);
        let speech = SpeechText::new(text.clone()).map_err(speech_error)?;
        let (output, input) = mpsc::channel(3);
        let service = self.clone();
        let cancel = active.cancel.clone();
        let producer = tokio::spawn(async move {
            let TalkVoice::Local(local) = voice else {
                return Ok(());
            };
            let models = service.models.ok_or(ServiceError::Unavailable)?;
            if let LocalVoice::Ming(voice) = local {
                // The worker handles cancellation and returns its warm lease for the next turn.
                return models
                    .ming
                    .stream(voice, speech, cancel, deadline, output)
                    .await
                    .map_err(speech_error);
            }
            bounded(&cancel, deadline, async {
                let wav = models
                    .port(local)
                    .synthesize(speech, cancel.clone(), deadline)
                    .await
                    .map_err(speech_error)?;
                let pcm = wav.wav_bytes().get(44..).ok_or(ServiceError::Failed)?;
                for chunk in pcm.chunks(MAX_CHUNK) {
                    output
                        .send(Bytes::copy_from_slice(chunk))
                        .await
                        .map_err(|_| ServiceError::Cancelled)?;
                }
                Ok(())
            })
            .await
        });
        let playback = Playback {
            service: self.clone(),
            state,
            active,
            _owner: owner,
            source,
            deadline,
            producer,
            input,
            first: Some(TalkFrame::Start {
                text,
                sample_rate: rate,
            }),
            bytes: 0,
            limit: rate.unwrap_or_default() * 2 * (MAX_SPEECH_DURATION_MS as usize / 1000),
        };
        Ok(stream::unfold(Some(playback), |next| async move {
            let mut playback = next?;
            let cancel = playback.active.cancel.clone();
            let frame = bounded(&cancel, playback.deadline, playback.next())
                .await
                .unwrap_or(TalkFrame::Error);
            let more = !matches!(frame, TalkFrame::Done { .. } | TalkFrame::Error);
            Some((frame, more.then_some(playback)))
        }))
    }
}

impl Playback {
    async fn next(&mut self) -> Result<TalkFrame, ServiceError> {
        let frame = if let Some(start) = self.first.take() {
            start
        } else if let Some(bytes) = self.input.recv().await {
            if bytes.is_empty()
                || bytes.len() > MAX_CHUNK
                || !bytes.len().is_multiple_of(2)
                || self.bytes + bytes.len() > self.limit
            {
                return Err(ServiceError::Failed);
            }
            self.bytes += bytes.len();
            TalkFrame::Audio {
                pcm: STANDARD.encode(bytes),
            }
        } else {
            (&mut self.producer)
                .await
                .map_err(|_| ServiceError::Failed)??;
            if self.limit != 0 && self.bytes == 0 {
                return Err(ServiceError::Failed);
            }
            TalkFrame::Done { bytes: self.bytes }
        };
        let key = &self.active.key;
        self.service
            .revalidate(
                &self.state,
                &key.agent,
                &key.session,
                &self.source.record.message.id,
                &self.source,
                &self.active.cancel,
                self.deadline,
            )
            .await?;
        Ok(frame)
    }
}
