import { useLayoutEffect, useRef, useState } from 'react';
import { useLatest } from './useLatest';
import { useRenderScope } from './useRenderScope';

// Speech recognition is not declared by every version of TypeScript's DOM lib.
interface RecognitionResult {
  isFinal: boolean;
  readonly [index: number]: { transcript: string };
}
interface Recognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onresult:
    | ((event: {
        resultIndex: number;
        results: ArrayLike<RecognitionResult>;
      }) => void)
    | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecognitionConstructor = new () => Recognition;
interface DictationSession {
  recognition: Recognition;
  listening: boolean;
  startTimer?: ReturnType<typeof setTimeout>;
  finishTimer?: ReturnType<typeof setTimeout>;
  finish(error?: string): void;
  afterStop?: () => void;
}

const START_TIMEOUT_MS = 30_000;
const FINISH_TIMEOUT_MS = 5_000;

function browserRecognition(): RecognitionConstructor | undefined {
  if (typeof window === 'undefined') return undefined;
  const browser = window as Window & {
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  };
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}

function detach(recognition: Recognition) {
  recognition.onstart = null;
  recognition.onresult = null;
  recognition.onerror = null;
  recognition.onend = null;
}

function abort(session: DictationSession) {
  clearTimeout(session.startTimer);
  clearTimeout(session.finishTimer);
  const { recognition } = session;
  detach(recognition);
  try {
    recognition.abort();
  } catch {
    /* Already ended by the browser. */
  }
}

function errorMessage(code: string): string {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Allow microphone access and speech recognition in your browser, then try again.';
    case 'audio-capture':
      return 'No microphone is available. Connect a microphone and try again.';
    case 'no-speech':
      return 'No speech was detected. Try again when you’re ready.';
    case 'network':
      return 'The browser’s speech service could not connect. Check your connection and try again.';
    case 'language-not-supported':
      return 'The browser speech service does not support this language. Choose another in Profile.';
    default:
      return 'Dictation could not continue. You can try again or keep typing.';
  }
}

export interface BrowserDictationOptions {
  conversationKey?: string | null;
  disabled?: boolean;
  language?: string;
}

export function useBrowserDictation(
  onTranscript: (text: string) => void,
  { conversationKey, disabled = false, language }: BrowserDictationOptions = {},
) {
  const [state, setState] = useState<
    'idle' | 'starting' | 'listening' | 'stopping'
  >('idle');
  const [interim, setInterim] = useState('');
  const [error, setError] = useState<string | null>(null);
  const current = useRef<DictationSession | null>(null);
  const mounted = useRef(true);
  const scope = useRenderScope(conversationKey, disabled, language);
  const { generation } = scope;
  const boundary = useLatest({ conversationKey, disabled, generation });
  const onTranscriptRef = useLatest(onTranscript);
  const [previousScope, setPreviousScope] = useState(scope);
  if (previousScope !== scope) {
    setPreviousScope(scope);
    setState('idle');
    setInterim('');
    setError(null);
  }

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const session = current.current;
      current.current = null;
      if (session) abort(session);
    };
  }, [conversationKey, disabled, language]);

  const cancel = () => {
    if (!mounted.current || boundary.current.generation !== generation) return;
    const session = current.current;
    current.current = null;
    if (session) abort(session);
    if (!mounted.current) return;
    setState('idle');
    setInterim('');
    setError(null);
  };

  const start = () => {
    const Constructor = browserRecognition();
    if (
      !Constructor ||
      current.current ||
      !mounted.current ||
      boundary.current.disabled ||
      boundary.current.generation !== generation
    )
      return false;
    setError(null);
    setInterim('');
    try {
      const recognition = new Constructor();
      const session: DictationSession = { recognition, listening: false, finish };
      current.current = session;
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = language || navigator.language || 'en-US';
      const committed = new Set<number>();
      let hasTranscript = false;
      let pending = '';
      const active = () =>
        mounted.current &&
        !boundary.current.disabled &&
        boundary.current.generation === generation &&
        current.current === session;
      recognition.onstart = () => {
        if (!active() || session.finishTimer !== undefined) return;
        clearTimeout(session.startTimer);
        session.listening = true;
        setState('listening');
      };
      recognition.onresult = (event) => {
        if (!active()) return;
        const final: string[] = [];
        const preview: string[] = [];
        for (let index = 0; index < event.results.length; index++) {
          const result = event.results[index];
          const text = result[0]?.transcript.trim();
          if (result.isFinal) {
            if (!committed.has(index)) {
              committed.add(index);
              if (text) final.push(text);
            }
          } else if (text) preview.push(text);
        }
        if (final.length) {
          hasTranscript = true;
          onTranscriptRef.current(final.join(' '));
        }
        pending = preview.join(' ');
        setInterim(pending);
      };
      function finish(failure?: string) {
        if (!active()) return;
        current.current = null;
        clearTimeout(session.startTimer);
        clearTimeout(session.finishTimer);
        if (failure) abort(session);
        else detach(recognition);
        setState('idle');
        setInterim('');
        // An explicit cancellation detaches the recognizer before it can get
        // here. A service interruption can leave a visible, unconfirmed tail.
        if (pending) {
          onTranscriptRef.current(pending);
          setError('The browser did not confirm the last words. Review the draft before sending.');
        } else if (failure) {
          setError(failure);
        } else if (hasTranscript) {
          session.afterStop?.();
        } else {
          setError(errorMessage('no-speech'));
        }
      }
      recognition.onend = () => finish();
      recognition.onerror = (event) => finish(errorMessage(event.error));
      setState('starting');
      session.startTimer = setTimeout(
        () => finish('Speech recognition did not start. Check microphone access and try again.'),
        START_TIMEOUT_MS,
      );
      recognition.start();
      return active();
    } catch {
      const session = current.current;
      current.current = null;
      if (session) abort(session);
      setState('idle');
      setError(
        'Dictation could not start. Check microphone access and try again.',
      );
      return false;
    }
  };

  const stop = (afterStop?: () => void) => {
    if (!mounted.current || boundary.current.generation !== generation) return;
    const session = current.current;
    if (!session || session.finishTimer !== undefined) return;
    if (!session.listening) {
      cancel();
      return;
    }
    session.afterStop = afterStop;
    setState('stopping');
    session.finishTimer = setTimeout(
      () => session.finish('The browser took too long to finish dictation. Try again.'),
      FINISH_TIMEOUT_MS,
    );
    try {
      session.recognition.stop();
    } catch {
      session.finish('The browser could not finish dictation. Try again.');
    }
  };

  return {
    supported: Boolean(browserRecognition()),
    state,
    interim,
    error,
    start,
    stop,
    cancel,
  };
}
