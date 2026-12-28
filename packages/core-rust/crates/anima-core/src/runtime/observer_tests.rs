//! Live run frames and streamed model calls (spec §4.5).

use super::observer::StepSink;
use super::{
    AgentRuntime, CancelSignal, RunControl, RunFrame, RunObserver, MODEL_STREAM_WITHOUT_FINAL,
    RUN_STOPPED_ERROR,
};
use crate::agent::{AgentConfig, TokenUsage, ToolDescriptor};
use crate::components::{Evaluator, EvaluatorResult};
use crate::model::{
    ModelAdapter, ModelGenerateRequest, ModelGenerateResponse, ModelStopReason, ModelStreamFrame,
    ModelStreamSink, ToolCall,
};
use crate::primitives::{
    Content, DataValue, LockRecover, Message, MessageRole, TaskResult, TaskStatus,
};
use async_trait::async_trait;
use futures::executor::block_on;
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

#[derive(Default)]
struct Frames(Mutex<Vec<RunFrame>>);

impl RunObserver for Frames {
    fn on_frame(&self, frame: RunFrame) {
        self.0.lock_recover().push(frame);
    }
}

impl Frames {
    fn take(&self) -> Vec<RunFrame> {
        std::mem::take(&mut *self.0.lock_recover())
    }
}

fn text(value: &str) -> Content {
    Content {
        text: value.into(),
        ..Content::default()
    }
}

fn usage(prompt: u64, completion: u64) -> TokenUsage {
    TokenUsage {
        prompt_tokens: prompt,
        completion_tokens: completion,
        total_tokens: prompt + completion,
        ..TokenUsage::default()
    }
}

fn config(tools: &[&str]) -> AgentConfig {
    AgentConfig {
        name: "streamer".into(),
        model: "stream-model".into(),
        bio: None,
        lore: None,
        knowledge: None,
        topics: None,
        adjectives: None,
        style: None,
        provider: None,
        system: None,
        tools: (!tools.is_empty()).then(|| {
            tools
                .iter()
                .map(|name| ToolDescriptor {
                    name: (*name).into(),
                    description: String::new(),
                    parameters_schema: BTreeMap::new(),
                    examples: None,
                })
                .collect()
        }),
        plugins: None,
        settings: None,
        fallbacks: Vec::new(),
    }
}

/// Streams its reply in two deltas. With `tool` set, the first call asks for
/// that tool instead, streaming its own two-delta preamble.
struct StreamingModel {
    tool: Option<&'static str>,
}

#[async_trait]
impl ModelAdapter for StreamingModel {
    fn provider(&self) -> &str {
        "streaming"
    }

    async fn generate(
        &self,
        _config: &AgentConfig,
        _request: &ModelGenerateRequest,
    ) -> Result<ModelGenerateResponse, String> {
        Err("the runtime streams every model call".into())
    }

    async fn stream(
        &self,
        _config: &AgentConfig,
        request: &ModelGenerateRequest,
        sink: &dyn ModelStreamSink,
    ) -> Result<(), String> {
        let has_tool_result = request
            .messages
            .iter()
            .any(|message| message.role == MessageRole::Tool);
        if let (Some(tool), false) = (self.tool, has_tool_result) {
            sink.emit(ModelStreamFrame::TextDelta("Let me ".into()))
                .await?;
            sink.emit(ModelStreamFrame::TextDelta("check.".into()))
                .await?;
            return sink
                .emit(ModelStreamFrame::Final(ModelGenerateResponse {
                    content: text("Let me check."),
                    tool_calls: Some(vec![ToolCall {
                        id: "call-1".into(),
                        name: tool.into(),
                        args: BTreeMap::from([(
                            "query".into(),
                            DataValue::String("weather".into()),
                        )]),
                    }]),
                    usage: usage(3, 2),
                    stop_reason: ModelStopReason::ToolCall,
                }))
                .await;
        }
        sink.emit(ModelStreamFrame::TextDelta("Hello ".into()))
            .await?;
        sink.emit(ModelStreamFrame::TextDelta("there".into()))
            .await?;
        sink.emit(ModelStreamFrame::Final(ModelGenerateResponse {
            content: text("Hello there"),
            tool_calls: None,
            usage: usage(5, 2),
            stop_reason: ModelStopReason::End,
        }))
        .await
    }
}

/// Streams `partial`, then fails (`error`) or ends without a final frame.
struct BrokenStream {
    partial: &'static str,
    error: Option<&'static str>,
}

#[async_trait]
impl ModelAdapter for BrokenStream {
    fn provider(&self) -> &str {
        "broken"
    }

    async fn generate(
        &self,
        _config: &AgentConfig,
        _request: &ModelGenerateRequest,
    ) -> Result<ModelGenerateResponse, String> {
        Err("the runtime streams every model call".into())
    }

    async fn stream(
        &self,
        _config: &AgentConfig,
        _request: &ModelGenerateRequest,
        sink: &dyn ModelStreamSink,
    ) -> Result<(), String> {
        if !self.partial.is_empty() {
            sink.emit(ModelStreamFrame::TextDelta(self.partial.into()))
                .await?;
        }
        match self.error {
            Some(error) => Err(error.into()),
            None => Ok(()),
        }
    }
}

/// Implements only `generate`, so the trait's default `stream` is used.
struct GenerateOnly;

#[async_trait]
impl ModelAdapter for GenerateOnly {
    fn provider(&self) -> &str {
        "generate-only"
    }

    async fn generate(
        &self,
        _config: &AgentConfig,
        _request: &ModelGenerateRequest,
    ) -> Result<ModelGenerateResponse, String> {
        Ok(ModelGenerateResponse {
            content: text("done"),
            tool_calls: None,
            usage: usage(1, 1),
            stop_reason: ModelStopReason::End,
        })
    }
}

/// Asks for one revision, then accepts.
#[derive(Default)]
struct ReviseOnce {
    calls: Mutex<usize>,
}

#[async_trait]
impl Evaluator for ReviseOnce {
    fn name(&self) -> &str {
        "revise-once"
    }

    fn description(&self) -> &str {
        "asks for one revision"
    }

    async fn validate(&self, _runtime: &AgentRuntime, _message: &Message) -> Result<bool, String> {
        Ok(true)
    }

    async fn evaluate(
        &self,
        _runtime: &AgentRuntime,
        _message: &Message,
        _response: &Content,
    ) -> Result<EvaluatorResult, String> {
        let mut calls = self.calls.lock_recover();
        *calls += 1;
        Ok(if *calls == 1 {
            EvaluatorResult::retry("be warmer")
        } else {
            EvaluatorResult::accept()
        })
    }
}

fn runtime_with(adapter: Arc<dyn ModelAdapter>, tools: &[&str]) -> (AgentRuntime, Arc<Frames>) {
    let frames = Arc::new(Frames::default());
    let mut runtime = AgentRuntime::new(config(tools), adapter);
    runtime.init();
    runtime.set_run_observer(frames.clone());
    (runtime, frames)
}

struct RepetitionModel {
    reply: String,
    streaming: bool,
    keep_stream_open: bool,
}

#[async_trait]
impl ModelAdapter for RepetitionModel {
    fn provider(&self) -> &str {
        "repetition-regression"
    }

    async fn generate(
        &self,
        _: &AgentConfig,
        _: &ModelGenerateRequest,
    ) -> Result<ModelGenerateResponse, String> {
        Ok(ModelGenerateResponse {
            content: text(&self.reply),
            tool_calls: None,
            usage: usage(3, 7),
            stop_reason: ModelStopReason::End,
        })
    }

    async fn stream(
        &self,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
        sink: &dyn ModelStreamSink,
    ) -> Result<(), String> {
        if self.streaming {
            sink.emit(ModelStreamFrame::Usage(usage(3, 5))).await?;
            // An adapter may swallow sink errors; runtime cancellation must
            // still drop an open request instead of waiting for another delta.
            let _ = sink
                .emit(ModelStreamFrame::TextDelta(self.reply.clone()))
                .await;
            if self.keep_stream_open {
                futures::future::pending::<()>().await;
            }
        }
        let _ = sink
            .emit(ModelStreamFrame::Final(
                self.generate(config, request).await?,
            ))
            .await;
        Ok(())
    }
}

#[test]
fn autonomy_completed_runaway_repetition_fails_without_persisting_looped_bytes() {
    let reply = "This response has become stuck repeating the same long paragraph. ".repeat(400);
    let (mut runtime, _) = runtime_with(
        Arc::new(RepetitionModel {
            reply,
            streaming: false,
            keep_stream_open: false,
        }),
        &[],
    );
    let result = block_on(runtime.run(text("Answer the question")));
    assert_eq!(result.status, TaskStatus::Error);
    assert!(result.error.unwrap().contains("repetition"));
    let snapshot = serde_json::to_string(&runtime.snapshot()).unwrap();
    assert!(!snapshot.contains("This response has become stuck"));
    assert!(snapshot.contains("reply degenerated"));
    assert_eq!(runtime.state().token_usage.total_tokens, 10);
}

#[test]
fn autonomy_streamed_runaway_repetition_fails_and_keeps_reported_usage() {
    let reply = "This response has become stuck repeating the same long paragraph. ".repeat(400);
    let (mut runtime, frames) = runtime_with(
        Arc::new(RepetitionModel {
            reply,
            streaming: true,
            keep_stream_open: false,
        }),
        &[],
    );
    let result = block_on(runtime.run(text("Answer the question")));
    assert_eq!(result.status, TaskStatus::Error);
    assert_eq!(runtime.state().token_usage.total_tokens, 8);
    assert!(frames.take().iter().all(|frame| !matches!(frame,
        RunFrame::TextDelta { text, .. } if text.contains("This response has become stuck"))));
    assert!(runtime
        .messages()
        .last()
        .unwrap()
        .content
        .text
        .contains("reply degenerated"));
}

#[test]
fn autonomy_runaway_stream_is_dropped_when_the_adapter_ignores_the_sink_error() {
    use std::future::Future;
    let (mut runtime, _) = runtime_with(
        Arc::new(RepetitionModel {
            reply: "A synthetic sentence repeats without answering the original question. "
                .repeat(400),
            streaming: true,
            keep_stream_open: true,
        }),
        &[],
    );
    let mut run = std::pin::pin!(runtime.run(text("Answer the question")));
    let waker = futures::task::noop_waker();
    let mut context = std::task::Context::from_waker(&waker);
    assert!(
        matches!(run.as_mut().poll(&mut context), std::task::Poll::Ready(result)
        if result.status == TaskStatus::Error && result.error.as_deref().unwrap().contains("repetition"))
    );
}

#[test]
fn autonomy_repetition_keeps_short_requested_repeats_and_distinct_batch_rows() {
    let rows: String = (0..400)
        .map(|index| format!("INSERT INTO synthetic_records (long_shared_column_name, status) VALUES ({index}, 'pending');\n"))
        .collect();
    for reply in [
        "Repeat this requested sentence. ".repeat(50),
        rows,
        "🦀 多言語の繰り返し。".repeat(50),
    ] {
        let (mut runtime, _) = runtime_with(
            Arc::new(RepetitionModel {
                reply: reply.clone(),
                streaming: true,
                keep_stream_open: false,
            }),
            &[],
        );
        let result = block_on(runtime.run(text("Produce the requested data")));
        assert_eq!(result.status, TaskStatus::Success);
        assert_eq!(result.data.unwrap().text, reply);
    }
}

fn metadata<'a>(message: &'a Message, key: &str) -> Option<&'a DataValue> {
    message.content.metadata.as_ref()?.get(key)
}

fn string_metadata<'a>(message: &'a Message, key: &str) -> Option<&'a str> {
    match metadata(message, key) {
        Some(DataValue::String(value)) => Some(value),
        _ => None,
    }
}

#[test]
fn a_streamed_reply_emits_step_frames_and_is_tagged_with_its_step() {
    let (mut runtime, frames) = runtime_with(Arc::new(StreamingModel { tool: None }), &[]);
    runtime.set_run_id("run_1");
    let events_before = runtime.snapshot().event_count;

    let result = block_on(runtime.run(text("hi")));

    assert_eq!(result.status, TaskStatus::Success);
    assert_eq!(
        result.data.as_ref().map(|content| content.text.as_str()),
        Some("Hello there")
    );
    let messages = runtime.messages();
    assert_eq!(messages.len(), 2);
    assert_eq!(string_metadata(&messages[0], "runId"), Some("run_1"));
    assert_eq!(
        string_metadata(&messages[0], "stepId"),
        None,
        "the owner's input is not a model call"
    );
    assert_eq!(string_metadata(&messages[1], "runId"), Some("run_1"));
    assert_eq!(string_metadata(&messages[1], "stepId"), Some("run_1:1"));
    assert_eq!(
        result
            .data
            .as_ref()
            .and_then(|content| content.metadata.as_ref()),
        None,
        "the task result is not tagged"
    );
    assert_eq!(
        frames.take(),
        vec![
            RunFrame::StepStarted {
                step_id: "run_1:1".into()
            },
            RunFrame::TextDelta {
                step_id: "run_1:1".into(),
                text: "Hello ".into()
            },
            RunFrame::TextDelta {
                step_id: "run_1:1".into(),
                text: "there".into()
            },
            RunFrame::StepUsage {
                step_id: "run_1:1".into(),
                usage: usage(5, 2)
            },
            RunFrame::StepFinished {
                step_id: "run_1:1".into(),
                message_id: Some(messages[1].id.clone())
            },
        ]
    );
    assert_eq!(runtime.state().token_usage.total_tokens, 7);
    // Frames are never recorded: the run adds exactly the events it did
    // before streaming existed (started ×2, two messages, completed ×2, tokens).
    assert_eq!(runtime.snapshot().event_count - events_before, 7);
    assert!(runtime
        .events()
        .iter()
        .all(|event| event.data != DataValue::String("Hello ".into())));
}

#[test]
fn tool_steps_emit_tool_frames_and_tag_tool_results() {
    let (mut runtime, frames) = runtime_with(
        Arc::new(StreamingModel {
            tool: Some("search"),
        }),
        &["search"],
    );
    runtime.set_run_id("run_2");

    let result = block_on(
        runtime.run_with_tools(text("weather?"), |_, _, _| async move {
            TaskResult::success(text("sunny"), 4)
        }),
    );

    assert_eq!(result.status, TaskStatus::Success);
    let messages = runtime.messages();
    let roles: Vec<MessageRole> = messages.iter().map(|message| message.role).collect();
    assert_eq!(
        roles,
        [
            MessageRole::User,
            MessageRole::Assistant,
            MessageRole::Tool,
            MessageRole::Assistant
        ]
    );
    assert_eq!(string_metadata(&messages[1], "stepId"), Some("run_2:1"));
    assert_eq!(string_metadata(&messages[2], "stepId"), Some("run_2:1"));
    assert_eq!(string_metadata(&messages[2], "toolCallId"), Some("call-1"));
    assert_eq!(string_metadata(&messages[2], "toolStatus"), Some("success"));
    assert!(matches!(
        metadata(&messages[2], "toolDurationMs"),
        Some(DataValue::Number(_))
    ));
    assert_eq!(string_metadata(&messages[3], "stepId"), Some("run_2:2"));

    let frames = frames.take();
    let kinds: Vec<&str> = frames
        .iter()
        .map(|frame| match frame {
            RunFrame::StepStarted { .. } => "step",
            RunFrame::TextDelta { .. } => "delta",
            RunFrame::StepUsage { .. } => "usage",
            RunFrame::StepFinished { .. } => "finished",
            RunFrame::ToolStarted { .. } => "tool",
            RunFrame::ToolFinished { .. } => "tool-done",
            #[allow(unreachable_patterns)]
            _ => "other",
        })
        .collect();
    assert_eq!(
        kinds,
        [
            "step",
            "delta",
            "delta",
            "usage",
            "finished",
            "tool",
            "tool-done",
            "step",
            "delta",
            "delta",
            "usage",
            "finished"
        ]
    );
    assert!(frames.contains(&RunFrame::StepFinished {
        step_id: "run_2:1".into(),
        message_id: Some(messages[1].id.clone()),
    }));
    let RunFrame::ToolStarted { step_id, tool_call } = &frames[5] else {
        panic!("expected the tool to start: {:?}", frames[5]);
    };
    assert_eq!(step_id, "run_2:1");
    assert_eq!(tool_call.id, "call-1");
    assert_eq!(tool_call.name, "search");
    let RunFrame::ToolFinished {
        step_id,
        tool_call_id,
        name,
        status,
        result,
        recovered,
        ..
    } = &frames[6]
    else {
        panic!("expected the tool to finish: {:?}", frames[6]);
    };
    assert_eq!(
        (
            step_id.as_str(),
            tool_call_id.as_str(),
            name.as_str(),
            *status,
            result.as_str(),
            *recovered
        ),
        (
            "run_2:1",
            "call-1",
            "search",
            TaskStatus::Success,
            "sunny",
            false
        )
    );
}

#[test]
fn a_runtime_without_a_run_id_records_no_run_metadata() {
    let (mut runtime, frames) = runtime_with(Arc::new(StreamingModel { tool: None }), &[]);

    let result = block_on(runtime.run(text("hi")));

    assert_eq!(result.status, TaskStatus::Success);
    assert!(runtime.messages().iter().all(
        |message| metadata(message, "runId").is_none() && metadata(message, "stepId").is_none()
    ));
    assert_eq!(
        frames.take()[0],
        RunFrame::StepStarted {
            step_id: "run:1".into()
        }
    );
}

#[test]
fn an_evaluator_revision_keeps_the_earlier_step_marked_revised() {
    let (mut runtime, _frames) = runtime_with(Arc::new(StreamingModel { tool: None }), &[]);
    runtime.set_run_id("run_3");
    runtime.register_evaluator(Arc::new(ReviseOnce::default()));

    let result = block_on(runtime.run(text("hi")));

    assert_eq!(result.status, TaskStatus::Success);
    let assistants: Vec<&Message> = runtime
        .messages()
        .iter()
        .filter(|message| message.role == MessageRole::Assistant)
        .collect();
    assert_eq!(
        assistants.len(),
        2,
        "the revised draft stays in the transcript"
    );
    assert_eq!(
        metadata(assistants[0], "revised"),
        Some(&DataValue::Bool(true))
    );
    assert_eq!(string_metadata(assistants[0], "stepId"), Some("run_3:1"));
    assert_eq!(metadata(assistants[1], "revised"), None);
    assert_eq!(string_metadata(assistants[1], "stepId"), Some("run_3:2"));
}

#[test]
fn a_failed_stream_keeps_its_partial_text_as_an_incomplete_reply() {
    let (mut runtime, frames) = runtime_with(
        Arc::new(BrokenStream {
            partial: "Half an ans",
            error: Some("connection reset"),
        }),
        &[],
    );
    runtime.set_run_id("run_4");

    let result = block_on(runtime.run(text("hi")));

    assert_eq!(result.status, TaskStatus::Error);
    assert_eq!(result.error.as_deref(), Some("connection reset"));
    let messages = runtime.messages();
    assert_eq!(messages.len(), 2);
    assert_eq!(messages[1].role, MessageRole::Assistant);
    assert_eq!(messages[1].content.text, "Half an ans");
    assert_eq!(
        metadata(&messages[1], "incomplete"),
        Some(&DataValue::Bool(true))
    );
    assert_eq!(string_metadata(&messages[1], "stepId"), Some("run_4:1"));
    assert_eq!(
        frames.take().last(),
        Some(&RunFrame::StepFinished {
            step_id: "run_4:1".into(),
            message_id: Some(messages[1].id.clone()),
        })
    );

    let (mut quiet, frames) = runtime_with(
        Arc::new(BrokenStream {
            partial: "",
            error: Some("connection refused"),
        }),
        &[],
    );
    let result = block_on(quiet.run(text("hi")));
    assert_eq!(result.error.as_deref(), Some("connection refused"));
    assert_eq!(
        quiet.messages().len(),
        1,
        "nothing streamed, nothing recorded"
    );
    assert_eq!(
        frames.take().last(),
        Some(&RunFrame::StepFinished {
            step_id: "run:1".into(),
            message_id: None,
        })
    );
}

#[test]
fn a_stream_without_a_final_response_fails_the_run() {
    let (mut runtime, _frames) = runtime_with(
        Arc::new(BrokenStream {
            partial: "never finished",
            error: None,
        }),
        &[],
    );

    let result = block_on(runtime.run(text("hi")));

    assert_eq!(result.status, TaskStatus::Error);
    assert_eq!(result.error.as_deref(), Some(MODEL_STREAM_WITHOUT_FINAL));
    assert_eq!(runtime.messages()[1].content.text, "never finished");
    assert_eq!(
        metadata(&runtime.messages()[1], "incomplete"),
        Some(&DataValue::Bool(true))
    );
}

#[test]
fn adapters_that_only_generate_still_run_through_the_default_stream() {
    let (mut runtime, frames) = runtime_with(Arc::new(GenerateOnly), &[]);
    runtime.set_run_id("run_5");

    let result = block_on(runtime.run(text("hi")));

    assert_eq!(result.status, TaskStatus::Success);
    let reply = runtime.messages()[1].id.clone();
    assert_eq!(
        frames.take(),
        vec![
            RunFrame::StepStarted {
                step_id: "run_5:1".into()
            },
            RunFrame::StepUsage {
                step_id: "run_5:1".into(),
                usage: usage(1, 1)
            },
            RunFrame::StepFinished {
                step_id: "run_5:1".into(),
                message_id: Some(reply)
            },
        ]
    );
}

/// Reports `usage` (when set), streams one delta, then either waits for a
/// stop (`cancel` set), fails (`error` set), or finishes with `usage`.
struct UsageThenEnd {
    usage: Option<TokenUsage>,
    cancel: Option<CancelSignal>,
    error: Option<&'static str>,
}

#[async_trait]
impl ModelAdapter for UsageThenEnd {
    fn provider(&self) -> &str {
        "usage-then-end"
    }

    async fn generate(
        &self,
        _config: &AgentConfig,
        _request: &ModelGenerateRequest,
    ) -> Result<ModelGenerateResponse, String> {
        Err("the runtime streams every model call".into())
    }

    async fn stream(
        &self,
        _config: &AgentConfig,
        _request: &ModelGenerateRequest,
        sink: &dyn ModelStreamSink,
    ) -> Result<(), String> {
        if let Some(usage) = &self.usage {
            sink.emit(ModelStreamFrame::Usage(usage.clone())).await?;
        }
        sink.emit(ModelStreamFrame::TextDelta("Part".into()))
            .await?;
        if let Some(cancel) = &self.cancel {
            cancel.cancel();
            futures::future::pending::<()>().await;
        }
        if let Some(error) = self.error {
            return Err(error.into());
        }
        sink.emit(ModelStreamFrame::Final(ModelGenerateResponse {
            content: text("Part done"),
            tool_calls: None,
            usage: usage(7, 3),
            stop_reason: ModelStopReason::End,
        }))
        .await
    }
}

fn step_usage_frames(frames: &[RunFrame]) -> Vec<TokenUsage> {
    frames
        .iter()
        .filter_map(|frame| match frame {
            RunFrame::StepUsage { usage, .. } => Some(usage.clone()),
            _ => None,
        })
        .collect()
}

fn stopped_run(usage: Option<TokenUsage>) -> (AgentRuntime, Arc<Frames>, TaskResult<Content>) {
    let control = RunControl::new();
    let frames = Arc::new(Frames::default());
    let mut runtime = AgentRuntime::new(
        config(&[]),
        Arc::new(UsageThenEnd {
            usage,
            cancel: Some(control.cancel.clone()),
            error: None,
        }),
    );
    runtime.init();
    runtime.set_run_id("run_u");
    runtime.set_run_observer(frames.clone());
    runtime.set_run_control(control);
    let result = block_on(runtime.run(text("hi")));
    (runtime, frames, result)
}

#[test]
fn a_stopped_call_records_the_prompt_tokens_already_reported() {
    let (runtime, frames, result) = stopped_run(Some(usage(120, 0)));

    assert_eq!(result.error.as_deref(), Some(RUN_STOPPED_ERROR));
    assert_eq!(runtime.state().token_usage.prompt_tokens, 120);
    assert_eq!(runtime.state().token_usage.total_tokens, 120);
    let frames = frames.take();
    assert_eq!(step_usage_frames(&frames), vec![usage(120, 0)]);
    let usage_at = frames
        .iter()
        .position(|frame| matches!(frame, RunFrame::StepUsage { .. }))
        .unwrap();
    let finished_at = frames
        .iter()
        .position(|frame| matches!(frame, RunFrame::StepFinished { .. }))
        .unwrap();
    assert!(usage_at < finished_at);
}

#[test]
fn a_failed_stream_records_the_running_usage() {
    let frames = Arc::new(Frames::default());
    let mut runtime = AgentRuntime::new(
        config(&[]),
        Arc::new(UsageThenEnd {
            usage: Some(usage(120, 4)),
            cancel: None,
            error: Some("connection reset"),
        }),
    );
    runtime.init();
    runtime.set_run_id("run_u");
    runtime.set_run_observer(frames.clone());

    let result = block_on(runtime.run(text("hi")));

    assert_eq!(result.status, TaskStatus::Error);
    assert_eq!(result.error.as_deref(), Some("connection reset"));
    assert_eq!(runtime.state().token_usage.prompt_tokens, 120);
    assert_eq!(runtime.state().token_usage.completion_tokens, 4);
    let frames = frames.take();
    assert_eq!(step_usage_frames(&frames), vec![usage(120, 4)]);
    assert!(matches!(frames.last(), Some(RunFrame::StepFinished { .. })));
}

#[test]
fn a_call_without_usage_frames_records_nothing_extra() {
    let (runtime, frames, result) = stopped_run(None);

    assert_eq!(result.error.as_deref(), Some(RUN_STOPPED_ERROR));
    assert_eq!(runtime.state().token_usage.total_tokens, 0);
    assert!(step_usage_frames(&frames.take()).is_empty());
}

#[test]
fn a_completed_call_counts_its_usage_once() {
    let frames = Arc::new(Frames::default());
    let mut runtime = AgentRuntime::new(
        config(&[]),
        Arc::new(UsageThenEnd {
            usage: Some(usage(6, 0)),
            cancel: None,
            error: None,
        }),
    );
    runtime.init();
    runtime.set_run_observer(frames.clone());

    let result = block_on(runtime.run(text("hi")));

    assert_eq!(result.status, TaskStatus::Success);
    assert_eq!(runtime.state().token_usage.prompt_tokens, 7);
    assert_eq!(runtime.state().token_usage.total_tokens, 10);
    assert_eq!(step_usage_frames(&frames.take()), vec![usage(7, 3)]);
}

#[test]
fn usage_reporting_keeps_a_streamed_subtotal_and_an_attested_zero() {
    use crate::TokenUsageStatus;

    #[derive(Default)]
    struct Reports(Mutex<Vec<(TokenUsage, TokenUsageStatus)>>);
    impl RunObserver for Reports {
        fn on_frame(&self, _: RunFrame) {}

        fn on_step_usage(&self, _: &str, usage: &TokenUsage, status: TokenUsageStatus) {
            self.0.lock_recover().push((usage.clone(), status));
        }
    }
    let reports = Arc::new(Reports::default());
    for (running, attested) in [
        (None, None),
        (Some(usage(4, 0)), None),
        (None, Some(TokenUsage::default())),
    ] {
        let sink = StepSink::new(Some(reports.clone()), "run:1".into());
        if let Some(tokens) = running {
            block_on(sink.emit(ModelStreamFrame::Usage(tokens))).unwrap();
        }
        if let Some(tokens) = attested {
            block_on(sink.complete_usage(tokens)).unwrap();
        }
        block_on(sink.emit(ModelStreamFrame::Final(ModelGenerateResponse {
            content: text("ok"),
            tool_calls: None,
            usage: TokenUsage::default(),
            stop_reason: ModelStopReason::End,
        })))
        .unwrap();
        sink.report_usage(&sink.take_response().unwrap().usage);
    }
    assert_eq!(
        *reports.0.lock_recover(),
        [
            (TokenUsage::default(), TokenUsageStatus::Unknown),
            (usage(4, 0), TokenUsageStatus::Partial),
            (TokenUsage::default(), TokenUsageStatus::Known),
        ]
    );
}

#[test]
fn partial_usage_is_none_for_a_zero_total() {
    let sink = StepSink::new(None, "run:1".into());
    assert_eq!(sink.partial_usage(), None);

    block_on(sink.emit(ModelStreamFrame::Usage(TokenUsage::default()))).unwrap();
    assert_eq!(sink.partial_usage(), None);

    block_on(sink.emit(ModelStreamFrame::Usage(usage(5, 0)))).unwrap();
    block_on(sink.emit(ModelStreamFrame::Usage(usage(5, 2)))).unwrap();
    assert_eq!(sink.partial_usage(), Some(usage(5, 2)), "the latest wins");
}

/// Answers as a fallback model would: `Served` just before `Final`.
struct ServedByFallback;

#[async_trait]
impl ModelAdapter for ServedByFallback {
    fn provider(&self) -> &str {
        "served-by-fallback"
    }

    async fn generate(
        &self,
        _config: &AgentConfig,
        _request: &ModelGenerateRequest,
    ) -> Result<ModelGenerateResponse, String> {
        Err("the runtime streams every model call".into())
    }

    async fn stream(
        &self,
        _config: &AgentConfig,
        _request: &ModelGenerateRequest,
        sink: &dyn ModelStreamSink,
    ) -> Result<(), String> {
        sink.emit(ModelStreamFrame::Served {
            provider: "anthropic".into(),
            model: "claude-sonnet-5-5".into(),
            reason: "was rate limited".into(),
        })
        .await?;
        sink.emit(ModelStreamFrame::Final(ModelGenerateResponse {
            content: text("done"),
            tool_calls: None,
            usage: usage(7, 3),
            stop_reason: ModelStopReason::End,
        }))
        .await
    }
}

#[test]
fn a_step_answered_by_a_fallback_reports_the_model_before_its_usage() {
    let frames = Arc::new(Frames::default());
    let mut runtime = AgentRuntime::new(config(&[]), Arc::new(ServedByFallback));
    runtime.init();
    runtime.set_run_id("run_f");
    runtime.set_run_observer(frames.clone());

    let result = block_on(runtime.run(text("hi")));

    assert_eq!(result.status, TaskStatus::Success);
    let frames = frames.take();
    let served_at = frames
        .iter()
        .position(|frame| {
            *frame
                == RunFrame::ModelServed {
                    step_id: "run_f:1".into(),
                    provider: "anthropic".into(),
                    model: "claude-sonnet-5-5".into(),
                    reason: "was rate limited".into(),
                }
        })
        .expect("a ModelServed frame for the step");
    let usage_at = frames
        .iter()
        .position(|frame| matches!(frame, RunFrame::StepUsage { .. }))
        .unwrap();
    assert!(served_at < usage_at);
}

#[test]
fn a_step_answered_by_the_primary_reports_no_model() {
    let frames = Arc::new(Frames::default());
    let mut runtime = AgentRuntime::new(
        config(&[]),
        Arc::new(UsageThenEnd {
            usage: None,
            cancel: None,
            error: None,
        }),
    );
    runtime.init();
    runtime.set_run_observer(frames.clone());

    block_on(runtime.run(text("hi")));

    assert!(!frames
        .take()
        .iter()
        .any(|frame| matches!(frame, RunFrame::ModelServed { .. })));
}

struct CheckpointFailure(crate::turn_recovery::TurnPhase);
#[async_trait]
impl crate::turn_recovery::TurnCheckpointSink for CheckpointFailure {
    async fn save(&self, checkpoint: crate::turn_recovery::TurnCheckpoint) -> Result<(), String> {
        if checkpoint.phase == self.0 {
            Err("checkpoint disk unavailable".into())
        } else {
            Ok(())
        }
    }
}

#[test]
fn turn_checkpoint_save_failure_stops_at_each_effect_boundary() {
    use crate::turn_recovery::{TurnBinding, TurnPhase};
    for (phase, models, tools) in [
        (TurnPhase::BeforeModel, 0, 0),
        (TurnPhase::ModelResponded, 1, 0),
        (TurnPhase::ToolsSettled, 1, 1),
    ] {
        let (mut runtime, frames) = runtime_with(
            Arc::new(StreamingModel {
                tool: Some("search"),
            }),
            &["search"],
        );
        let binding = TurnBinding {
            root_run_id: "root".into(),
            attempt_run_id: "run".into(),
            agent_id: runtime.id().into(),
            session_id: "room".into(),
            original_input_digest: "a".repeat(64),
            attempt_input_digest: "a".repeat(64),
            workspace_digest: "b".repeat(64),
            config_digest: "c".repeat(64),
            automatic_eligible: true,
        };
        runtime.set_turn_checkpoint_sink(binding, Arc::new(CheckpointFailure(phase)));
        let tool_calls = Arc::new(Mutex::new(0));
        let count = tool_calls.clone();
        let result = block_on(runtime.run_with_tools(text("weather?"), move |_, _, _| {
            *count.lock().unwrap() += 1;
            async { TaskResult::success(text("sunny"), 0) }
        }));
        assert_eq!(result.status, TaskStatus::Error, "{phase:?}");
        assert!(result
            .error
            .unwrap()
            .contains("checkpoint disk unavailable"));
        assert_eq!(*tool_calls.lock().unwrap(), tools, "{phase:?}");
        let observed = frames.take();
        assert_eq!(
            observed
                .iter()
                .filter_map(|f| match f {
                    RunFrame::StepUsage { usage, .. } => Some(usage.total_tokens),
                    _ => None,
                })
                .sum::<u64>(),
            (models * 5) as u64,
            "known usage survives {phase:?}"
        );
        let started = observed
            .iter()
            .filter(|frame| matches!(frame, RunFrame::StepStarted { .. }))
            .count();
        assert_eq!(started, models, "{phase:?}");
    }
}

struct StopDuringCheckpoint(CancelSignal);
#[async_trait]
impl crate::turn_recovery::TurnCheckpointSink for StopDuringCheckpoint {
    async fn save(&self, _: crate::turn_recovery::TurnCheckpoint) -> Result<(), String> {
        self.0.cancel();
        Err("owner stopped while checkpoint awaited storage".into())
    }
}

struct StopDuringResponseCheckpoint(CancelSignal);
#[async_trait]
impl crate::turn_recovery::TurnCheckpointSink for StopDuringResponseCheckpoint {
    async fn save(&self, checkpoint: crate::turn_recovery::TurnCheckpoint) -> Result<(), String> {
        if checkpoint.phase == crate::turn_recovery::TurnPhase::ModelResponded {
            self.0.cancel();
            Err("stopped while saving observed response".into())
        } else {
            Ok(())
        }
    }
}

#[test]
fn stopped_response_checkpoint_pairs_every_tool_without_dispatch() {
    use crate::turn_recovery::TurnBinding;
    let (mut runtime, _) = runtime_with(
        Arc::new(StreamingModel {
            tool: Some("search"),
        }),
        &["search"],
    );
    let control = RunControl::new();
    let sink = Arc::new(StopDuringResponseCheckpoint(control.cancel.clone()));
    runtime.set_run_control(control);
    runtime.set_turn_checkpoint_sink(
        TurnBinding {
            root_run_id: "root".into(),
            attempt_run_id: "run".into(),
            agent_id: runtime.id().into(),
            session_id: "room".into(),
            original_input_digest: "a".repeat(64),
            attempt_input_digest: "a".repeat(64),
            workspace_digest: "b".repeat(64),
            config_digest: "c".repeat(64),
            automatic_eligible: false,
        },
        sink,
    );
    let result = block_on(runtime.run_with_tools(text("search"), |_, _, _| async {
        panic!("stopped response must never dispatch")
    }));
    assert_eq!(result.error.as_deref(), Some(RUN_STOPPED_ERROR));
    assert_eq!(
        runtime
            .messages()
            .iter()
            .map(|m| m.role)
            .collect::<Vec<_>>(),
        vec![MessageRole::User, MessageRole::Assistant, MessageRole::Tool]
    );
    assert_eq!(
        string_metadata(&runtime.messages()[2], "toolCallId"),
        Some("call-1")
    );
    assert!(runtime.messages()[2]
        .content
        .text
        .contains(crate::CANCELLED_TOOL_RESULT));
}

#[test]
fn owner_stop_while_checkpoint_awaits_preserves_stopped_outcome() {
    use crate::turn_recovery::TurnBinding;
    let (mut runtime, frames) = runtime_with(Arc::new(StreamingModel { tool: None }), &[]);
    let control = RunControl::new();
    let sink = Arc::new(StopDuringCheckpoint(control.cancel.clone()));
    runtime.set_run_control(control);
    runtime.set_turn_checkpoint_sink(
        TurnBinding {
            root_run_id: "root".into(),
            attempt_run_id: "run".into(),
            agent_id: runtime.id().into(),
            session_id: "room".into(),
            original_input_digest: "a".repeat(64),
            attempt_input_digest: "a".repeat(64),
            workspace_digest: "b".repeat(64),
            config_digest: "c".repeat(64),
            automatic_eligible: true,
        },
        sink,
    );
    let result = block_on(runtime.run(text("reply")));
    assert_eq!(result.error.as_deref(), Some(RUN_STOPPED_ERROR));
    assert!(!frames
        .take()
        .iter()
        .any(|f| matches!(f, RunFrame::StepStarted { .. })));
}
