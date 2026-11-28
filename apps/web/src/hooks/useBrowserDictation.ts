import { useEffect, useRef, useState } from 'react';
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
  afterStop?: () => void;
}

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

function abort(recognition: Recognition) {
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
      return 'Your browser’s speech service does not support the current browser language.';
    default:
      return 'Dictation could not continue. You can try again or keep typing.';
  }
}

export interface BrowserDictationOptions {
  conversationKey?: string | null;
  disabled?: boolean;
}

export function useBrowserDictation(
  onTranscript: (text: string) => void,
  { conversationKey, disabled = false }: BrowserDictationOptions = {},
) {
  const [state, setState] = useState<
    'idle' | 'starting' | 'listening' | 'stopping'
  >('idle');
  const [interim, setInterim] = useState('');
  const [error, setError] = useState<string | null>(null);
  const current = useRef<DictationSession | null>(null);
  const mounted = useRef(true);
  const scope = useRenderScope(conversationKey, disabled);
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

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const session = current.current;
      current.current = null;
      if (session) abort(session.recognition);
    };
  }, [conversationKey, disabled]);

  const cancel = () => {
    if (!mounted.current || boundary.current.generation !== generation) return;
    const session = current.current;
    current.current = null;
    if (session) abort(session.recognition);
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
      const session: DictationSession = { recognition, listening: false };
      current.current = session;
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = navigator.language || 'en-US';
      const committed = new Set<number>();
      let hasTranscript = false;
      const active = () =>
        mounted.current &&
        !boundary.current.disabled &&
        boundary.current.generation === generation &&
        current.current === session;
      recognition.onstart = () => {
        if (!active()) return;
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
        setInterim(preview.join(' '));
      };
      recognition.onend = () => {
        if (!active()) return;
        current.current = null;
        detach(recognition);
        setState('idle');
        setInterim('');
        if (hasTranscript) session.afterStop?.();
      };
      recognition.onerror = (event) => {
        if (!active()) return;
        current.current = null;
        abort(recognition);
        setState('idle');
        setInterim('');
        if (event.error !== 'aborted') setError(errorMessage(event.error));
      };
      setState('starting');
      recognition.start();
      return true;
    } catch {
      const session = current.current;
      current.current = null;
      if (session) abort(session.recognition);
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
    if (!session) return;
    if (!session.listening) {
      cancel();
      return;
    }
    session.afterStop = afterStop;
    setState('stopping');
    try {
      session.recognition.stop();
    } catch {
      current.current = null;
      abort(session.recognition);
      setState('idle');
      setInterim('');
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
