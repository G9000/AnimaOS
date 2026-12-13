import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import {
  captureErrorMessages,
  createMicrophoneCapture,
  isMicrophoneCaptureSupported,
  type MicrophoneCaptureController,
} from '../lib/audio-capture';
import { daemon } from '../lib/daemon-api';
import {
  LOCAL_RESPONSE_TIMEOUT_MS,
  localVoiceFailure,
  MIC_START_TIMEOUT_MESSAGE,
  MIC_START_TIMEOUT_MS,
} from '../lib/local-voice';
import type { VoiceSettings } from '../lib/voice-settings';
import type { NativeVoiceScope } from '../components/voice/NativeTranscription';
import { useVoiceMeter } from '../components/voice/VoiceMeter';
import { useLatest } from './useLatest';

type Phase = 'idle' | 'starting' | 'listening' | 'stopping';

interface Operation {
  capture?: MicrophoneCaptureController;
  abort: AbortController;
  cancelRequest?: () => void;
  timer?: ReturnType<typeof setTimeout>;
}

export function useLocalDictation(
  scope: NativeVoiceScope | undefined,
  onTranscript: (text: string) => void,
  { language, microphoneId }: Pick<VoiceSettings, 'language' | 'microphoneId'>,
) {
  const [state, setState] = useState<Phase>('idle');
  const [error, setError] = useState<string | null>(null);
  const [retryFile, setRetryFile] = useState<File | null>(null);
  const [device, setDevice] = useState('');
  const meter = useVoiceMeter();
  const active = useRef<Operation | null>(null);
  const transcript = useLatest(onTranscript);
  const release = useCallback(() => {
    const op = active.current;
    active.current = null;
    if (!op) return;
    clearTimeout(op.timer);
    op.capture?.dispose();
    op.cancelRequest?.();
    op.abort.abort();
  }, []);
  // The button is keyed to the current chat, input device and language.
  useLayoutEffect(() => release, [release]);

  const cancel = useCallback(() => {
    release();
    setState('idle');
    setError(null);
    setRetryFile(null);
  }, [release]);

  async function transcribe(op: Operation, file: File) {
    if (!scope || active.current !== op) return;
    setState('stopping');
    const { agentId, sessionId } = scope;
    try {
      const id = crypto.randomUUID();
      const options = {
        signal: op.abort.signal,
        ...(language === 'auto' ? {} : { language }),
      };
      // An unsent draft has no session yet. The local preview path does not
      // create a chat, and an existing chat always uses its scoped endpoint.
      op.cancelRequest = () => {
        const request = sessionId
          ? daemon.voice.cancel(agentId, sessionId, id)
          : daemon.voice.cancelPreview(id);
        void request.catch(() => {});
      };
      op.timer = setTimeout(() => {
        if (active.current !== op) return;
        release();
        setState('idle');
        setError('Local Whisper timed out.');
        setRetryFile(file);
      }, LOCAL_RESPONSE_TIMEOUT_MS);
      const words = sessionId
        ? await daemon.voice.dictate(agentId, sessionId, id, file, options)
        : await daemon.voice.previewLocal(id, file, options);
      if (active.current === op) transcript.current(words);
    } catch (cause) {
      if (active.current !== op) return;
      const failure = localVoiceFailure(cause);
      setError(failure.message);
      if (failure.retry) setRetryFile(file);
    } finally {
      clearTimeout(op.timer);
      if (active.current === op) {
        active.current = null;
        setState('idle');
      }
    }
  }

  function begin(): Operation | null {
    if (active.current || !scope) return null;
    setError(null);
    setRetryFile(null);
    const op = { abort: new AbortController() };
    active.current = op;
    return op;
  }

  function start() {
    const op = begin();
    if (!op) return false;
    meter.reset();
    setDevice('');
    op.timer = setTimeout(() => {
      if (active.current !== op) return;
      release();
      setState('idle');
      setError(MIC_START_TIMEOUT_MESSAGE);
    }, MIC_START_TIMEOUT_MS);
    const capture = createMicrophoneCapture(
      (event) => {
        if (active.current !== op) return;
        switch (event.status) {
          case 'requesting':
            setState('starting');
            break;
          case 'recording':
            clearTimeout(op.timer);
            setDevice(event.deviceLabel || 'Default microphone');
            setState('listening');
            break;
          case 'stopping':
            setState('stopping');
            break;
          case 'ready': {
            const file = capture.takeRecording();
            capture.dispose();
            op.capture = undefined;
            if (file) void transcribe(op, file);
            else {
              release();
              setError(captureErrorMessages.empty);
              setState('idle');
            }
            break;
          }
          case 'error':
            release();
            setError(captureErrorMessages[event.reason]);
            setState('idle');
            break;
        }
      },
      { deviceId: microphoneId, onLevel: meter.onLevel },
    );
    op.capture = capture;
    capture.start();
    return active.current === op;
  }

  function retry() {
    if (!retryFile) return false;
    const op = begin();
    if (!op) return false;
    void transcribe(op, retryFile);
    return true;
  }

  function stop() {
    if (state === 'starting') cancel();
    else if (state === 'listening') active.current?.capture?.stop();
  }

  return {
    state,
    error,
    device,
    levels: meter.levels,
    interim: '',
    supported: Boolean(scope) && isMicrophoneCaptureSupported(),
    start,
    stop,
    cancel,
    retry: retryFile ? retry : undefined,
  };
}
