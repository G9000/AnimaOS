import { useEffect, useMemo, useRef } from 'react';
import { messageAttachment } from '../lib/attachments';
import type { SessionMessage } from '@animaos/sdk';

import type { LiveRun } from '../lib/session-events';
import type { PendingBubble } from '../lib/transcript';
import type { SessionSend } from './useSessionSends';

export interface SessionPendingOptions {
  sends: readonly SessionSend[];
  settle: (key: string) => void;
  session: { agentId: string; sessionId: string } | null;
  messages: readonly SessionMessage[];
  runs: readonly LiveRun[];
  ledger: {
    landed: number | null;
    started: () => number;
  };
  appliedRead: number;
  readsStarted: () => number;
  refreshMessages: () => unknown;
  refreshRuns: () => void;
  onRecover: (send: SessionSend) => void;
}

interface RecoveryCheck {
  historyAfter: number;
  ledgerAfter: number;
  ledgerAskedAt: number;
}

function endedBadly(status: string): boolean {
  return status === 'failed' || status === 'interrupted';
}

function shownSteers(
  sends: readonly SessionSend[],
  runs: readonly LiveRun[],
): Set<string> {
  const taken = new Map<string, LiveRun['steers']>();
  for (const live of runs)
    if (live.steers.length > 0) taken.set(live.run.id, [...live.steers]);
  const shown = new Set<string>();
  for (const send of sends) {
    const texts = send.steeringRunId ? taken.get(send.steeringRunId) : null;
    const index = texts
      ? texts.findIndex(
          (steer) =>
            steer.text === send.text &&
            JSON.stringify(steer.attachmentIds ?? []) ===
              JSON.stringify(send.attachmentIds ?? []),
        )
      : -1;
    if (!texts || index < 0) continue;
    texts.splice(index, 1);
    shown.add(send.key);
  }
  return shown;
}

// Why: a steer is recovered only after history and
// ledger reads begun after the failure both lack it.
export function useSessionPending({
  sends,
  settle,
  session,
  messages,
  runs,
  ledger,
  appliedRead,
  readsStarted,
  refreshMessages,
  refreshRuns,
  onRecover,
}: SessionPendingOptions): PendingBubble[] {
  const agentId = session?.agentId ?? null;
  const sessionId = session?.sessionId ?? null;
  const open = useMemo(
    () =>
      sends.filter(
        (item) => item.agentId === agentId && item.sessionId === sessionId,
      ),
    [sends, agentId, sessionId],
  );

  const checksRef = useRef(new Map<string, RecoveryCheck>());
  const recoveredRef = useRef(new Set<string>());
  const onRecoverRef = useRef(onRecover);
  useEffect(() => {
    onRecoverRef.current = onRecover;
  });
  // Why: another session's reads say nothing about these steers.
  useEffect(() => {
    checksRef.current.clear();
  }, [agentId, sessionId]);

  useEffect(() => {
    const checks = checksRef.current;
    const queued = new Set(sends.map((item) => item.key));
    for (const key of checks.keys()) if (!queued.has(key)) checks.delete(key);
    for (const key of recoveredRef.current)
      if (!queued.has(key)) recoveredRef.current.delete(key);

    for (const send of open) {
      if (!send.steeringRunId || recoveredRef.current.has(send.key)) continue;
      const inHistory = messages.some(
        (message) => message.metadata.clientRequestId === send.key,
      );
      // Why: the same words may be another message, so match by key.
      const ownRun = runs.some((item) => item.run.idempotencyKey === send.key);
      if (inHistory || ownRun) {
        checks.delete(send.key);
        settle(send.key);
        continue;
      }
      const joined = runs.find((item) => item.run.id === send.steeringRunId);
      if (!joined || !endedBadly(joined.run.status)) continue;
      const ledgerLanded = (after: number) =>
        ledger.landed !== null && ledger.landed > after;
      const check = checks.get(send.key);
      if (!check) {
        // Why: the message may be saved with the failed
        // reply or announced later, so wait for new reads.
        const historyAfter = readsStarted();
        const ledgerAfter = ledger.started();
        refreshRuns();
        refreshMessages();
        checks.set(send.key, {
          historyAfter,
          ledgerAfter,
          ledgerAskedAt: readsStarted(),
        });
        continue;
      }
      if (appliedRead <= check.historyAfter) continue;
      if (!ledgerLanded(check.ledgerAfter)) {
        // Why: ask again at most once per history
        // read, to keep to the poll's pace.
        if (appliedRead > check.ledgerAskedAt) {
          check.ledgerAskedAt = readsStarted();
          refreshRuns();
        }
        continue;
      }
      checks.delete(send.key);
      recoveredRef.current.add(send.key);
      settle(send.key);
      onRecoverRef.current(send);
    }
  }, [
    open,
    sends,
    messages,
    runs,
    ledger,
    appliedRead,
    readsStarted,
    settle,
    refreshMessages,
    refreshRuns,
  ]);

  return useMemo(() => {
    const shown = shownSteers(open, runs);
    // Why: the stream can announce a run before the send is answered.
    for (const item of runs)
      if (item.run.idempotencyKey) shown.add(item.run.idempotencyKey);
    return open
      .filter((item) => !shown.has(item.key))
      .map(
        (item): PendingBubble => ({
          key: item.key,
          text: item.text,
          ...(item.attachments?.length
            ? { attachments: item.attachments.map(messageAttachment) }
            : {}),
          createdAtMs: item.createdAtMs,
          status: item.steeringRunId
            ? 'steering'
            : item.failures > 0
              ? 'retrying'
              : 'sending',
        }),
      );
  }, [open, runs]);
}
