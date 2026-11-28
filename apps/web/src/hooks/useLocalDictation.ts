import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import {
  captureErrorMessages,
  createMicrophoneCapture,
  isMicrophoneCaptureSupported,
  type MicrophoneCaptureController,
} from '../lib/audio-capture';
import { daemon } from '../lib/daemon-api';
import type { NativeVoiceScope } from '../components/voice/NativeTranscription';
import { useLatest } from './useLatest';

type Phase = 'idle' | 'starting' | 'listening' | 'stopping';
interface Operation {
  capture: MicrophoneCaptureController;
  abort: AbortController;
  phase: Phase;
  cancelRequest?: () => void;
}

export function useLocalDictation(
  scope: NativeVoiceScope | undefined,
  onTranscript: (text: string) => void,
) {
  const [state, setState] = useState<Phase>('idle');
  const [error, setError] = useState<string | null>(null);
  const active = useRef<Operation | null>(null);
  const transcript = useLatest(onTranscript);
  const cancel = useCallback(() => {
    const op = active.current;
    active.current = null;
    if (op) {
      op.capture.dispose();
      op.cancelRequest?.();
      op.abort.abort();
    }
    setState('idle');
  }, []);
  useLayoutEffect(() => cancel, [cancel]);

  const start = () => {
    if (active.current || !scope) return false;
    setError(null);
    const abort = new AbortController();
    const finish = async (file: File) => {
      try {
        const session = scope.sessionId ?? (await scope.ensureSession());
        if (abort.signal.aborted) return;
        const id = crypto.randomUUID();
        op.cancelRequest = () => {
          void daemon.voice.cancel(scope.agentId, session, id).catch(() => {});
        };
        const words = await daemon.voice.dictate(
          scope.agentId,
          session,
          id,
          file,
          { signal: abort.signal },
        );
        if (!abort.signal.aborted) transcript.current(words);
      } catch {
        if (!abort.signal.aborted)
          setError(
            'Local transcription failed. Check the local Whisper configuration on your daemon and try again.',
          );
      } finally {
        if (active.current === op) {
          active.current = null;
          setState('idle');
        }
      }
    };
    const capture = createMicrophoneCapture((event) => {
      if (active.current !== op) return;
      if (event.status === 'error') {
        setError(captureErrorMessages[event.reason]);
        cancel();
      } else if (event.status === 'ready') {
        const file = capture.takeRecording();
        capture.dispose();
        op.phase = 'stopping';
        setState('stopping');
        if (file) void finish(file);
        else {
          setError(captureErrorMessages.empty);
          cancel();
        }
      } else if (event.status !== 'idle') {
        op.phase =
          event.status === 'requesting'
            ? 'starting'
            : event.status === 'recording'
              ? 'listening'
              : 'stopping';
        setState(op.phase);
      }
    });
    const op: Operation = { capture, abort, phase: 'starting' };
    active.current = op;
    capture.start();
    return active.current === op;
  };
  const stop = () => {
    const op = active.current;
    if (op?.phase === 'starting') cancel();
    else if (op?.phase === 'listening') op.capture.stop();
  };
  return {
    state,
    error,
    interim: '',
    supported: Boolean(scope) && isMicrophoneCaptureSupported(),
    start,
    stop,
    cancel,
  };
}
