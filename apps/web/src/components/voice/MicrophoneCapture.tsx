import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Button } from '@ui-sdk/react/button';
import {
  createMicrophoneCapture,
  isMicrophoneCaptureSupported,
  captureErrorMessages,
  type CaptureState,
  type MicrophoneCaptureController,
} from '../../lib/audio-capture';
import { useLatest } from '../../hooks/useLatest';
import { useRenderScope } from '../../hooks/useRenderScope';
import { PhosphorIcon } from '../PhosphorIcon';

function formatDuration(durationMs: number): string {
  const seconds = Math.floor(durationMs / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export function MicrophoneCapture({
  conversationKey,
  disabled,
  onAdd,
}: {
  conversationKey: string;
  disabled: boolean;
  onAdd: (files: readonly File[]) => void;
}) {
  const boundary = useRenderScope(conversationKey, disabled);
  const [capture, setCapture] = useState<{
    boundary: typeof boundary;
    value: CaptureState;
  } | null>(null);
  const state: CaptureState =
    capture?.boundary === boundary ? capture.value : { status: 'idle' };
  const setState = (value: CaptureState) => setCapture({ boundary, value });
  const [clock, setClock] = useState(0);
  const controllerRef = useRef<MicrophoneCaptureController | null>(null);
  const activeRef = useRef(false);
  const scopeRef = useLatest({ conversationKey, disabled, onAdd });
  const boundaryRef = useLatest(boundary);

  useLayoutEffect(() => {
    let live = true;
    activeRef.current = false;
    if (disabled || !conversationKey)
      return () => {
        live = false;
      };
    const controller = createMicrophoneCapture((next) => {
      if (
        live &&
        activeRef.current &&
        controllerRef.current === controller &&
        boundaryRef.current === boundary &&
        !scopeRef.current.disabled
      )
        setCapture({ boundary, value: next });
    });
    controllerRef.current = controller;
    activeRef.current = true;
    return () => {
      live = false;
      activeRef.current = false;
      controller.cancel();
      controller.dispose();
      if (controllerRef.current === controller) controllerRef.current = null;
    };
  }, [conversationKey, disabled, boundary, boundaryRef, scopeRef]);

  useEffect(() => {
    if (state.status !== 'recording') return;
    const timer = window.setInterval(() => setClock(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [state.status]);

  const canAct = useCallback(() => {
    const scope = scopeRef.current;
    return (
      activeRef.current &&
      controllerRef.current !== null &&
      boundaryRef.current === boundary &&
      !scope.disabled &&
      scope.conversationKey.length > 0 &&
      scope.conversationKey === conversationKey
    );
  }, [conversationKey, boundary, boundaryRef, scopeRef]);

  const record = () => {
    if (!canAct()) return;
    if (!isMicrophoneCaptureSupported()) {
      setState({ status: 'error', reason: 'unsupported' });
      return;
    }
    controllerRef.current?.start();
  };
  const stop = () => {
    if (canAct()) controllerRef.current?.stop();
  };
  const add = () => {
    if (!canAct() || state.status !== 'ready') return;
    const controller = controllerRef.current;
    const file = controller?.takeRecording();
    if (!file || !canAct() || controllerRef.current !== controller) return;
    setState({ status: 'idle' });
    scopeRef.current.onAdd([file]);
  };
  const discard = () => {
    if (!canAct()) return;
    controllerRef.current?.cancel();
    setState({ status: 'idle' });
  };

  const waiting = state.status === 'requesting' || state.status === 'stopping';
  const recording = state.status === 'recording';
  const elapsed = recording
    ? formatDuration(Math.max(0, clock - state.startedAt))
    : null;

  return (
    <section
      className="studio-audio-recording"
      aria-label="Audio recording"
      data-live={state.status !== 'idle' || undefined}
    >
      <p className="studio-audio-note">
        Recordings stay on this device until you choose Add recording.
      </p>
      {state.status !== 'ready' && (
        <div className="voice-record-actions">
          {waiting && (
            <span role="status">
              {state.status === 'requesting'
                ? 'Requesting microphone…'
                : 'Finishing recording…'}
            </span>
          )}
          {recording && <span role="status">Recording · {elapsed}</span>}
          <Button
            className="studio-tool-button"
            disabled={disabled || waiting}
            focusableWhenDisabled={waiting && !disabled}
            data-agent-confirm={
              !recording && !waiting
                ? 'Starts recording audio from the microphone.'
                : undefined
            }
            onClick={recording ? stop : record}
          >
            <PhosphorIcon name={recording ? 'stop' : 'mic'} />
            {recording ? 'Stop recording' : 'Record audio'}
          </Button>
          {(waiting || recording) && (
            <button
              type="button"
              className="studio-tool-button"
              onClick={discard}
              disabled={disabled}
            >
              <PhosphorIcon name="close" /> Cancel recording
            </button>
          )}
        </div>
      )}
      {state.status === 'ready' && (
        <div className="voice-record-actions">
          <span>
            {state.fileName} · {formatDuration(state.durationMs)} ·{' '}
            {state.sizeBytes} bytes
          </span>
          {state.limitReached && (
            <span role="status">Recording reached the 2 minute limit.</span>
          )}
          <button
            type="button"
            className="studio-tool-button"
            onClick={add}
            disabled={disabled}
          >
            <PhosphorIcon name="plus" /> Add recording
          </button>
          <button
            type="button"
            className="studio-tool-button"
            onClick={discard}
            disabled={disabled}
          >
            <PhosphorIcon name="trash" /> Discard recording
          </button>
        </div>
      )}
      {state.status === 'error' && (
        <p role="alert" className="text-xs text-danger">
          {captureErrorMessages[state.reason]}
        </p>
      )}
    </section>
  );
}
