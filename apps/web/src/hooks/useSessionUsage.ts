import { useCallback, useMemo } from 'react';
import type { SessionContextUsage, SessionUsage } from '@animaos/sdk';

import { daemon } from '../lib/daemon-api';
import { useRenderScope } from './useRenderScope';
import { useResource } from './useResource';

interface SessionRead {
  request: object;
  model: string;
  failed: boolean;
  usage: SessionUsage | null;
  contextUsage: SessionContextUsage | undefined;
}

interface SessionReadKey {
  request: object;
  model: string;
}

export function useSessionDetails(
  target: {
    agentId: string;
    sessionId: string;
    clearGeneration?: number;
  } | null,
  refreshKey: number | string,
  enabled = true,
  /** The model the context estimate is for; another model has its own budget. */
  model = '',
): {
  usage: SessionUsage | null;
  contextUsage: SessionContextUsage | undefined;
  settled: boolean;
  stale: boolean;
} {
  const agentId = target?.agentId ?? null;
  const sessionId = target?.sessionId ?? null;
  const generation = target?.clearGeneration;
  const request = useRenderScope(
    agentId,
    sessionId,
    generation,
    refreshKey,
    enabled,
  );
  const key = useMemo(() => ({ request, model }), [request, model]);
  const load = useCallback(
    async (
      _signal: AbortSignal,
      current: () => SessionRead | undefined,
      { request, model }: SessionReadKey,
    ): Promise<SessionRead> => {
      try {
        const session = await daemon.getSession(agentId!, sessionId!);
        const cleared =
          generation !== undefined &&
          session.clearGeneration !== undefined &&
          session.clearGeneration !== generation;
        return {
          request,
          model,
          failed: false,
          usage: cleared ? null : (session.usage ?? null),
          contextUsage: cleared ? undefined : session.contextUsage,
        };
      } catch {
        return {
          request,
          model,
          failed: true,
          usage: current()?.usage ?? null,
          contextUsage: undefined,
        };
      }
    },
    [agentId, sessionId, generation],
  );
  const { data: current } = useResource(agentId && sessionId ? load : null, {
    enabled,
    version: key,
  });
  const stale =
    !enabled || !current || current.request !== request || current.failed;
  return {
    usage: current?.usage ?? null,
    // Why: totals belong to the chat, but a budget estimate also depends on
    // the model, so it must not outlive a model change.
    contextUsage:
      enabled && current?.model === model ? current.contextUsage : undefined,
    settled: enabled && current !== undefined,
    stale,
  };
}

/** Preserve the existing totals-only API for other consumers. */
export function useSessionUsage(
  target: { agentId: string; sessionId: string } | null,
  refreshKey: number,
): SessionUsage | null {
  return useSessionDetails(target, refreshKey).usage;
}
