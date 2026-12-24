import { useEffect, useState } from 'react';
import type { LearningProposal, LearningReview, Run } from '@animaos/sdk';

import { formatHashRoute } from '../../lib/hash-route';
import { openInbox } from '../../lib/inbox-events';
import {
  autoReviews,
  nextReviewTime,
  taskReviewView,
} from '../../lib/task-reviews';
import { AlertIcon, ClockIcon, InboxIcon, SparkIcon } from '../icons';
import { useTaskReviews, type TaskReviews } from './TaskReviewContext';

const quiet = 'flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-3';
const link =
  'inline-flex items-center gap-1 font-medium text-ink-2 hover:text-ink hover:underline disabled:opacity-60';

const SKILLS = formatHashRoute({
  kind: 'page',
  page: 'models',
  section: 'skills',
});

/** The review line under a finished task: what looking back found, kept
 *  lessons with Undo (Free), suggestions waiting in the Inbox (Strict), a
 *  skill it kept or that waits, or an offer to look back while the budget
 *  allows. */
export function TaskReviewAction({ run }: { run: Run }) {
  const reviews = useTaskReviews();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const review = reviews?.reviewFor(run.id);
  const policy = reviews?.policy ?? null;
  const auto = autoReviews(run, policy);

  // An automatic review is admitted just after its task; look for it.
  useEffect(() => {
    if (auto && !review) reviews?.refreshSoon();
  }, [auto, review, reviews]);

  if (!reviews) return null;
  const view = taskReviewView(review, policy);

  const request = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setError(await reviews.request(run));
    setBusy(false);
  };

  switch (view.kind) {
    case 'none':
      return null;
    case 'reviewing':
      return (
        <p role="status" aria-label="Task learning review" className={quiet}>
          <SparkIcon size={13} />
          Looking back at this task…
        </p>
      );
    case 'learned':
      return (
        <div
          role="group"
          aria-label="Task learning review"
          className="flex flex-col gap-1"
        >
          {view.lessons.map((lesson) => (
            <KeptLesson
              key={lesson.id}
              review={review as LearningReview}
              lesson={lesson}
              reviews={reviews}
            />
          ))}
        </div>
      );
    case 'suggested':
      return (
        <p role="status" aria-label="Task learning review" className={quiet}>
          <SparkIcon size={13} />
          <span className="text-ink-2">
            Suggested {view.count === 1 ? 'a lesson' : `${view.count} lessons`}
          </span>
          · waits for you
          <button type="button" className={link} onClick={openInbox}>
            <InboxIcon size={12} />
            Open Inbox
          </button>
        </p>
      );
    case 'skillWaits':
      return (
        <p role="status" aria-label="Task learning review" className={quiet}>
          <SparkIcon size={13} />
          <span className="text-ink-2">Made a new skill from this</span>
          · waits for your OK
          <a href={SKILLS} className={link}>
            Look at it
          </a>
        </p>
      );
    case 'skillKept':
      return (
        <p role="status" aria-label="Task learning review" className={quiet}>
          <SparkIcon size={13} />
          <span className="text-ink-2">
            Learned a skill{view.name ? `: ${view.name}` : ''}
          </span>
          <a href={SKILLS} className={link}>
            See it
          </a>
        </p>
      );
    case 'nothing':
      return (
        <p role="status" aria-label="Task learning review" className={quiet}>
          Looked back · nothing worth keeping this time
        </p>
      );
    case 'unfinished':
      return (
        <p role="status" aria-label="Task learning review" className={quiet}>
          <AlertIcon size={13} />
          The review didn’t finish: {view.reason}.
        </p>
      );
    case 'used':
      return (
        <p role="status" aria-label="Task learning review" className={quiet}>
          <ClockIcon size={13} />
          Task reviews are used for now
          {view.nextAtMs !== null
            ? ` · next one ${nextReviewTime(view.nextAtMs)}`
            : ''}
        </p>
      );
    case 'offer':
      return (
        <section
          aria-label="Task learning review"
          className="flex flex-col gap-1"
        >
          <p className={quiet}>
            <SparkIcon size={13} />
            <span>Anything worth learning from this?</span>
            <button
              type="button"
              className={link}
              onClick={() => void request()}
              disabled={busy}
            >
              {busy ? 'Starting…' : 'Look back'}
            </button>
            {view.remaining !== null && view.limit !== null ? (
              <span>
                {view.remaining} of {view.limit} left
              </span>
            ) : null}
          </p>
          {error ? (
            <p role="alert" className="text-xs text-danger">
              {error}
            </p>
          ) : null}
        </section>
      );
  }
}

/** "Learned: … · Undo", then "Forgot that lesson." once undone. */
function KeptLesson({
  review,
  lesson,
  reviews,
}: {
  review: LearningReview;
  lesson: LearningProposal;
  reviews: TaskReviews;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (lesson.decision === 'dismissed')
    return <p className={quiet}>Forgot that lesson.</p>;
  const undo = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setError(await reviews.undo(review, lesson));
    setBusy(false);
  };
  return (
    <>
      <p className={quiet}>
        <SparkIcon size={13} />
        <span className="text-ink-2">Learned: {lesson.suggestion}</span>
        <button
          type="button"
          className={link}
          onClick={() => void undo()}
          disabled={busy}
          aria-label={`Undo lesson: ${lesson.suggestion}`}
        >
          {busy ? 'Undoing…' : 'Undo'}
        </button>
      </p>
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </>
  );
}
