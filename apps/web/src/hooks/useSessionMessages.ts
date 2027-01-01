import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { SessionMessage } from '@animaos/sdk';

import { daemon } from '../lib/daemon-api';
import { useRenderScope } from './useRenderScope';

export const SESSION_MESSAGE_PAGE = 50;
export const SESSION_MESSAGES_POLL_MS = 3_000;
export const SESSION_MESSAGES_LIVE_POLL_MS = 30_000;

// Why: after a gap there is no safe place to
// join, so the newest page replaces the list.
export function mergeNewest(
  current: readonly SessionMessage[],
  page: readonly SessionMessage[],
): SessionMessage[] {
  if (page.length === 0) return [];
  const start = current.findIndex((message) => message.id === page[0].id);
  if (start < 0) return [...page];
  return [...current.slice(0, start), ...page];
}

// Why: a gap needs a fresh cursor or scrolling back could never reach it.
function opensGap(
  current: readonly SessionMessage[],
  page: readonly SessionMessage[],
): boolean {
  return (
    current.length > 0 &&
    page.length > 0 &&
    !current.some((message) => message.id === page[0].id)
  );
}

function httpStatus(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'status' in error
    ? error.status
    : undefined;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function useSessionMessages(
  agentId: string | null,
  sessionId: string | null,
  refreshKey = 0,
  pollMs = SESSION_MESSAGES_POLL_MS,
  options: {
    anchorMessageId?: string | null;
    jumpRequestKey?: number;
    resetKey?: number;
  } = {},
) {
  const anchorMessageId = options.anchorMessageId ?? null;
  const jumpRequestKey = options.jumpRequestKey ?? 0;
  const resetKey = options.resetKey ?? 0;
  const anchorReadKey = JSON.stringify([
    agentId,
    sessionId,
    anchorMessageId,
    jumpRequestKey,
    resetKey,
  ]);
  const [settledAnchorKey, setSettledAnchorKey] = useState<string | null>(null);
  const [messages, setMessages] = useState<SessionMessage[]>([]);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [loadingAnchor, setLoadingAnchor] = useState(false);
  const [missing, setMissing] = useState(false);
  // Why: a good poll must not hide that loading older messages failed.
  const [newestError, setNewestError] = useState<string | null>(null);
  const [olderError, setOlderError] = useState<string | null>(null);
  const [appliedRead, setAppliedRead] = useState(0);
  const generation = useRef(0);
  // Why: overlapping refreshes must not apply an
  // older answer or cancel older-page loading.
  const refreshGeneration = useRef(0);
  const loadedOlder = useRef(false);
  const loadingOlderRef = useRef(false);
  const missingRef = useRef(false);
  // Why: polls need the loaded messages before React commits them.
  const messagesRef = useRef<SessionMessage[]>([]);
  const scope = useRenderScope(
    agentId,
    sessionId,
    anchorMessageId,
    jumpRequestKey,
    resetKey,
  );
  const [previousScope, setPreviousScope] = useState(scope);
  if (previousScope !== scope) {
    setPreviousScope(scope);
    setMessages([]);
    setNextBefore(null);
    setLoadingOlder(false);
    setLoadingAnchor(anchorMessageId !== null);
    setMissing(false);
    setNewestError(null);
    setOlderError(null);
    setAppliedRead(0);
  }

  useLayoutEffect(() => {
    generation.current += 1;
    loadedOlder.current = false;
    loadingOlderRef.current = false;
    missingRef.current = false;
    messagesRef.current = [];
  }, [agentId, sessionId, anchorMessageId, jumpRequestKey, resetKey]);

  const readsStarted = useCallback(
    () => (anchorMessageId ? 0 : refreshGeneration.current),
    [anchorMessageId],
  );

  const refresh = useCallback(async (): Promise<boolean> => {
    if (!agentId || !sessionId) return false;
    const sessionEpoch = generation.current;
    const request = ++refreshGeneration.current;
    try {
      const page = await daemon.sessionMessages(
        agentId,
        sessionId,
        anchorMessageId
          ? { anchor: anchorMessageId }
          : { limit: SESSION_MESSAGE_PAGE },
      );
      if (
        sessionEpoch !== generation.current ||
        request !== refreshGeneration.current
      )
        return false;
      if (
        anchorMessageId &&
        (page.anchorMessageId !== anchorMessageId ||
          !page.messages.some((message) => message.id === anchorMessageId))
      )
        throw new Error(
          'The daemon could not load this exact message. Update the daemon or return to latest.',
        );
      const previous = messagesRef.current;
      const merged = anchorMessageId
        ? page.messages
        : mergeNewest(previous, page.messages);
      messagesRef.current = merged;
      setMessages(merged);
      // Why: a normal poll must not lose the
      // paging position, but a gap must reset it.
      if (
        anchorMessageId ||
        !loadedOlder.current ||
        opensGap(previous, page.messages)
      ) {
        setNextBefore(page.nextBefore);
      }
      missingRef.current = false;
      setMissing(false);
      setNewestError(null);
      // Why: an older window cannot prove that the newest message is missing.
      setAppliedRead(anchorMessageId ? 0 : request);
      return true;
    } catch (caught) {
      if (
        sessionEpoch !== generation.current ||
        request !== refreshGeneration.current
      )
        return false;
      if (anchorMessageId && httpStatus(caught) === 404) {
        setNewestError(
          'This message is no longer available. Return to latest to continue.',
        );
      } else if (httpStatus(caught) === 404) {
        missingRef.current = true;
        setMissing(true);
      } else {
        setNewestError(errorText(caught));
      }
      return false;
    } finally {
      if (
        sessionEpoch === generation.current &&
        request === refreshGeneration.current
      ) {
        setLoadingAnchor(false);
        if (anchorMessageId) setSettledAnchorKey(anchorReadKey);
      }
    }
  }, [agentId, sessionId, anchorMessageId, anchorReadKey]);

  const loadOlder = useCallback(async () => {
    if (!agentId || !sessionId || !nextBefore || loadingOlderRef.current)
      return;
    const request = generation.current;
    // Why: the list can be replaced during this
    // read, and then the page no longer fits.
    const anchor = messagesRef.current[0]?.id;
    loadingOlderRef.current = true;
    setLoadingOlder(true);
    try {
      const page = await daemon.sessionMessages(agentId, sessionId, {
        before: nextBefore,
        limit: SESSION_MESSAGE_PAGE,
      });
      if (request !== generation.current) return;
      if (messagesRef.current[0]?.id !== anchor) return;
      loadedOlder.current = true;
      const known = new Set(messagesRef.current.map((message) => message.id));
      const merged = [
        ...page.messages.filter((message) => !known.has(message.id)),
        ...messagesRef.current,
      ];
      messagesRef.current = merged;
      setMessages(merged);
      setNextBefore(page.nextBefore);
      setOlderError(null);
    } catch (caught) {
      if (request === generation.current) setOlderError(errorText(caught));
    } finally {
      if (request === generation.current) {
        loadingOlderRef.current = false;
        setLoadingOlder(false);
      }
    }
  }, [agentId, sessionId, nextBefore]);

  const activeRefreshKey = anchorMessageId ? jumpRequestKey : refreshKey;
  useEffect(() => {
    if (!agentId || !sessionId) return;
    let active = true;
    let timer: number | undefined;
    const schedule = () => {
      if (!active || missingRef.current || anchorMessageId) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        void refresh().finally(schedule);
      }, pollMs);
    };
    void refresh().finally(schedule);
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [agentId, sessionId, refresh, activeRefreshKey, pollMs, anchorMessageId]);
  const refreshWithLoading = useCallback(() => {
    if (anchorMessageId) setLoadingAnchor(true);
    return refresh();
  }, [anchorMessageId, refresh]);

  return {
    messages,
    hasOlder: nextBefore !== null,
    olderError,
    loadingOlder,
    // Why: layout effects must not use a new jump target against the old DOM.
    loadingAnchor:
      anchorMessageId !== null &&
      (loadingAnchor || settledAnchorKey !== anchorReadKey),
    loadOlder,
    missing,
    error: newestError ?? olderError,
    refresh: refreshWithLoading,
    appliedRead,
    readsStarted,
  };
}
