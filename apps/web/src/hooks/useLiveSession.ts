import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  isRunLifecycleEvent,
  isTerminalRunStatus,
  type AgentEvent,
  type Run,
  type SessionMessage,
} from '@animaos/sdk';

import {
  MAX_FINISHED_LIVE_RUNS,
  isActiveRun,
  sessionLiveRuns,
  type LiveRun,
  type LiveState,
} from '../lib/session-events';
import { mergeSessionRuns } from '../lib/transcript';
import { useAgentEvents, type AgentStreamStatus } from './useAgentEvents';
import { useSessionLedger, type SessionLedger } from './useSessionRuns';
import { useLatest } from './useLatest';
import { useRenderScope } from './useRenderScope';

export const LIVE_REFRESH_DELAY_MS = 150;

type Refresh = 'sessions' | 'session' | 'messages' | 'runs';
const SESSION_REFRESHES: readonly Refresh[] = ['session', 'messages', 'runs'];

export interface LiveSessionTarget {
  agentId: string;
  sessionId: string;
}

export interface LiveSessionOptions {
  agentId: string | null;
  session: LiveSessionTarget | null;
  replyName: string;
  listedActiveRuns: number | null;
  messages: readonly SessionMessage[];
  watchedRunIds?: readonly string[];
  refreshSessions: () => void;
  refreshMessages: () => void;
  refreshSession?: () => void;
}

export interface LiveSessionView {
  status: AgentStreamStatus;
  state: LiveState;
  runs: LiveRun[];
  activeRun: Run | null;
  activeRunCount: number | null;
  announcement: string;
  ledger: SessionLedger;
  refreshRuns: () => void;
  refreshAllSoon: () => void;
  seedRun: (run: Run) => void;
}

interface SeededRun {
  key: string;
  run: Run;
  after: number;
}

const NO_WATCHED: readonly string[] = [];
const NO_SEEDS: readonly SeededRun[] = [];

function clearTimers(timers: Map<Refresh, number>, kinds: readonly Refresh[]) {
  for (const kind of kinds) {
    const timer = timers.get(kind);
    if (timer === undefined) continue;
    window.clearTimeout(timer);
    timers.delete(kind);
  }
}

export function useLiveSession({
  agentId,
  session,
  replyName,
  listedActiveRuns,
  messages,
  watchedRunIds = NO_WATCHED,
  refreshSessions,
  refreshMessages,
  refreshSession,
}: LiveSessionOptions): LiveSessionView {
  const sessionAgentId = session?.agentId ?? null;
  const sessionId = session?.sessionId ?? null;
  const key =
    sessionAgentId && sessionId ? `${sessionAgentId}\u0000${sessionId}` : null;
  const ledger = useSessionLedger(sessionAgentId, sessionId);
  const refreshLedger = ledger.refresh;
  const refreshRuns = useCallback(() => {
    void refreshLedger();
  }, [refreshLedger]);
  const startedLedgerReads = ledger.started;

  const [announced, setAnnounced] = useState<{
    key: string;
    text: string;
  } | null>(null);
  const scope = useRenderScope(key);
  const [previousScope, setPreviousScope] = useState(scope);
  if (previousScope !== scope) {
    setPreviousScope(scope);
    setAnnounced(null);
  }
  const timersRef = useRef(new Map<Refresh, number>());
  useEffect(() => {
    const timers = timersRef.current;
    return () => clearTimers(timers, ['sessions', ...SESSION_REFRESHES]);
  }, [agentId]);
  useEffect(() => {
    // Why: an old announcement must not be read
    // aloud again when the chat is reopened.
    const timers = timersRef.current;
    return () => clearTimers(timers, SESSION_REFRESHES);
  }, [key]);
  const refreshSoon = (kind: Refresh, refresh: () => void) => {
    clearTimers(timersRef.current, [kind]);
    timersRef.current.set(
      kind,
      window.setTimeout(() => {
        timersRef.current.delete(kind);
        refresh();
      }, LIVE_REFRESH_DELAY_MS),
    );
  };

  const announcedRunsRef = useRef(new Set<string>());
  const announce = (openKey: string, runId: string) => {
    const done = announcedRunsRef.current;
    if (done.has(runId)) return;
    done.add(runId);
    if (done.size > MAX_FINISHED_LIVE_RUNS)
      done.delete(done.values().next().value as string);
    const text = `${replyName} replied.`;
    // Why: a trailing space makes screen readers read the same reply again.
    setAnnounced((current) => ({
      key: openKey,
      text:
        current?.key === openKey && current.text === text ? `${text} ` : text,
    }));
  };

  const refreshAllSoon = () => {
    refreshSoon('sessions', refreshSessions);
    refreshSoon('messages', refreshMessages);
    refreshSoon('runs', refreshRuns);
  };

  const onEvent = (event: AgentEvent) => {
    if (event.type === 'stream.snapshot' || event.type === 'stream.resync') {
      refreshAllSoon();
      return;
    }
    const lifecycle = isRunLifecycleEvent(event);
    const sessionChange = event.type.startsWith('session.');
    if (lifecycle || sessionChange || event.type.startsWith('approval.'))
      refreshSoon('sessions', refreshSessions);
    if (
      !key ||
      event.agentId !== sessionAgentId ||
      event.sessionId !== sessionId
    )
      return;
    if (
      event.type === 'message.created' ||
      sessionChange ||
      (lifecycle && isTerminalRunStatus(event.run.status))
    )
      refreshSoon('messages', refreshMessages);
    if (lifecycle || event.type === 'session.cleared')
      refreshSoon('runs', refreshRuns);
    if (
      (event.type === 'session.updated' || event.type === 'session.cleared') &&
      refreshSession
    )
      refreshSoon('session', refreshSession);
    if (event.type === 'run.completed') announce(key, event.run.id);
  };
  const live = useAgentEvents(agentId, onEvent);

  const [seeds, setSeeds] = useState(NO_SEEDS);
  const keyRef = useLatest(key);
  const seedRun = useCallback(
    (run: Run) => {
      const runKey = `${run.agentId}\u0000${run.sessionId}`;
      if (runKey !== keyRef.current) return;
      const seed = { key: runKey, run, after: startedLedgerReads() };
      setSeeds((current) => [
        ...current.filter((item) => item.run.id !== run.id),
        seed,
      ]);
    },
    [startedLedgerReads, keyRef],
  );
  const seedAnswered = useCallback(
    (seed: SeededRun) =>
      seed.key !== key ||
      seed.run.id in live.state.runs ||
      (ledger.landed !== null && ledger.landed > seed.after) ||
      ledger.runs.some((run) => run.id === seed.run.id),
    [key, live.state, ledger],
  );
  const keptSeeds = seeds.filter((seed) => !seedAnswered(seed));
  if (keptSeeds.length !== seeds.length) setSeeds(keptSeeds);

  const runs = useMemo(() => {
    if (!sessionAgentId || !sessionId) return [];
    const seeded = seeds
      .filter((seed) => !seedAnswered(seed))
      .map((seed) => seed.run);
    return mergeSessionRuns(
      sessionLiveRuns(live.state, sessionAgentId, sessionId),
      seeded.length > 0 ? [...ledger.runs, ...seeded] : ledger.runs,
    );
  }, [sessionAgentId, sessionId, live.state, ledger, seeds, seedAnswered]);
  const activeRun = runs.find((item) => isActiveRun(item.run))?.run ?? null;
  const streamOpen = live.status === 'open';
  const activeRunCount = streamOpen
    ? runs.filter((item) => !isTerminalRunStatus(item.run.status)).length
    : null;

  // Why: without the stream, only the listing's count shows that a run ended.
  const listedRef = useRef<{ key: string; count: number } | null>(null);
  useEffect(() => {
    if (!key || listedActiveRuns === null) return;
    const previous = listedRef.current;
    listedRef.current = { key, count: listedActiveRuns };
    if (
      !streamOpen &&
      previous?.key === key &&
      previous.count !== listedActiveRuns
    )
      // eslint-disable-next-line react/set-state-in-effect
      void refreshRuns();
  }, [key, listedActiveRuns, streamOpen, refreshRuns]);

  // Why: history holding an unfinished run means
  // its end was missed; each run is checked once.
  const checkedRef = useRef(new Set<string>());
  useEffect(() => {
    checkedRef.current.clear();
  }, [key]);
  const trimFinishedRun = live.trimFinishedRun;
  useEffect(() => {
    if (!key) return;
    const finished = new Set<string>();
    const going = new Set<string>();
    for (const item of runs)
      (isTerminalRunStatus(item.run.status) ? finished : going).add(
        item.run.id,
      );
    let stale = false;
    for (const message of messages) {
      const runId = message.metadata.runId;
      if (typeof runId !== 'string') continue;
      if (finished.has(runId)) {
        trimFinishedRun(runId);
        continue;
      }
      if (
        checkedRef.current.has(runId) ||
        !(going.has(runId) || watchedRunIds.includes(runId))
      )
        continue;
      checkedRef.current.add(runId);
      stale = true;
    }
    // eslint-disable-next-line react/set-state-in-effect
    if (stale) void refreshRuns();
  }, [key, messages, runs, watchedRunIds, refreshRuns, trimFinishedRun]);

  return {
    status: live.status,
    state: live.state,
    runs,
    activeRun,
    activeRunCount,
    announcement: announced && announced.key === key ? announced.text : '',
    ledger,
    refreshRuns,
    refreshAllSoon,
    seedRun,
  };
}
