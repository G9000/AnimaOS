import type { LogLevel, LogLine } from '@animaos/sdk';

import { daemon } from './daemon-api';
import {
  LOGS_FETCH_LIMIT,
  logsErrorMessage,
  mergeLines,
  newestSeq,
} from './logs';

const NO_LINES: LogLine[] = [];
const MAX_CATCH_UP_PAGES = 10;

export interface LogFeedState {
  lines: LogLine[];
  firstPage: object | null;
  connected: boolean;
  retrying: boolean;
  loaded: boolean;
  failure: { message: string; status: number | null } | null;
}

interface LogFeedOptions {
  level: LogLevel | null;
  query: string;
  reconnectDelay: (attempt: number) => number;
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish);
  });
}

export function createLogFeed({
  level,
  query,
  reconnectDelay,
}: LogFeedOptions) {
  const filter = {
    level: level ?? undefined,
    q: query === '' ? undefined : query,
  };
  let state: LogFeedState = {
    lines: NO_LINES,
    firstPage: null,
    connected: false,
    retrying: false,
    loaded: false,
    failure: null,
  };
  let notify: (() => void) | undefined;

  const publish = (change: Partial<LogFeedState>) => {
    state = { ...state, ...change };
    notify?.();
  };
  const accept = (incoming: readonly LogLine[]) => {
    const lines = mergeLines(state.lines, incoming);
    if (lines !== state.lines) publish({ lines });
  };

  const follow = async (signal: AbortSignal) => {
    const live = () => !signal.aborted;
    let attempt = 0;
    let after: number | null = null;

    while (live()) {
      try {
        if (after === null) {
          const page = await daemon.logs({
            ...filter,
            limit: LOGS_FETCH_LIMIT,
          });
          if (!live()) return;
          after = Math.max(page.newestSeq, newestSeq(page.lines));
          publish({
            lines: page.lines,
            firstPage: page,
            failure: null,
            loaded: true,
          });
        }

        let received = false;
        for await (const event of daemon.logStream({
          ...filter,
          after,
          signal,
        })) {
          if (!live()) return;
          if (!received) {
            received = true;
            attempt = 0;
            publish({ connected: true, retrying: false, failure: null });
          }
          if (event.kind === 'line') {
            after = Math.max(after, event.line.seq);
            accept([event.line]);
            continue;
          }
          for (let pages = 0; pages < MAX_CATCH_UP_PAGES; pages += 1) {
            const page = await daemon.logs({
              ...filter,
              after: Math.max(after, newestSeq(state.lines)),
              limit: LOGS_FETCH_LIMIT,
            });
            if (!live()) return;
            accept(page.lines);
            const full = page.lines.length >= LOGS_FETCH_LIMIT;
            // Why: a full page may have more behind it,
            // so the next read starts at its last line.
            after = full
              ? Math.max(after, newestSeq(page.lines))
              : Math.max(after, page.newestSeq, newestSeq(page.lines));
            if (!full) break;
          }
        }
      } catch (error) {
        if (!live()) return;
        const failed = logsErrorMessage(error);
        publish({
          failure: failed.status === null && after !== null ? null : failed,
          loaded: true,
        });
        if (failed.status === 404) {
          publish({ connected: false });
          return;
        }
      }
      if (!live()) return;
      publish({ connected: false, retrying: true });
      await pause(reconnectDelay(attempt), signal);
      attempt += 1;
    }
  };

  return {
    get: () => state,
    subscribe(listener: () => void) {
      const controller = new AbortController();
      notify = listener;
      void follow(controller.signal);
      return () => {
        notify = undefined;
        controller.abort();
      };
    },
  };
}
