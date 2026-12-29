import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { NativeVoiceScope } from './NativeTranscription';
import { useLocalDictation } from '../../hooks/useLocalDictation';
import { useBrowserDictation } from '../../hooks/useBrowserDictation';
import { useDictationEngine } from '../../hooks/useDictationEngine';
import { useLatest } from '../../hooks/useLatest';
import { revealInvisible } from '../../lib/skills';
import {
  allowBrowserSpeech,
  browserSpeechAllowed,
  SPEECH_LOCALES,
  useVoiceSettings,
  type VoiceSettings,
} from '../../lib/voice-settings';
import { PhosphorIcon } from '../PhosphorIcon';
import { pixelOrb } from '../PixelArt';
import { VoiceMeter } from './VoiceMeter';

export interface DictationControlProps {
  scope?: NativeVoiceScope;
  statusTarget?: HTMLElement | null;
  compact?: boolean;
  /** Show the dictation label when this is the composer's main action. */
  prominent?: boolean;
  disabled?: boolean;
  conversationKey?: string | null;
  onStart?(): void;
  onFinish?(discard: boolean): void;
  onTranscript(text: string): void;
  onInterim?(text: string): void;
  onPushToTalkStop?: () => void;
}

function ElapsedTime() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const start = performance.now();
    const timer = setInterval(
      () => setSeconds(Math.floor((performance.now() - start) / 1000)),
      1000,
    );
    return () => clearInterval(timer);
  }, []);
  return (
    <span className="voice-elapsed" aria-hidden="true">
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
    </span>
  );
}

export function DictationControl(props: DictationControlProps) {
  const settings = useVoiceSettings();
  const key = JSON.stringify([
    settings.dictationEngine,
    settings.pushToTalk,
    settings.language,
    settings.microphoneId,
    props.conversationKey,
    props.scope?.agentId,
    props.scope?.sessionId,
  ]);
  return <DictationInput key={key} {...props} settings={settings} />;
}

type InputProps = DictationControlProps & { settings: VoiceSettings };

function DictationInput(props: InputProps) {
  const { settings, scope, disabled, compact } = props;
  const [showHelp, setShowHelp] = useState(false);
  const { engine, retry, setRecording } = useDictationEngine(
    settings.dictationEngine,
    scope,
    disabled,
  );
  if (engine === 'off') return null;
  if (engine === 'browser' || engine === 'installable' || engine === 'local') {
    return (
      <MicrophoneButton
        key={String(disabled)}
        {...props}
        local={engine === 'local' || settings.dictationEngine === 'local'}
        installable={engine === 'installable'}
        onStart={() => {
          setRecording(true);
          props.onStart?.();
        }}
        onFinish={(discard) => {
          setRecording(false);
          props.onFinish?.(discard);
        }}
      />
    );
  }

  const checking = engine === 'checking';
  const label = checking ? 'Checking dictation' : 'Retry dictation check';
  const message =
    engine === 'unknown'
      ? 'Could not check local dictation.'
      : 'Local Whisper is unavailable. Check the model in Voice settings.';
  const help = showHelp && !checking && !disabled && (
    <div className="voice-capture-bar" role="alert">
      <span>{message}</span>
      <a href="#/you/microphone">Voice settings</a>
      <button type="button" onClick={() => setShowHelp(false)}>
        Dismiss
      </button>
    </div>
  );
  return (
    <>
      <button
        type="button"
        className={compact ? 'composer-icon' : 'studio-dictation-button'}
        disabled={checking || disabled}
        aria-label={label}
        title={checking ? label : message + ' Click to retry.'}
        onClick={() => {
          setShowHelp(true);
          retry();
        }}
      >
        {compact ? <PhosphorIcon name={checking ? 'clock' : 'again'} /> : label}
      </button>
      {help && props.statusTarget
        ? createPortal(help, props.statusTarget)
        : help}
    </>
  );
}

function MicrophoneButton({
  scope,
  settings,
  local,
  installable,
  compact = false,
  prominent = false,
  disabled = false,
  conversationKey,
  statusTarget,
  onStart,
  onFinish,
  onTranscript,
  onInterim,
  onPushToTalkStop,
}: InputProps & { local: boolean; installable: boolean }) {
  const { pushToTalk, language } = settings;
  const button = useRef<HTMLButtonElement>(null);
  const heldBy = useRef<number | 'keyboard' | null>(null);
  const [mode, setMode] = useState<'toggle' | 'hold'>('toggle');
  const [offerBrowser, setOfferBrowser] = useState(false);
  const started = useRef(false);
  const finish = useLatest(onFinish);
  const browser = useBrowserDictation(onTranscript, {
    conversationKey,
    disabled: disabled || local,
    language: language === 'auto' ? undefined : SPEECH_LOCALES[language][1],
  });
  const whisper = useLocalDictation(scope, onTranscript, settings);
  const dictation = local ? whisper : browser;
  const { state, interim, error } = dictation;
  const supported = dictation.supported && !(installable && local);
  const active = state !== 'idle';

  function begin(hold: number | 'keyboard' | null = null, retry = false) {
    if (disabled || started.current || !supported) return false;
    // Capture the selection before the recognizer can deliver its first words.
    onStart?.();
    if (!(retry ? whisper.retry?.() : dictation.start())) {
      finish.current?.(true);
      return false;
    }
    heldBy.current = hold;
    setMode(hold === null ? 'toggle' : 'hold');
    started.current = true;
    return true;
  }

  function cancel() {
    heldBy.current = null;
    setOfferBrowser(false);
    dictation.cancel();
    if (started.current) finish.current?.(true);
    started.current = false;
  }

  function requestStart(hold: number | 'keyboard' | null = null) {
    if (
      !local &&
      settings.dictationEngine === 'auto' &&
      !browserSpeechAllowed()
    ) {
      setOfferBrowser(true);
      return false;
    }
    return begin(hold);
  }

  function toggle() {
    if (state === 'starting') cancel();
    else if (state === 'listening') dictation.stop();
    else if (!active) requestStart();
  }

  function release(input: number | 'keyboard', interrupted = false) {
    if (heldBy.current !== input) return;
    heldBy.current = null;
    if (interrupted || state === 'starting') cancel();
    else if (local) whisper.stop();
    else browser.stop(onPushToTalkStop);
  }

  useLayoutEffect(() => {
    onInterim?.(interim);
    if (active || !started.current) return;
    heldBy.current = null;
    started.current = false;
    finish.current?.(false);
  }, [active, interim, onInterim, finish]);

  useLayoutEffect(
    () => () => {
      if (started.current) finish.current?.(true);
    },
    [finish],
  );

  const handlers = useLatest({ toggle, cancel });
  useEffect(() => {
    if (disabled || !supported) return;
    function keydown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        document.querySelector('[aria-modal="true"]')
      )
        return;
      if (event.key === 'Escape' && (started.current || offerBrowser)) {
        event.preventDefault();
        event.stopPropagation();
        handlers.current.cancel();
        return;
      }
      if (
        !(event.ctrlKey || event.metaKey) ||
        !event.shiftKey ||
        event.altKey ||
        (event.code !== 'KeyD' && event.key.toLowerCase() !== 'd')
      )
        return;
      const field = button.current
        ?.closest('.composer-bar')
        ?.querySelector('[data-workspace-composer]');
      if (event.target !== field && event.target !== button.current) return;
      event.preventDefault();
      if (!event.repeat) handlers.current.toggle();
    }
    function blur() {
      if (heldBy.current !== null) handlers.current.cancel();
    }
    window.addEventListener('keydown', keydown, true);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', keydown, true);
      window.removeEventListener('blur', blur);
    };
  }, [disabled, supported, handlers, offerBrowser]);

  if (!supported) {
    if (!scope) return null;
    const help = installable
      ? 'Download Whisper for offline dictation'
      : local
        ? 'Microphone capture unavailable'
        : 'Browser dictation unavailable';
    return (
      <a
        className={compact ? 'composer-icon' : undefined}
        href="#/you/microphone"
        title={help + '. Open voice settings'}
        aria-label={help + '. Open voice settings'}
      >
        {compact ? <PhosphorIcon name="mic" /> : help}
      </a>
    );
  }
  const label =
    state === 'starting'
      ? 'Cancel dictation'
      : state === 'stopping'
        ? 'Finishing dictation…'
        : active
          ? 'Stop dictation'
          : pushToTalk
            ? 'Hold to talk'
            : 'Dictate message';
  const holding = mode === 'hold';
  const icon =
    state === 'starting'
      ? 'close'
      : state === 'stopping'
        ? 'clock'
        : active
          ? 'stop'
          : 'mic';
  const status =
    state === 'starting'
      ? 'Waiting for microphone access…'
      : state === 'stopping'
        ? local
          ? 'Transcribing locally…'
          : 'Finishing the last words…'
        : holding
          ? 'Release to insert'
          : local
            ? 'Listening locally'
            : 'Listening';
  // A button that shows words is named by them.
  const words = !compact
    ? null
    : state === 'listening' && !holding
      ? 'Done'
      : prominent && !active
        ? pushToTalk
          ? 'Hold to talk'
          : 'Dictate'
        : null;
  const engine = local ? 'Local Whisper' : 'Browser speech service';
  const panel = offerBrowser ? (
    <div className="voice-capture-bar" role="alert">
      <span>
        {installable
          ? 'Download Whisper for offline dictation.'
          : 'Local dictation is unavailable here.'}{' '}
        Your browser may send audio to its online speech service.
      </span>
      <a href="#/you/microphone">Voice settings</a>
      <button
        type="button"
        onClick={() => {
          allowBrowserSpeech(true);
          setOfferBrowser(false);
          begin();
        }}
      >
        Use browser in this tab
      </button>
      <button type="button" onClick={cancel}>
        Cancel
      </button>
    </div>
  ) : active ? (
    <div
      className="voice-capture-bar"
      role={compact ? 'group' : 'status'}
      aria-label="Dictation"
    >
      <span
        className="voice-status"
        aria-live="polite"
        title={local ? whisper.device : engine}
      >
        {status}
      </span>
      {state === 'listening' && (
        <>
          {local && <VoiceMeter levels={whisper.levels} />}
          <ElapsedTime />
        </>
      )}
      <button type="button" onClick={cancel} aria-keyshortcuts="Escape">
        Cancel <kbd>Esc</kbd>
      </button>
      {!compact && interim && (
        <p className="break-words">{revealInvisible(interim).text}</p>
      )}
    </div>
  ) : error ? (
    <div className="voice-capture-bar" role="alert">
      <span>{error}</span>
      {local && whisper.retry && <a href="#/you/microphone">Voice settings</a>}
      {local && whisper.retry && (
        <button type="button" onClick={() => begin(null, true)}>
          Retry transcription
        </button>
      )}
      <button type="button" onClick={cancel}>
        {local && whisper.retry ? 'Discard' : 'Dismiss'}
      </button>
    </div>
  ) : null;
  return (
    <div
      className={'studio-dictation-control' + (compact ? ' is-compact' : '')}
    >
      <button
        type="button"
        ref={button}
        disabled={disabled || state === 'stopping'}
        aria-pressed={words === 'Done' ? undefined : active}
        aria-label={compact && !words ? label : undefined}
        aria-keyshortcuts="Control+Shift+D Meta+Shift+D"
        title={label + ' · ' + engine + ' · Ctrl/⌘ + Shift + D'}
        onClick={pushToTalk && (!active || holding) ? undefined : toggle}
        onPointerDown={
          pushToTalk
            ? (event) => {
                if (event.button !== 0 || !requestStart(event.pointerId))
                  return;
                event.preventDefault();
                try {
                  event.currentTarget.setPointerCapture(event.pointerId);
                } catch {
                  release(event.pointerId, true);
                }
              }
            : undefined
        }
        onPointerUp={
          pushToTalk ? (event) => release(event.pointerId) : undefined
        }
        onPointerCancel={
          pushToTalk ? (event) => release(event.pointerId, true) : undefined
        }
        onLostPointerCapture={
          pushToTalk ? (event) => release(event.pointerId, true) : undefined
        }
        onBlur={pushToTalk ? () => release('keyboard', true) : undefined}
        onKeyDown={
          pushToTalk
            ? (event) => {
                if (event.code === 'Space' || event.key === ' ') {
                  event.preventDefault();
                  if (!event.repeat) requestStart('keyboard');
                }
              }
            : undefined
        }
        onKeyUp={
          pushToTalk
            ? (event) => {
                if (event.code === 'Space' || event.key === ' ') {
                  event.preventDefault();
                  release('keyboard');
                }
              }
            : undefined
        }
        className={
          'studio-dictation-button' +
          (words === 'Done'
            ? ' composer-send composer-done'
            : words
              ? ' composer-talk'
              : compact
                ? ' composer-icon'
                : '') +
          (pushToTalk ? ' is-hold' : '')
        }
      >
        {words && words !== 'Done' && pixelOrb}
        {words ?? (compact ? <PhosphorIcon name={icon} /> : label)}
      </button>
      {panel && statusTarget ? createPortal(panel, statusTarget) : panel}
    </div>
  );
}
