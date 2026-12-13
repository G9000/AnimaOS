# animaOS Rust Core

## Start here

The [Rust Core Quick Start](../../apps/docs/src/content/docs/rust-core.mdx) walks through a standalone Cargo project, a fixed reply, a live provider and a tool. You can run the examples without starting the daemon.

| Goal                                               | Entry point                                                                                                                                      |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Run a task or keep a conversation in your process  | [`Harness::builder()`](crates/anima-harness/README.md) wires up model adapters, tools and events.                                                |
| Supply your own adapter, history and tool dispatch | [`AgentRuntime::new`](crates/anima-core/README.md#implementing-a-host) runs the agent loop. The example echoes input with no network calls.      |
| Record requests and recover work across restarts   | [`DurableHarness`](crates/anima-harness/README.md#explicit-durable-embedding) uses host-provided storage, policy and capability implementations. |
| Run the API, web console and connectors            | Use the [Rust daemon](../../hosts/rust-daemon) via [the development launcher](../../README.md#development-quick-start).                          |

## Check your setup

Install Rust and Bun. From the repository root, run the harness integration tests with scripted model replies. No API key is required.

```sh
bun install --frozen-lockfile
bun tools/workspace-dev/scripts/run-task.ts --cwd . --rust-cache validation -- cargo test --locked -p anima-harness --test harness
```

For the broader core build and test suites, run `bun run --filter core-rust build` and `bun run --filter core-rust test`. The root [Cargo workspace](../../Cargo.toml) lists all members. [Package scripts](package.json) select the crates for each check.

## Related crates

| Crate                                                                 | What it provides                                                                    |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| [`anima-model-adapters`](crates/anima-model-adapters)                 | Provider catalog, HTTP adapters and a deterministic test adapter.                   |
| [`anima-memory`](crates/anima-memory)                                 | In-memory indexing, retrieval and recall.                                           |
| [`anima-memory-store-sqlite`](crates/anima-memory-store-sqlite)       | Persistent memory scoped to an owner and individual, with revisions and provenance. |
| [`anima-execution-store-sqlite`](crates/anima-execution-store-sqlite) | Sealed execution snapshots, admitted requests and shared budgets.                   |
| [`anima-schedule`](crates/anima-schedule)                             | A scheduler driven by host ticks.                                                   |
| [`anima-swarm`](crates/anima-swarm)                                   | Multi-agent coordination strategies and a message bus.                              |
| [`anima-service-adapters`](crates/anima-service-adapters)             | Browser, connector, bundle, audio and document contracts and validation.            |

## Architecture

See [ARCHITECTURE.md](./ARCHITECTURE.md) for detailed contributor documentation on the runtime, memory system, swarm coordination, and design rules.
