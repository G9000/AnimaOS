# Rust Core Architecture

Start with the [Rust Core Quick Start](../../apps/docs/src/content/docs/rust-core.mdx) for a runnable example or the [crate guide](README.md) to choose a dependency.

## Architecture

The [daemon](../../hosts/rust-daemon) exposes HTTP and manages the workspace. A standalone Rust app can embed the same execution loop through [`anima-harness`](crates/anima-harness) or call [`anima-core`](crates/anima-core) directly.

`anima-core` defines the interfaces for model calls, tool steps and execution storage. The implementations that perform I/O live in other crates. For example, `anima-model-adapters` makes HTTP requests and `anima-execution-store-sqlite` persists execution records.

## Crate: `anima-core`

### `AgentRuntime`

Construct the runtime from an `AgentConfig` and an `Arc<dyn ModelAdapter>`. See the [complete host example](crates/anima-core/README.md#implementing-a-host).

1. The host supplies input and optional conversation history.
2. The runtime assembles the system prompt and sends the model request through `stream` or, with an execution context, `stream_controlled`.
3. The host executes configured tool calls. The runtime collects results for the next request. Exhausting the tool rounds triggers one final tool-free request.
4. Evaluators can accept a reply, request a bounded correction or abort the task.
5. The host receives a `TaskResult<Content>`.

### Durable execution

For stored admissions and recovery, [`DurableHarness`](crates/anima-harness/README.md#explicit-durable-embedding) uses `DurableAgentEngine` with an execution store, policy and capabilities. A host binds the owner, individual, session and run to a shared budget. The [persistent agent test](crates/anima-harness/tests/persistent_agent.rs) demonstrates recall after reopening a store and replay of a completed run.

### Key traits

| Trait             | Role                                                                                    |
| ----------------- | --------------------------------------------------------------------------------------- |
| `ModelAdapter`    | Generates responses and streams frames.                                                 |
| `Provider`        | Supplies context once per run by default, with optional refresh on every model request. |
| `Evaluator`       | Reviews a candidate final answer.                                                       |
| `DatabaseAdapter` | Stores and retrieves tool steps for checkpointing.                                      |

### Events

A host can listen for [`EngineEvent` values](crates/anima-core/src/events.rs) with `set_event_listener`. These include `AgentSpawned` on `init()`, `ToolBefore` and `ToolAfter` for tool activity, and `TaskCompleted` or `TaskFailed` for the outcome. Use a `RunObserver` for live frames such as text deltas.

## Crate: `anima-memory`

Hybrid memory system with lexical search, vector similarity, temporal reasoning, and relationship graphs.

### `MemoryManager`

The central struct. Stores memories in-memory with no external database required.

```rust
pub struct MemoryManager {
    memories: HashMap<String, Memory>,
    memory_entities: HashMap<String, MemoryEntity>,
    agent_relationships: HashMap<String, AgentRelationship>,
    temporal_facts: HashMap<String, TemporalFact>,
    temporal_relationships: HashMap<String, TemporalRelationship>,
    index: BM25,
}
```

### Search pipeline

| Stage        | Algorithm          | Purpose                   |
| ------------ | ------------------ | ------------------------- |
| Lexical      | BM25               | Keyword relevance         |
| Vector       | Cosine similarity  | Semantic meaning          |
| Temporal     | Time-decay scoring | Recent events             |
| Relationship | Graph proximity    | Connected agents/entities |

### Recall fusion

`MemoryManager::recall(&self, query: &str, opts: MemoryRecallOptions)` returns a ranked `Vec<MemoryRecallResult>`. Each result includes the individual scores below.

- `lexical_score` — BM25 contribution
- `vector_score` — embedding similarity
- `relationship_score` — graph proximity
- `temporal_score` — time relevance
- `recency_score` — raw recency
- `importance_score` — stored importance

### Evaluation

Call `evaluate_new_memory(&memory, options)` before storing a memory. The evaluation includes a decision.

| Decision | Meaning                            |
| -------- | ---------------------------------- |
| `Store`  | Save as a new memory               |
| `Merge`  | Combine with an existing duplicate |
| `Ignore` | Too low quality or redundant       |

### Snapshot boundary

`MemoryManager::snapshot()` returns a data structure. The host serializes and saves it, then calls `replace_snapshot()` to restore it.

## Crate: `anima-swarm`

Multi-agent coordination via strategies and a message bus.

### `SwarmCoordinator`

Use `SwarmCoordinator::with_hooks` to supply a configuration, a strategy and an agent factory. See the [swarm guide](crates/anima-swarm/README.md) for the lifecycle.

### Strategies

Strategies are pluggable functions that decide how work flows between agents.

| Strategy     | Behavior                                                                   |
| ------------ | -------------------------------------------------------------------------- |
| `Supervisor` | Manager delegates tasks, reviews results, and synthesizes the final answer |
| `RoundRobin` | Each worker takes a turn in fixed order                                    |
| `Dynamic`    | Manager dynamically assigns tasks based on context and worker capabilities |

### Message bus

Register agents with `MessageBus::register_agent`. Use `send` for a single recipient, `broadcast` for a group and `get_messages(agent_id)` to read the recipient's inbox.

## Building & Testing

Run these from the repository root. [Check your setup](README.md#check-your-setup) for a smaller harness test suite.

```sh
bun run --filter core-rust build
bun run --filter core-rust test
bun run --filter core-rust memory-locomo
```

## Adding a New Provider

For an application-specific model, implement [`ModelAdapter`](crates/anima-core/README.md#modeladapter) and inject it into the runtime or harness. For a shared provider, start with the [provider catalog](crates/anima-model-adapters/src/catalog.rs) and the [model adapter guide](../../apps/contributor-docs/src/content/docs/architecture/rust-core/model-adapters.mdx).
