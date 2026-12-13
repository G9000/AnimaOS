# anima-harness

Use the [Rust Core Quick Start](../../../../apps/docs/src/content/docs/rust-core.mdx) for a complete Cargo project with a fixed reply. `Harness` combines the `anima-core` agent loop with a model adapter and your tools.

## Run the chat example

From the repository root, set `ANIMA_MODEL` to a model ID your provider accepts. The [chat example](examples/chat.rs) defaults to OpenAI and reads `OPENAI_API_KEY`. For another provider, set `ANIMA_PROVIDER` and the corresponding credentials. Each prompt goes to the selected model.

```sh
bun tools/workspace-dev/scripts/run-task.ts --cwd . --rust-cache validation -- cargo run --locked -p anima-harness --example chat
```

Ask the model to use `get_current_time`, then type `exit` to stop. The example calls `chat` to include recent history. Use `run` to send an input without earlier messages. Both methods record messages in the harness.

## Explicit durable embedding

`durable::DurableHarness` is an additional entry point over
`anima_core::DurableAgentEngine`. Existing `Harness::run/chat` callers retain their
current runtime. Hosts inject storage, model/definition/policy/capability adapters,
clock and events. No filesystem path or world membership is required.

The durable facade stores a versioned admission before execution: stable owner,
individual, session, run, opaque application scope, complete accepted definition,
input, required memory context and shared allowance binding. Exact retries reuse
that record and final output; conflicting payload/identity/configuration fails.
Accepted definitions are pinned for execution; current policy is revalidated and
must match the admitted owner, individual and application scope before effects.
Hosts seed existing workspace IDs in their scope registry before allocating
non-filesystem scopes. Compatibility `workspace_id` strings grant no directory
access.

`DurableControl::execution_context` restores a persisted `ExecutionScope` and its
durable `ExecutionBudgetPort`. Physical model attempts use `stream_controlled`;
tool attempts reserve from the same scope. Retries and child work can share this
allowance. Reattachment must preserve owner/store/scope identity and deadline.
Unknown usage stays charged. Started effects remain polled through Stop until
they retire. Hosts remain responsible for retaining the top-level runner when an
HTTP caller disconnects; dropping a future is not an effect-recovery protocol.

`DurableControl::stop()` is terminal for every clone of that control. To stop
a run paused by its owner, set Stop and run the same durable binding again.
The engine records cancellation directly, and later calls return `Cancelled`.

Product profiles use `admit_persistent` and `run_persistent`, with a
`PersistentAgentMemory` bound to the exact individual. A host implements
`MemoryProjectionReadiness` over its accepted-event outbox. Pending required
effects or an unavailable memory store return `MemoryUnavailable`; the facade
does not silently downgrade to a memoryless profile. Selected, sourced recall is
frozen at admission. The harness checks up to 16 ranked records and includes
complete records within 8 KiB, counting quoted text and provenance. It skips
records that do not fit and checks the remaining hits. The host revalidates
the selected records before model dispatch. Generated replies require a
separate accepted experience before becoming facts.
Memoryless `admit/run` is limited to kernel/helper fixtures with memory disabled.

The `test-support` feature exposes shared persistent-host basic checks. These
exercise exact request/source replay, conflicts, preference provenance and reopen
identity. They supplement each host's separate approval, effect, actual process
death, migration, streaming and domain tests; passing the basics does not certify
the complete migration. See the [current evidence](../../../../docs/superpowers/reviews/2026-10-25-unified-engine-parity.md).

## Chat history and the context window

`Harness::chat` keeps the full transcript in `messages()` and snapshots. Before
each model call it selects the newest complete turns that fit beside system
text, visible tools, the current request and its tool results. A correction
sent during a turn stays with that turn. If the active work alone exceeds
the window, the model can still reject it.

Use `.context_window_tokens(16_384)` on the builder for a local or custom
model with a smaller window. This setting survives snapshot restore. The
default is the catalog window or 32,000 tokens for an unknown model.
A configured window cannot increase a known model limit. The harness
reserves 5% for framing and the requested `max_tokens` for the reply. Without
an explicit reply limit it reserves a quarter of the window up to 4,096 tokens.

`last_request_estimate()` returns the latest call's system, tool and message
token estimates and the number of omitted messages. Its `input_tokens()`
method totals the components. The estimate uses offline tokenization for
known OpenAI and ChatGPT models with an identified encoding and a UTF-8
byte estimate elsewhere. For long strings the tokenizer works in blocks of
up to 64 KiB, so counts can vary slightly at block boundaries. User images
reserve 4,096 tokens each on vision models before dimensions are available.
Text-only models count bounded references. Use provider usage for billing.

## Tools

Add `async-trait = "0.1"` to your dependencies and register the following tool with `.tool(GetTime)` before `.build()`.

```rust
use std::collections::BTreeMap;
use anima_harness::anima_core::{Content, DataValue, ToolDescriptor};
use anima_harness::HarnessTool;
use async_trait::async_trait;

struct GetTime;

#[async_trait]
impl HarnessTool for GetTime {
    fn descriptor(&self) -> ToolDescriptor {
        ToolDescriptor {
            name: "get_current_time".into(),
            description: "Get the current Unix time in milliseconds.".into(),
            parameters_schema: BTreeMap::new(),
            examples: None,
        }
    }

    async fn execute(&self, _args: BTreeMap<String, DataValue>) -> Result<Content, String> {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|err| err.to_string())?;
        Ok(Content { text: now.as_millis().to_string(), attachments: None, metadata: None })
    }
}
```

## Credentials

Provider credentials resolve in this order: explicit `.api_key(...)` /
`.base_url(...)` builder overrides, then the provider's standard environment
variables (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, ...), then the provider's
default base URL. For tests or bespoke providers, supply any
`anima_core::ModelAdapter` via `.adapter(...)`.

## Execution controls

The builder and the corresponding `Harness::set_*` methods attach the core
runtime's host controls:

| Builder method                    | Host responsibility                                                        |
| --------------------------------- | -------------------------------------------------------------------------- |
| `.run_control(control)`           | Supply Stop cancellation and the steering inbox.                           |
| `.run_observer(observer)`         | Receive streaming, usage and tool-result frames inline.                    |
| `.run_id(id)`                     | Bind repeated inputs to one host run and its finite allowance.             |
| `.execution_limits(limits)`       | Configure finite limits for newly created ephemeral scopes.                |
| `.execution_context(context)`     | Attach an existing shared budget port, identity, deadline and consumption. |
| `.turn_checkpoint(binding, sink)` | Persist acknowledged turn progress for one matching attempt.               |
| `.tool_policy(policy)`            | Approve and revalidate each exact model-requested tool invocation.         |

```rust
use std::sync::Arc;
use anima_harness::Harness;
use anima_harness::anima_core::{ModelAdapter, RunControl, RunObserver};
use anima_harness::anima_core::execution_limits::ExecutionLimits;

fn build_agent(
    adapter: Arc<dyn ModelAdapter>,
    observer: Arc<dyn RunObserver>,
) -> Result<(Harness, RunControl), anima_harness::HarnessError> {
    let control = RunControl::new();
    let limits = ExecutionLimits {
        max_model_attempts: 8,
        max_retries: 2,
        ..ExecutionLimits::default()
    };
    let harness = Harness::builder()
        .model("host-selected-model")
        .adapter(adapter)
        .run_control(control.clone())
        .run_observer(observer)
        .execution_limits(limits)
        .build()?;

    Ok((harness, control))
}
```

Keep the returned `RunControl` in a separate task. Calling `control.cancel.cancel()` requests a stop while `run` or `chat` is pending.

A fresh, unbound builder creates an independent finite in-memory scope for each
`run` or `chat` input. `chat` retains conversation history without sharing that
previous input's allowance. An explicit run ID, checkpoint attempt, or execution
context instead binds the harness to one scope: subsequent calls consume its
remaining allowance. Passing an execution context retains the host's existing
budget; builder limits do not reset that context's consumption.

Default `ExecutionLimits` allow 30 minutes, 96 model attempts, 192 tool calls,
24 retries, 16 in-flight operations, 4,000,000 input tokens, 262,144 output tokens
and 4,262,144 total tokens per scope. Invalid or unbounded limits are rejected.
`max_tool_iterations` remains a separate loop cap and cannot grant more shared
budget. Reservations are conservative local accounting, not a guarantee of
complete provider billing; unknown usage remains charged. Custom adapters must
honor the core's execution-context contract or explicitly attest that each
adapter call performs one physical attempt with no hidden retries. Complete
usage must also be attested before its reservation can be released accurately.

## Tool approval and Stop

Registering a tool grants trusted embedder execution authority by default. With
a `ToolPolicy`, descriptor exposure alone grants no approval. The policy receives
an immutable `ToolInvocation` containing the agent and execution identity,
tool-call ID, exact arguments and descriptor. The harness retains the selected
tool implementation before waiting for approval. Denial, callback failure,
Stop, deadline or lost execution authority prevents the effect.

`ToolPolicy::approve` is asynchronous and must be cancel-safe and perform no
external effects. After the last budget wait, `ToolPolicy::revalidate` runs
synchronously immediately before execution; use it to reject revoked host
grants. It must return quickly without I/O. The default revalidation accepts the
earlier approval, so hosts with revocable grants must override it. Durable
approval records and exact Undo remain host responsibilities. Calling
`ToolSet::execute` directly uses trusted embedder authority and bypasses the
harness policy and budget.

Stop and deadlines bound approval/checkpoint waits and prevent new dispatch.
Once an actual tool effect starts, the runtime retains its future until physical
retirement and preserves its known result. A tool that never retires can therefore
keep the run pending after Stop. If the embedder drops the entire run future, it
must independently retain custody of any started physical operation.

## Checkpoints and restore

The harness is portable and does not supply durable storage. A durable embedder
owns the `ExecutionBudgetPort` and `TurnCheckpointSink`, including atomic
admission before dispatch, idempotent settlement, unknown/in-flight reservations,
writer ownership and durable writes that survive cancellation of their caller's
acknowledgement wait. Checkpoint failure prevents progress across the affected
boundary; checkpoint evidence never grants tool approval or permission to replay
an uncertain effect. A checkpoint binding must match the execution run ID.

`snapshot()` captures conversation and execution binding hints, not live
authority, controls, observers, policy or storage handles. After `Harness::restore`,
explicitly call `set_execution_context` with the matching scope and run identity
and a deadline that does not extend the saved binding. Reattach RunControl,
RunObserver, checkpoint custody and ToolPolicy as required by the host before
running. A new in-memory context with the same run ID has a different scope and
cannot replace the saved allowance. Restore never creates fresh allowance,
including for legacy snapshots without a binding hint; the host must deliberately
attach authority.
