//! One model lease, including during warm-up. An interrupted reply closes its own
//! native response stream so the next utterance can reuse the loaded weights.
mod events;
mod worker;

use super::{audio, keep_warm, Cached, Ming, MingVoice, VoicePackState};
use anima_core::CancelSignal;
use anima_service_adapters::{SpeechError, SpeechText};
use axum::body::Bytes;
use serde_json::json;
use std::{sync::Arc, time::Instant};
use tokio::sync::mpsc;
pub(super) use worker::Worker as Session;

enum Turn {
    Warm,
    Speak(MingVoice, SpeechText, mpsc::Sender<Bytes>),
}

impl Turn {
    async fn closed(&self) {
        match self {
            Self::Warm => std::future::pending().await,
            Self::Speak(_, _, output) => output.closed().await,
        }
    }
}

impl Ming {
    pub(in crate::speech) async fn warm(
        self: &Arc<Self>,
        cancel: CancelSignal,
        deadline: Instant,
    ) -> Result<(), SpeechError> {
        self.turn(Turn::Warm, cancel, deadline).await
    }

    pub(in crate::speech) async fn stream(
        self: &Arc<Self>,
        voice: MingVoice,
        text: SpeechText,
        cancel: CancelSignal,
        deadline: Instant,
        pcm: mpsc::Sender<Bytes>,
    ) -> Result<(), SpeechError> {
        self.turn(Turn::Speak(voice, text, pcm), cancel, deadline)
            .await
    }

    async fn turn(
        &self,
        turn: Turn,
        cancel: CancelSignal,
        deadline: Instant,
    ) -> Result<(), SpeechError> {
        let interrupted = async {
            tokio::select! {
                biased;
                () = cancel.cancelled() => SpeechError::Cancelled,
                () = turn.closed() => SpeechError::Cancelled,
                () = tokio::time::sleep_until(deadline.into()) => SpeechError::TimedOut,
            }
        };
        tokio::pin!(interrupted);
        // A live reply can join an in-progress warm-up. Never queue it behind
        // another live reply or a saved playback request.
        let gate = tokio::select! {
            biased;
            reason = &mut interrupted => return Err(reason),
            guard = self.warming.lock() => guard,
        };
        if Instant::now() >= deadline {
            return Err(SpeechError::TimedOut);
        }
        let mut slot = self.worker.try_lock().map_err(|_| SpeechError::Busy)?;
        let _warming = matches!(turn, Turn::Warm).then_some(gate);
        let mut worker = match slot.take() {
            Some((_, Cached::Talk(session))) if session.alive() => Some(session),
            Some((_, Cached::Offline(runtime))) => {
                tokio::task::spawn_blocking(move || drop(runtime));
                None
            }
            _ => None,
        };
        let run = async {
            let cold = worker.is_none();
            if cold {
                worker = Some(Session::start(&self.pack).await?);
            } else if self.pack.status().await.status != VoicePackState::Ready {
                return Err(SpeechError::Unavailable);
            }
            let session = worker.as_ref().ok_or(SpeechError::Failed)?;
            match &turn {
                Turn::Warm if !cold && session.loaded().await? => Ok(()),
                Turn::Warm => speak(session, MingVoice::UsEmma, "Ready.", None).await,
                Turn::Speak(voice, text, pcm) => {
                    speak(session, *voice, text.as_str(), Some(pcm)).await
                }
            }
        };
        let result = tokio::select! {
            biased;
            reason = &mut interrupted => Err(reason),
            result = run => result,
        };
        if let Some(session) = worker {
            if matches!(result, Ok(()) | Err(SpeechError::Cancelled)) && session.alive() {
                *slot = Some((Instant::now(), Cached::Talk(session)));
                keep_warm(&self.worker, &mut slot);
            } else {
                session.stop().await;
            }
        }
        result
    }
}

async fn speak(
    session: &Session,
    voice: MingVoice,
    text: &str,
    output: Option<&mpsc::Sender<Bytes>>,
) -> Result<(), SpeechError> {
    let mut budget = events::Budget::new();
    for input in audio::fragments(text)? {
        let response = session
            .request()
            .await?
            .header("accept", "text/event-stream")
            .json(&json!({
                "model": session.id,
                "input": input,
                "response_format": "pcm",
                "stream_format": "sse",
                "options": {"template_name": "ip", "voice_id": voice, "language": "en"}
            }))
            .send()
            .await
            .map_err(|_| SpeechError::Failed)?;
        worker::validate(&response, "text/event-stream")?;
        budget.read(response, output).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
