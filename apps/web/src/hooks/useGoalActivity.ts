import { useEffect, useState } from 'react';
import type { ChatGoal, ChatGoalActivity, ChatGoalLink } from '@animaos/sdk';
import { daemon } from '../lib/daemon-api';
import { useRenderScope } from './useRenderScope';
import { useLatest } from './useLatest';

const changes = new EventTarget();
export function notifyGoalChange(agentId: string) {
  changes.dispatchEvent(new CustomEvent('change', { detail: agentId }));
}

export function useGoalChanges(agentId: string) {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const refresh = (event: Event) => {
      if ((event as CustomEvent<string>).detail === agentId) setRevision((n) => n + 1);
    };
    changes.addEventListener('change', refresh);
    return () => changes.removeEventListener('change', refresh);
  }, [agentId]);
  return revision;
}

function indexActivity(entries: ChatGoalActivity[]) {
  const index = new Map<string, ChatGoal>();
  for (const { goal } of entries) {
    if (!goal.progress) continue;
    for (const link of goal.progress.links) index.set(`${link.kind}:${link.id}`, goal);
    for (const event of goal.progress.timeline) {
      if (event.jobId) index.set(`job:${event.jobId}`, goal);
    }
  }
  return index;
}

// A single read for the entire visible Work list, never for nested chat cards.
export function useGoalActivity(agentId: string, listVersion: number | null) {
  const revision = useGoalChanges(agentId);
  const scope = useRenderScope(agentId, listVersion !== null);
  const read = useRenderScope(scope, revision, listVersion);
  const latest = useLatest(read);
  const [loaded, setLoaded] = useState<{ scope: typeof scope; goals: Map<string, ChatGoal> | null }>();
  useEffect(() => {
    if (listVersion === null) return;
    const controller = new AbortController();
    const { signal } = controller;
    void daemon.goalActivity(agentId, { signal }).then(
      ({ goals }) => {
        if (!signal.aborted && latest.current === read)
          setLoaded({ scope, goals: indexActivity(goals) });
      },
      () => {
        if (!signal.aborted && latest.current === read) setLoaded({ scope, goals: null });
      },
    );
    return () => controller.abort();
  }, [agentId, read, latest, listVersion, scope]);
  const goals = loaded?.scope === scope ? loaded.goals : undefined;
  return {
    unavailable: goals === null,
    linked: (kind: ChatGoalLink['kind'], id: string) => goals?.get(`${kind}:${id}`),
  };
}
