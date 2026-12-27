//! Offline timing probe. The model waits after its first word so a fast EOF
//! cannot hide a delayed first delta. Wall-clock measurements are never gates.
use super::{budgeted, chat_request, message, seed, MessageRole, ScriptedModel, Step};
use crate::agent_runs::test_support::{calculate_call, next_event, Gate};
use crate::live::LiveEventBody;
use crate::runs::RunSource;
use std::time::Instant;

#[tokio::test]
#[ignore = "manual offline reply latency comparison"]
async fn measure_reply_latency() {
    const WARMUPS: usize = 3;
    const SAMPLES: usize = 21;
    for (turns, tool) in [(0, false), (128, false), (0, true)] {
        let mut timings = [Vec::new(), Vec::new(), Vec::new()];
        for sample in 0..WARMUPS + SAMPLES {
            let gate = Gate::new();
            let mut steps = vec![Step::Hold(vec!["42"])];
            if tool {
                steps.insert(0, Step::Tools(vec![calculate_call("math", "6*7")]));
            }
            let model = ScriptedModel::gated(steps, gate.clone());
            let (coordinator, agent) = budgeted(64_000.0, model.clone()).await;
            let mut history = Vec::new();
            for i in 0..turns {
                for (role, text) in [
                    (MessageRole::User, format!("Summarize item {i}")),
                    (
                        MessageRole::Assistant,
                        "An example with a decision and its supporting evidence. ".repeat(18),
                    ),
                ] {
                    history.push(message(
                        &agent,
                        "chat:ctx",
                        &format!("item-{}", history.len()),
                        role,
                        &text,
                    ));
                }
            }
            let hub = {
                let mut state = coordinator.state.write().await;
                seed(&mut state, &agent, history);
                state.live.clone()
            };
            let mut subscription = hub.subscribe(&agent).unwrap();
            let mut request = chat_request(&agent, "chat:ctx", "What is six times seven?");
            request.source = RunSource::Web;
            let start = Instant::now();
            let run = tokio::spawn(async move { coordinator.run(request).await });
            gate.entered().await;
            let setup = start.elapsed();
            let round = Instant::now();
            if tool {
                gate.release();
                gate.entered().await;
            }
            let tool_time = round.elapsed();
            let release = Instant::now();
            gate.release();
            let event = loop {
                let event = next_event(&mut subscription).await;
                if let LiveEventBody::StepDelta { text, offset, .. } = &event.body {
                    assert_eq!((text.as_str(), *offset), ("42", 0));
                    break event;
                }
            };
            let delivery = release.elapsed();
            hub.runs()
                .control(event.run_id.as_deref().unwrap())
                .unwrap()
                .cancel
                .cancel();
            run.await.unwrap().unwrap();
            let requests = model.requests();
            assert_eq!(requests.len(), if tool { 2 } else { 1 });
            assert_eq!(requests[0].messages.len(), 2 * turns + 1);
            if sample >= WARMUPS {
                for (group, time) in timings.iter_mut().zip([setup, tool_time, delivery]) {
                    group.push(time.as_micros());
                }
            }
        }
        for (label, mut values) in ["setup", "tool", "delivery"].into_iter().zip(timings) {
            if label == "tool" && !tool {
                continue;
            }
            values.sort_unstable();
            eprintln!(
                "turns={turns} tool={tool} {label}_us p50={} p95={} samples={values:?}",
                values[SAMPLES / 2],
                values[(SAMPLES * 95).div_ceil(100) - 1]
            );
        }
    }
}
