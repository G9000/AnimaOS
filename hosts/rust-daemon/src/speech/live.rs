//! The local voice model may propose chat text. Only ordinary web runs execute it.
mod engine;
pub(crate) mod models;
mod protocol;

use super::{check_scope, spoken, ActiveOperation, OperationKey, ServiceError, SpeechService};
use crate::{
    app::SharedDaemonState,
    runs::{RunSource, RunStatus},
};
use futures::{stream, Stream, StreamExt};
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct LiveStart {
    pub(crate) consent: bool,
    #[serde(default)]
    pub(crate) screen: bool,
    /// A voice model from `/api/voice/live/models`. Keeps the loaded one when absent.
    pub(crate) model: Option<String>,
}

#[derive(Deserialize, ToSchema)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum LiveInput {
    Audio {
        index: u32,
        pcm: String,
        jpeg: Option<String>,
    },
    Resolve {
        key: String,
        outcome: LiveOutcome,
    },
}

pub(super) struct Channel {
    sender: mpsc::Sender<LiveInput>,
    screen: bool,
}

#[derive(Clone, Copy, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) enum LiveOutcome {
    Completed,
    Failed,
    Busy,
    Declined,
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub(crate) enum Frame {
    Ready,
    Audio { unit: u32, pcm: String },
    Caption { text: String },
    Boundary { unit: u32 },
    Listening { unit: u32 },
    Offer { key: String, text: String },
    EndCall { key: String, unit: u32 },
    StopSharing { key: String, unit: u32 },
    Error { reason: &'static str },
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Scope {
    created: u64,
    generation: u64,
    project: u64,
}

async fn scope(state: &SharedDaemonState, key: &OperationKey) -> Result<Scope, ServiceError> {
    let guard = state.read().await;
    check_scope(&guard, &key.agent, &key.session)?;
    let chat = guard
        .sessions
        .get(&key.agent, &key.session)
        .filter(|s| !s.archived && s.pending_clear_run_id.is_none())
        .ok_or(ServiceError::NotFound)?;
    Ok(Scope {
        created: chat.created_at_ms,
        generation: chat.clear_generation,
        project: chat.project_binding_revision,
    })
}

struct Session {
    state: SharedDaemonState,
    scope: Scope,
    active: ActiveOperation,
    screen: bool,
    model: Option<String>,
}

impl Session {
    async fn current(&self) -> bool {
        scope(&self.state, &self.active.key)
            .await
            .is_ok_and(|s| s == self.scope)
    }

    /// Worded for speech, on the owner's clock.
    async fn local_time(&self) -> String {
        let zone = self.state.read().await.owner_time_zone.effective();
        chrono::Utc::now()
            .with_timezone(&zone)
            .format("%-I:%M %p on %A %-d %B %Y")
            .to_string()
    }

    async fn answer(&self, key: &str, request: &str) -> Option<String> {
        let OperationKey { agent, session, .. } = &self.active.key;
        let message_id = {
            let guard = self.state.read().await;
            let run = guard
                .runs
                .find_by_idempotency_key(agent, key, self.scope.created)?;
            if run.session_id != *session
                || run.source != RunSource::Web
                || run.parent_run_id.is_some()
                || run.input.text != request
                || run.status != RunStatus::Completed
            {
                return None;
            }
            run.reply_message_id.clone()?
        };
        let saved = SpeechService::saved_reply(&self.state, agent, session, &message_id, |_| true)
            .await
            .ok()?;
        if saved.created != self.scope.created || !self.current().await {
            return None;
        }
        Some(spoken::reply(&saved.record.message.content.text))
    }
}

impl SpeechService {
    pub(crate) async fn live_models(&self) -> models::LiveModels {
        if !self.live_voice {
            return models::LiveModels::default();
        }
        models::LiveModels {
            enabled: true,
            ..models::list(self.live_host_port).await.unwrap_or_default()
        }
    }

    pub(crate) async fn open_live(
        &self,
        state: SharedDaemonState,
        agent: String,
        session: String,
        operation: Uuid,
        LiveStart { screen, model, .. }: LiveStart,
    ) -> Result<impl Stream<Item = Frame> + Send + 'static, ServiceError> {
        if !self.live_voice {
            return Err(ServiceError::NotFound);
        }
        let key = Self::key(&agent, &session, operation);
        let scope = scope(&state, &key).await?;
        let active = self.admit(key)?;
        let (sender, input) = mpsc::channel(4);
        {
            let mut map = self.operations.lock().unwrap_or_else(|e| e.into_inner());
            if map.values().any(|entry| entry.live.is_some()) {
                return Err(ServiceError::Busy);
            }
            map.get_mut(&active.key)
                .ok_or(ServiceError::Cancelled)?
                .live = Some(Channel { sender, screen });
        }
        let session = Session {
            state,
            scope,
            active,
            screen,
            model,
        };
        let (output, frames) = mpsc::channel(12);
        let ports = engine::Ports {
            voice: self.live_port,
            host: self.live_host_port,
        };
        tokio::spawn(async move {
            if let Err(reason) = engine::run(&session, input, &output, ports).await {
                let _ = output.try_send(Frame::Error { reason });
            }
        });
        Ok(stream::unfold(frames, |mut frames| async {
            frames.recv().await.map(|item| (item, frames))
        })
        .boxed())
    }

    pub(crate) fn live_input(
        &self,
        agent: &str,
        session: &str,
        operation: Uuid,
        input: LiveInput,
    ) -> Result<(), ServiceError> {
        let key = Self::key(agent, session, operation);
        let sender = {
            let map = self.operations.lock().unwrap_or_else(|e| e.into_inner());
            let channel = map
                .get(&key)
                .and_then(|entry| entry.live.as_ref())
                .ok_or(ServiceError::NotFound)?;
            if let LiveInput::Audio { jpeg, .. } = &input {
                if jpeg.is_some() != channel.screen {
                    return Err(ServiceError::InvalidInput);
                }
            }
            channel.sender.clone()
        };
        if let LiveInput::Audio {
            jpeg: Some(frame), ..
        } = &input
        {
            if !protocol::valid_screen(frame) {
                return Err(ServiceError::InvalidInput);
            }
        }
        sender.try_send(input).map_err(|e| match e {
            mpsc::error::TrySendError::Closed(_) => ServiceError::Cancelled,
            mpsc::error::TrySendError::Full(_) => ServiceError::Busy,
        })
    }
}
