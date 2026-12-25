import { useEffect, useRef, useState, type ReactNode } from 'react';
import type {
  LearningDecision,
  LearningPolicy,
  LearningProposal,
  LearningReview,
  LearningSkillDraftInput,
  Skill,
  SkillDetail,
  SkillDraft,
} from '@animaos/sdk';
import { formatWhen } from '../../lib/approvals';
import {
  learningReviewsChanged,
  onLearningReviewsChanged,
} from '../../lib/inbox-events';
import {
  coreEditLine,
  proposalKind,
  proposalOutcome,
  reviewTitle,
  waitsForOwner,
  worthListing,
} from '../../lib/learning';
import { SettingsCard, SettingsLine, SettingsMore } from '../settings/SettingsKit';
import { LearningSkillDraftForm } from './LearningSkillDraftForm';
import { useLatest } from '../../hooks/useLatest';
import { useResetOnChange } from '../../hooks/useResetOnChange';

export interface LearningReviewApi {
  policy(
    agentId: string,
    options?: { signal?: AbortSignal },
  ): Promise<LearningPolicy>;
  setPolicy(
    agentId: string,
    input: { autoEnabled: boolean },
  ): Promise<LearningPolicy>;
  listReviews(
    agentId: string,
    options?: { signal?: AbortSignal },
  ): Promise<LearningReview[]>;
  getReview(
    agentId: string,
    reviewId: string,
    options?: { signal?: AbortSignal },
  ): Promise<LearningReview>;
  cancelReview(agentId: string, reviewId: string): Promise<LearningReview>;
  decideProposal(
    agentId: string,
    reviewId: string,
    proposalId: string,
    input: { decision: LearningDecision; expectedVersion: number },
  ): Promise<LearningReview>;
  listSkills(options?: { signal?: AbortSignal }): Promise<Skill[]>;
  skill(slug: string, options?: { signal?: AbortSignal }): Promise<SkillDetail>;
  createSkillDraft(
    agentId: string,
    reviewId: string,
    proposalId: string,
    input: LearningSkillDraftInput,
  ): Promise<SkillDraft>;
}

export function LearningReviewPanel({
  agentId,
  api,
  disabled = false,
  onOpenSkills,
}: {
  agentId: string;
  api?: LearningReviewApi;
  disabled?: boolean;
  onOpenSkills?: () => void;
}) {
  const [policy, setPolicy] = useState<LearningPolicy | null>(null);
  const [reviews, setReviews] = useState<LearningReview[]>([]);
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(api !== undefined);
  const generation = useRef(0);
  const busyRef = useRef(false);
  const currentAgent = useLatest(agentId);
  useResetOnChange([agentId, api], () => {
    setPolicy(null);
    setReviews([]);
    setShowAll(false);
    setBusy(false);
    setError(null);
    setLoading(api !== undefined);
  });
  useEffect(() => {
    const requestGeneration = ++generation.current;
    let active = true;
    const controller = new AbortController();
    busyRef.current = false;
    if (!api) {
      return () => {
        active = false;
      };
    }
    void Promise.all([
      api.policy(agentId, { signal: controller.signal }),
      api.listReviews(agentId, { signal: controller.signal }),
    ])
      .then(([nextPolicy, nextReviews]) => {
        if (!active || generation.current !== requestGeneration) return;
        setPolicy(nextPolicy);
        setReviews(nextReviews);
        setLoading(false);
      })
      .catch((cause: unknown) => {
        if (!active || generation.current !== requestGeneration) return;
        setError(errorMessage(cause));
        setLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
      if (generation.current === requestGeneration) generation.current += 1;
    };
  }, [agentId, api]);

  const refreshReviews = async (expectedGeneration = generation.current) => {
    if (!api) return;
    try {
      const next = await api.listReviews(agentId);
      if (
        generation.current === expectedGeneration &&
        currentAgent.current === agentId
      )
        setReviews(next);
    } catch (cause) {
      if (generation.current === expectedGeneration)
        setError(errorMessage(cause));
    }
  };
  // A skill kept or discarded above settles the lesson it came from.
  const refreshRef = useLatest(refreshReviews);
  useEffect(
    () => onLearningReviewsChanged(
        () => void refreshRef.current(),
        refreshRef,
      ),
    [refreshRef],
  );

  const changePolicy = async (autoEnabled: boolean) => {
    if (!api || !policy || busyRef.current || disabled) return;
    const requestGeneration = generation.current;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const next = await api.setPolicy(agentId, { autoEnabled });
      if (
        generation.current === requestGeneration &&
        currentAgent.current === agentId
      )
        setPolicy(next);
    } catch (cause) {
      if (generation.current === requestGeneration)
        setError(errorMessage(cause));
    } finally {
      if (generation.current === requestGeneration) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };

  const cancel = async (review: LearningReview) => {
    if (!api || busyRef.current || disabled) return;
    const requestGeneration = generation.current;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const next = await api.cancelReview(agentId, review.id);
      if (
        generation.current === requestGeneration &&
        currentAgent.current === agentId
      )
        replaceReview(next);
    } catch (cause) {
      if (generation.current === requestGeneration)
        setError(errorMessage(cause));
      await refreshReviews(requestGeneration);
    } finally {
      if (generation.current === requestGeneration) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };

  const decide = async (
    review: LearningReview,
    proposalId: string,
    decision: LearningDecision,
  ) => {
    if (!api || busyRef.current || disabled) return;
    const proposal = review.proposals.find((item) => item.id === proposalId);
    if (!proposal) return;
    const requestGeneration = generation.current;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const next = await api.decideProposal(agentId, review.id, proposalId, {
        decision,
        expectedVersion: proposal.decisionVersion,
      });
      if (
        generation.current === requestGeneration &&
        currentAgent.current === agentId
      )
        replaceReview(next);
      learningReviewsChanged(refreshRef);
    } catch (cause) {
      if (generation.current === requestGeneration)
        setError(errorMessage(cause));
      await refreshReviews(requestGeneration);
    } finally {
      if (generation.current === requestGeneration) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };

  /** Opening a review reads it again, so a decision has its latest version. */
  const readReview = async (reviewId: string) => {
    if (!api || busyRef.current) return;
    const requestGeneration = generation.current;
    busyRef.current = true;
    setBusy(true);
    try {
      const latest = await api.getReview(agentId, reviewId);
      if (
        generation.current === requestGeneration &&
        currentAgent.current === agentId
      )
        replaceReview(latest);
    } catch (cause) {
      if (generation.current === requestGeneration)
        setError(errorMessage(cause));
    } finally {
      if (generation.current === requestGeneration) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };

  function replaceReview(next: LearningReview) {
    setReviews((current) => {
      const index = current.findIndex((item) => item.id === next.id);
      if (index < 0) return [next, ...current];
      const updated = [...current];
      updated[index] = next;
      return updated;
    });
  }

  function linkDraft(reviewId: string, proposalId: string, draftId: string) {
    setReviews((current) =>
      current.map((review) =>
        review.id !== reviewId
          ? review
          : {
              ...review,
              proposals: review.proposals.map((proposal) =>
                proposal.id === proposalId
                  ? { ...proposal, skillDraftId: draftId }
                  : proposal,
              ),
            },
      ),
    );
  }

  const panelGeneration = generation.current;
  const listed = reviews
    .filter((review) => showAll || worthListing(review))
    .sort(
      (left, right) =>
        Number(waitsForOwner(right)) - Number(waitsForOwner(left)),
    );
  const quietCount = reviews.filter((review) => !worthListing(review)).length;
  const free = policy?.mode === 'free';

  return (
    <section
      aria-labelledby="learning-review-heading"
      className="learning-review"
    >
      <h3 id="learning-review-heading" className="sr-only">
        How it learns
      </h3>
      {free ? (
        // Working on its own includes this, so there is nothing to switch.
        <p className="sk-note">
          It looks back after longer tasks and keeps what it learns. You can
          undo a lesson in the chat, and turn off a skill in this list.
        </p>
      ) : (
        <SettingsLine
          as="label"
          label="Look back after each longer task"
          description="What it finds waits here for you"
        >
          <input
            type="checkbox"
            role="switch"
            checked={policy?.autoEnabled ?? false}
            disabled={disabled || busy || loading || !api || policy === null}
            onChange={(event) => void changePolicy(event.target.checked)}
          />
        </SettingsLine>
      )}

      {error ? (
        <div role="alert" className="learning-review-error">
          {error}
        </div>
      ) : null}

      {loading ? (
        <p role="status" className="sk-note">
          Reading what it learned…
        </p>
      ) : listed.length === 0 ? (
        <p className="sk-note">Nothing learned yet.</p>
      ) : (
        <SettingsCard as="ul" label="What it learned">
          {listed.map((review) => (
            <SettingsMore
              key={review.id}
              as="li"
              className="learning-review-row"
              title={reviewTitle(review)}
              description={<ReviewStanding review={review} />}
              onOpenChange={(open) => {
                if (open) void readReview(review.id);
              }}
              control={
                review.state === 'queued' || review.state === 'running' ? (
                  <button
                    type="button"
                    className="ui-button is-quiet"
                    onClick={() => void cancel(review)}
                    disabled={disabled || busy}
                  >
                    Stop
                  </button>
                ) : undefined
              }
            >
              {review.state !== 'completed' && review.error ? (
                <p role="status" className="sk-note">
                  {review.error.message}
                </p>
              ) : null}
              {review.proposals.map((proposal) => (
                <Lesson
                  key={proposal.id}
                  proposal={proposal}
                  titled={reviewTitle(review)}
                  disabled={disabled || busy}
                  onDecide={(decision) =>
                    void decide(review, proposal.id, decision)
                  }
                  onOpenSkills={onOpenSkills}
                >
                  {/* A memory edit, or a lesson from a whole conversation, is
                      not tied to one task and cannot become a skill. */}
                  {!proposal.coreEdit &&
                  !proposal.skillDraftId &&
                  proposal.decision === 'pending' &&
                  review.trigger !== 'conversation' &&
                  api ? (
                    <LearningSkillDraftForm
                      agentId={agentId}
                      review={review}
                      proposal={proposal}
                      api={api}
                      disabled={disabled || busy}
                      onCreated={(draft) => {
                        if (
                          generation.current !== panelGeneration ||
                          currentAgent.current !== agentId
                        )
                          return;
                        linkDraft(review.id, proposal.id, draft.id);
                      }}
                      onSavingChange={(saving) => {
                        if (generation.current !== panelGeneration)
                          return false;
                        if (saving && busyRef.current) return false;
                        busyRef.current = saving;
                        setBusy(saving);
                        return true;
                      }}
                    />
                  ) : null}
                </Lesson>
              ))}
              <Evidence review={review} />
            </SettingsMore>
          ))}
        </SettingsCard>
      )}
      {quietCount > 0 && !loading ? (
        <button
          type="button"
          className="ui-button is-quiet learning-review-more"
          aria-expanded={showAll}
          onClick={() => setShowAll((value) => !value)}
        >
          {showAll
            ? 'Hide the ones that found nothing'
            : `Show ${quietCount} that found nothing`}
        </button>
      ) : null}
    </section>
  );
}

/** "Waits for you · after a task · Dec 9, 06:58". */
function ReviewStanding({ review }: { review: LearningReview }) {
  const waiting = waitsForOwner(review);
  const outcome = waiting
    ? 'Waits for you'
    : review.proposals.length > 0
      ? proposalOutcome(review.proposals[0])
      : null;
  return (
    <>
      {outcome ? (
        <>
          <span className={waiting ? 'settings-late' : undefined}>
            {outcome}
          </span>
          {' · '}
        </>
      ) : null}
      {review.trigger === 'conversation'
        ? 'From your conversation'
        : 'From a task'}
      {' · '}
      {formatWhen(review.finishedAtMs ?? review.reservedAtMs)}
    </>
  );
}

/** One thing it learned: what, why, where it stands, and what can be done. */
function Lesson({
  proposal,
  titled,
  disabled,
  onDecide,
  onOpenSkills,
  children,
}: {
  proposal: LearningProposal;
  /** The row's title, which is not said twice. */
  titled: string;
  disabled: boolean;
  onDecide: (decision: LearningDecision) => void;
  onOpenSkills?: () => void;
  children?: ReactNode;
}) {
  const edit = proposal.coreEdit;
  const pending = proposal.decision === 'pending';
  const skill = proposalKind(proposal) === 'skill';
  const text = edit ? coreEditLine(edit) : proposal.suggestion;
  const heading = text === titled ? null : text;
  return (
    <div className="learning-lesson">
      {heading ? <p className="learning-lesson-text">{heading}</p> : null}
      <p className="sk-note">{proposal.observation}</p>
      {proposal.skillError ? (
        <p className="sk-note">
          It could not make this a skill by itself: {proposal.skillError}
        </p>
      ) : null}
      {pending ? null : (
        <p className="learning-lesson-outcome">
          {proposalOutcome(proposal)}
          {proposal.decision === 'failed' && edit?.error
            ? `: ${edit.error}`
            : ''}
        </p>
      )}
      {skill && pending ? (
        // Decided where its steps can be read, not twice.
        <div className="learning-lesson-actions">
          <span className="sk-note">
            It wrote a skill from this. Keep or discard it in Skills.
          </span>
          {onOpenSkills ? (
            <button type="button" className="ui-button" onClick={onOpenSkills}>
              Look at the skill
            </button>
          ) : null}
        </div>
      ) : pending ? (
        <div className="learning-lesson-actions">
          <button
            type="button"
            className="ui-button is-primary"
            disabled={disabled}
            onClick={() => onDecide('acknowledged')}
          >
            {edit ? 'Remember it' : 'Got it'}
          </button>
          <button
            type="button"
            className="ui-button"
            disabled={disabled}
            onClick={() => onDecide('dismissed')}
          >
            {edit ? 'Don’t' : 'Dismiss'}
          </button>
        </div>
      ) : null}
      {children}
    </div>
  );
}

/** What the review read and what it cost, for whoever wants to check. */
function Evidence({ review }: { review: LearningReview }) {
  return (
    <details className="sk-disclosure">
      <summary>What it looked at</summary>
      <pre className="learning-evidence">{review.evidenceBrief}</pre>
      <p className="sk-note">
        {review.usage
          ? `Used ${review.usage.totalTokens.toLocaleString()} tokens${review.usageComplete ? '' : ' or more'}.`
          : 'How much it used was not reported.'}
      </p>
    </details>
  );
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error
    ? cause.message
    : 'Learning review request failed.';
}
