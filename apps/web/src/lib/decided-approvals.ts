import { createContext, useEffect, useMemo, useState } from 'react';
import type { Approval } from '@animaos/sdk';

import { daemon } from './daemon-api';
import type { ToolStep } from './transcript';

export const DecidedApprovals = createContext<readonly Approval[]>([]);

const NONE: readonly Approval[] = [];

const MAX_DECIDED = 100;

export function useDecidedApprovals(
  agentId: string,
  sessionId: string | null,
  settled: string | null,
): readonly Approval[] {
  const [read, setRead] = useState<{
    key: string;
    approvals: readonly Approval[];
  } | null>(null);
  const key = `${agentId}\u0000${sessionId ?? ''}`;
  useEffect(() => {
    if (!sessionId || settled === null) return;
    const controller = new AbortController();
    daemon
      .listApprovals({
        status: 'decided',
        agentId,
        limit: MAX_DECIDED,
        signal: controller.signal,
      })
      .then((page) => {
        if (controller.signal.aborted) return;
        setRead({
          key,
          approvals: page.approvals
            .filter(
              (approval) =>
                approval.sessionId === sessionId &&
                approval.resolution !== null &&
                approval.resolution.resolvedBy !== 'restart',
            )
            .sort((left, right) => left.createdAtMs - right.createdAtMs),
        });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [agentId, sessionId, settled, key]);
  return useMemo(
    () => (read?.key === key ? read.approvals : NONE),
    [read, key],
  );
}

// Why: a provider may reuse a call id, so each request belongs to one step.
export function decidedForSteps(
  approvals: readonly Approval[],
  steps: readonly ToolStep[],
): Approval[] {
  const free = [...steps];
  return approvals.filter((approval) => {
    const index = free.findIndex(
      (step) =>
        step.runId === approval.runId &&
        step.toolCallId === approval.toolCallId &&
        step.name === approval.tool,
    );
    if (index < 0) return false;
    free.splice(index, 1);
    return true;
  });
}

export function decidedText(approval: Approval): string {
  const resolution = approval.resolution;
  if (resolution?.resolvedBy === 'unrestricted')
    return 'Allowed by Unrestricted mode';
  if (resolution?.resolvedBy === 'stop' || approval.status === 'stopped')
    return 'You stopped this';
  if (resolution?.resolvedBy === 'timeout' || approval.status === 'expired')
    return 'This went unanswered';
  if (resolution?.decision !== 'deny') return 'You allowed this';
  return resolution.note?.trim() ? 'You asked for a change' : 'You said no';
}
