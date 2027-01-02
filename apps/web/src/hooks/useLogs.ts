import { useCallback, useState, useSyncExternalStore } from 'react';
import type { LogLevel, LogLine } from '@animaos/sdk';

import { createLogFeed } from '../lib/log-feed';
import { newestSeq, nextReconnectDelay } from '../lib/logs';
import { useScopedValue } from './useScopedValue';

export interface LogsOptions {
  enabled: boolean;
  level: LogLevel | null;
  query: string;
  paused: boolean;
  reconnectDelay?: (attempt: number) => number;
}

export interface LogsView {
  lines: LogLine[];
  held: number;
  connected: boolean;
  retrying: boolean;
  loaded: boolean;
  error: string | null;
  errorStatus: number | null;
  refresh: () => void;
}

const notFollowed = () => undefined;

const defaultDelay = (attempt: number) =>
  nextReconnectDelay(attempt, Math.random());

export function useLogs({
  enabled,
  level,
  query,
  paused,
  reconnectDelay = defaultDelay,
}: LogsOptions): LogsView {
  const [reloadKey, setReloadKey] = useState(0);
  const feed = useScopedValue(
    () => createLogFeed({ level, query, reconnectDelay }),
    enabled,
    level,
    query,
    reloadKey,
    reconnectDelay,
  );
  const subscribe = useCallback(
    (notify: () => void) => (enabled ? feed.subscribe(notify) : notFollowed),
    [enabled, feed],
  );
  const { lines, firstPage, failure, connected, retrying, loaded } =
    useSyncExternalStore(subscribe, feed.get);

  // Why: a pause keeps the lines on screen, but a new
  // filter still has to show its own first page.
  const [frozen, setFrozen] = useState<{
    lines: LogLine[];
    firstPage: object | null;
  } | null>(null);
  const keep = paused && frozen?.firstPage === firstPage;
  if (!keep && (paused || frozen))
    setFrozen(paused ? { lines, firstPage } : null);
  const shown = keep ? frozen.lines : lines;
  const newestShown = newestSeq(shown);

  const refresh = useCallback(() => setReloadKey((key) => key + 1), []);

  return {
    lines: shown,
    held: paused ? lines.filter((line) => line.seq > newestShown).length : 0,
    connected,
    retrying,
    loaded,
    error: failure?.message ?? null,
    errorStatus: failure?.status ?? null,
    refresh,
  };
}
