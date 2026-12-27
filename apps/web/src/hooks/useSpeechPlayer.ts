import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { speechTextIsValid } from '@animaos/sdk';
import { LOCAL_NAMES, type LocalVoice } from '../lib/voice-settings';
import { daemon } from '../lib/daemon-api';

type Reply = {
  agentId: string;
  sessionId: string;
  messageId: string;
  text: string;
};
type SpeechSource =
  | (Reply & { kind: 'openai' })
  | (Reply & { kind: 'local' } & LocalVoice)
  | ({ kind: 'preview' } & LocalVoice);

type Phase = 'checking' | 'generating' | 'ready' | 'playing' | 'cleanup';
interface SpeechOwner {
  panelId: string;
  scope: string;
  operationId: string;
  source: SpeechSource;
  controller: AbortController;
  phase: Phase;
  retired: boolean;
  postStarted: boolean;
  requestSettled: boolean;
  cancelStarted: boolean;
  cancelSettled: boolean;
  playSettled: boolean;
  cleanupCertain: boolean;
  blob: Blob | null;
  player: HTMLAudioElement | null;
  url: string | null;
}

interface SpeechSnapshot {
  readonly panelId: string;
  readonly source: SpeechSource;
  readonly scope: string;
  readonly retired: boolean;
  readonly phase: Phase;
  readonly hasBlob: boolean;
  readonly hasPlayer: boolean;
  readonly playSettled: boolean;
  readonly cleanupCertain: boolean;
}

// A single page owner survives component unmount while aborted fetch, DELETE, or
// a browser play promise is still unsettled. No second operation is queued.
let pageOwner: SpeechOwner | null = null;
let ownerView: SpeechSnapshot | null = null;
const ownerSubscribers = new Set<() => void>();

function subscribeOwner(listener: () => void) {
  ownerSubscribers.add(listener);
  return () => ownerSubscribers.delete(listener);
}

function ownerSnapshot() {
  return ownerView;
}

function notifyOwner() {
  ownerView = pageOwner
    ? {
        panelId: pageOwner.panelId,
        source: pageOwner.source,
        scope: pageOwner.scope,
        retired: pageOwner.retired,
        phase: pageOwner.phase,
        hasBlob: pageOwner.blob !== null,
        hasPlayer: pageOwner.player !== null,
        playSettled: pageOwner.playSettled,
        cleanupCertain: pageOwner.cleanupCertain,
      }
    : null;
  for (const listener of ownerSubscribers) listener();
}

function claimOwner(owner: SpeechOwner) {
  if (pageOwner) return false;
  pageOwner = owner;
  return true;
}

function releaseIfSettled(owner: SpeechOwner) {
  if (
    pageOwner !== owner ||
    !owner.retired ||
    !owner.requestSettled ||
    (owner.cancelStarted && !owner.cancelSettled) ||
    !owner.playSettled ||
    !owner.cleanupCertain
  )
    return;
  owner.blob = null;
  pageOwner = null;
  notifyOwner();
}

function detachPlayer(owner: SpeechOwner): boolean {
  if (!owner.cleanupCertain) return false;
  const player = owner.player;
  const url = owner.url;
  if (!player && !url) return true;
  let certain = true;
  if (player) {
    try {
      player.onended = null;
    } catch {
      certain = false;
    }
    try {
      player.onerror = null;
    } catch {
      certain = false;
    }
    try {
      player.pause();
    } catch {
      certain = false;
    }
    try {
      player.removeAttribute('src');
    } catch {
      certain = false;
    }
    try {
      player.load();
    } catch {
      certain = false;
    }
  }
  if (url) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      certain = false;
    }
  }
  if (certain) {
    owner.player = null;
    owner.url = null;
  } else {
    // The browser may still own a player or URL. Keep their owner until reload.
    owner.cleanupCertain = false;
    owner.phase = 'cleanup';
    owner.blob = null;
  }
  notifyOwner();
  return certain;
}

function retire(owner: SpeechOwner) {
  if (owner.retired) return;
  owner.retired = true;
  owner.blob = null;
  // Establish the DELETE obligation before abort or media cleanup can release
  // a fully settled owner. Its 2s signal is independent of the POST signal.
  const needsCancel =
    owner.postStarted &&
    !owner.cancelStarted &&
    (owner.source.kind === 'openai' || !owner.requestSettled);
  if (needsCancel) owner.cancelStarted = true;
  owner.controller.abort();
  if (needsCancel) {
    const cancellation = new AbortController();
    const timer = window.setTimeout(() => cancellation.abort(), 2000);
    try {
      const options = { signal: cancellation.signal };
      const cancel =
        owner.source.kind === 'preview'
          ? owner.source.engine === 'ming'
            ? daemon.speech.cancelMingPreview(owner.operationId, options)
            : daemon.speech.cancelKokoroPreview(owner.operationId, options)
          : daemon.speech.cancel(
              owner.source.agentId,
              owner.source.sessionId,
              owner.operationId,
              options,
            );
      void cancel
        .catch(() => undefined)
        .finally(() => {
          window.clearTimeout(timer);
          owner.cancelSettled = true;
          releaseIfSettled(owner);
          notifyOwner();
        });
    } catch {
      window.clearTimeout(timer);
      owner.cancelSettled = true;
    }
  }
  detachPlayer(owner);
  notifyOwner();
  releaseIfSettled(owner);
}

const UNAVAILABLE: Record<string, string> = {
  available: '',
  disabled: 'Native speech is disabled in the daemon.',
  missing_credentials: 'Native speech needs a configured OpenAI API key.',
  unsupported_configuration:
    'The daemon configuration does not support native speech.',
  unavailable: 'Native speech is currently unavailable.',
};

export function useSpeechPlayer(
  scope: string,
  disabled: boolean,
  playImmediately = false,
) {
  const selectId = useId();
  const snapshot = useSyncExternalStore(
    subscribeOwner,
    ownerSnapshot,
    ownerSnapshot,
  );
  const mounted = useRef(false);
  const ownerRef = useRef<SpeechOwner | null>(null);
  const [notice, setNotice] = useState<string | { unavailableModel: string }>(
    '',
  );
  const showVoiceSettings = typeof notice !== 'string';
  const committedScope = useRef(scope);
  const notify = notifyOwner;

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (ownerRef.current) retire(ownerRef.current);
    };
  }, []);
  useLayoutEffect(() => {
    if (committedScope.current !== scope) {
      committedScope.current = scope;
      setNotice('');
      if (ownerRef.current) retire(ownerRef.current);
      ownerRef.current = null;
    }
    return () => {
      if (ownerRef.current?.scope === scope) retire(ownerRef.current);
    };
  }, [scope, committedScope]);

  const activeOwner =
    snapshot?.panelId === selectId &&
    snapshot.scope === scope &&
    !snapshot.retired
      ? snapshot
      : null;
  const pending = snapshot !== null && activeOwner === null;
  function playbackFailed(owned: SpeechOwner) {
    setNotice('Speech playback failed.');
    if (playImmediately) retire(owned);
  }

  function play() {
    const owned = ownerRef.current;
    if (
      disabled ||
      owned?.scope !== scope ||
      owned.retired ||
      !owned?.blob ||
      owned.player ||
      !owned.playSettled ||
      !owned.cleanupCertain
    )
      return;
    let player: HTMLAudioElement;
    let url: string;
    try {
      player = new Audio();
      url = URL.createObjectURL(owned.blob);
      owned.player = player;
      owned.url = url;
      owned.playSettled = false;
      owned.phase = 'playing';
      player.onended = () => {
        if (!owned.retired && owned.player === player) {
          if (playImmediately || !detachPlayer(owned)) retire(owned);
          else {
            owned.phase = 'ready';
            notify();
          }
        }
      };
      player.onerror = () => {
        if (!owned.retired && owned.player === player) {
          if (detachPlayer(owned)) {
            owned.phase = 'ready';
            playbackFailed(owned);
            notify();
          } else retire(owned);
        }
      };
      player.src = url;
      // Install rejection observation immediately, including a synchronous throw.
      Promise.resolve(player.play()).then(
        () => {
          owned.playSettled = true;
          releaseIfSettled(owned);
          notify();
        },
        () => {
          owned.playSettled = true;
          if (owned.player === player) {
            if (detachPlayer(owned)) {
              if (!owned.retired) {
                owned.phase = 'ready';
                playbackFailed(owned);
              }
            } else retire(owned);
          }
          releaseIfSettled(owned);
          notify();
        },
      );
      notify();
    } catch {
      owned.playSettled = true;
      if (detachPlayer(owned)) {
        if (!owned.retired) playbackFailed(owned);
      } else retire(owned);
      notify();
    }
  }
  const discard = () => {
    const owner = ownerRef.current;
    if (owner?.scope === scope) retire(owner);
  };
  const stopPlayback = () => {
    const owner = ownerRef.current;
    if (!owner || owner.scope !== scope || owner.retired) return;
    if (detachPlayer(owner)) {
      owner.phase = 'ready';
      notify();
    } else retire(owner);
  };

  const generate = (source: SpeechSource) => {
    if (
      disabled ||
      pageOwner ||
      !mounted.current ||
      committedScope.current !== scope
    )
      return;
    if (source.kind !== 'preview' && !speechTextIsValid(source.text)) {
      setNotice(
        'Choose a shorter reply. Local speech supports up to 2,048 characters.',
      );
      return;
    }
    if (typeof globalThis.crypto?.randomUUID !== 'function') {
      setNotice('Open Anima over HTTPS or localhost to use speech.');
      return;
    }
    const owner: SpeechOwner = {
      panelId: selectId,
      scope,
      source,
      operationId: crypto.randomUUID(),
      controller: new AbortController(),
      phase: 'checking',
      retired: false,
      postStarted: false,
      requestSettled: false,
      cancelStarted: false,
      cancelSettled: false,
      playSettled: true,
      cleanupCertain: true,
      blob: null,
      player: null,
      url: null,
    };
    if (!claimOwner(owner)) return;
    ownerRef.current = owner;
    setNotice('');
    notify();
    void (async () => {
      try {
        const options = { signal: owner.controller.signal };
        if (source.kind === 'openai') {
          const cap = await daemon.speech.capabilities(
            source.agentId,
            source.sessionId,
            options,
          );
          if (
            owner.retired ||
            committedScope.current !== scope ||
            !mounted.current
          )
            return;
          if (!cap.available) {
            setNotice(UNAVAILABLE[cap.reason]);
            return;
          }
        }
        owner.phase = 'generating';
        owner.postStarted = true;
        notify();
        const blob = await requestSpeech(source, owner.operationId, options);
        if (
          owner.retired ||
          owner.controller.signal.aborted ||
          committedScope.current !== scope ||
          !mounted.current
        )
          return;
        owner.requestSettled = true;
        owner.blob = blob;
        owner.phase = 'ready';
        if (playImmediately) play();
        else notify();
      } catch (error) {
        if (
          !owner.retired &&
          mounted.current &&
          committedScope.current === scope
        ) {
          setNotice(
            source.kind === 'openai'
              ? 'Speech could not finish. You can try again explicitly. Remote processing and API charges may still occur.'
              : localSpeechError(error, LOCAL_NAMES[source.engine]),
          );
        }
      } finally {
        owner.requestSettled = true;
        if (!owner.blob && !owner.retired) retire(owner);
        releaseIfSettled(owner);
        notify();
      }
    })();
  };
  return {
    activeOwner,
    pending,
    cleaningUp: snapshot?.retired || snapshot?.phase === 'cleanup',
    busy: Boolean(snapshot),
    notice: showVoiceSettings
      ? `Check the ${notice.unavailableModel} download or choose another voice.`
      : notice,
    showVoiceSettings,
    clearNotice: () => setNotice(''),
    generate,
    play,
    discard,
    stopPlayback,
  };
}

function requestSpeech(
  source: SpeechSource,
  operationId: string,
  options: { signal: AbortSignal },
) {
  if (source.kind === 'preview')
    return source.engine === 'ming'
      ? daemon.speech.previewMing(operationId, source.voice, options)
      : daemon.speech.previewKokoro(operationId, source.voice, options);
  const { agentId, sessionId, messageId, text } = source;
  const reply = { operationId, messageId, text, consent: true as const };
  if (source.kind === 'openai')
    return daemon.speech.generate(agentId, sessionId, reply, options);
  if (source.engine === 'ming')
    return daemon.speech.generateMing(
      agentId,
      sessionId,
      { ...reply, voice: source.voice },
      options,
    );
  return daemon.speech.generateKokoro(
    agentId,
    sessionId,
    { ...reply, voice: source.voice },
    options,
  );
}

function localSpeechError(error: unknown, name: string) {
  const status =
    error && typeof error === 'object' && 'status' in error
      ? error.status
      : null;
  if (status === 503) return { unavailableModel: name };
  if (status === 429) return `${name} is still busy. Try again in a moment.`;
  if (status === 404) return 'Choose a saved reply in your own chat.';
  if (status === 400) return `${name} needs a reply with spoken English text.`;
  return `${name} could not read this text. Try a shorter English reply.`;
}
