# anima-core

The execution engine for AnimaOS agents. A pure Rust library with no HTTP server, no database driver, and no async runtime dependency. All host-specific concerns are injected through traits at construction time.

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

`anima-core` owns the agent runtime and nothing else. It defines the shapes of things — traits for model providers, databases, context providers, and evaluators — and the `AgentRuntime` struct that drives agent execution.

Hosts (anima-daemon, WASM, BEAM NIF, test harnesses) implement these traits and wire them in. The core never reaches out to anything on its own.

```mermaid
graph TD
    subgraph core["anima-core (this crate)"]
        AR[AgentRuntime]
        MA([ModelAdapter])
        DA([DatabaseAdapter])
        PR([Provider])
        EV([Evaluator])
        AR -- calls --> MA
        AR -- calls --> DA
        AR -- calls --> PR
        AR -- calls --> EV
    end

    subgraph daemon["anima-daemon"]
        SA[SqlxPostgresAdapter]
        CA[ClaudeAdapter]
        SA -- implements --> DA
        CA -- implements --> MA
    end

    subgraph wasm["WASM host (future)"]
        WM[BrowserModelAdapter]
        WM -- implements --> MA
    end

    subgraph beam["BEAM NIF host (future)"]
        BM[BeamModelAdapter]
        BD[BeamPersistenceAdapter]
        BM -- implements --> MA
        BD -- implements --> DA
    end
```

The arrow direction reads as dependency: the core defines the trait, the host provides the implementation. `anima-core` has zero knowledge of any host.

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

Wraps any LLM. The response carries a `ModelStopReason` — `End`, `MaxTokens`, or `ToolCall` — which determines what the runtime does next. Required at construction time; there is no default.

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

Enriches the system prompt before each LLM call. Common uses: memory retrieval, RAG, user profile injection. Providers run in descending priority order, with ties preserving registration order; their text output is appended to the system prompt.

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

The loop lives in `AgentRuntime::run_with_tools`.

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

    loop up to MAX_TOOL_ITERATIONS (8)
        Runtime->>Model: generate(system + context, messages)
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

    Note over Runtime,Host: iteration cap exceeded → TaskResult ✗
```

Tool calls within a single model response are dispatched in parallel. The model sees all results before generating its next response. The `DatabaseAdapter` steps are skipped when no database is injected.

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

All events are also stored in `runtime.events()` for later inspection.

Each event has a stable `id`, an `event_type`, an optional `agent_id`, an explicit epoch-millisecond `timestamp_ms`, and a `data` payload.

### Event types

| Event string | When emitted |
|---|---|
| `agent:spawned` | After `init()` |
| `agent:started` | When `run` begins |
| `agent:completed` | Task finished successfully |
| `agent:failed` | Task ended in error |
| `agent:terminated` | `stop()` called |
| `agent:message` | Every message recorded (user, assistant, tool) |
| `agent:tokens` | After each LLM response |
| `task:started` | Same tick as `agent:started` |
| `task:completed` | Same tick as `agent:completed` |
| `task:failed` | Same tick as `agent:failed` |
| `tool:before` | Before tool dispatch |
| `tool:after` | After tool result received |

---

## Testing

From the repository root, run `bun run core:check` for formatting, strict Clippy and all core tests. Run `bun run core:install-hook` once per clone to check core changes before pushing. The hook checks that the local inputs match the proposed commit.

`bun run core:comments` runs the comment check used by `bun run typecheck` and `bun run rust:lint`. Ordinary Rust comments may span two lines and 160 characters per block, with up to four comment lines in any 20 lines. Rustdoc and string literals are exempt.

---

## Implementing a Host

A host is any process that constructs an `AgentRuntime`, implements the required traits, and drives tasks. Here is the minimal wiring:

```rust
use std::sync::Arc;
use anima_core::runtime::AgentRuntime;
use anima_core::agent::AgentConfig;

// 1. Implement ModelAdapter for your LLM
struct MyModel;

#[async_trait]
impl ModelAdapter for MyModel {
    fn provider(&self) -> &str { "my-model" }

    async fn generate(
        &self,
        _config: &AgentConfig,
        request: &ModelGenerateRequest,
    ) -> Result<ModelGenerateResponse, String> {
        // call your LLM API here
        todo!()
    }
}

// 2. Optionally implement DatabaseAdapter
// (skip if you don't need persistence)

// 3. Construct and run
let config = AgentConfig {
    name: "my-agent".to_string(),
    ..Default::default()
};

let mut runtime = AgentRuntime::new(config, Arc::new(MyModel));

// Inject persistence (optional)
runtime.set_database(Arc::new(my_db_adapter));

// Inject context providers (optional)
runtime.register_provider(Arc::new(my_provider));

// Inject evaluators (optional)
runtime.register_evaluator(Arc::new(my_evaluator));

// Subscribe to events (optional)
runtime.set_event_listener(Arc::new(|e| { /* ... */ }));

runtime.init();

// Run a task
let result = runtime.run_with_tools(
    Content { text: "What is 2 + 2?".to_string() },
    |_state, _message, tool_call| async move {
        match tool_call.name.as_str() {
            "calculator" => { /* ... */ TaskResult::success(Content { text: "4".to_string() }, 0) }
            name => TaskResult::error(format!("unknown tool: {name}"), 0),
        }
    },
).await;
```

The `execute_tool` closure receives a cloned `AgentState` and the originating user `Message`, so it has everything needed to log, route, or audit the call.

---

## Adding a New Tool

Tools are not registered in `anima-core`. They are resolved at runtime inside the `execute_tool` closure you pass to `run_with_tools`. This keeps the core free of tool-specific dependencies.

To add a tool:

1. Add a branch to your `execute_tool` match:

```rust
"my_tool" => {
    let arg = tool_call.args.get("input")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let output = do_my_thing(arg).await;
    TaskResult::success(Content { text: output }, 0)
}
```

2. Include the tool schema in your `AgentConfig` so the model knows to call it:

```rust
use std::collections::BTreeMap;

use anima_core::{DataValue, ToolDescriptor};

config.tools = Some(vec![
    ToolDescriptor {
        name: "my_tool".to_string(),
        description: "Does my thing".to_string(),
        parameters_schema: BTreeMap::from([
            ("type".into(), DataValue::String("object".into())),
            (
                "properties".into(),
                DataValue::Object(BTreeMap::from([(
                    "input".into(),
                    DataValue::Object(BTreeMap::from([(
                        "type".into(),
                        DataValue::String("string".into()),
                    )])),
                )])),
            ),
            (
                "required".into(),
                DataValue::Array(vec![DataValue::String("input".into())]),
            ),
        ]),
        examples: None,
    }
]);
```

The runtime handles parallel dispatch, step checkpointing, and result injection automatically.

---

## Executor Compatibility

`anima-core` uses standard `std::future::Future` and `async_trait`. It does not directly depend on `tokio`, `async-std`, or any other runtime.

- **tokio** (anima-daemon): `#[tokio::main]` drives the futures
- **BEAM NIF** (future Elixir host): futures polled from a NIF thread pool
- **WASM** (future browser host): futures driven by the browser event loop via `wasm-bindgen-futures`
- **Tests**: `#[tokio::test]` or any compatible test executor

Swapping the executor does not require changes to `anima-core`.
