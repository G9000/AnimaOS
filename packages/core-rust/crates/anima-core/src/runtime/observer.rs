//! Live, non-recorded frames of a run (spec §4.5). Hosts stream a run's
//! progress to clients; frames never enter the stored event log, and every
//! model call still ends as an ordinary recorded message.

use std::sync::{Arc, Mutex};

use async_trait::async_trait;

use super::repetition_guard::{RunawayStreamWatch, REPETITION_ERROR, REPETITION_INTERRUPTED};
use super::{CancelSignal, CancelWait};
use crate::agent::{TokenUsage, TokenUsageStatus};
use crate::model::{ModelGenerateResponse, ModelStreamFrame, ModelStreamSink, ToolCall};
use crate::primitives::{Content, LockRecover, TaskResult, TaskStatus};

/// The host run a message belongs to (set only when the host set a run id).
pub const RUN_ID_METADATA_KEY: &str = "runId";
/// The model call (`<runId>:<n>`) an assistant or tool message came from.
pub const STEP_ID_METADATA_KEY: &str = "stepId";
/// An earlier draft an evaluator asked to revise (spec §4.5).
pub const REVISED_METADATA_KEY: &str = "revised";
/// Text a model call streamed before it failed or could not be accepted.
pub const INCOMPLETE_METADATA_KEY: &str = "incomplete";
/// `"success"` or `"error"` on a tool result message.
pub const TOOL_STATUS_METADATA_KEY: &str = "toolStatus";
/// How long a tool took, in milliseconds, on a tool result message.
pub const TOOL_DURATION_METADATA_KEY: &str = "toolDurationMs";
/// A stream that ended without its final response fails the run with this.
pub const MODEL_STREAM_WITHOUT_FINAL: &str = "model stream ended without a final response";

/// One live frame of a run. Frames are never recorded.
#[derive(Clone, Debug, PartialEq)]
pub enum RunFrame {
    /// A model call starts.
    StepStarted { step_id: String },
    /// Text the model call streamed.
    TextDelta { step_id: String, text: String },
    /// Provider-reported usage of one model call.
    StepUsage { step_id: String, usage: TokenUsage },
    /// A fallback model answered the step instead of the agent's primary.
    /// Sent once the call has finished, before its `StepUsage`; `reason` says
    /// what happened to the primary (e.g. "was rate limited").
    ModelServed {
        step_id: String,
        provider: String,
        model: String,
        reason: String,
    },
    /// The model call ended; `message_id` is the message it recorded, if any.
    StepFinished {
        step_id: String,
        message_id: Option<String>,
    },
    /// A tool of the step starts (or is recovered from persistence).
    ToolStarted {
        step_id: String,
        tool_call: ToolCall,
    },
    /// A tool of the step finished.
    ToolFinished {
        step_id: String,
        tool_call_id: String,
        name: String,
        status: TaskStatus,
        duration_ms: u64,
        /// The result text the model sees (the error text on failure).
        result: String,
        recovered: bool,
    },
    /// A steered owner message joined the conversation (spec §4.7).
    Steered {
        message_id: String,
        text: String,
        /// The recorded steer, including attachment references and generic metadata.
        content: Content,
    },
}

/// Receives a run's live frames. The runtime calls it inline, so an
/// implementation must return quickly and never block on I/O.
pub trait RunObserver: Send + Sync {
    fn on_frame(&self, frame: RunFrame);

    /// Hosts can hide private arguments from transcripts, events and stored
    /// steps. Dispatch and idempotency always use the original request.
    fn recorded_tool_call<'a>(&self, call: &'a ToolCall) -> std::borrow::Cow<'a, ToolCall> {
        std::borrow::Cow::Borrowed(call)
    }

    /// The default preserves the original frame contract for existing observers.
    fn on_step_usage(&self, step_id: &str, usage: &TokenUsage, _status: TokenUsageStatus) {
        self.on_frame(RunFrame::StepUsage {
            step_id: step_id.to_owned(),
            usage: usage.clone(),
        });
    }

    /// Report each attempt separately, including a failed or interrupted fallback.
    fn on_attempt_usage(
        &self,
        step_id: &str,
        usage: &TokenUsage,
        status: TokenUsageStatus,
        _provider: Option<&str>,
        _model: &str,
        _retrying: bool,
    ) {
        self.on_step_usage(step_id, usage, status);
    }
}

/// The id of a run's `step`-th model call, counting from 1 (spec §4.5).
pub fn run_step_id(run_id: &str, step: u64) -> String {
    format!("{run_id}:{step}")
}

/// The text a tool result frame carries: the content on success, the error
/// otherwise.
pub(crate) fn tool_result_text(result: &TaskResult<Content>) -> String {
    match result.status {
        TaskStatus::Success => result
            .data
            .as_ref()
            .map(|content| content.text.clone())
            .unwrap_or_default(),
        TaskStatus::Error => result.error.clone().unwrap_or_default(),
    }
}

/// The sink one streamed model call writes into: deltas reach the observer
/// as they arrive, the streamed text is kept for a call that never finishes,
/// and the final response is captured for the runtime. It owns what it
/// holds, so the runtime can keep recording messages while it lives.
pub(crate) struct StepSink {
    observer: Option<Arc<dyn RunObserver>>,
    step_id: String,
    text: Mutex<String>,
    response: Mutex<Option<ModelGenerateResponse>>,
    usage: Mutex<Option<TokenUsage>>,
    attested: Mutex<Option<TokenUsage>>,
    attempt: Mutex<Option<(Option<String>, String)>>,
    retry_usage: Mutex<TokenUsage>,
    served: Mutex<Option<ServedBy>>,
    repetition_watch: Mutex<RunawayStreamWatch>,
    repetition_signal: CancelSignal,
}

/// The fallback model that answered a call, as its adapter reported it.
pub(crate) struct ServedBy {
    pub(crate) provider: String,
    pub(crate) model: String,
    pub(crate) reason: String,
}

impl StepSink {
    pub(crate) fn new(observer: Option<Arc<dyn RunObserver>>, step_id: String) -> Self {
        Self {
            observer,
            step_id,
            text: Mutex::new(String::new()),
            response: Mutex::new(None),
            usage: Mutex::new(None),
            attested: Mutex::new(None),
            attempt: Mutex::new(None),
            retry_usage: Mutex::default(),
            served: Mutex::new(None),
            repetition_watch: Mutex::new(RunawayStreamWatch::default()),
            repetition_signal: CancelSignal::new(),
        }
    }

    /// Everything the call streamed so far.
    pub(crate) fn take_streamed_text(&self) -> String {
        if self.repetition_detected() {
            return REPETITION_INTERRUPTED.to_string();
        }
        std::mem::take(&mut *self.text.lock_recover())
    }

    pub(crate) fn repetition_detected(&self) -> bool {
        self.repetition_signal.is_cancelled()
    }

    pub(crate) fn repetition_cancelled(&self) -> CancelWait {
        self.repetition_signal.cancelled()
    }

    /// Keep a terminal attestation even if the stream stopped before Final.
    pub(crate) fn partial_usage(&self) -> Option<TokenUsage> {
        self.attested
            .lock_recover()
            .clone()
            .or_else(|| {
                self.usage
                    .lock_recover()
                    .clone()
                    .filter(|usage| usage != &TokenUsage::default())
            })
            .or_else(|| {
                // An interrupted stream can prove a call happened without reporting a count.
                (self.attempt.lock_recover().is_some()
                    && (self.repetition_detected() || !self.text.lock_recover().is_empty()))
                .then(TokenUsage::default)
            })
    }

    pub(crate) fn report_usage(&self, usage: &TokenUsage) {
        if let Some(observer) = &self.observer {
            let status = usage.reporting_status(self.attested.lock_recover().as_ref());
            if let Some((provider, model)) = self.attempt.lock_recover().take() {
                observer.on_attempt_usage(
                    &self.step_id,
                    usage,
                    status,
                    provider.as_deref(),
                    &model,
                    false,
                );
            } else {
                observer.on_step_usage(&self.step_id, usage, status);
            }
        }
    }

    /// The fallback model that answered, when one did.
    pub(crate) fn take_served(&self) -> Option<ServedBy> {
        self.served.lock_recover().take()
    }

    pub(crate) fn take_retry_usage(&self) -> TokenUsage {
        std::mem::take(&mut *self.retry_usage.lock_recover())
    }

    pub(crate) fn take_response(&self) -> Option<ModelGenerateResponse> {
        let mut response = self.response.lock_recover().take()?;
        if response.usage == TokenUsage::default() {
            response.usage = self.partial_usage().unwrap_or_default();
        }
        Some(response)
    }
}

#[async_trait]
impl ModelStreamSink for StepSink {
    fn begin_attempt(&self, provider: Option<&str>, model: &str) {
        let source = (provider.map(str::to_owned), model.to_owned());
        let Some((previous_provider, previous_model)) = self.attempt.lock_recover().replace(source)
        else {
            return;
        };
        let attested = self.attested.lock_recover().take();
        let partial = self
            .usage
            .lock_recover()
            .take()
            .filter(|u| u != &TokenUsage::default());
        *self.served.lock_recover() = None;
        if let Some(usage) = attested.as_ref().or(partial.as_ref()) {
            self.retry_usage.lock_recover().saturating_add(usage);
            if let Some(observer) = &self.observer {
                observer.on_attempt_usage(
                    &self.step_id,
                    usage,
                    usage.reporting_status(attested.as_ref()),
                    previous_provider.as_deref(),
                    &previous_model,
                    true,
                );
            }
        }
    }

    async fn complete_usage(&self, usage: TokenUsage) -> Result<(), String> {
        *self.attested.lock_recover() = Some(usage);
        Ok(())
    }

    async fn emit(&self, frame: ModelStreamFrame) -> Result<(), String> {
        if self.repetition_detected() {
            return Err(REPETITION_ERROR.to_string());
        }
        match frame {
            ModelStreamFrame::TextDelta(text) => {
                if text.is_empty() {
                    return Ok(());
                }
                if self.repetition_watch.lock_recover().feed(&text) {
                    self.text.lock_recover().clear();
                    self.repetition_signal.cancel();
                    return Err(REPETITION_ERROR.to_string());
                }
                self.text.lock_recover().push_str(&text);
                if let Some(observer) = &self.observer {
                    observer.on_frame(RunFrame::TextDelta {
                        step_id: self.step_id.clone(),
                        text,
                    });
                }
            }
            ModelStreamFrame::Usage(usage) => {
                *self.usage.lock_recover() = Some(usage);
            }
            ModelStreamFrame::Served {
                provider,
                model,
                reason,
            } => {
                *self.served.lock_recover() = Some(ServedBy {
                    provider,
                    model,
                    reason,
                });
            }
            ModelStreamFrame::Final(response) => {
                *self.response.lock_recover() = Some(response);
            }
        }
        Ok(())
    }
}
