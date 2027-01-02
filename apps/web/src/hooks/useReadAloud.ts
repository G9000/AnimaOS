import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { revealInvisible } from '../lib/skills';
import type { ChatMessage } from '../lib/types';
import { preferredVoice } from '../lib/voice-preference';
import { localVoice, useVoiceSettings } from '../lib/voice-settings';
import { useLatest } from './useLatest';
import { useRenderScope } from './useRenderScope';
import { useSpeechPlayer } from './useSpeechPlayer';

export const READ_ALOUD_ERROR =
  'Read aloud could not continue. Try again when you’re ready.';

export interface ReadAloudController {
  supported: boolean;
  disabled?: boolean;
  speakingMessageId: string | null;
  preparingMessageId?: string | null;
  error: string | null;
  showVoiceSettings?: boolean;
  read(messageId: string, text: string): void;
  stop(): void;
}

function browserSpeech() {
  if (
    typeof window === 'undefined' ||
    typeof window.speechSynthesis?.speak !== 'function' ||
    typeof window.speechSynthesis?.cancel !== 'function' ||
    typeof window.SpeechSynthesisUtterance !== 'function'
  )
    return null;
  return {
    synthesis: window.speechSynthesis,
    Constructor: window.SpeechSynthesisUtterance,
  };
}

function detach(utterance: SpeechSynthesisUtterance) {
  utterance.onstart = null;
  utterance.onend = null;
  utterance.onerror = null;
}

interface ReplyScope {
  agentId: string;
  sessionId: string;
  messages: readonly ChatMessage[];
}

export function useReadAloud(
  conversationKey?: string | null,
  disabled = false,
  replyScope?: ReplyScope,
): ReadAloudController {
  const settings = useVoiceSettings();
  const local = useMemo(() => localVoice(settings), [settings]);
  const browser = useBrowserReadAloud(conversationKey, disabled || !!local);
  const agentId = replyScope?.agentId;
  const sessionId = replyScope?.sessionId;
  const scope = JSON.stringify([
    conversationKey,
    agentId,
    sessionId,
    disabled,
    local,
  ]);
  const player = useSpeechPlayer(
    scope,
    !local || disabled || !replyScope,
    true,
  );
  const source = player.activeOwner?.source;
  const active = source?.kind === 'local' ? source : null;
  const current = useLatest({ player, scope, messages: replyScope?.messages });
  const playing = player.activeOwner?.phase === 'playing';
  const unavailable = disabled || player.pending;

  useLayoutEffect(() => {
    if (
      active &&
      !hasReply(replyScope?.messages, active.messageId, active.text)
    )
      current.current.player.discard();
  }, [active, replyScope?.messages, current]);

  const controller = useMemo<ReadAloudController>(
    () => ({
      supported: Boolean(agentId && sessionId),
      disabled: unavailable,
      speakingMessageId: playing && active ? active.messageId : null,
      preparingMessageId: !playing && active ? active.messageId : null,
      error: player.notice || null,
      showVoiceSettings: player.showVoiceSettings,
      read(messageId, text) {
        const latest = current.current;
        if (
          unavailable ||
          latest.scope !== scope ||
          !agentId ||
          !sessionId ||
          !local
        )
          return;
        if (latest.player.activeOwner) {
          latest.player.discard();
          if (active?.messageId === messageId) return;
        }
        if (!hasReply(latest.messages, messageId, text)) return;
        latest.player.generate({
          kind: 'local',
          ...local,
          agentId,
          sessionId,
          messageId,
          text,
        });
      },
      stop() {
        if (current.current.scope === scope) current.current.player.discard();
      },
    }),
    [
      agentId,
      sessionId,
      unavailable,
      active,
      playing,
      player.notice,
      player.showVoiceSettings,
      scope,
      current,
      local,
    ],
  );
  return local ? controller : browser;
}

function hasReply(
  messages: readonly ChatMessage[] | undefined,
  id: string,
  text: string,
) {
  return messages?.some(
    (message) =>
      message.id === id &&
      message.role === 'Assistant' &&
      message.content.metadata?.hidden !== true &&
      message.content.text === text,
  );
}

function useBrowserReadAloud(
  conversationKey?: string | null,
  disabled = false,
): ReadAloudController {
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  const scope = useRenderScope(conversationKey, disabled);
  const { generation } = scope;
  const boundary = useLatest({ conversationKey, disabled, generation });
  const [previousScope, setPreviousScope] = useState(scope);
  if (previousScope !== scope) {
    setPreviousScope(scope);
    setSpeakingMessageId(null);
    setError(null);
  }
  const current = useRef<{
    utterance: SpeechSynthesisUtterance;
    synthesis: SpeechSynthesis;
    messageId: string;
  } | null>(null);

  const release = useCallback((cancel: boolean) => {
    const owned = current.current;
    current.current = null;
    if (!owned) return false;
    detach(owned.utterance);
    if (cancel) {
      try {
        owned.synthesis.cancel();
      } catch {
        // Why: the browser may have stopped it already.
      }
    }
    return true;
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      release(true);
    };
  }, [conversationKey, disabled, release]);

  const activeBoundary = useCallback(
    () =>
      mounted.current &&
      !boundary.current.disabled &&
      boundary.current.generation === generation,
    [generation, boundary],
  );

  const stop = useCallback(() => {
    if (!activeBoundary()) return;
    release(true);
    setSpeakingMessageId(null);
    setError(null);
  }, [activeBoundary, release]);

  const read = useCallback(
    (messageId: string, text: string) => {
      const speech = browserSpeech();
      if (!speech || !activeBoundary() || !text.trim()) return;
      if (current.current?.messageId === messageId) {
        stop();
        return;
      }
      const hadPrevious = release(true);
      setSpeakingMessageId(null);
      setError(null);
      try {
        if (!hadPrevious) speech.synthesis.cancel();
        const utterance = new speech.Constructor(revealInvisible(text).text);
        const voice = preferredVoice(speech.synthesis);
        if (voice) utterance.voice = voice;
        current.current = { utterance, synthesis: speech.synthesis, messageId };
        const active = () =>
          activeBoundary() && current.current?.utterance === utterance;
        utterance.onstart = () => {
          if (active()) setSpeakingMessageId(messageId);
        };
        utterance.onend = () => {
          if (!active()) return;
          release(false);
          setSpeakingMessageId(null);
        };
        utterance.onerror = () => {
          if (!active()) return;
          release(false);
          setSpeakingMessageId(null);
          setError(READ_ALOUD_ERROR);
        };
        speech.synthesis.speak(utterance);
      } catch {
        release(true);
        setSpeakingMessageId(null);
        setError(READ_ALOUD_ERROR);
      }
    },
    [activeBoundary, release, stop],
  );

  const supported = Boolean(browserSpeech());
  return useMemo(
    () => ({
      supported,
      disabled,
      speakingMessageId,
      error,
      read,
      stop,
    }),
    [supported, disabled, speakingMessageId, error, read, stop],
  );
}
