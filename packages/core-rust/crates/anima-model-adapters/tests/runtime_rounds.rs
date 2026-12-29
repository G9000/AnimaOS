//! Offline timing probe for repeated model requests. No network, filesystem or inference.
use anima_core::{
    request_budget::RequestBudget, AgentConfig, AgentRuntime, Content, DataValue, Message,
    MessageRole, ModelAdapter, ModelGenerateRequest, ModelGenerateResponse, ModelStopReason,
    ModelToolSelector, TaskResult, TaskStatus, ToolCall, ToolDescriptor,
};
use anima_model_adapters::ModelTokenEstimator;
use async_trait::async_trait;
use std::collections::BTreeSet;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Instant;

struct Script {
    round: AtomicUsize,
    rounds: usize,
    history: usize,
}

impl ModelToolSelector for Script {
    fn visible_tool_names(&self) -> BTreeSet<String> {
        (0..12).map(|i| format!("read_{i}")).collect()
    }
}

#[async_trait]
impl ModelAdapter for Script {
    fn provider(&self) -> &str {
        "offline"
    }

    async fn generate(
        &self,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
    ) -> Result<ModelGenerateResponse, String> {
        let round = self.round.fetch_add(1, Ordering::Relaxed);
        assert_eq!(config.tools.as_ref().unwrap().len(), 12);
        assert_eq!(request.messages.len(), self.history + 1 + round * 2);
        let mut response = ModelGenerateResponse {
            content: Content {
                text: "answer".into(),
                ..Default::default()
            },
            usage: Default::default(),
            stop_reason: ModelStopReason::End,
            tool_calls: None,
        };
        if round < self.rounds {
            response.stop_reason = ModelStopReason::ToolCall;
            response.tool_calls = Some(vec![ToolCall {
                name: "read_0".into(),
                id: format!("call_{round}"),
                args: [("index".into(), DataValue::Number(round as f64))].into(),
            }]);
        }
        Ok(response)
    }
}

#[tokio::test]
#[ignore = "manual offline runtime latency comparison"]
async fn measure_runtime_rounds() {
    for (provider, model, turns, rounds) in [
        ("custom", "local", 0, 0),
        ("custom", "local", 128, 6),
        ("openai", "gpt-4o", 128, 6),
    ] {
        let mut config: AgentConfig = serde_json::from_value(serde_json::json!({
            "name":"probe","provider":provider,"model":model
        }))
        .unwrap();
        config.tools = Some(
            (0..150)
                .map(|i| ToolDescriptor {
                    name: format!("read_{i}"),
                    description: format!("Read record {i} from an authorized source."),
                    parameters_schema: [
                        ("type".into(), DataValue::String("object".into())),
                        (
                            "properties".into(),
                            DataValue::Object(
                                (0..6)
                                    .map(|j| {
                                        (
                                            format!("field_{j}"),
                                            DataValue::Object(
                                                [
                                                    (
                                                        "type".into(),
                                                        DataValue::String("string".into()),
                                                    ),
                                                    (
                                                        "description".into(),
                                                        DataValue::String(format!(
                                                            "Field {j} of record {i}"
                                                        )),
                                                    ),
                                                ]
                                                .into(),
                                            ),
                                        )
                                    })
                                    .collect(),
                            ),
                        ),
                    ]
                    .into(),
                    examples: None,
                })
                .collect(),
        );
        let history: Vec<_> = (0..turns * 2)
            .map(|i| Message {
                id: i.to_string(),
                room_id: "room".into(),
                agent_id: "agent".into(),
                created_at_ms: i as u64,
                role: if i % 2 == 0 {
                    MessageRole::User
                } else {
                    MessageRole::Assistant
                },
                content: Content {
                    text: format!(
                        "Record {i}: {}",
                        "Compare the latest results with the original values. ".repeat(3)
                    ),
                    ..Default::default()
                },
            })
            .collect();
        let mut samples = Vec::new();
        for sample in 0..24 {
            let script = Arc::new(Script {
                round: AtomicUsize::new(0),
                rounds,
                history: history.len(),
            });
            let mut runtime = AgentRuntime::new(config.clone(), script.clone());
            runtime.set_request_budget(RequestBudget::new(
                100_000,
                ModelTokenEstimator::for_config(&config),
            ));
            runtime.set_model_tool_selector(Some(script.clone()));
            let messages = history.clone();
            let start = Instant::now();
            let result = runtime
                .run_with_context_and_tools(messages, Content::default(), |_, _, call| async move {
                    TaskResult::success(
                        Content {
                            text: format!("{} {}", call.id, "evidence ".repeat(100)),
                            ..Default::default()
                        },
                        0,
                    )
                })
                .await;
            let elapsed = start.elapsed().as_micros();
            assert_eq!(result.status, TaskStatus::Success);
            assert_eq!(script.round.load(Ordering::Relaxed), rounds + 1);
            if sample >= 3 {
                samples.push(elapsed);
            }
        }
        samples.sort_unstable();
        eprintln!(
            "{provider} turns={turns} rounds={rounds} us p50={} p95={} samples={samples:?}",
            samples[10], samples[19]
        );
    }
}
