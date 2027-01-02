import {
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type {
  Approval,
  LearningDecision,
  LearningProposal,
  LearningReview,
  Session,
} from '@animaos/sdk';

import type { DoneToday } from '../components/inbox/NeedsYouPanel';
import { daemon, type TelegramConnector } from '../lib/daemon-api';
import {
  learningReviewsChanged,
  learningReviewsRevision,
  onLearningReviewsChanged,
} from '../lib/inbox-events';
import { doneActions, needsYouItems } from '../lib/needs-you';
import { useLatest } from './useLatest';
import { useRenderScope } from './useRenderScope';
import { useResource } from './useResource';

const NO_REVIEWS: LearningReview[] = [];
const MAX_DONE_SESSIONS = 20;

function startOfToday(now = new Date()): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

export function useNeedsYou({
  agentId,
  online,
  approvals,
  telegram,
  sessions,
  refreshKey,
}: {
  agentId: string | null;
  online: boolean;
  approvals: readonly Approval[];
  telegram: readonly TelegramConnector[];
  sessions: readonly Session[];
  refreshKey: string;
}) {
  const [done, setDone] = useState<DoneToday>({ state: 'loading' });
  const doneRequest = useRef(0);

  const reviewsRevision = useSyncExternalStore(
    onLearningReviewsChanged,
    learningReviewsRevision,
  );
  const load = useMemo(
    () =>
      agentId && online
        ? (signal: AbortSignal) =>
            daemon.listLearningReviews(agentId, { signal })
        : null,
    [agentId, online],
  );
  const read = useResource(load, {
    version: useRenderScope(refreshKey, reviewsRevision),
  });
  const reviews =
    !read.loading && read.error === undefined && read.data
      ? read.data
      : NO_REVIEWS;

  const items = useMemo(
    () => needsYouItems({ approvals, telegram, reviews }),
    [approvals, telegram, reviews],
  );

  const decideLesson = useCallback(
    async (
      review: LearningReview,
      proposal: LearningProposal,
      decision: LearningDecision,
    ): Promise<string | null> => {
      try {
        await daemon.decideLearningProposal(
          review.agentId,
          review.id,
          proposal.id,
          { decision, expectedVersion: proposal.decisionVersion },
        );
        return null;
      } catch (cause) {
        return cause instanceof Error
          ? cause.message
          : 'That was not saved. Try again.';
      } finally {
        learningReviewsChanged();
      }
    },
    [],
  );

  const sessionsRef = useLatest(sessions);
  const loadDone = useCallback(async () => {
    const request = ++doneRequest.current;
    if (!agentId || !online) {
      setDone({
        state: 'error',
        message: 'Reconnect to see today’s activity.',
      });
      return;
    }
    setDone({ state: 'loading' });
    const since = startOfToday();
    const today = sessionsRef.current
      .filter((session) => session.lastActivityAtMs >= since)
      .sort((left, right) => right.lastActivityAtMs - left.lastActivityAtMs)
      .slice(0, MAX_DONE_SESSIONS);
    try {
      const runs = (
        await Promise.all(
          today.map((session) =>
            daemon.sessionRuns(session.agentId, session.id, { limit: 50 }),
          ),
        )
      )
        .flat()
        .filter((run) => (run.finishedAtMs ?? run.createdAtMs) >= since);
      if (request !== doneRequest.current) return;
      setDone({
        state: 'ready',
        actions: doneActions(runs).filter((action) => action.atMs >= since),
      });
    } catch {
      if (request !== doneRequest.current) return;
      setDone({
        state: 'error',
        message: 'Could not read today’s activity. Try again.',
      });
    }
  }, [agentId, online, sessionsRef]);

  return { items, done, loadDone, decideLesson };
}
