# @animaos/web

Anima's companion console talks to the Rust daemon through `@animaos/sdk`.
The chat front door presents one persistent companion; retained agents and bounded
helpers remain behind it. The separate `apps/playground` is a different surface.

The console provides session navigation, streaming replies, queue/steer/Stop,
approval review, skills, automations, editable memory, usage, logs and health.
Messages use accepted session `/runs` and the agent `/events` stream. Reload
rejoins an existing run from a fresh snapshot; it does not automatically replay
tools. An absent `/api/status` or other required console endpoint shows **Update
the daemon**. Authentication failures are not labeled an old daemon, and the
console does not fall back to the legacy blocking `/run` endpoint.

Attachments upload into the configured workspace, with progress, chips,
authenticated previews/downloads and exact-retry ID recovery. Limits are ten IDs
per input, 10 MiB images, 1 MiB text and 25 MiB documents. Known vision models
can receive four selected images; other models receive references. Documents are
saved/downloadable, with an explicit unread-file note. Session deletion removes
metadata and does not physically delete saved files.

Dictation and read-aloud use browser speech APIs when supported, with microphone
permission for dictation. They cancel when the conversation becomes inactive.
Browser speech may use an external service; these are not daemon voice APIs.

## Rich chat replies

The console renders Markdown and reveals hidden characters. Use `$x^2$` or
`\(x^2\)` for inline math, and `$$...$$` or `\[...\]` for display math.
Fenced blocks labeled `math`, `tex`, `latex` or `mermaid` offer a preview
and the original source. For example, ask for a flowchart in a Mermaid block.

```mermaid
flowchart LR
  A[Draft] --> B[Review] --> C[Publish]
```

The console loads KaTeX and Mermaid locally when needed. While a reply streams,
an open fence stays as text. A diagram that fails or exceeds the rendering
limits stays available as copyable source. Raw HTML stays inert and ordinary
Markdown images remain placeholders.

Search for **Rich replies** in Settings or open **Look → Rich replies**.
Math and diagram previews start on. Turn either off to read the source instead.
A fenced block can still show a single preview. Diagrams wait until they
come into view. Choose **Expand diagram** to zoom, fit or save a PNG locally.

Code starts with horizontal scrolling and no line numbers. Set a default for
each in the same panel, or use **Wrap** on one code block. Highlighting and
numbering wait for the closing fence and skip blocks over 65,536 characters.
**Copy** preserves the source without numbering or visual line breaks.
These choices affect saved and future chats in this browser. They leave
the conversation and what the model receives unchanged.

## Local development and checks

The normal operator workflow starts the selected Rust host and browser surfaces:

```sh
bun dev --host rust
```

The launcher opens an approved console page automatically after startup. Use `bun dev --console` to reopen it, or `--no-open` to print a manual owner link. Host selection belongs in that
launcher. The console uses the loopback daemon on `127.0.0.1:8080`; the Rust host
wraps reusable `packages/core-rust` code. Elixir/Python hosts are placeholders.

```sh
bun run --filter @animaos/web build
bun run --filter @animaos/web typecheck
bun run --filter @animaos/web test
```

For offline browser evidence, see [web-e2e](../web-e2e/README.md). Its explicit
`e2e-console` target loads built assets and simulated APIs/SSE without a server.
It proves browser/SDK behavior against fixtures; real provider, microphone,
gateway/TLS and deployment acceptance remain separate checks. See the
[daemon API](../../hosts/rust-daemon/README.md) and
[VPS procedures](../../deploy/vps/README.md).
