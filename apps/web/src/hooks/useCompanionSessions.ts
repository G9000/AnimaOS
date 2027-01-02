import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import type { Session } from '@animaos/sdk';

import {
  createSessionList,
  SESSION_LIST_LIVE_POLL_MS,
  SESSION_LIST_POLL_MS,
  type SessionListing,
} from '../lib/session-list';

export {
  SESSION_LIST_LIMIT,
  SESSION_LIST_LIVE_POLL_MS,
  SESSION_LIST_MAX_PAGES,
  SESSION_LIST_POLL_MS,
} from '../lib/session-list';

const NO_SESSIONS: Session[] = [];

export interface CompanionSessionFilters {
  archived: boolean;
  query: string;
}

export interface CompanionSessionOptions {
  live?: boolean;
}

export function useCompanionSessions(
  agentId: string | null,
  filters: CompanionSessionFilters,
  options: CompanionSessionOptions = {},
) {
  const { archived } = filters;
  const query = filters.query.trim();
  const everyMs = options.live
    ? SESSION_LIST_LIVE_POLL_MS
    : SESSION_LIST_POLL_MS;
  const [list] = useState(createSessionList);
  const listing = useMemo<SessionListing>(
    () => ({ agentId, archived, query }),
    [agentId, archived, query],
  );
  const subscribe = useCallback(
    (notify: () => void) => list.subscribe(notify, listing, everyMs),
    [list, listing, everyMs],
  );
  const state = useSyncExternalStore(subscribe, list.get);
  const settled = state.listing === listing;
  return {
    sessions: agentId ? state.sessions : NO_SESSIONS,
    loading: agentId !== null && (!settled || state.loading),
    loadingMore: settled && state.loadingMore,
    hasMore: agentId !== null && state.hasMore,
    error: agentId ? state.error : null,
    daemonTooOld: agentId !== null && state.daemonTooOld,
    refresh: list.refresh,
    loadMore: list.loadMore,
    upsert: list.upsert,
    remove: list.remove,
  };
}
