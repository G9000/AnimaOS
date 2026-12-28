//! Turns one run's frames into live events (spec §4.5, §6). The first text
//! of each step goes out immediately, then every 50 ms or 512 bytes.
//! Every other event of the run is published after the buffered text, under
//! the same lock as the timer's flush, so a client always sees a step's text
//! before that step's tool cards and nothing is ever reordered. Every run
//! ends with exactly one terminal event: `LiveRun` sends at most one, and
//! `LiveRunEnd` lets the coordinator's in-flight guard send it for a run
//! whose task stopped before it could.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use anima_core::primitives::now_millis;
use anima_core::{DataValue, RunControl, RunFrame, RunObserver};

use super::events::{preview, run_status_event, LiveEvent, LiveEventBody};
use super::fanout::LiveHub;
use super::registry::LiveToolView;
use super::{DELTA_FLUSH_BYTES, DELTA_FLUSH_MS};
use crate::routes::data_value_to_json;
use crate::runs::RunRecord;

/// Text ready to publish as one `step.delta`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct DeltaChunk {
    pub(crate) step_id: String,
    pub(crate) offset: u64,
    pub(crate) text: String,
}

#[derive(Debug)]
struct PendingDelta {
    chunk: DeltaChunk,
    since_ms: u64,
}

/// Coalesces subsequent text after publishing each step's first chunk.
#[derive(Debug, Default)]
pub(crate) struct DeltaCoalescer {
    pending: Option<PendingDelta>,
}

impl DeltaCoalescer {
    /// Buffers `text`, which starts at UTF-16 `offset` of `step_id`, and
    /// returns what is due now: the previous step's text when the step
    /// changed, then the first chunk or a full or aged buffer.
    pub(crate) fn push(
        &mut self,
        step_id: &str,
        offset: u64,
        text: &str,
        now_ms: u64,
    ) -> Vec<DeltaChunk> {
        let mut due = Vec::new();
        if self
            .pending
            .as_ref()
            .is_some_and(|pending| pending.chunk.step_id != step_id)
        {
            due.extend(self.take());
        }
        if text.is_empty() {
            return due;
        }
        match &mut self.pending {
            Some(pending) => pending.chunk.text.push_str(text),
            None => {
                self.pending = Some(PendingDelta {
                    chunk: DeltaChunk {
                        step_id: step_id.to_string(),
                        offset,
                        text: text.to_string(),
                    },
                    since_ms: now_ms,
                });
            }
        }
        if self.pending.as_ref().is_some_and(|pending| {
            pending.chunk.offset == 0
                || pending.chunk.text.len() >= DELTA_FLUSH_BYTES
                || now_ms.saturating_sub(pending.since_ms) >= DELTA_FLUSH_MS
        }) {
            due.extend(self.take());
        }
        due
    }

    /// Whatever is buffered.
    pub(crate) fn take(&mut self) -> Option<DeltaChunk> {
        self.pending.take().map(|pending| pending.chunk)
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.pending.is_none()
    }
}

struct RunInner {
    hub: LiveHub,
    run_id: String,
    agent_id: String,
    session_id: String,
    /// The run's own model, which a fallback step is told apart from.
    primary_provider: Option<String>,
    primary_model: String,
    parent_agent_id: Option<String>,
    coalescer: Mutex<DeltaCoalescer>,
    timer_armed: AtomicBool,
    source_selected: AtomicBool,
    /// Set once the run's terminal event is (being) published.
    ended: AtomicBool,
}

impl RunInner {
    fn coalescer(&self) -> MutexGuard<'_, DeltaCoalescer> {
        self.coalescer
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn event(&self, body: LiveEventBody) -> LiveEvent {
        LiveEvent::new(&self.agent_id, body)
            .session(&self.session_id)
            .run(&self.run_id)
    }

    fn send(&self, event: LiveEvent) {
        self.hub.publish(event, self.parent_agent_id.as_deref());
    }

    fn send_chunk(&self, chunk: DeltaChunk) {
        self.send(self.event(LiveEventBody::StepDelta {
            step_id: chunk.step_id,
            offset: chunk.offset,
            text: chunk.text,
        }));
    }

    /// Buffered text, then `event`, both under the coalescer lock.
    fn publish_after_flush(&self, event: Option<LiveEvent>) {
        let mut coalescer = self.coalescer();
        if let Some(chunk) = coalescer.take() {
            self.send_chunk(chunk);
        }
        if let Some(event) = event {
            self.send(event);
        }
    }

    /// `record`'s lifecycle event; a terminal one goes out once per run.
    fn publish_status(&self, record: &RunRecord) {
        if record.status.is_terminal() && self.ended.swap(true, Ordering::AcqRel) {
            return;
        }
        self.publish_after_flush(Some(run_status_event(record)));
    }

    fn text(self: &Arc<Self>, step_id: &str, text: &str) {
        // Recorded for snapshots before it is published, so a stream that
        // joins in between gets it from its snapshot and drops the overlap.
        let Some(offset) = self.hub.runs().append_text(&self.run_id, text) else {
            return;
        };
        let mut coalescer = self.coalescer();
        for chunk in coalescer.push(step_id, offset, text, now_millis()) {
            self.send_chunk(chunk);
        }
        let buffered = !coalescer.is_empty();
        drop(coalescer);
        if buffered {
            self.arm_timer();
        }
    }

    /// Flushes buffered text `DELTA_FLUSH_MS` from now; one timer at a time.
    fn arm_timer(self: &Arc<Self>) {
        if self.timer_armed.swap(true, Ordering::AcqRel) {
            return;
        }
        let Ok(handle) = tokio::runtime::Handle::try_current() else {
            self.timer_armed.store(false, Ordering::Release);
            return;
        };
        let inner = Arc::clone(self);
        handle.spawn(async move {
            tokio::time::sleep(Duration::from_millis(DELTA_FLUSH_MS)).await;
            inner.timer_armed.store(false, Ordering::Release);
            inner.publish_after_flush(None);
        });
    }
}

struct RunEvents {
    inner: Arc<RunInner>,
}

impl RunObserver for RunEvents {
    fn recorded_tool_call<'a>(
        &self,
        call: &'a anima_core::ToolCall,
    ) -> std::borrow::Cow<'a, anima_core::ToolCall> {
        crate::tools::desktop::privacy::recorded(call)
    }

    fn on_step_usage(
        &self,
        step_id: &str,
        usage: &anima_core::TokenUsage,
        status: anima_core::TokenUsageStatus,
    ) {
        self.inner.hub.runs().record_reported_usage(
            &self.inner.run_id,
            step_id,
            usage.clone(),
            Some(status),
            now_millis(),
        );
    }

    fn on_attempt_usage(
        &self,
        step_id: &str,
        usage: &anima_core::TokenUsage,
        status: anima_core::TokenUsageStatus,
        provider: Option<&str>,
        model: &str,
        retrying: bool,
    ) {
        let inner = &self.inner;
        let source = provider
            .filter(|p| {
                Some(*p) != inner.primary_provider.as_deref() || model != inner.primary_model
            })
            .map(|p| (p, model));
        inner.hub.runs().record_attempt_usage(
            &inner.run_id,
            step_id,
            usage.clone(),
            status,
            source,
            retrying,
        );
    }

    fn on_frame(&self, frame: RunFrame) {
        let inner = &self.inner;
        match frame {
            RunFrame::StepStarted { step_id } => {
                inner.publish_after_flush(None);
                inner.hub.runs().start_step(&inner.run_id, &step_id);
            }
            RunFrame::TextDelta { step_id, text } => inner.text(&step_id, &text),
            RunFrame::ModelServed {
                step_id,
                provider,
                model,
                reason,
            } => {
                inner
                    .hub
                    .runs()
                    .note_served(&inner.run_id, &step_id, &provider, &model, &reason);
                inner.publish_after_flush(Some(inner.event(LiveEventBody::ModelFallback {
                    step_id,
                    provider,
                    model,
                    reason,
                    primary_provider: inner.primary_provider.clone(),
                    primary_model: inner.primary_model.clone(),
                })));
            }
            RunFrame::StepUsage { step_id, usage } => {
                inner
                    .hub
                    .runs()
                    .record_step_usage(&inner.run_id, &step_id, usage);
            }
            RunFrame::StepFinished { step_id, .. } => {
                inner.hub.runs().finish_step(&inner.run_id, &step_id);
                inner.publish_after_flush(None);
            }
            RunFrame::ToolStarted { step_id, tool_call } => {
                let arguments = if let Some(preview) = crate::tools::handoff::arguments_preview(
                    &tool_call,
                    inner.source_selected.load(Ordering::Acquire),
                ) {
                    inner.source_selected.store(true, Ordering::Release);
                    preview
                } else if tool_call.name == crate::tools::mcp_management::NAME {
                    crate::tools::mcp_management::arguments_preview(&tool_call)
                } else if tool_call.name == crate::tools::skill_runtime::NAME {
                    crate::tools::skill_runtime::arguments_preview(&tool_call)
                } else {
                    data_value_to_json(&DataValue::Object(tool_call.args.clone())).to_string()
                };
                let (arguments_preview, arguments_truncated) = preview(&arguments);
                inner.hub.runs().tool_started(
                    &inner.run_id,
                    LiveToolView {
                        step_id: step_id.clone(),
                        tool_call_id: tool_call.id.clone(),
                        name: tool_call.name.clone(),
                        arguments_preview: arguments_preview.clone(),
                        arguments_truncated,
                        status: "running".into(),
                        duration_ms: None,
                        result_preview: None,
                        truncated: false,
                        sources: Vec::new(),
                    },
                );
                inner.publish_after_flush(Some(inner.event(LiveEventBody::ToolStarted {
                    step_id,
                    tool_call_id: tool_call.id,
                    name: tool_call.name,
                    arguments_preview,
                    arguments_truncated,
                })));
            }
            RunFrame::ToolFinished {
                step_id,
                tool_call_id,
                name,
                status,
                duration_ms,
                result,
                recovered,
            } => {
                let sources = if name == "web_search" && status == anima_core::TaskStatus::Success {
                    crate::tools::web_search::sources_from_envelope(&result).unwrap_or_default()
                } else {
                    Vec::new()
                };
                // App and coding-agent results keep a card-shaped preview.
                let (result_preview, truncated) = if let Some(redacted) =
                    crate::tools::handoff::result_preview(&result)
                {
                    (redacted, false)
                } else if name.starts_with("app_") || name.starts_with("acp_") {
                    crate::tools::process::live::session_preview(&result, super::MAX_PREVIEW_BYTES)
                        .map_or_else(|| preview(&result), |compact| (compact, false))
                } else {
                    preview(&result)
                };
                inner.hub.runs().tool_finished(
                    &inner.run_id,
                    &step_id,
                    &tool_call_id,
                    status.as_str(),
                    duration_ms,
                    result_preview.clone(),
                    truncated,
                );
                inner.hub.runs().tool_sources(
                    &inner.run_id,
                    &step_id,
                    &tool_call_id,
                    sources.clone(),
                );
                inner.publish_after_flush(Some(inner.event(LiveEventBody::ToolFinished {
                    step_id,
                    tool_call_id,
                    name,
                    status: status.as_str(),
                    duration_ms,
                    result_preview,
                    truncated,
                    recovered,
                    sources,
                })));
            }
            RunFrame::Steered {
                message_id,
                text,
                content,
            } => {
                let attachments = content
                    .attachments
                    .iter()
                    .flatten()
                    .filter_map(|reference| {
                        crate::attachments::metadata::matching_metadata(&content, reference)
                    })
                    .collect::<Vec<_>>();
                let attachment_ids = attachments
                    .iter()
                    .map(|record| record.id.clone())
                    .collect::<Vec<_>>();
                let text = if attachments.is_empty() {
                    text
                } else {
                    content
                        .metadata
                        .as_ref()
                        .and_then(|metadata| {
                            metadata.get(crate::attachments::ATTACHMENT_INPUT_TEXT_KEY)
                        })
                        .and_then(|value| match value {
                            anima_core::DataValue::String(value) => Some(value.clone()),
                            _ => None,
                        })
                        .unwrap_or(text)
                };
                inner.publish_after_flush(Some(inner.event(LiveEventBody::RunSteered {
                    message_id,
                    text,
                    attachment_ids,
                    attachments,
                })));
            }
        }
    }
}

/// One run's link to the live hub from its start to its end: its control,
/// its observer, and its events. Dropping it forgets the run's live state.
pub(crate) struct LiveRun {
    inner: Arc<RunInner>,
    control: RunControl,
}

impl LiveRun {
    /// Registers `record`'s run, keeping the control an accepted run was
    /// given at acceptance; its events also reach `parent_agent_id`'s stream.
    pub(crate) fn register(
        hub: LiveHub,
        record: &RunRecord,
        parent_agent_id: Option<String>,
    ) -> Self {
        let control = hub.runs().register(&record.id);
        Self {
            inner: Arc::new(RunInner {
                hub,
                run_id: record.id.clone(),
                agent_id: record.agent_id.clone(),
                session_id: record.session_id.clone(),
                primary_provider: record.provider.clone(),
                primary_model: record.model.clone(),
                parent_agent_id,
                coalescer: Mutex::new(DeltaCoalescer::default()),
                timer_armed: AtomicBool::new(false),
                source_selected: AtomicBool::new(false),
                ended: AtomicBool::new(false),
            }),
            control,
        }
    }

    pub(crate) fn control(&self) -> RunControl {
        self.control.clone()
    }

    pub(crate) fn observer(&self) -> Arc<dyn RunObserver> {
        Arc::new(RunEvents {
            inner: Arc::clone(&self.inner),
        })
    }

    /// Publishes `event` after any buffered text.
    pub(crate) fn publish(&self, event: LiveEvent) {
        self.inner.publish_after_flush(Some(event));
    }

    /// Publishes the lifecycle event of `record`'s status; a second
    /// terminal event of the run is dropped.
    pub(crate) fn publish_record(&self, record: &RunRecord) {
        self.inner.publish_status(record);
    }

    /// What ends this run's events if its task stops before it did.
    pub(crate) fn end(&self) -> LiveRunEnd {
        LiveRunEnd {
            inner: Arc::clone(&self.inner),
        }
    }

    /// Publishes buffered text now.
    pub(crate) fn flush(&self) {
        self.inner.publish_after_flush(None);
    }

    /// An event about this run's session.
    pub(crate) fn session_event(&self, body: LiveEventBody) -> LiveEvent {
        LiveEvent::new(&self.inner.agent_id, body).session(&self.inner.session_id)
    }
}

impl Drop for LiveRun {
    fn drop(&mut self) {
        // A run that ends early (an aborted task) sends its buffered text
        // now, before the terminal event `LiveRunEnd` sends, rather than from
        // a timer after it.
        self.inner.publish_after_flush(None);
        self.inner.hub.runs().remove(&self.inner.run_id);
    }
}

/// A run's terminal event for a task that stopped early (a panic or an
/// abort). The coordinator's in-flight guard holds it, because only the guard
/// can read the ledger for the status to announce; the observer never takes
/// the state lock.
#[derive(Clone)]
pub(crate) struct LiveRunEnd {
    inner: Arc<RunInner>,
}

impl LiveRunEnd {
    /// Whether the run's terminal event went out.
    pub(crate) fn ended(&self) -> bool {
        self.inner.ended.load(Ordering::Acquire)
    }

    /// Publishes `record`'s status unless the run's terminal event went out.
    pub(crate) fn publish_record(&self, record: &RunRecord) {
        self.inner.publish_status(record);
    }
}
