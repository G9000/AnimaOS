# Talk, dictation and spoken replies

Choose **Talk** to send messages as you speak and hear short answers. The
microphone beside it dictates into a draft that you can edit before sending.
You can also transcribe a selected WAV attachment.

## Install Whisper for offline dictation

1. Open **Settings → You and Anima → Voice → Microphone**. If the chat
   microphone offers to download Whisper, follow **Voice settings**.
2. Choose **Download Whisper · 83 MB**. AnimaOS downloads multilingual
   Whisper Base and the Silero voice detector from Hugging Face. It verifies
   both files before use. Cancel during the download if needed. A retry
   reuses verified files.
3. If you previously chose browser dictation, choose **Use Whisper** to
   switch. If **Input device** is off, choose a microphone for dictation.
   You can leave it off to transcribe only WAV attachments.
4. Open **More voice options** and choose **Check local model**. To try the
   microphone, choose **Record sample**. The check itself records nothing.
5. Return to your chat. The default **Prefer this computer** setting uses
   Whisper on localhost as soon as the download finishes. Select **Only
   this computer** to require local transcription on any connection.

The download goes to the computer running AnimaOS. Whisper runs on its CPU
without a restart, Python, or an API key. An administrator's manual speech
configuration takes precedence over the installer.

## Hear a reply with a local voice

1. Open **Settings → You and Anima → Voice**. **Read aloud with** defaults
   to **Ming · Local** with Emma. AnimaOS keeps your existing voice choice.
   For a smaller CPU model, choose **Kokoro · Local**.
2. Choose **Download** to approve the selected pack on the computer running
   AnimaOS. Ming needs about 1.8 GB from Hugging Face and GitHub. Kokoro
   needs 95 MB from Hugging Face. A retry reuses completed, verified files.
3. Select a voice and choose **Preview**. Ming offers Emma and James for
   American English, Charlotte and George for British English. Kokoro offers
   Heart and Michael for American English, Emma and George for British English.
   Each model remembers its own voice in this browser.
4. In your own Web Chat, use **Read aloud** on a saved assistant reply.
   You can cancel preparation or stop playback. To hear answers to messages
   you dictated, turn on **Read replies aloud**.

Both local engines work offline after installation without an API key, Python
or a microphone. Ming can use a compatible GPU. On a slower computer choose
Kokoro. An unavailable model reports an error and keeps your selection. Switch
to **Browser** for other languages or long replies. Some browser voices send
text to an online service.

## Have a hands-free conversation

1. Set up local Whisper and choose a voice. In **Microphone**, select **Prefer
   this computer** or **Only this computer**. Use a browser with microphone
   access and AudioWorklet support over localhost or HTTPS.
2. In your own Web Chat, choose **Talk**, read the microphone notice and choose
   **Start talking**. Wait for **Listening**. The first start can take longer
   while the models load. Talk never downloads a model on its own.
3. Speak naturally. Anima waits through short pauses and gives unfinished
   phrases extra time. It sends the transcript to the chat automatically.
   Any text, attachments or browser selections in your draft stay there.
4. Speak over an answer to interrupt. A brief noise or acknowledgement lets
   playback continue. A spoken correction can join the task in progress.
   If the task cannot take a correction, the new message queues behind it.
   Say “stop talking” while Anima is speaking or choose **Skip reply** to
   silence just that answer. The chat's **Stop** button stops the task.
5. Choose **Mute** for a private aside. The mic pauses automatically for
   approvals, which you review in chat. Say “end talk” while listening,
   choose **End Talk** or press **Esc** to release the mic. Leaving the chat,
   hiding the tab, going offline or three minutes of inactivity also ends
   Talk. Starting again requires another confirmation.

Talk reads up to two short sentences from the saved answer. Detailed results,
links and code stay in chat. When there is no suitable spoken opening, Anima
points you to the chat. You can still use **Read aloud** after Talk ends.
Headphones help if the microphone picks up Anima's voice.

Whisper runs on the computer hosting AnimaOS. If you connect to another
computer, microphone audio goes to that computer for transcription. Talk
keeps audio in memory and uses the same chat history, language, dictionary,
cleanup preference and model provider as the rest of your conversation.
Your chat model receives the transcript. A browser voice may send the spoken
opening to its speech service. A local voice failure ends Talk without
switching providers. Use dictation for anything you want to review first.

## Dictate into a chat draft

Place the cursor in your message or select words to replace. Click the mic to
start and stop, or press **Ctrl+Shift+D** (**⌘+Shift+D** on Mac) in the composer.
**Esc** cancels and restores the original text. With **Push to talk** enabled,
hold the mic or focus it and hold **Space**. Releasing inserts text into your
draft. You decide when to send it.

Under **Microphone → More voice options → Turn speech into text**, choose
where speech is processed. AnimaOS keeps any choice already saved in this
browser.

- **Only this computer** requires Whisper. It transcribes audio in memory
  on the computer running AnimaOS. If you connect to another computer, your
  recording goes to that computer. AnimaOS never falls back to browser speech
  in this mode. If Whisper needs installing, the mic opens Voice settings.
  The meter shows microphone activity. Stop to transcribe the complete clip
  (up to two minutes). The first draft works before creating a chat.
  A busy or timed-out worker lets you **Retry transcription** from memory or
  **Discard** the recording. Starting over, switching chats or leaving the
  composer releases the pending recording. A failed clip stays local.
- **Prefer this computer** is the default. On localhost with microphone
  capture support, AnimaOS checks for local Whisper. If the check fails,
  retry it or select another engine. Before installation, on remote consoles
  or with a different provider, you can choose **Use browser in this tab**
  to allow browser speech.
- **In the browser** previews words while you speak. It uses the browser's
  default microphone and may send speech to the browser vendor's online
  service. If the service stops before confirming the last words, review the
  recovered text. Choose **Only this computer** to keep processing on your daemon.
- **Input device → Off** hides the chat mic and disables the dictation shortcut
  on this device. Choosing a microphone again restores **Prefer this computer**
  and keeps your language, dictionary and read-aloud preferences.

**Spoken language** defaults to detection in Whisper and the browser language
in browser dictation. Choose a language for short or ambiguous phrases.
**Words to spell your way** applies literal corrections such as
`tea three code = T3 Code` to dictated words. Enter one pair per line, up to
100 pairs of 100 characters per side. The dictionary stays in this browser.
**Tidy up what you say** optionally removes common English hesitations and
restarts. You can also choose **Clean up dictation** or **Undo cleanup** after
recording. Edits to file transcripts and the surrounding draft are preserved.

Use **Check local model** to verify that the daemon can load Whisper.
**Record sample** uses the selected microphone for up to six seconds and
returns editable sample text. If the browser hides input names, allow access
with this sample, then choose an **Input device**. The preview creates no
chat, attachment or message. A silent recording reports **No speech detected**.

## Speak a selected reply

In your own Web Chat, choose an eligible message in **Assistant reply for
speech**. Choose **Generate speech with Ming** or **Generate speech with
Kokoro** according to the local model selected in settings.
With Browser selected, this separate panel offers the optional OpenAI API.
Review its transfer and charge notice before generating audio. Use **Play
speech** to listen, **Stop speech** to stop and **Discard speech** to clear
the clip. See [speech output](speech-output.md) for setup and limits.

## Record locally

In an attach-capable Web Chat composer, open **Add → Transcribe audio**, then choose **Record audio** to request
microphone permission. **Stop recording** finishes a local candidate; **Cancel
recording** discards it. Review its filename, duration and size, then choose
**Add recording** to upload it through the ordinary attachment controls, or
**Discard recording**. Nothing is uploaded before Add recording. Recording does
not transcribe, insert text or send a chat message.

The recorder requires a secure context (HTTPS or localhost), microphone access,
AudioWorklet and a browser that can create a 16,000 Hz AudioContext. It records
mono PCM16 WAV for at most two minutes; the limit finishes a valid candidate.
Unsupported features or sample rates fail closed. Use a supported file or browser
dictation when capture is unavailable; there is no automatic codec conversion.

Only one capture may own resources per page. An ignored permission prompt or
unsettled browser cleanup can keep Record unavailable. Late-granted tracks are
stopped. Navigation, a disabled composer or leaving the view discards the local
candidate and fences late results. Reload if cleanup cannot settle. Stopping
Anima's tracks does not promise that another application stopped using the
physical microphone.

Capture uses one bounded worklet buffer and an ephemeral File. It does not save
audio in browser storage, create audio URLs, monitor the microphone through the
speakers or play a preview. Once added, the recording follows the ordinary
uploaded-attachment retention rules. No transcription credentials are needed to
record locally.

## Transcribe a WAV attachment

1. Attach a supported `.wav` file in your own Web Chat session. The daemon checks
   its bytes, saves the original attachment, and returns its metadata.
2. Select the audio attachment under **Add → Transcribe audio**. Choose
   **Transcribe locally** if Whisper is configured. For OpenAI, review the
   transfer and API charge notice before choosing **Transcribe with OpenAI API**.
3. Edit the returned preview, then choose **Use transcript** to append it to the
   current conversation's draft, or **Discard** to clear the preview.
4. Review and send the draft normally. Uploading audio or sending an attachment
   does not itself request transcription.

**Stop** requests local cancellation and discards late results. Changing the
conversation, removing the selected audio, or leaving the view also fences late
results. Cancellation cannot guarantee that OpenAI stopped inference or that no
API charge occurred. A lost cancellation request remains bounded by the daemon's
absolute 45-second operation deadline.

An outer 46-second voice request timeout also bounds request-body and scope-lock
waits before the operation starts. Fresh WAV uploads distinguish unsupported
format (`415`), malformed or excessive duration (`422`), and excessive bytes
(`413`); a changed saved source remains unavailable (`404`) for transcription.

The preview is ephemeral. It is not a saved memory, chat message, or scheduled
task. Once you insert and send it, it follows the ordinary draft and chat
lifecycle. The original uploaded attachment follows the existing attachment
retention and download rules.

## Server configuration

Leave the four variables below unset to manage Whisper in Voice settings.
AnimaOS checks its per-user model cache and only downloads files on explicit
approval. Reopening the app reuses the verified models. The local worker
releases its models after five idle minutes.

Setting any of these variables puts transcription under manual control. To use
your own faster-whisper installation, set all four and restart the daemon.

| Variable                | Value                                                                                                      |
| ----------------------- | ---------------------------------------------------------------------------------------------------------- |
| `ANIMAOS_STT_ENABLED`   | `true`                                                                                                     |
| `ANIMAOS_STT_PROVIDER`  | `local`                                                                                                    |
| `ANIMAOS_STT_PYTHON`    | Absolute path to a Python executable with `faster-whisper` installed                                       |
| `ANIMAOS_STT_MODEL_DIR` | Absolute path to a downloaded CTranslate2 Whisper model directory containing `model.bin` and its tokenizer |

Open **Add → Transcribe audio**, record and add a WAV or select an uploaded
one, then choose **Transcribe locally**. The daemon runs one CPU int8 worker,
reuses it between recordings, and releases it after five idle minutes. The
local worker reads the model from disk. A failed local operation stays local.
Remove the audio attachment before sending if you want to send only the text.

For OpenAI transcription, set
`ANIMAOS_STT_ENABLED=true` and configure an OpenAI Platform API key using the
existing provider environment configuration, normally `OPENAI_API_KEY`. Restart
the daemon through your normal workflow after changing startup configuration.
The browser never receives or supplies the key.

This uses a Platform API key, with its own billing. ChatGPT subscription sign-in
and connector OAuth credentials are not transcription credentials. Keep the
OpenAI provider base at its canonical `https://api.openai.com/v1` setting; a
different provider base disables this transcription adapter. There is no browser
endpoint, model, key, prompt, or header override.

The adapter sends one multipart request to
`https://api.openai.com/v1/audio/transcriptions`, with `model=whisper-1`,
`response_format=text`, and the selected original WAV bytes. It disables
redirects, ambient proxies and retries. The
[OpenAI speech-to-text guide](https://developers.openai.com/api/docs/guides/speech-to-text)
documents that API path. The retained model matches the narrowly ported upstream
behavior; this is not a claim that it is the newest or best transcription model.

## Supported input and limits

- Little-endian RIFF/WAVE PCM format 1, 16-bit samples, mono or stereo.
  The `fmt ` chunk may be 16 bytes or 18 bytes with a zero-length extension.
- Sample rates from 8,000 through 48,000 Hz, nonempty frame-aligned sample data.
- At most 4 MiB per file and 120 seconds, with duration rounded up to milliseconds.
- Strict container length, chunk bounds, format consistency and a 128-chunk cap.
- A UTF-8 plain-text transcript of at most 16 KiB, with no empty or NUL-containing
  result. Outer whitespace is trimmed.

Compressed WAV, MP3, M4A, WebM, RF64 and automatic format conversion are outside
this slice. Unsupported files are rejected; supported
original uploads remain downloadable. Audio sent with a normal chat message
remains a file reference, without hidden transcription or binary model input.

The host admits two local operations without queueing, shares four retained
physical source-read leases with document reads, and the HTTP adapter retains
two outgoing audio-body leases until their physical byte owners are dropped.
These are local resource bounds, not bounds on remote provider jobs.

Operation IDs are owner/agent/session scoped, UUIDv4, and held in a bounded
ephemeral map with short terminal tombstones. Duplicate IDs are refused and an
early cancellation creates a tombstone. Restart clears this map and never
replays transcription; this is not durable exactly-once delivery.

## Acceptance boundary

The console dictation tests use a synthetic browser microphone, the built
audio worklet and simulated daemon responses. They check installation,
PCM bytes, selection, cancellation, retry and draft behavior.

For a real download, point `ANIMAOS_WHISPER_TEST_DIR` at a dedicated test
cache and run the ignored daemon test
`install_whisper_from_pinned_sources_and_activate_immediately`. Keep that
cache, set `ANIMAOS_STT_TEST_WAV` to a spoken WAV and run
`offline_whisper_survives_restart_and_transcribes_without_sending` to exercise
the offline model. Set `ANIMAOS_STT_TEST_PHRASE` to check a known phrase.

To test a manual faster-whisper installation, configure the two local paths above, point
`ANIMAOS_STT_TEST_WAV` to a supported WAV containing speech and run the ignored
daemon test `local_dictation_distinguishes_silence_then_accepts_speech`.
It checks the silent fixture and the spoken clip through the owner route.

M56 validation uses synthetic PCM silence, deterministic transcription ports,
and finite loopback HTTP peers. It can establish request shape, source authority,
byte limits, lifecycle and draft behavior. It does not establish spoken-audio
accuracy, live provider availability, billing behavior, microphone support,
connector voice support, or general assistant quality. M57
adds fake-device lifecycle tests and evaluates the emitted worklet against the
same independent WAV fixture. It does not activate a microphone or establish
hardware compatibility, noisy-speech quality or live transcription accuracy.
M58 adds native output with synthetic PCM/HTTP peers and fake playback tests;
actual provider voice quality and device playback remain unverified.

The Rust transport retains its pinned MIT
attribution in the model adapter's [notice](../../packages/core-rust/crates/anima-model-adapters/HERMES-NOTICE). Product controls retain Anima
naming. See the [bound M56 plan](../superpowers/plans/2026-10-16-companion-native-voice-m56.md),
the [M57 capture plan](../superpowers/plans/2026-10-16-companion-microphone-m57.md)
for scope and remaining limits.
