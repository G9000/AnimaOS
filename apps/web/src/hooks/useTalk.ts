import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { Session } from '@animaos/sdk';
import type { LiveRun } from '../lib/session-events';
import type { ChatMessage } from '../lib/types';
import { isTalkAudioSupported } from '../lib/talk-audio';
import { idleTalk, TalkSession, type TalkStatus } from '../lib/talk-session';
import type { TalkChat } from '../lib/talk-turn';
import {
  consumeRecentSpokenInput,
  useVoiceSettings,
} from '../lib/voice-settings';
import { useLatest } from './useLatest';
import { useResetOnChange } from './useResetOnChange';

export type TalkController = NonNullable<ReturnType<typeof useTalk>>;

export function useTalk(
  chat: TalkChat | undefined,
  session: Session | null | undefined,
  conversation: string,
  disabled: boolean,
  runs: readonly LiveRun[],
  messages: readonly ChatMessage[],
) {
  const settings = useVoiceSettings();
  const [status, setStatus] = useState<TalkStatus>(idleTalk);
  const [confirm, setConfirm] = useState(false);
  const current = useRef<TalkSession | null>(null);
  const latest = useLatest(chat);
  const meter = useRef<((level: number) => void) | null>(null);
  const available =
    !!chat &&
    !!session &&
    session.kind === 'chat' &&
    session.origin === 'web' &&
    settings.dictationEngine !== 'off' &&
    settings.dictationEngine !== 'browser' &&
    isTalkAudioSupported();
  const attachMeter = useCallback((listener: (level: number) => void) => {
    meter.current = listener;
    return () => {
      meter.current = null;
    };
  }, []);
  const agentId = session?.agentId;
  const sessionId = session?.id;
  const receipt = chat?.receipt;
  const history = useMemo(
    () =>
      agentId && sessionId && receipt !== undefined
        ? { agentId, sessionId, receipt, runs, messages }
        : null,
    [agentId, sessionId, receipt, runs, messages],
  );

  const boundary =
    available && !disabled
      ? JSON.stringify([
          conversation,
          agentId,
          sessionId,
          session?.clearGeneration,
          chat?.epoch,
          settings,
        ])
      : null;
  useResetOnChange([boundary], () => {
    setConfirm(false);
    setStatus(idleTalk);
  });
  useLayoutEffect(() => {
    if (!boundary) return;
    return () => {
      const active = current.current;
      current.current = null;
      active?.end();
    };
  }, [boundary]);

  useLayoutEffect(() => {
    if (history) current.current?.observe(history);
  }, [history]);

  const open = confirm || status.active || !!status.error;
  useEffect(() => {
    if (!open) return;
    const close = () => {
      current.current?.end();
      setConfirm(false);
      setStatus(idleTalk);
    };
    const visibility = () => {
      if (document.hidden) close();
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', close);
    window.addEventListener('offline', close);
    window.addEventListener('keydown', keyboard);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', close);
      window.removeEventListener('offline', close);
      window.removeEventListener('keydown', keyboard);
    };
  }, [open]);

  if (!available || !history || disabled) return;
  return {
    ...status,
    agentId: history.agentId,
    open,
    meter: attachMeter,
    browser: settings.playbackEngine === 'browser',
    show: () => setConfirm(true),
    start() {
      if (current.current || document.hidden) return;
      setConfirm(false);
      consumeRecentSpokenInput(conversation);
      const active = new TalkSession(
        history,
        settings,
        (key, text) =>
          !document.hidden && (latest.current?.send(key, text) ?? false),
        (state) => {
          if (current.current !== active) return;
          if (!state.active) current.current = null;
          setStatus(state);
        },
        (value) => meter.current?.(value),
      );
      current.current = active;
      void active.start();
    },
    close() {
      current.current?.end();
      setConfirm(false);
      setStatus(idleTalk);
    },
    toggleMute: () => current.current?.toggleMute(),
    skipReply: () => current.current?.skip(),
  };
}
