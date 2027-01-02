import { useCallback, useSyncExternalStore } from 'react';
import type { ChatGoal, ChatGoalActivity, ChatGoalLink } from '@animaos/sdk';
import { createChangeCounter } from '../lib/change-counter';
import { daemon } from '../lib/daemon-api';
import { useRenderScope } from './useRenderScope';
import { useResource } from './useResource';

const goalChanges = createChangeCounter();

export const notifyGoalChange = goalChanges.add;

export function useGoalChanges(agentId: string) {
  return useSyncExternalStore(goalChanges.watch, () =>
    goalChanges.get(agentId),
  );
}

function indexActivity(entries: ChatGoalActivity[]) {
  const index = new Map<string, ChatGoal>();
  for (const { goal } of entries) {
    if (!goal.progress) continue;
    for (const link of goal.progress.links)
      index.set(`${link.kind}:${link.id}`, goal);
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
    linked: (kind: ChatGoalLink['kind'], id: string) =>
      goals?.get(`${kind}:${id}`),
  };
}
