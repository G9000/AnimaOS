import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@ui-sdk/react/button';
import voiceArt from '../../../../../design/phosphor/artwork/voice.png';
import { PhosphorIcon } from '../PhosphorIcon';
import {
  LOCAL_RESPONSE_TIMEOUT_MS,
  localVoiceFailure,
  MIC_START_TIMEOUT_MESSAGE,
  MIC_START_TIMEOUT_MS,
} from '../../lib/local-voice';
import { useVoiceSettings } from '../../lib/voice-settings';
import { useVoiceMeter, VoiceMeter } from './VoiceMeter';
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

export function LocalVoicePreview({ onMicrophoneReady }: { onMicrophoneReady?(): void }) {
  const { microphoneId, language } = useVoiceSettings();
  const meter = useVoiceMeter();
  const active = useRef<PreviewOperation | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [microphone, setMicrophone] = useState<string | null>(null);
  const [micError, setMicError] = useState<string | null>(null);
  const [model, setModel] = useState<'unchecked' | 'ready' | 'failed'>('unchecked');
  const [modelError, setModelError] = useState<string | null>(null);
  const [transcript, setTranscript] = useState<string | null>(null);

  const release = useCallback(() => {
    const operation = active.current;
    active.current = null;
    if (operation) dispose(operation);
  }, []);

  useLayoutEffect(() => release, [release]);

  function begin(): PreviewOperation {
    const operation = { abort: new AbortController(), id: crypto.randomUUID(), sent: false };
    active.current = operation;
    return operation;
  }

  async function request(operation: PreviewOperation, file?: File) {
    operation.sent = true;
    clearTimeout(operation.timer);
    operation.timer = setTimeout(() => {
      if (active.current !== operation) return;
      release();
      setPending(null);
      setModel('failed');
      setModelError('Local Whisper timed out. Try again.');
    }, LOCAL_RESPONSE_TIMEOUT_MS);
    setModelError(null);
    setModel('unchecked');
    setPending(file ? 'transcribing' : 'checking');
    try {
      const options = { signal: operation.abort.signal };
      if (file) {
        const text = await daemon.voice.previewLocal(operation.id, file, {
          ...options,
          ...(language === 'auto' ? {} : { language }),
        });
        if (active.current === operation) setTranscript(text);
      } else {
        await daemon.voice.checkLocal(operation.id, options);
      }
      if (active.current === operation) setModel('ready');
    } catch (error) {
      if (active.current !== operation) return;
      const failure = localVoiceFailure(error, 'preview');
      if (failure.silent) {
        setModel('ready');
        setMicError(failure.message);
      } else {
        setModel('failed');
        setModelError(failure.message);
      }
    } finally {
      clearTimeout(operation.timer);
      if (active.current === operation) {
        active.current = null;
        setPending(null);
      }
    }
  }

  function record() {
    if (active.current) return;
    setMicError(null);
    meter.reset();
    setMicrophone(null);
    setTranscript(null);
    const operation = begin();
    operation.timer = setTimeout(() => {
      if (active.current !== operation) return;
      release();
      setPending(null);
      setMicError(MIC_START_TIMEOUT_MESSAGE);
    }, MIC_START_TIMEOUT_MS);
    const capture = createMicrophoneCapture((event) => {
      if (active.current !== operation) return;
      switch (event.status) {
        case 'requesting':
          setPending('requesting');
          break;
        case 'recording':
          clearTimeout(operation.timer);
          setMicrophone(event.deviceLabel || 'Default microphone');
          onMicrophoneReady?.();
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
          operation.capture = undefined;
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
    }, { deviceId: microphoneId, onLevel: meter.onLevel });
    operation.capture = capture;
    capture.start();
  }

  function checkOrCancel() {
    if (pending) {
      release();
      setPending(null);
    } else if (!active.current) {
      void request(begin());
    }
  }

  const recording = pending === 'recording';
  const inputStatus =
    pending === 'requesting' ? 'Requesting microphone access.'
    : recording ? `Recording with ${microphone}.`
    : pending === 'finishing' ? 'Finishing the sample.'
    : microphone ? `Sample input: ${microphone}.`
    : null;
  const modelStatus =
    pending === 'checking' ? 'Checking local Whisper.'
    : pending === 'transcribing' ? 'Transcribing the sample locally.'
    : model === 'ready' ? 'Local Whisper is ready.'
    : model === 'unchecked' ? 'Local Whisper has not been checked.'
    : null;

  return (
    <section className="voice-sample" aria-label="Local voice preview">
      <div className="voice-sample-overview">
        <div className="settings-item-text">
          <strong>Local voice preview</strong>
          <small>Speak for up to six seconds. Your AnimaOS computer transcribes the sample.</small>
          <p role="status">{inputStatus}</p>
          {micError && <p role="alert">{micError}</p>}
          <p role="status">{modelStatus}</p>
          {modelError && <p role="alert">{modelError}</p>}
        </div>
        <div className="voice-sample-wave" aria-hidden="true">
          {recording ? (
            <VoiceMeter levels={meter.levels} />
          ) : (
            <img src={voiceArt} alt="" draggable={false} />
          )}
        </div>
      </div>
      {transcript !== null && (
        <label>
          Sample transcript
          <textarea
            rows={3}
            value={transcript}
            onChange={(event) => setTranscript(event.target.value)}
          />
        </label>
      )}
      <div className="voice-sample-actions">
        <Button className="settings-item-action" onClick={checkOrCancel}>
          <PhosphorIcon name={pending ? 'close' : 'pulse'} />
          {pending ? 'Cancel preview' : 'Check local model'}
        </Button>
        <Button
          className="settings-item-action"
          disabled={pending !== null && !recording}
          focusableWhenDisabled
          data-agent-confirm={
            !pending
              ? 'Records up to six seconds from the microphone and sends the sample to local Whisper.'
              : undefined
          }
          onClick={recording ? () => active.current?.capture?.stop() : record}
        >
          <PhosphorIcon name={recording ? 'stop' : 'mic'} />
          {recording ? 'Stop sample' : 'Record sample'}
        </Button>
      </div>
    </section>
  );
}
