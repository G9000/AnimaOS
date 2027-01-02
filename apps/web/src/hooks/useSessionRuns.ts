import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Run } from '@animaos/sdk';

import { daemon } from '../lib/daemon-api';
import { useLatest } from './useLatest';

export const SESSION_RUNS_LIMIT = 20;

const NO_RUNS: Run[] = [];

function httpStatus(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'status' in error
    ? error.status
    : undefined;
}

export interface SessionLedger {
  runs: Run[];
  landed: number | null;
  started: () => number;
  refresh: () => Promise<void>;
}

export function useSessionLedger(
  agentId: string | null,
  sessionId: string | null,
  refreshKey = 0,
): SessionLedger {
  const key = agentId && sessionId ? `${agentId}\u0000${sessionId}` : null;
  const [loaded, setLoaded] = useState<{
    key: string;
    runs: Run[];
    landed: number;
  } | null>(null);
  const readsRef = useRef(0);
  const active = useRef<AbortController | null>(null);
  const targetRef = useLatest({ key, agentId, sessionId });
  const started = useCallback(() => readsRef.current, []);
  const refresh = useCallback(async () => {
    const { key, agentId, sessionId } = targetRef.current;
    if (!key || !agentId || !sessionId) return;
    const read = ++readsRef.current;
    // Why: stop a read nobody wants instead of only ignoring it.
    const controller = new AbortController();
    active.current?.abort();
    active.current = controller;
    try {
      const runs = await daemon.sessionRuns(agentId, sessionId, {
        limit: SESSION_RUNS_LIMIT,
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setLoaded({ key, runs, landed: read });
    } catch (caught) {
      if (!controller.signal.aborted && httpStatus(caught) === 404)
        setLoaded({ key, runs: [], landed: read });
    }
  }, [targetRef]);
  useEffect(() => {
    // eslint-disable-next-line react/set-state-in-effect
    void refresh();
    return () => {
      active.current?.abort();
    };
  }, [key, refresh, refreshKey]);
  return useMemo(
    () =>
      loaded && loaded.key === key
        ? { runs: loaded.runs, landed: loaded.landed, started, refresh }
        : { runs: NO_RUNS, landed: null, started, refresh },
    [loaded, key, started, refresh],
  );
}

export function useSessionRuns(
  agentId: string | null,
  sessionId: string | null,
  refreshKey = 0,
): Run[] {
  return useSessionLedger(agentId, sessionId, refreshKey).runs;
}
