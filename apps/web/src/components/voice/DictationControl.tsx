import { useEffect, useRef } from 'react';
import type { NativeVoiceScope } from './NativeTranscription';
import { useLocalDictation } from '../../hooks/useLocalDictation';
import { useBrowserDictation } from '../../hooks/useBrowserDictation';
import { revealInvisible } from '../../lib/skills';
import { useVoiceSettings } from '../../lib/voice-settings';
import { MicIcon } from '../icons';

export interface DictationControlProps {
  /** An icon button for the composer bar; its status floats above the bar. */
  scope?: NativeVoiceScope;
  compact?: boolean;
  disabled?: boolean;
  conversationKey?: string | null;
  onTranscript(text: string): void;
  /** Words still being heard; the composer shows them in the input. */
  onInterim?(text: string): void;
  onPushToTalkStop?: () => void;
}
export function DictationControl(props: DictationControlProps) {
  const { dictationEngine, pushToTalk } = useVoiceSettings();
  const key = JSON.stringify([dictationEngine, pushToTalk, props.disabled, props.conversationKey, props.scope?.agentId, props.scope?.sessionId]);
  return <MicrophoneButton key={key} {...props} local={dictationEngine === 'local'} pushToTalk={pushToTalk} />;
}
function MicrophoneButton({
  scope,
  local,
  pushToTalk,
  compact = false,
  disabled = false,
  conversationKey,
  onTranscript,
  onInterim,
  onPushToTalkStop,
}: DictationControlProps & { local: boolean; pushToTalk: boolean }) {
  const heldBy = useRef<number | 'keyboard' | null>(null);
  const browser = useBrowserDictation(onTranscript, { conversationKey, disabled: disabled || local });
  const whisper = useLocalDictation(scope, onTranscript);
  const dictation = local ? whisper : browser;
  const active = dictation.state !== 'idle';

  function beginHold(input: number | 'keyboard') {
    if (!dictation.start()) return false;
    heldBy.current = input;
    return true;
  }

  function releaseHold(input: number | 'keyboard') {
    if (heldBy.current !== input) return;
    heldBy.current = null;
    if (local) whisper.stop();
    else browser.stop(onPushToTalkStop);
  }

  function interruptHold(input: number | 'keyboard') {
    if (heldBy.current !== input) return;
    heldBy.current = null;
    dictation.cancel();
  }

  const cancel = dictation.cancel;
  useEffect(() => {
    if (!pushToTalk || !active) return;
    const interrupt = () => {
      if (heldBy.current === null) return;
      heldBy.current = null;
      cancel();
    };
    window.addEventListener('blur', interrupt);
    return () => window.removeEventListener('blur', interrupt);
  }, [pushToTalk, active, cancel]);
  // The composer shows the words being heard in the input itself.
  const interim = active ? dictation.interim : '';
  useEffect(() => {
    onInterim?.(interim);
  }, [onInterim, interim]);
  if (!dictation.supported) {
    if (local && scope) return <span role="status" className="text-xs text-ink-3">Microphone capture unavailable</span>;
    return null;
  }
  const label =
    pushToTalk && !active
      ? 'Hold to talk'
      : dictation.state === 'starting'
      ? 'Cancel dictation'
      : dictation.state === 'stopping'
        ? 'Finishing dictation…'
        : active
          ? 'Stop dictation'
          : 'Dictate message';
  return (
    <div className={`studio-dictation-control${compact ? ' is-compact' : ''}`}>
      <button
        type="button"
        disabled={disabled || dictation.state === 'stopping'}
        aria-pressed={active}
        aria-label={compact ? label : undefined}
        title={compact ? label : undefined}
        onClick={pushToTalk ? undefined : () => {
          if (active) dictation.stop();
          else dictation.start();
        }}
        onPointerDown={pushToTalk ? (event) => {
          if (event.button !== 0 || !beginHold(event.pointerId)) return;
          event.preventDefault();
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
          } catch {
            // The browser may have already canceled this pointer.
            interruptHold(event.pointerId);
          }
        } : undefined}
        onPointerUp={pushToTalk ? (event) => releaseHold(event.pointerId) : undefined}
        onPointerCancel={pushToTalk ? (event) => interruptHold(event.pointerId) : undefined}
        onLostPointerCapture={pushToTalk ? (event) => interruptHold(event.pointerId) : undefined}
        onBlur={pushToTalk ? () => interruptHold('keyboard') : undefined}
        onKeyDown={pushToTalk ? (event) => {
          if (event.code === 'Space' || event.key === ' ') {
            event.preventDefault();
            if (!event.repeat) beginHold('keyboard');
          }
        } : undefined}
        onKeyUp={pushToTalk ? (event) => {
          if (event.code === 'Space' || event.key === ' ') {
            event.preventDefault();
            releaseHold('keyboard');
          }
        } : undefined}
        className={`studio-dictation-button${compact ? ' composer-icon' : ''}`}
      >
        {compact ? <MicIcon size={16} /> : label}
      </button>
      {active && (!compact || pushToTalk || local) && (
        <div role="status" className="mt-2 text-xs text-ink-3">
          {local && dictation.state === 'stopping' ? 'Transcribing locally.' : pushToTalk
            ? (local ? 'Release to transcribe into your draft.' : 'Hold the microphone or focus it and hold Space. Release to send.')
            : dictation.state === 'starting'
            ? 'Waiting for microphone access…'
            : dictation.state === 'stopping'
              ? 'Finishing the last words…'
              : 'Listening…'}
          {dictation.interim && (
            <p className="break-words">
              {revealInvisible(dictation.interim).text}
            </p>
          )}
        </div>
      )}
      {dictation.error && (
        <p role="alert" className="mt-2 text-xs text-danger">
          {dictation.error}
        </p>
      )}
    </div>
  );
}
