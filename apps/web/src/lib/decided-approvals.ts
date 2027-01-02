import { createContext, useMemo } from 'react';
import type { Approval } from '@animaos/sdk';

import { useResourceData } from '../hooks/useResource';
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
  const load = useMemo(() => {
    if (!sessionId) return null;
    return async (signal: AbortSignal): Promise<readonly Approval[]> => {
      const page = await daemon.listApprovals({
        status: 'decided',
        agentId,
        limit: MAX_DECIDED,
        signal,
      });
      return page.approvals
        .filter(
          (approval) =>
            approval.sessionId === sessionId &&
            approval.resolution !== null &&
            approval.resolution.resolvedBy !== 'restart',
        )
        .sort((left, right) => left.createdAtMs - right.createdAtMs);
    };
  }, [agentId, sessionId]);
  return useResourceData(load, NONE, {
    enabled: settled !== null,
    version: settled,
  }).data;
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
