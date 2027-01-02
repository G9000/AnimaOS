# Documentation changelog

## 2027-01-02

- [Live](companion/voice.md#keep-talking-while-a-task-runs) is now an experiment that stays hidden until the owner runs `anima config set experiments.live true` or starts the daemon with `ANIMA_LIVE_VOICE=1`. `GET /api/voice/live/models` adds `enabled`.

## 2027-01-01

- Owners can choose [how an agent talks and whether it grows with them](companion/daily-use.md#choose-how-it-talks-and-whether-it-grows), and see or remove what it picked up.
- Owners can ask a companion to save a personality change in chat and undo the last change.
- The agent can now [use everything its Discord bot is allowed to do](companion/discord.md#what-the-agent-can-do-in-discord) and [everything its Telegram bot is allowed to do](companion/telegram.md). Telegram photos, documents and button taps reach the agent. Bots already in a server need the **Add to Discord** link opened again for the new permissions.
- Both documentation sites have a new look and home page. Add [How a turn works](../apps/contributor-docs/src/content/docs/architecture/rust-core/agent-loop.mdx) and [Crash safety](../apps/contributor-docs/src/content/docs/architecture/rust-core/crash-safety.mdx), which covers what is saved during a turn, what happens after a restart and what is still missing. Update the [tool step](../apps/contributor-docs/src/content/docs/architecture/rust-core/anima-core/agent-runtime.mdx#step-persistence) and [model request limits](../apps/contributor-docs/src/content/docs/architecture/rust-core/model-adapters.mdx#providermodeladapter).
- Update the [search model cache](../apps/contributor-docs/src/content/docs/hosts/rust-daemon/env.mdx): the packaged app and a directly started daemon share `embeddings-cache/` beside the memory store. Note in the [testing guide](testing.md#local-provider-embedding-run) that an unused model leaves RAM after five minutes.
- [Second opinions](companion/chat-suite.md#second-opinions) are off by default. When they are on, the agent offers one only on replies worth checking. The reviewer is the chat's own model with a clean start, another model, or one of your agents. Add `GET` and `PUT /api/settings/second-opinion` to the [Rust daemon inventory](../hosts/rust-daemon/README.md#second-opinions).
- Explain when the local memory search model [leaves memory and loads again](../hosts/rust-daemon/README.md#environment-variables), and the shrunk copy it opens.
- Explain that replies [are no longer copied into memory](../hosts/rust-daemon/README.md), how older copies are backed up and removed at the next start, and how the agent [saves lasting facts about the owner](../apps/docs/src/content/docs/sdk/memories/core.mdx) while they talk. Add the [live check](testing.md) for it.
- Explain how a chat [keeps the tools it found](companion/runtime-capabilities.md#deferred-tool-discovery) for later messages, how [the system prompt is ordered](../apps/contributor-docs/src/content/docs/architecture/rust-core/anima-core/agent-runtime.mdx#system-prompt) and how [each provider reuses earlier text](../apps/contributor-docs/src/content/docs/architecture/rust-core/model-adapters.mdx#prompt-reuse). Record that Claude cost estimates leave out the charge for saving text for reuse.
- Add [`anima doctor`](../apps/docs/src/content/docs/doctor.mdx), a terminal check-up for an installed Anima. It replaces the old terminal app behind `animaos launch`, and its pages are gone. `launch` and `run` always print plain text and still accept `--no-tui`, which now does nothing.
- Agents are now small 3D characters that act out what they are doing. Describe where they appear and how an owner's picture becomes one in the [console design guide](../apps/web/DESIGN.md#agent-characters).
- [Choose a voice model for Live](companion/voice.md#choose-a-voice-model). A launcher can offer several MiniCPM-o models with different memory needs. Add `liveModels` and the `model` option to the [SDK guide](../apps/docs/src/content/docs/sdk/workspace.mdx#minicpm-live) and `GET /api/voice/live/models` to the Rust daemon inventory. The 4.5 models can talk and see but cannot send tasks. During a call the voice reads the clock itself and hands anything else it cannot answer to the agent. Web search and page reading are now offered to every permitted chat without a tool search.

## 2026-12-31

- [Live conversations with MiniCPM](companion/voice.md#keep-talking-while-a-task-runs) are opt-in under **Settings → Voice**. Start a voice call, let Anima see through a camera, or share a window, tab or screen directly from **Live** in chat. The dark call view includes captions, a shortcut back to chat and spoken sign-off in the language of the conversation. Live keeps going when you switch browser tabs and holds proposed tasks until you return. Voice-only tasks send after four seconds by default. Speak again to cancel or choose manual review. Screen sharing always asks you to review proposed text.

## 2026-12-30

- Document [model discovery and token usage](../apps/docs/src/content/docs/cli/providers.mdx) for ChatGPT, API providers, Ollama and vLLM. Add the [models command](../apps/docs/src/content/docs/cli/daemon.mdx) and [SDK catalog reads](../apps/docs/src/content/docs/sdk/client.mdx). Explain how the daemon handles provider credentials.

## 2026-12-13

- Add a [Rust Core Quick Start](../apps/docs/src/content/docs/rust-core.mdx) for standalone agents, provider setup and tool use. Add a [direct runtime example](../packages/core-rust/crates/anima-core/README.md#implementing-a-host) and update the contributor guides for controlled model calls, snapshot restore and durable execution.

## 2026-10-30

- Document bounded Windows PDF page evidence, optional local OCR, authenticated page previews, and OCR or page-only project citations. Record the observed decimal-recognition limitation and pending live-model accuracy checks. Align the daemon route inventory and capability descriptions with the two page-preview endpoints.

- Document owner-reviewed OpenAI image creation and selected-image editing, immutable saved versions, charge uncertainty and local verification limits. Add the authenticated image ledger to the Rust daemon API inventory.

## 2026-10-23

- Document lifetime profile ownership, shared durable execution limits and snapshot format 28, embeddable harness controls, and the Windows/Linux reliability gate with a separate opt-in matched provider evaluation.

- Document bound turn progress, conservative startup recovery, durable secondary-call usage and snapshot format 27. Add real child-process crash acceptance and a six-case Rust trace-evaluation battery; distinguish deterministic and provider evidence.

- Document opt-in skill evaluation before promotion, historical compaction checkpoints, request-copy output pruning, and completion evidence bound to file versions. Describe approval/Undo boundaries, provider and usage limits, and the SDK controls; update the Rust daemon API inventory to 290 operations.

## 2026-10-20 (reference cleanup)

- Removed optional comparison branding and contribution prose from documentation, design text and source comments. Renamed component license files to generic third-party notices while retaining their copyright and full MIT terms.

## 2026-10-20 (legacy removal)

- Removed the legacy TypeScript server (`apps/server`), the TypeScript core and its libraries (`packages/core-ts`, `swarm`, `tools`, `memory`, `mod-sdk`), the mod system, the agency generator, and the Elixir and Python placeholder hosts. The SDK, CLI and TUI are now thin clients of the Rust daemon.
- Updated the README, AGENTS.md, SDK usage guide, package READMEs, PRD architecture tables and the docs sites to match. Removed the stale package maturity scorecard and the April web UI design docs.

## 2026-10-20

- Refresh the root README around AnimaOS as an agentic operating system, with current autonomy controls, setup, architecture, and implementation limits.
- Replace the README screenshot gallery with the supplied AnimaOS banner.
- Prepare a smaller JPG of the banner for manual upload as the GitHub repository's social preview.
