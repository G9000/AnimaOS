import { useEffect, useState } from 'react';
import type { SessionContextUsage, SessionUsage } from '@animaos/sdk';

import { daemon } from '../lib/daemon-api';
import { useRenderScope } from './useRenderScope';

export function useSessionDetails(
  target: {
    agentId: string;
    sessionId: string;
    clearGeneration?: number;
  } | null,
  refreshKey: number | string,
  enabled = true,
): {
  usage: SessionUsage | null;
  contextUsage: SessionContextUsage | undefined;
  settled: boolean;
  stale: boolean;
} {
  const agentId = target?.agentId ?? null;
  const sessionId = target?.sessionId ?? null;
  const generation = target?.clearGeneration;
  const scope = useRenderScope(agentId, sessionId, generation);
  const request = useRenderScope(scope, refreshKey, enabled);
  const [read, setRead] = useState<{
    scope: typeof scope;
    request: typeof request;
    failed: boolean;
    usage: SessionUsage | null;
    contextUsage: SessionContextUsage | undefined;
  } | null>(null);

  useEffect(() => {
    if (!enabled || !agentId || !sessionId) return;
    let current = true;
    daemon
      .getSession(agentId, sessionId)
      .then((session) => {
        if (!current) return;
        const cleared =
          generation !== undefined &&
          session.clearGeneration !== undefined &&
          session.clearGeneration !== generation;
        setRead({
          scope,
          request,
          failed: false,
          usage: cleared ? null : (session.usage ?? null),
          contextUsage: cleared ? undefined : session.contextUsage,
        });
      })
      .catch(() => {
        if (!current) return;
        setRead((previous) => ({
          scope,
          request,
          failed: true,
          usage: previous?.scope === scope ? previous.usage : null,
          contextUsage: undefined,
        }));
      });
    return () => {
      current = false;
    };
  }, [agentId, sessionId, generation, scope, request, enabled]);

  const current = read?.scope === scope ? read : null;
  // Totals belong to the chat. A budget estimate also depends on the selected model.
  const stale =
    !enabled || !current || current.request !== request || current.failed;
  return {
    usage: current?.usage ?? null,
    contextUsage: stale ? undefined : current?.contextUsage,
    settled: enabled && current !== null,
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
