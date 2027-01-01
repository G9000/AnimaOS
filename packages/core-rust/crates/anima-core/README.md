# anima-core

Use `AgentRuntime` when your application owns model calls, history and tool dispatch. [Implement a host](#implementing-a-host) to run an offline echo agent. For a provider catalog and a tool registry, follow the [Rust Core Quick Start](../../../../apps/docs/src/content/docs/rust-core.mdx). For persisted admissions, approvals and recovery, see [`DurableHarness`](../anima-harness/README.md#explicit-durable-embedding).

## Contents

- [Architecture](#architecture)
- [Core Traits](#core-traits)
- [Agent Execution Loop](#agent-execution-loop)
- [Step Checkpointing](#step-checkpointing)
- [Events](#events)
- [Testing](#testing)
- [Implementing a Host](#implementing-a-host)
- [Adding a New Tool](#adding-a-new-tool)
- [Executor Compatibility](#executor-compatibility)

---

## Architecture

`anima-core` defines the agent loop and the interfaces a host can implement. It has no HTTP client, database driver or async executor dependency. Your host supplies an executor and a model adapter. Context providers, evaluators and step storage are optional.

```mermaid
graph LR
    Host -->|config and input| Runtime[AgentRuntime]
    Runtime -->|model request| Adapter[ModelAdapter]
    Runtime -->|context| Provider
    Runtime -->|review| Evaluator
    Runtime -->|tool steps| DatabaseAdapter
    Runtime -->|tool calls| Handler[Host executor]
    Runtime -->|TaskResult| Host
```

---

## Core Traits

### `ModelAdapter`

```rust
#[async_trait]
pub trait ModelAdapter: Send + Sync {
    fn provider(&self) -> &str;
    async fn generate(
        &self,
        config: &AgentConfig,
        request: &ModelGenerateRequest,
    ) -> Result<ModelGenerateResponse, String>;
}
```

The default `stream` implementation calls `generate` and emits a final frame. With an execution context attached, the runtime calls `stream_controlled`. The default controlled path requires `single_attempt_contract()` to return true. Only opt in for one physical attempt with no hidden retries or detached work. Adapters with retries must account for each attempt at the transport boundary. See the [full trait](src/model.rs).

### `DatabaseAdapter`

```rust
#[async_trait]
pub trait DatabaseAdapter: Send + Sync {
    async fn write_step(&self, step: &Step) -> PersistenceResult<()>;
    async fn get_step_by_idempotency_key(
        &self,
        agent_id: &str,
        key: &str,
    ) -> PersistenceResult<Option<Step>>;
    async fn list_agent_steps(&self, agent_id: &str) -> PersistenceResult<Vec<Step>>;
}
```

Call `set_database()` to enable [tool checkpoints](#step-checkpointing). Adapters must make writes idempotent by `(agent_id, idempotency_key)` and preserve terminal results.

### `Provider`

```rust
#[async_trait]
pub trait Provider: Send + Sync {
    fn name(&self) -> &str;
    fn description(&self) -> &str;
    fn priority(&self) -> u8 { 0 }
    async fn get(
        &self,
        runtime: &AgentRuntime,
        message: &Message,
    ) -> Result<ProviderResult, String>;
}
```

The runtime calls providers in descending priority order and preserves registration order for ties. It reuses their text for the rest of the run unless a provider opts into `refresh_each_model_request()`. Text that stays the same between messages can opt into `stable_between_messages()`, which places it with the fixed instructions so a model provider can reuse the conversation after it.

### `Evaluator`

```rust
#[async_trait]
pub trait Evaluator: Send + Sync {
    fn name(&self) -> &str;
    fn description(&self) -> &str;
    fn priority(&self) -> u8 { 0 }
    async fn validate(&self, runtime: &AgentRuntime, message: &Message) -> Result<bool, String>;
    async fn evaluate(
        &self,
        runtime: &AgentRuntime,
        message: &Message,
        response: &Content,
    ) -> Result<EvaluatorResult, String>;
}
```

Runs after the model returns a final answer (not after tool calls). Evaluators run in descending priority order, with ties preserving registration order. They return an explicit `EvaluatorDecision`: accept the response, request a bounded correction retry with feedback, or abort the task with a failure reason. If `validate` returns `false`, the evaluator is skipped for that turn.

---

## Agent Execution Loop

All run methods share the [same loop](src/runtime.rs). Use `run_with_tools` to supply the tool executor.

```mermaid
sequenceDiagram
    participant Host
    participant Runtime as AgentRuntime
    participant Providers
    participant Model as ModelAdapter
    participant DB as DatabaseAdapter
    participant Tools as execute_tool (host)

    Host->>Runtime: run_with_tools(input, execute_tool)
    Runtime->>Runtime: mark_running()
    Runtime->>Providers: get() — build context
    Providers-->>Runtime: context parts

    loop until completion or a stop condition
        Runtime->>Model: stream or stream_controlled
        Model-->>Runtime: ModelGenerateResponse

        alt stop_reason = End | MaxTokens
            Runtime->>Runtime: run_evaluators()
            Runtime->>Runtime: mark_completed()
            Runtime-->>Host: TaskResult ✓
        else stop_reason = ToolCall
            Runtime->>DB: write_step(Pending) × N
            par parallel dispatch
                Runtime->>Tools: execute_tool(call_1)
            and
                Runtime->>Tools: execute_tool(call_2)
            end
            Tools-->>Runtime: results
            Runtime->>DB: write_step(Done | Failed) × N
            Note over Runtime: append tool results to conversation
        end
    end

    Note over Runtime,Host: Tool round limit reached → one tool-free final request
```

The runtime polls a batch of tool calls concurrently and feeds the results into the next request. It skips step storage when no database is attached. After the configured tool rounds (eight by default), the model gets one final request without tools. A tool request, empty text or truncation on that request fails the turn.

---

## Step Checkpointing

With a database attached, the runtime checks every saved step before writing any new `Pending` records. Dispatch starts only after all pending writes succeed. Separate runtimes can race, so this interface cannot guarantee exactly-once execution.

### State machine

```mermaid
stateDiagram-v2
    direction LR
    [*] --> Pending : write_step (before execution)
    Pending --> Done : execution succeeds
    Pending --> Failed : execution fails
    Done --> Done : write_step (no-op)
    Failed --> Failed : write_step (no-op)
```

Recovery reuses a terminal result only when the agent, key, step type, status and decoded output agree. A lookup error, mismatched record, unreadable result, existing pending step or failed pending write blocks the entire batch. Reconcile pending records before retrying because an earlier attempt may have had effects.

### Idempotency key

The key binds the agent, iteration, position in the batch, tool name and arguments to a durable retry key when supplied. Otherwise it uses the message, room and optional run ID. Concurrent runs can share a step index.

After execution, a failed terminal write emits an `AgentMessage` event. The runtime retains the actual tool result and continues.

---

## Events

`AgentRuntime` emits `EngineEvent` values throughout execution. Register a listener with `set_event_listener`:

```rust
runtime.set_event_listener(Arc::new(|event| {
    println!("{}: {:?}", event.event_type.as_str(), event.data);
}));
```

`runtime.events()` and `snapshot().events` expose at most the latest 500 events. Use the listener to retain a longer log in your host.

Each event has a stable `id`, an `event_type`, an optional `agent_id`, an explicit epoch-millisecond `timestamp_ms`, and a `data` payload.

### Event types

| Event string       | When emitted                                   |
| ------------------ | ---------------------------------------------- |
| `agent:spawned`    | After `init()`                                 |
| `agent:started`    | When `run` begins                              |
| `agent:completed`  | Task finished successfully                     |
| `agent:failed`     | Task ended in error                            |
| `agent:terminated` | `stop()` called                                |
| `agent:message`    | Every message recorded (user, assistant, tool) |
| `agent:tokens`     | After each LLM response                        |
| `task:started`     | Same tick as `agent:started`                   |
| `task:completed`   | Same tick as `agent:completed`                 |
| `task:failed`      | Same tick as `agent:failed`                    |
| `tool:before`      | Before tool dispatch                           |
| `tool:after`       | After tool result received                     |

---

## Testing

From the repository root, run `bun run core:check` for formatting, strict Clippy and all core tests. Run `bun run core:install-hook` once per clone to check core changes before pushing. The hook checks that the local inputs match the proposed commit.

`bun run core:comments` runs the comment check used by `bun run typecheck` and `bun run rust:lint`. Ordinary Rust comments may span two lines and 160 characters per block, with up to four comment lines in any 20 lines. Rustdoc and string literals are exempt.

---

## Implementing a Host

This example uses only `anima-core` from AnimaOS. The adapter echoes the latest message, so you can exercise the loop without a model server, API key or daemon.

Create a binary crate next to the AnimaOS checkout with `cargo new --bin echo-agent`. In its `Cargo.toml`, add these lines under `[dependencies]`. Adjust the checkout directory name if needed.

```toml
anima-core = { path = "../AnimaOS/packages/core-rust/crates/anima-core" }
async-trait = "0.1"
tokio = { version = "1", features = ["macros", "rt"] }
```

Put the following in the binary's `src/main.rs`.

```rust
use std::sync::Arc;

use anima_core::{
    AgentConfig, AgentRuntime, Content, ModelAdapter, ModelGenerateRequest,
    ModelGenerateResponse, ModelStopReason, TaskStatus, TokenUsage,
};
use async_trait::async_trait;

struct Echo;

#[async_trait]
impl ModelAdapter for Echo {
    fn provider(&self) -> &str {
        "local"
    }

    async fn generate(
        &self,
        _config: &AgentConfig,
        request: &ModelGenerateRequest,
    ) -> Result<ModelGenerateResponse, String> {
        let last = request.messages.last().ok_or("missing input")?;
        Ok(ModelGenerateResponse {
            content: Content {
                text: format!("Echo: {}", last.content.text),
                attachments: None,
                metadata: None,
            },
            tool_calls: None,
            usage: TokenUsage::default(),
            stop_reason: ModelStopReason::End,
        })
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), String> {
    let config = AgentConfig {
        name: "echo-agent".into(),
        model: "echo".into(),
        provider: Some("local".into()),
        system: Some("Repeat the user's message.".into()),
        bio: None,
        lore: None,
        knowledge: None,
        topics: None,
        adjectives: None,
        style: None,
        tools: None,
        plugins: None,
        settings: None,
        fallbacks: Vec::new(),
    };
    let mut runtime = AgentRuntime::new(config, Arc::new(Echo));
    runtime.init();
    let input = Content {
        text: "Hello".into(),
        attachments: None,
        metadata: None,
    };
    let result = runtime.run(input).await;
    match result.status {
        TaskStatus::Success => println!("{}", result.data.ok_or("missing reply")?.text),
        TaskStatus::Error => return Err(result.error.unwrap_or_default()),
    }
    Ok(())
}
```

Run `cargo run` from `echo-agent`. You should see `Echo: Hello`. Change the input to verify that the adapter reads the request. This example uses the default `stream` path without an execution context. When embedding with a shared execution budget, implement the [controlled adapter contract](src/model.rs) as well.

`init()` records the spawn event. `run(input)` starts a fresh room with no prior history. For a follow-up, supply the previous messages with `run_with_context(history, input)`, or choose the room explicitly with `run_in_room_with_context(room_id, history, input)`. Select history for the intended conversation before passing it to the runtime.

## Adding a New Tool

A host supplies both the description the model sees and the code that executes a call. For a complete working example with a registry, see [the harness chat tool](../anima-harness/examples/chat.rs).

1. Add a `ToolDescriptor` to `config.tools` before constructing the runtime. Give it a unique name, a description and a schema for the arguments.
2. Call `run_with_tools(input, execute_tool)`. The closure receives `AgentState`, the originating `Message` and a `ToolCall`. Match the name and validate `call.args` against the expected `DataValue` variants. Check permission before performing an action.
3. Return a future yielding `TaskResult::success(content, duration_ms)` or `TaskResult::error(reason, duration_ms)`. The runtime sends the result back to the model. Use `run_in_room_with_context_and_tools` to supply history and a stable room ID too.

---

## Executor Compatibility

`anima-core` uses standard `std::future::Future` and `async_trait`. It does not directly depend on `tokio`, `async-std`, or any other runtime.

- **tokio** (anima-daemon): `#[tokio::main]` drives the futures
- **BEAM NIF** (future Elixir host): futures polled from a NIF thread pool
- **WASM** (future browser host): futures driven by the browser event loop via `wasm-bindgen-futures`
- **Tests**: `#[tokio::test]` or any compatible test executor

Swapping the executor does not require changes to `anima-core`.
