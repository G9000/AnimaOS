//! Providers must accept both the turn that opens a conversation and later
//! turns whose saved history starts with the agent's own message.
use std::sync::{Arc, Mutex};

use anima_core::{
    is_opening_message, AgentConfig, AgentRuntime, Content, ModelAdapter, ModelGenerateRequest,
    ModelGenerateResponse, ModelStopReason, TaskStatus, TokenUsage,
};
use serde_json::{json, Value};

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
        Ok(ModelGenerateResponse {
            content: text("Hello"),
            tool_calls: None,
            usage: TokenUsage::default(),
            stop_reason: ModelStopReason::End,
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
    serde_json::from_value(json!({"name":"Ada", "provider":provider, "model":model})).unwrap()
}

/// The body's conversation messages: their roles, after checking each has text.
fn conversation(body: &Value) -> Vec<String> {
    body["messages"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|message| message["role"] != "system")
        .map(|message| {
            let content = &message["content"];
            let written = content.as_str().or(content[0]["text"].as_str());
            assert!(!written.unwrap().is_empty());
            message["role"].as_str().unwrap().to_string()
        })
        .collect()
}

#[tokio::test]
async fn an_opening_and_the_turn_after_it_are_valid_for_both_provider_styles() {
    let model = Arc::new(Capture(Mutex::default()));
    let mut runtime = AgentRuntime::new(config("openai", "gpt-5.4"), model.clone());
    runtime.init();
    let opened = runtime.open_conversation("room".into()).await;
    assert_eq!(opened.status, TaskStatus::Success);
    let history = runtime.messages().to_vec();
    assert_eq!(history.len(), 1);
    assert!(is_opening_message(&history[0]));
    runtime
        .run_in_room_with_context("room".into(), history, text("I am Sam"))
        .await;

    let requests = model.0.lock().unwrap();
    let expected: [&[&str]; 2] = [&["user"], &["user", "assistant", "user"]];
    assert_eq!(requests.len(), expected.len());
    for (request, roles) in requests.iter().zip(expected) {
        let anthropic = crate::anthropic::build_anthropic_body(
            &config("anthropic", "claude-sonnet-4-5"),
            request,
            true,
        )
        .unwrap();
        let openai = crate::openai_compatible::build_openai_compatible_body(
            &config("openai", "gpt-5.4"),
            request,
        )
        .unwrap();
        assert_eq!(conversation(&anthropic), roles);
        assert_eq!(conversation(&openai), roles);
        assert!(anthropic.get("tools").is_none());
        assert!(openai.get("tools").is_none());
    }
}
