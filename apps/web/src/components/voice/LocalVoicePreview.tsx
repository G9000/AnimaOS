import { useLayoutEffect, useRef, useState } from 'react';
import { DaemonHttpError } from '@animaos/sdk';
import {
  captureErrorMessages,
  createMicrophoneCapture,
  type MicrophoneCaptureController,
} from '../../lib/audio-capture';
import { daemon } from '../../lib/daemon-api';

const SAMPLE_MS = 6000;

type Pending = 'checking' | 'requesting' | 'recording' | 'finishing' | 'transcribing';
type PreviewOperation = {
  abort: AbortController;
  id: string;
  sent: boolean;
  capture?: MicrophoneCaptureController;
  timer?: ReturnType<typeof setTimeout>;
};

function dispose(operation: PreviewOperation) {
  clearTimeout(operation.timer);
  operation.capture?.dispose();
  operation.abort.abort();
  if (operation.sent) void daemon.voice.cancelPreview(operation.id).catch(() => {});
}

export function LocalVoicePreview() {
  const active = useRef<PreviewOperation | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [microphone, setMicrophone] = useState<string | null>(null);
  const [micError, setMicError] = useState<string | null>(null);
  const [model, setModel] = useState<'unchecked' | 'ready' | 'failed'>('unchecked');
  const [modelError, setModelError] = useState<string | null>(null);
  const [transcript, setTranscript] = useState<string | null>(null);

  function release() {
    const operation = active.current;
    active.current = null;
    if (operation) dispose(operation);
  }

  useLayoutEffect(() => release, []);

  function begin(): PreviewOperation {
    const operation = { abort: new AbortController(), id: crypto.randomUUID(), sent: false };
    active.current = operation;
    return operation;
  }

  async function request(operation: PreviewOperation, file?: File) {
    operation.sent = true;
    setModelError(null);
    setModel('unchecked');
    setPending(file ? 'transcribing' : 'checking');
    try {
      const options = { signal: operation.abort.signal };
      if (file) {
        const text = await daemon.voice.previewLocal(operation.id, file, options);
        if (active.current === operation) setTranscript(text);
      } else {
        await daemon.voice.checkLocal(operation.id, options);
      }
      if (active.current === operation) setModel('ready');
    } catch (error) {
      if (active.current !== operation) return;
      const status = error instanceof DaemonHttpError ? error.status : null;
      setModel('failed');
      setModelError(
        status === 503
          ? 'Local Whisper is unavailable. Check that local transcription is enabled and the model files and Python executable are present on the daemon.'
          : status === 429
            ? 'Local Whisper is busy. Try again shortly.'
            : status === 408 || status === 504
              ? 'Local Whisper timed out.'
              : file
                ? 'Local Whisper could not transcribe the sample. Speak clearly or run Check local model.'
                : 'Local Whisper could not load. Check the model and faster-whisper installation on the daemon.',
      );
    } finally {
      if (active.current === operation) {
        active.current = null;
        setPending(null);
      }
    }
  }

  function record() {
    if (active.current) return;
    setMicError(null);
    setMicrophone(null);
    setTranscript(null);
    const operation = begin();
    const capture = createMicrophoneCapture((event) => {
      if (active.current !== operation) return;
      switch (event.status) {
        case 'requesting':
          setPending('requesting');
          break;
        case 'recording':
          setMicrophone(event.deviceLabel || 'Default microphone');
          setPending('recording');
          operation.timer = setTimeout(() => capture.stop(), SAMPLE_MS);
          break;
        case 'stopping':
          clearTimeout(operation.timer);
          setPending('finishing');
          break;
        case 'ready': {
          const file = capture.takeRecording();
          capture.dispose();
          if (file) void request(operation, file);
          else {
            release();
            setPending(null);
            setMicError(captureErrorMessages.empty);
          }
          break;
        }
        case 'error':
          release();
          setPending(null);
          setMicrophone(null);
          setMicError(captureErrorMessages[event.reason]);
          break;
      }
    });
    operation.capture = capture;
    capture.start();
  }

  return (
    <section className="settings-item profile-setting-row" aria-label="Local voice preview">
      <div className="settings-item-text">
        <strong>Local voice preview</strong>
        <small>Speak for up to six seconds. Whisper processes the sample on the daemon.</small>
        <p role="status">
          {pending === 'requesting' ? 'Requesting microphone access.' : pending === 'recording' ? `Recording with ${microphone}.` : pending === 'finishing' ? 'Finishing the sample.' : microphone ? `Sample input: ${microphone}.` : 'Input: browser default microphone.'}
        </p>
        {micError && <p role="alert">{micError}</p>}
        <p role="status">
          {pending === 'checking' ? 'Checking local Whisper.' : pending === 'transcribing' ? 'Transcribing the sample locally.' : model === 'ready' ? 'Local Whisper is ready.' : model === 'unchecked' ? 'Local Whisper has not been checked.' : null}
        </p>
        {modelError && <p role="alert">{modelError}</p>}
        {transcript !== null && (
          <label>
            Sample transcript
            <textarea rows={3} value={transcript} onChange={(event) => setTranscript(event.target.value)} />
          </label>
        )}
        <div className="flex flex-wrap gap-2">
          {pending === 'recording' && (
            <button type="button" className="settings-item-action" onClick={() => active.current?.capture?.stop()}>Stop sample</button>
          )}
          {pending ? (
            <button type="button" className="settings-item-action" onClick={() => { release(); setPending(null); }}>Cancel preview</button>
          ) : (
            <>
              <button type="button" className="settings-item-action" onClick={() => { if (!active.current) void request(begin()); }}>Check local model</button>
              <button type="button" className="settings-item-action" onClick={record}>Record sample</button>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
