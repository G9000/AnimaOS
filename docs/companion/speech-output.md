# Speech output for saved replies

## Choose a local voice

Open **Settings → You and Anima → Voice → Read aloud with**. AnimaOS starts
with **Ming · Local** and Emma (American English) unless you already chose a
voice. You can switch to **Kokoro · Local** for a smaller CPU model or
**Browser** for your device's voices. Choose **Download** to install the
selected local pack. The button shows the size for the computer running
AnimaOS. Select a voice and choose **Preview**. If you use **Read aloud**
before installing a model, follow the **Voice settings** link to download
it or choose a different voice.

| Model             | American English                           | British English                                  | Download     |
| ----------------- | ------------------------------------------ | ------------------------------------------------ | ------------ |
| Ming 3.0 TTS 0.5B | Emma (`US_Emma`), James (`US_James`)       | George (`UK_George`), Charlotte (`UK_Charlotte`) | About 1.8 GB |
| Kokoro 82M        | Heart (`af_heart`), Michael (`am_michael`) | Emma (`bf_emma`), George (`bm_george`)           | 95 MB        |

The browser remembers each model's voice independently. **Read aloud** plays
a saved reply in your own Web Chat. **Read replies aloud** opts into hearing
answers after spoken input. Either local engine works offline after installation
without an API key, Python service or microphone. A local failure never switches
to the browser or OpenAI. Some browser voices require a vendor's online service.

### Ming

The daemon downloads the [Q8 model](https://huggingface.co/audio-cpp/Ming-3.0-TTS-0.5B-GGUF/tree/2eb8d37c7f10672e69c8aa33091baa04c461b66c)
from Hugging Face and the [audio.cpp v0.9.9 runtime](https://github.com/0xShug0/audio.cpp/releases/tag/v0.9.9)
from GitHub. The model is [MIT licensed](https://huggingface.co/audio-cpp/Ming-3.0-TTS-0.5B-GGUF/blob/2eb8d37c7f10672e69c8aa33091baa04c461b66c/LICENSE).
The [runtime](https://github.com/0xShug0/audio.cpp/blob/v0.9.9/LICENSE) uses Apache 2.0.

The runtime is available for x64 Windows, Linux and macOS, and ARM64 Linux
and macOS. It can accelerate speech with Vulkan on x64 Windows and Linux or
Metal on Apple silicon. A CPU can take longer. Leave space for the installed
files and about 200 MB of temporary working space.

The daemon runs one offline process per preview or saved reply. It writes the
voice and short passages as JSON in a private temporary directory and passes
only file paths and fixed options to the process. One session reads all the
passages. The daemon checks each audio fragment and returns a single WAV.
Cancellation stops the worker. Completion or cancellation removes that
request's text and audio. A forced shutdown can leave temporary files behind.

The first request unpacks audio.cpp. The daemon keeps the program files in a
separate private directory for five idle minutes. Before reuse it checks the
file list and each file's SHA-256. If anything changed, it unpacks the verified
archive again.

### Streaming Talk

[Talk](voice.md#have-a-hands-free-conversation) warms one Ming worker and
streams its mono 44.1 kHz PCM16 output to the console. The browser queues
about 220 ms before playback. Interrupting closes the current response.
The worker retains the model for up to five idle minutes and shares its
lease with saved playback. Switching back to an offline preview retires it.
Kokoro produces a complete 24 kHz clip before sending PCM. With a browser
voice the daemon returns only the spoken opening.

On macOS and Linux, the worker uses a private Unix socket. The Windows
audio.cpp release listens on a random IPv4 loopback port. Anima disables
its UI, model management and cross-origin access. The worker has no client
authentication. Other processes on the same Windows machine could discover
the port. The console always uses the owner-authorized daemon routes.

Talk checks the full saved reply before extracting its opening and checks
visibility, conversation identity and content again as each frame goes out.
Only a completed reply associated with the owner's spoken turn is selected
by the console. The spoken opening is limited to 50 words and 320 characters.
It excludes code blocks, link targets and structured output. A mixed or
technical answer can use a short fallback directing you to the chat.

### Kokoro

The [Kokoro-82M v1.0 ONNX export](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/tree/1939ad2a8e416c0acfeecc08a694d14ef25f2231)
from Hugging Face includes the quantized model, tokenizer and four voices,
totalling 94,453,573 bytes. The CPU runs the English phonemizer and ONNX
model. The first request loads the model. One generation can run at a time.
The daemon releases the session after five idle minutes. Cancellation
discards late audio and stops inference between batches. A running batch can
keep the model busy briefly.

### Downloads and storage

The daemon checks each file's size and SHA-256 against a pinned manifest.
A retry reuses complete verified files. Checking status, previewing and
reading chat never initiate a download. When you connect remotely, the reply
and audio travel between your browser and the daemon.

Each pack lives under `animaos/models` in the daemon user's cache, in
`ming-3.0-tts-0.5b` or `kokoro-82m-v1.0`. The default is `~/.cache` on
Windows and Linux, or an absolute `XDG_CACHE_HOME` if set. macOS uses
`~/Library/Caches`. The files are shared across that user's workspaces.
To remove one pack, stop the daemon and remove only its versioned directory.

## Generate a clip for replay

1. Open your own Web Chat and choose **Assistant reply for speech**. The list
   contains up to twenty recent eligible replies loaded in the conversation.
2. Review the selected text. Choose **Generate speech with Ming** or
   **Generate speech with Kokoro**. With Browser selected, the panel offers **Generate speech
   with OpenAI API**. That action sends the reply to OpenAI and may incur API
   charges. The console checks availability first.
3. Choose **Play speech** to listen. **Stop speech** lets you replay the
   same clip without another request.
4. **Discard speech** clears the clip. Changing the reply, voice, engine or
   conversation also discards it. To cancel a request, choose **Stop
   generating speech**.

The daemon verifies the saved message's role, text, visibility and conversation
before generation and before returning audio. Changed, hidden, deleted or
unsaved replies are unavailable. Speech creates no messages, memories,
transcripts or attachments.

## Optional OpenAI configuration

OpenAI speech is disabled by default. Set `ANIMAOS_TTS_ENABLED=true` on the server
and use the existing OpenAI Platform API-key configuration, normally
`OPENAI_API_KEY`. Apply startup changes through the ordinary operator workflow.
The browser never receives the key. Transcription settings and ChatGPT
subscription credentials are independent of speech output.

Keep the OpenAI provider at its canonical `https://api.openai.com/v1` base. A
different base makes this adapter unavailable. The adapter uses
`gpt-4o-mini-tts`, voice `alloy` and normal speed. It sends one JSON request to
`https://api.openai.com/v1/audio/speech`, without redirects, ambient proxies,
retries, custom instructions or provider fallback. See the
[OpenAI speech guide](https://developers.openai.com/api/docs/guides/text-to-speech)
for the API and AI voice disclosure.

## Limits and lifecycle for complete clips

- One complete reply of at most 2,048 Unicode scalars and 8,192 UTF-8 bytes.
  Blank or NUL-containing input is refused. All engines check the exact saved
  text. Ming limits each reply to 64 passages. Kokoro converts English to
  phonemes in short batches. OpenAI receives the original text including Markdown.
- All engines return mono PCM16 WAVs of at most 120 seconds. Ming uses
  44.1 kHz (10,584,044 bytes including the header). Kokoro and OpenAI use
  24 kHz (5,760,044 bytes). Transcription has a separate 4 MiB upload limit.
- The host admits two speech operations without a queue. The output leases
  follow the audio bytes through slow HTTP responses. The OpenAI adapter
  also bounds request-body allocations.
- Ming has three minutes to generate speech. Kokoro and OpenAI have 45 seconds.
  Each outer request allows one additional second and includes request bodies
  and scope checks. Ming installation allows 30 minutes, Kokoro five minutes.
  A bounded map holds scoped UUIDv4 IDs and
  terminal tombstones for up to five minutes. Restart clears this state and
  never replays generation.
- A page keeps one speech operation, one clip and one player. Pending cleanup
  can temporarily block another request. Reload if cleanup cannot finish.
  The console never saves the audio to browser storage.

Stop, navigation, disabled/offline/sending state and source changes fence late
results. Cancelling cannot guarantee that OpenAI stopped inference or that
no charge occurred. Operation IDs do not establish durable exactly-once
delivery. Stop affects Anima's player. For longer replies, choose **Browser**
under **Read aloud with**.

## Verification

The default tests use synthetic audio, temporary caches and local fixtures.
The console tests play a short WAV at each model's native sample rate.
The Talk tests use a synthetic microphone and silent streaming audio.
The ignored `offline_talk_streams_real_ming_and_kokoro_from_a_saved_reply`
test uses installed packs to check both routes. The ignored
`offline_ming_stream_reuses_worker_and_recovers_after_interrupt` test
checks warm playback, interruption and returning to offline playback.

For the opt-in tests below, set `ANIMAOS_KOKORO_TEST_DIR` and
`ANIMAOS_MING_TEST_DIR` to separate absolute test directories. Only tests
whose names start with `install_` download files. The combined offline test
exercises all four Ming voices and a saved reply on both models. Set
`ANIMAOS_MING_SAMPLE_DIR` to an empty directory to keep its clips.
The Kokoro and embeddings test also needs `ANIMAOS_PROJECT_SEARCH_OFFLINE_MODEL_DIR` pointing
to a cached multilingual E5 snapshot. Set `ANIMAOS_KOKORO_SAMPLE_DIR` to
another empty directory to keep its four Kokoro preview WAVs.

To check the extractors without running other platforms' binaries, put all
five pinned audio.cpp archives in `ANIMAOS_MING_ARCHIVES_DIR` and run the
optional `offline_runtime_archives_have_the_expected_programs_and_libraries` test.

Use the daemon test wrapper for a temporary owner identity and adequate
test thread stack space on Windows. Both installation tests use the public
sources listed above when a verified file is missing.

```sh
bun tools/workspace-dev/scripts/run-task.ts --cwd . --rust-cache validation -- bun tools/workspace-dev/scripts/run-rust-daemon-tests.ts -- --locked --lib -- --ignored --test-threads=1 install_kokoro_from_hugging_face install_ming_from_pinned_sources
bun tools/workspace-dev/scripts/run-task.ts --cwd . --rust-cache validation -- bun tools/workspace-dev/scripts/run-rust-daemon-tests.ts -- --locked --lib -- --ignored --nocapture --test-threads=1 offline_ming_and_kokoro_switch_voices_and_speak_saved_replies offline_kokoro_previews_and_saved_reply_share_onnx_with_embeddings
bun tools/workspace-dev/scripts/run-task.ts --cwd . --rust-cache validation -- cargo test --locked -p anima-model-adapters --features kokoro local_kokoro_speaks_across_batches_and_dialects -- --ignored
```

See the [Kokoro and phonemizer notices](../../packages/core-rust/crates/anima-model-adapters/KOKORO-NOTICE),
[upstream OpenAI adapter notice](../../packages/core-rust/crates/anima-model-adapters/HERMES-NOTICE),
[voice input](voice.md) and [harness evidence](harness-acceptance.md).
