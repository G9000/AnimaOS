import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { Session } from '@animaos/sdk';

import { daemon } from '../lib/daemon-api';
import { sessionKey } from '../lib/session-groups';
import { useRenderScope } from './useRenderScope';

export const SESSION_LIST_POLL_MS = 10_000;
export const SESSION_LIST_LIVE_POLL_MS = 60_000;
export const SESSION_LIST_LIMIT = 200;
export const SESSION_LIST_MAX_PAGES = 10;

export interface CompanionSessionFilters {
  archived: boolean;
  query: string;
}

export interface CompanionSessionOptions {
  live?: boolean;
}

function isDaemonTooOld(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'daemon_too_old'
  );
}

interface LocalChange {
  session: Session | null;
  epoch: number;
}

function withLocalChanges(
  listed: Session[],
  changes: ReadonlyMap<string, LocalChange>,
): Session[] {
  if (changes.size === 0) return listed;
  const kept = listed.filter((session) => !changes.has(sessionKey(session)));
  const shown: Session[] = [];
  for (const change of changes.values())
    if (change.session) shown.push(change.session);
  return [...shown, ...kept];
}

// Why: each refresh re-reads every shown page,
// so a session that moved appears only once.
export function useCompanionSessions(
  agentId: string | null,
  filters: CompanionSessionFilters,
  options: CompanionSessionOptions = {},
) {
  const live = options.live ?? false;
  const [sessions, setSessions] = useState<Session[]>([]);
  const [loading, setLoading] = useState(Boolean(agentId));
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [daemonTooOld, setDaemonTooOld] = useState(false);
  const generation = useRef(0);
  const pagesRef = useRef(1);
  const shownPagesRef = useRef(1);
  const hasMoreRef = useRef(false);
  const loadMoreTargetRef = useRef<number | null>(null);
  // Why: the poll needs the new value before React commits it.
  const daemonTooOldRef = useRef(false);
  const resumePollRef = useRef<(() => void) | null>(null);
  const query = filters.query.trim();
  const { archived } = filters;
  const listingRef = useRef({ agentId, archived, query });
  const changesRef = useRef(new Map<string, LocalChange>());
  const mutationEpochRef = useRef(0);
  const scope = useRenderScope(agentId, archived, query);
  const [previousScope, setPreviousScope] = useState(scope);
  if (previousScope !== scope) {
    setPreviousScope(scope);
    setLoading(Boolean(agentId));
    setLoadingMore(false);
    if (!agentId) {
      setSessions([]);
      setHasMore(false);
      setError(null);
      setDaemonTooOld(false);
    }
  }

  useLayoutEffect(() => {
    listingRef.current = { agentId, archived, query };
    changesRef.current.clear();
    // Why: reads in flight belong to the previous agent or filter.
    generation.current += 1;
    pagesRef.current = 1;
    shownPagesRef.current = 1;
    loadMoreTargetRef.current = null;
    if (agentId) return;
    hasMoreRef.current = false;
    daemonTooOldRef.current = false;
  }, [agentId, archived, query]);

  const refresh = useCallback(async () => {
    const {
      agentId: listedAgentId,
      archived: listedArchived,
      query: listedQuery,
    } = listingRef.current;
    if (!listedAgentId) return;
    const request = ++generation.current;
    const startEpoch = mutationEpochRef.current;
    const pages = pagesRef.current;
    try {
      const listed: Session[] = [];
      const seen = new Set<string>();
      let cursor: string | null = null;
      let read = 0;
      do {
        const page = await daemon.listSessions(listedAgentId, {
          includeHelpers: true,
          archived: listedArchived,
          limit: SESSION_LIST_LIMIT,
          ...(cursor ? { cursor } : {}),
          ...(listedQuery ? { q: listedQuery } : {}),
        });
        if (request !== generation.current) return;
        for (const session of page.sessions) {
          const key = sessionKey(session);
          if (seen.has(key)) continue;
          seen.add(key);
          listed.push(session);
        }
        cursor = page.nextCursor;
        read += 1;
      } while (cursor !== null && read < pages);
      for (const [key, change] of changesRef.current)
        if (change.epoch <= startEpoch) changesRef.current.delete(key);
      const more = cursor !== null && pages < SESSION_LIST_MAX_PAGES;
      shownPagesRef.current = pages;
      hasMoreRef.current = more;
      setSessions(withLocalChanges(listed, changesRef.current));
      setHasMore(more);
      setError(null);
      setDaemonTooOld(false);
      if (daemonTooOldRef.current) {
        daemonTooOldRef.current = false;
        resumePollRef.current?.();
      }
      const target = loadMoreTargetRef.current;
      if (target !== null && pages >= target) {
        loadMoreTargetRef.current = null;
        setLoadingMore(false);
      }
    } catch (caught) {
      if (request !== generation.current) return;
      setError(caught instanceof Error ? caught.message : String(caught));
      // Why: only a successful list proves the daemon supports it.
      if (isDaemonTooOld(caught)) {
        setDaemonTooOld(true);
        daemonTooOldRef.current = true;
      }
      if (loadMoreTargetRef.current !== null) {
        // Why: return to the pages on screen so the next click asks again.
        loadMoreTargetRef.current = null;
        pagesRef.current = shownPagesRef.current;
        setLoadingMore(false);
      }
    } finally {
      if (request === generation.current) setLoading(false);
    }
  }, []);

  const loadMore = useCallback(async () => {
    if (
      !agentId ||
      !hasMoreRef.current ||
      loadMoreTargetRef.current !== null ||
      pagesRef.current >= SESSION_LIST_MAX_PAGES
    )
      return;
    pagesRef.current += 1;
    loadMoreTargetRef.current = pagesRef.current;
    setLoadingMore(true);
    await refresh();
  }, [agentId, refresh]);

  useEffect(() => {
    if (!agentId) return;
    let active = true;
    let timer: number | undefined;
    const schedule = () => {
      // Why: a daemon without these routes must not
      // be polled until a manual refresh succeeds.
      if (!active || timer !== undefined || daemonTooOldRef.current) return;
      timer = window.setTimeout(
        () => {
          timer = undefined;
          void refresh().finally(schedule);
        },
        live ? SESSION_LIST_LIVE_POLL_MS : SESSION_LIST_POLL_MS,
      );
    };
    resumePollRef.current = schedule;
    void refresh().finally(schedule);
    return () => {
      active = false;
      if (resumePollRef.current === schedule) resumePollRef.current = null;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [agentId, archived, query, live, refresh]);

  const upsert = useCallback((session: Session) => {
    changesRef.current.set(sessionKey(session), {
      session,
      epoch: ++mutationEpochRef.current,
    });
    setSessions((current) => [
      session,
      ...current.filter((item) => sessionKey(item) !== sessionKey(session)),
    ]);
  }, []);

  const remove = useCallback((session: Pick<Session, 'agentId' | 'id'>) => {
    changesRef.current.set(sessionKey(session), {
      session: null,
      epoch: ++mutationEpochRef.current,
    });
    setSessions((current) =>
      current.filter((item) => sessionKey(item) !== sessionKey(session)),
    );
  }, []);

  return {
    sessions,
    loading,
    loadingMore,
    hasMore,
    error,
    daemonTooOld,
    refresh,
    loadMore,
    upsert,
    remove,
  };
}
