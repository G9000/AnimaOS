//! Consecutive requests of one chat must repeat everything the provider can
//! reuse, byte for byte, with the changing details after it.
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use anima_core::{
    AgentConfig, AgentRuntime, Content, Message, MessageRole, ModelAdapter, ModelGenerateRequest,
    ModelGenerateResponse, ModelStopReason, Provider, ProviderResult, TaskResult, TaskStatus,
    TokenUsage, ToolCall,
};
use serde_json::{json, Value};

/// Calls two tools for each new message, then answers.
struct Capture(Mutex<Vec<ModelGenerateRequest>>);

#[async_trait::async_trait]
impl ModelAdapter for Capture {
    fn provider(&self) -> &str {
        "capture"
    }

    async fn generate(
        &self,
        _config: &AgentConfig,
        request: &ModelGenerateRequest,
    ) -> Result<ModelGenerateResponse, String> {
        self.0.lock().unwrap().push(request.clone());
        let act = request.messages.last().unwrap().role == MessageRole::User;
        Ok(ModelGenerateResponse {
            content: text(if act { "Looking" } else { "Done" }),
            tool_calls: act.then(|| {
                ["a", "b"]
                    .map(|side| ToolCall {
                        id: format!("{side}{}", request.messages.len()),
                        name: "look".into(),
                        args: BTreeMap::new(),
                    })
                    .to_vec()
            }),
            usage: TokenUsage::default(),
            stop_reason: if act {
                ModelStopReason::ToolCall
            } else {
                ModelStopReason::End
            },
        })
    }
}

struct Clock(AtomicUsize);

#[async_trait::async_trait]
impl Provider for Clock {
    fn name(&self) -> &str {
        "clock"
    }
    fn description(&self) -> &str {
        "Moves on every request"
    }
    fn refresh_each_model_request(&self) -> bool {
        true
    }
    async fn get(&self, _: &AgentRuntime, _: &Message) -> Result<ProviderResult, String> {
        Ok(ProviderResult {
            text: format!("tick {}", self.0.fetch_add(1, Ordering::SeqCst)),
            metadata: None,
        })
    }
}

fn text(value: &str) -> Content {
    Content {
        text: value.into(),
        ..Content::default()
    }
}

fn config(provider: &str, model: &str) -> AgentConfig {
    serde_json::from_value(json!({
        "name":"Ada", "provider":provider, "model":model, "system":"Owner voice",
        "tools":[{"name":"look", "description":"Look", "parameters_schema":{}}],
    }))
    .unwrap()
}

/// The four requests of a chat with two messages, each using tools.
async fn chat() -> Vec<ModelGenerateRequest> {
    let model = Arc::new(Capture(Mutex::default()));
    let mut runtime = AgentRuntime::new(config("capture", "capture"), model.clone());
    runtime.register_provider(Arc::new(Clock(AtomicUsize::new(0))));
    runtime.init();
    for input in ["First", "Second"] {
        let history = runtime.messages().to_vec();
        let reply = runtime
            .run_in_room_with_context_and_tools(
                "room".into(),
                history,
                text(input),
                |_, _, _| async { TaskResult::success(text("seen"), 1) },
            )
            .await;
        assert_eq!(reply.status, TaskStatus::Success);
    }
    let requests = model.0.lock().unwrap().clone();
    assert_eq!(requests.len(), 4);
    requests
}

fn one_off(mut request: ModelGenerateRequest) -> ModelGenerateRequest {
    request.stable_system_len = None;
    request
}

#[tokio::test]
async fn chatgpt_repeats_everything_before_the_current_details() {
    let config = config("chatgpt", "gpt-6-luna");
    let requests = chat().await;
    let bodies: Vec<_> = requests
        .iter()
        .map(|request| crate::chatgpt::request_body(&config, request).unwrap())
        .collect();
    for (step, body) in bodies.iter().enumerate() {
        let note = body["input"].as_array().unwrap().last().unwrap();
        assert_eq!(note["role"], "developer");
        let note = note["content"][0]["text"].as_str().unwrap();
        assert!(note.contains(&format!("tick {step}")));
        assert!(!body["instructions"].as_str().unwrap().contains("tick"));
    }
    for pair in bodies.windows(2) {
        assert_eq!(pair[0]["instructions"], pair[1]["instructions"]);
        assert_eq!(pair[0]["tools"], pair[1]["tools"]);
        let (_, repeated) = pair[0]["input"].as_array().unwrap().split_last().unwrap();
        assert!(pair[1]["input"].as_array().unwrap().starts_with(repeated));
    }

    let whole = one_off(requests[0].clone());
    let body = crate::chatgpt::request_body(&config, &whole).unwrap();
    assert_eq!(body["instructions"], whole.system);
    assert_eq!(body["input"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn only_openais_own_endpoint_gets_a_system_message_after_the_chat() {
    let requests = chat().await;
    let body = |provider: &str, base_url: Option<&str>, request: &ModelGenerateRequest| {
        let definition = crate::provider_definitions()
            .iter()
            .find(|definition| definition.id == provider)
            .unwrap();
        let shape = crate::adapter::openai_request_shape(
            definition,
            base_url.unwrap_or(definition.default_base_url),
            "model",
        );
        let mut body = crate::openai_compatible::build_openai_compatible_body(
            &config(provider, "model"),
            request,
        )
        .unwrap();
        crate::adapter::shape_openai_body(&mut body, shape, request);
        body["messages"].as_array().unwrap().clone()
    };
    for pair in requests.windows(2) {
        let earlier = body("openai", None, &pair[0]);
        let (note, repeated) = earlier.split_last().unwrap();
        assert_eq!(note["role"], "system");
        assert!(note["content"].as_str().unwrap().contains("tick"));
        assert!(body("openai", None, &pair[1]).starts_with(repeated));
    }
    // Many other servers refuse one there, so they get the text in one piece.
    for (provider, base_url) in [
        ("openai", Some("http://127.0.0.1:8081/v1")),
        ("mistral", None),
        ("openrouter", None),
        ("ollama", None),
    ] {
        let messages = body(provider, base_url, &requests[1]);
        assert_eq!(messages[0]["content"], requests[1].system, "{provider}");
        assert_eq!(messages.last().unwrap()["role"], "tool", "{provider}");
    }
}

/// Every content block in order without marks, and the positions that had one.
fn blocks(body: &Value) -> (Vec<(String, Value)>, Vec<usize>) {
    let mut all = Vec::new();
    let mut marked = Vec::new();
    for message in body["messages"].as_array().unwrap() {
        for block in message["content"].as_array().unwrap() {
            let mut block = block.clone();
            if let Some(mark) = block.as_object_mut().unwrap().remove("cache_control") {
                assert_eq!(mark, json!({"type":"ephemeral"}));
                marked.push(all.len());
            }
            all.push((message["role"].as_str().unwrap().into(), block));
        }
    }
    (all, marked)
}

#[tokio::test]
async fn claude_rereads_the_previous_request_from_its_marks() {
    let config = config("anthropic", "claude-sonnet-5");
    let requests = chat().await;
    let bodies: Vec<_> = requests
        .iter()
        .map(|request| crate::anthropic::build_anthropic_body(&config, request).unwrap())
        .collect();
    for (step, body) in bodies.iter().enumerate() {
        let system = body["system"].as_array().unwrap();
        assert_eq!(system.len(), 1);
        assert_eq!(system[0]["cache_control"], json!({"type":"ephemeral"}));
        let fixed = system[0]["text"].as_str().unwrap();
        assert!(fixed.starts_with("Owner voice") && !fixed.contains("tick"));
        assert!(fixed.contains("<anima_context>"), "the note is explained");
        let (all, marked) = blocks(body);
        let (role, note) = all.last().unwrap();
        assert_eq!(role, "user");
        let note = note["text"].as_str().unwrap();
        assert!(note.starts_with("<anima_context>\n") && note.contains(&format!("tick {step}")));
        assert_eq!(marked.last(), Some(&(all.len() - 2)));
        // Claude accepts four marks: one is on the instructions.
        assert_eq!(marked.len(), if step == 0 { 1 } else { 2 });
    }
    for pair in bodies.windows(2) {
        assert_eq!(pair[0]["system"], pair[1]["system"]);
        assert_eq!(pair[0]["tools"], pair[1]["tools"]);
        let (earlier, saved) = blocks(&pair[0]);
        let (later, looked_up) = blocks(&pair[1]);
        let end = *saved.last().unwrap();
        assert_eq!(earlier[..=end], later[..=end]);
        assert_eq!(looked_up[0], end, "looks up exactly what was saved");
    }
}

#[tokio::test]
async fn claude_one_off_requests_save_nothing() {
    let config = config("anthropic", "claude-sonnet-5");
    for request in chat().await {
        let request = one_off(request);
        let body = crate::anthropic::build_anthropic_body(&config, &request).unwrap();
        assert_eq!(body["system"], request.system);
        assert!(!body.to_string().contains("cache_control"));
        assert!(!body.to_string().contains("anima_context"));
    }
}

#[tokio::test]
async fn claude_keeps_the_details_with_the_instructions_without_a_user_turn() {
    let config = config("anthropic", "claude-sonnet-5");
    let mut request = chat().await.remove(2);
    request.messages.truncate(2);
    assert_eq!(
        request.messages.last().unwrap().role,
        MessageRole::Assistant
    );
    let body = crate::anthropic::build_anthropic_body(&config, &request).unwrap();
    let system = body["system"].as_array().unwrap();
    assert_eq!(system.len(), 2);
    assert!(system[0].get("cache_control").is_some());
    assert!(system[1]["text"].as_str().unwrap().contains("tick 2"));
    assert!(system[1].get("cache_control").is_none());
}
