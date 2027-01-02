import type { Session } from '@animaos/sdk';

import { daemon } from './daemon-api';
import { sessionKey } from './session-groups';

export const SESSION_LIST_POLL_MS = 10_000;
export const SESSION_LIST_LIVE_POLL_MS = 60_000;
export const SESSION_LIST_LIMIT = 200;
export const SESSION_LIST_MAX_PAGES = 10;

export interface SessionListing {
  agentId: string | null;
  archived: boolean;
  query: string;
}

export interface SessionListState {
  listing: SessionListing | null;
  sessions: Session[];
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  error: string | null;
  daemonTooOld: boolean;
}

interface LocalChange {
  session: Session | null;
  epoch: number;
}

const EMPTY: SessionListState = {
  listing: null,
  sessions: [],
  loading: false,
  loadingMore: false,
  hasMore: false,
  error: null,
  daemonTooOld: false,
};

function isDaemonTooOld(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'daemon_too_old'
  );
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

async function readPages(
  { archived, query }: SessionListing,
  agentId: string,
  wanted: number,
  isCurrent: () => boolean,
) {
  const listed = new Map<string, Session>();
  let cursor: string | null = null;
  let read = 0;
  do {
    const page = await daemon.listSessions(agentId, {
      includeHelpers: true,
      archived,
      limit: SESSION_LIST_LIMIT,
      ...(cursor ? { cursor } : {}),
      ...(query ? { q: query } : {}),
    });
    if (!isCurrent()) return null;
    for (const session of page.sessions) {
      const key = sessionKey(session);
      if (!listed.has(key)) listed.set(key, session);
    }
    cursor = page.nextCursor;
    read += 1;
  } while (cursor !== null && read < wanted);
  return { sessions: [...listed.values()], more: cursor !== null };
}

// Why: each refresh re-reads every shown page,
// so a session that moved appears only once.
export function createSessionList() {
  let state = EMPTY;
  let notify: (() => void) | undefined;
  let reading = {};
  let pages = 1;
  let shownPages = 1;
  let loadMoreTarget: number | null = null;
  let changeEpoch = 0;
  let resumePolling: (() => void) | undefined;
  const changes = new Map<string, LocalChange>();

  const publish = (change: Partial<SessionListState>) => {
    state = { ...state, ...change };
    notify?.();
  };

  const refresh = async () => {
    const { listing } = state;
    if (!listing?.agentId) return;
    const claim = (reading = {});
    const isCurrent = () => reading === claim;
    const startEpoch = changeEpoch;
    const wanted = pages;
    try {
      const read = await readPages(listing, listing.agentId, wanted, isCurrent);
      if (!read) return;
      for (const [key, change] of changes)
        if (change.epoch <= startEpoch) changes.delete(key);
      shownPages = wanted;
      const reached = loadMoreTarget !== null && wanted >= loadMoreTarget;
      if (reached) loadMoreTarget = null;
      const wasTooOld = state.daemonTooOld;
      publish({
        sessions: withLocalChanges(read.sessions, changes),
        hasMore: read.more && wanted < SESSION_LIST_MAX_PAGES,
        error: null,
        daemonTooOld: false,
        loading: false,
        ...(reached && { loadingMore: false }),
      });
      if (wasTooOld) resumePolling?.();
    } catch (caught) {
      if (!isCurrent()) return;
      // Why: return to the pages on screen so the next click asks again.
      if (loadMoreTarget !== null) pages = shownPages;
      loadMoreTarget = null;
      publish({
        error: caught instanceof Error ? caught.message : String(caught),
        // Why: only a successful list proves the daemon supports it.
        daemonTooOld: state.daemonTooOld || isDaemonTooOld(caught),
        loading: false,
        loadingMore: false,
      });
    }
  };

  const change = (key: string, session: Session | null) => {
    changes.set(key, { session, epoch: ++changeEpoch });
    const kept = state.sessions.filter((item) => sessionKey(item) !== key);
    publish({ sessions: session ? [session, ...kept] : kept });
  };

  const show = (listing: SessionListing) => {
    changes.clear();
    // Why: reads in flight belong to the previous agent or filter.
    reading = {};
    pages = 1;
    shownPages = 1;
    loadMoreTarget = null;
    publish({
      ...(listing.agentId ? { loading: true, loadingMore: false } : EMPTY),
      listing,
    });
  };

  const poll = (everyMs: number) => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      // Why: a daemon without these routes must not
      // be polled until a manual refresh succeeds.
      if (!active || timer !== undefined || state.daemonTooOld) return;
      timer = setTimeout(() => {
        timer = undefined;
        void refresh().finally(schedule);
      }, everyMs);
    };
    resumePolling = schedule;
    void refresh().finally(schedule);
    return () => {
      active = false;
      resumePolling = undefined;
      clearTimeout(timer);
    };
  };

  return {
    get: () => state,
    subscribe(listener: () => void, listing: SessionListing, everyMs: number) {
      notify = listener;
      if (state.listing !== listing) show(listing);
      const stop = listing.agentId ? poll(everyMs) : undefined;
      return () => {
        notify = undefined;
        stop?.();
      };
    },
    refresh,
    async loadMore() {
      if (
        !state.hasMore ||
        loadMoreTarget !== null ||
        pages >= SESSION_LIST_MAX_PAGES
      )
        return;
      pages += 1;
      loadMoreTarget = pages;
      publish({ loadingMore: true });
      await refresh();
    },
    upsert: (session: Session) => change(sessionKey(session), session),
    remove: (session: Pick<Session, 'agentId' | 'id'>) =>
      change(sessionKey(session), null),
  };
}
