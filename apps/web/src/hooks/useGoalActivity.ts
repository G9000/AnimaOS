import { useCallback, useSyncExternalStore } from 'react';
import type { ChatGoal, ChatGoalActivity, ChatGoalLink } from '@animaos/sdk';
import { daemon } from '../lib/daemon-api';
import { useRenderScope } from './useRenderScope';
import { useResource } from './useResource';

const revisions = new Map<string, number>();
const watchers = new Set<() => void>();

export function notifyGoalChange(agentId: string) {
  revisions.set(agentId, (revisions.get(agentId) ?? 0) + 1);
  for (const notify of watchers) notify();
}

function watchGoals(notify: () => void) {
  watchers.add(notify);
  return () => {
    watchers.delete(notify);
  };
}

export function useGoalChanges(agentId: string) {
  return useSyncExternalStore(watchGoals, () => revisions.get(agentId) ?? 0);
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

export function useGoalActivity(agentId: string, listVersion: number | null) {
  const revision = useGoalChanges(agentId);
  const load = useCallback(
    async (signal: AbortSignal) =>
      indexActivity((await daemon.goalActivity(agentId, { signal })).goals),
    [agentId],
  );
  const { data, error } = useResource(listVersion === null ? null : load, {
    version: useRenderScope(revision, listVersion),
  });
  const unavailable = error !== undefined;
  const goals = unavailable ? undefined : data;
  return {
    unavailable,
    linked: (kind: ChatGoalLink['kind'], id: string) => goals?.get(`${kind}:${id}`),
  };
}
