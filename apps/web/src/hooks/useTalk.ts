import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { LiveModel, Session } from '@animaos/sdk';
import type { LiveRun } from '../lib/session-events';
import type { ChatMessage } from '../lib/types';
import type { LiveViewKind } from '../lib/live-screen';
import { useLiveAllowed } from '../lib/live-allowed';
import { LiveTalkSession } from '../lib/live-talk-session';
import { readLiveCamera, saveLiveCamera } from '../lib/voice-preference';
import { isLocalProvider, providerName } from '../lib/model-catalog';
import { isTalkAudioSupported } from '../lib/talk-audio';
import { idleTalk, TalkSession, type TalkStatus } from '../lib/talk-session';
import type { TalkChat } from '../lib/talk-turn';
import {
  consumeRecentSpokenInput,
  readVoiceSettings,
  useVoiceSettings,
} from '../lib/voice-settings';
import { useLatest } from './useLatest';
import { useResetOnChange } from './useResetOnChange';

export type TalkController = NonNullable<ReturnType<typeof useTalk>>;

function liveEnabled() {
  const saved = readVoiceSettings();
  return saved.miniCpmLive && saved.dictationEngine !== 'off';
}

export function useTalk(
  chat: TalkChat | undefined,
  session: Session | null | undefined,
  conversation: string,
  disabled: boolean,
  runs: readonly LiveRun[],
  messages: readonly ChatMessage[],
) {
  const settings = useVoiceSettings();
  const liveAllowed = useLiveAllowed();
  const live = liveAllowed && settings.miniCpmLive;
  const [status, setStatus] = useState<TalkStatus>(idleTalk);
  const [confirm, setConfirm] = useState<'talk' | 'live' | null>(null);
  const current = useRef<TalkSession | LiveTalkSession | null>(null);
  const latest = useLatest(chat);
  const meter = useRef<((level: number) => void) | null>(null);
  const regularTalk = settings.dictationEngine !== 'browser';
  const available =
    !!chat &&
    !!session &&
    session.kind === 'chat' &&
    session.origin === 'web' &&
    settings.dictationEngine !== 'off' &&
    (regularTalk || live) &&
    isTalkAudioSupported();
  const attachMeter = useCallback((listener: (level: number) => void) => {
    meter.current = listener;
    return () => {
      meter.current = null;
    };
  }, []);
  const agentId = session?.agentId;
  const sessionId = session?.id;
  const receipts = chat?.receipts;
  const history = useMemo(
    () =>
      agentId && sessionId && receipts !== undefined
        ? { agentId, sessionId, receipts, runs, messages }
        : null,
    [agentId, sessionId, receipts, runs, messages],
  );

  const boundary =
    available && !disabled
      ? JSON.stringify([
          conversation,
          agentId,
          sessionId,
          session?.clearGeneration,
          chat?.epoch,
          chat?.model,
          chat?.provider,
          settings,
        ])
      : null;
  useResetOnChange([boundary], () => {
    setConfirm(null);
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

  const open = !!confirm || status.active || !!status.error;
  useEffect(() => {
    if (!open) return;
    const close = () => {
      current.current?.end();
      setConfirm(null);
      setStatus(idleTalk);
    };
    const visibility = () => {
      const active = current.current;
      // Why: a Live call carries on in the background. Talk sends every
      // sentence to chat, so it stops once nobody can see it.
      if (active instanceof LiveTalkSession) active.pageVisibilityChanged();
      else if (active && document.hidden) close();
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) close();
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
  const onLevel = (value: number) => meter.current?.(value);
  function begin(
    initial: NonNullable<typeof history>,
    live?: { automatic: boolean; view?: LiveViewKind; model?: LiveModel },
  ) {
    if (current.current || document.hidden) return;
    if (live ? !liveEnabled() : !regularTalk) return;
    setConfirm(null);
    consumeRecentSpokenInput(conversation);
    const onStatus = (state: TalkStatus) => {
      if (current.current !== active) return;
      if (!state.active) current.current = null;
      setStatus(state);
    };
    const active: TalkSession | LiveTalkSession = live
      ? new LiveTalkSession(
          initial,
          settings.microphoneId,
          live.automatic,
          (key, text) =>
            !document.hidden &&
            liveEnabled() &&
            (latest.current?.send(key, text, 'live') ?? false),
          onStatus,
          onLevel,
          live.model,
        )
      : new TalkSession(
          initial,
          settings,
          (key, text) =>
            !document.hidden && (latest.current?.send(key, text) ?? false),
          onStatus,
          onLevel,
        );
    current.current = active;
    if (active instanceof LiveTalkSession)
      void active.start(
        live?.view,
        live?.view === 'camera' ? readLiveCamera() : undefined,
      );
    else void active.start();
  }
  return {
    ...status,
    agentId: history.agentId,
    model:
      chat.model && chat.provider
        ? chat.model + ' via ' + providerName(chat.provider)
        : chat.model || 'this chat’s model',
    localChat: isLocalProvider(chat.provider ?? ''),
    open,
    meter: attachMeter,
    browser: settings.playbackEngine === 'browser',
    regularTalk,
    liveSetup: confirm === 'live' || !regularTalk,
    show: () => setConfirm('talk'),
    showLive: () => {
      if (liveEnabled()) setConfirm('live');
    },
    start: () => begin(history),
    liveAllowed,
    startLive: live
      ? (automatic: boolean, view?: LiveViewKind, model?: LiveModel) =>
          begin(history, { automatic, view, model })
      : undefined,
    shareScreen() {
      if (current.current instanceof LiveTalkSession && liveEnabled())
        void current.current.share('screen');
    },
    showCamera(deviceId?: string) {
      if (!(current.current instanceof LiveTalkSession) || !liveEnabled())
        return;
      if (deviceId) saveLiveCamera(deviceId);
      void current.current.share('camera', deviceId ?? readLiveCamera());
    },
    stopSharing() {
      if (current.current instanceof LiveTalkSession)
        current.current.stopSharing();
    },
    accept() {
      if (current.current instanceof LiveTalkSession) current.current.accept();
    },
    decline() {
      if (current.current instanceof LiveTalkSession) current.current.decline();
    },
    close() {
      current.current?.end();
      setConfirm(null);
      setStatus(idleTalk);
    },
    toggleMute: () => current.current?.toggleMute(),
    skipReply: () => current.current?.skip(),
    stay() {
      if (current.current instanceof LiveTalkSession) current.current.stay();
    },
  };
}
