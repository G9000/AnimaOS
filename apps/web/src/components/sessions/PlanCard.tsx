import { useId, useState, type ReactNode } from 'react';
import { MAX_APPROVAL_NOTE_CHARS, type Approval } from '@animaos/sdk';

import {
  revealHiddenCharacters,
  type ApprovalDecide,
} from '../../lib/approvals';
import type { Plan } from '../../lib/plan';

type Sent = 'start' | 'change' | 'cancel';
const CHANGE_PREFIX = 'Change the plan: ';

const SENT: Record<Sent, string> = {
  start: 'Plan started. Your current permissions still apply.',
  change: 'Sent your changes. Expect a revised plan.',
  cancel: 'Plan cancelled. No steps were started.',
};

/** A revision denies this proposal with feedback. A cancellation has no note. */
export function PlanCard({
  approval,
  plan,
  onDecide,
  context,
}: {
  approval: Approval;
  plan: Plan | null;
  onDecide?: ApprovalDecide;
  context?: ReactNode;
}) {
  const [changing, setChanging] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<Sent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const noteId = useId();

  const send = async (outcome: Sent) => {
    if (!onDecide || busy) return;
    setBusy(true);
    setError(null);
    const failure = await onDecide(approval, {
      decision: outcome === 'start' ? 'allow_once' : 'deny',
      ...(outcome === 'change' ? { note: CHANGE_PREFIX + note.trim() } : {}),
    });
    setBusy(false);
    if (failure) setError(failure);
    else setSent(outcome);
  };

  return (
    <section
      className="plan-card"
      aria-label={
        plan ? `Plan: ${revealHiddenCharacters(plan.title)}` : 'Incomplete plan'
      }
      data-agent-hidden
    >
      {plan ? (
        <>
          <PlanDetails plan={plan} context={context} />
          <p className="plan-card-estimate">
            After you start, your current permissions apply to each step.
          </p>
        </>
      ) : (
        <p role="alert">
          The plan is incomplete. Ask for a revision or cancel.
        </p>
      )}
      {sent ? (
        <p className="plan-card-sent" role="status">
          {SENT[sent]}
        </p>
      ) : changing ? (
        <div className="plan-card-change">
          <label htmlFor={noteId}>What should change?</label>
          <textarea
            id={noteId}
            rows={2}
            maxLength={MAX_APPROVAL_NOTE_CHARS - CHANGE_PREFIX.length}
            value={note}
            placeholder="Text Mimi on Telegram instead of email"
            onChange={(event) => setNote(event.target.value)}
          />
          <div className="plan-card-actions">
            <button
              type="button"
              className="plan-card-primary"
              disabled={!onDecide || busy || note.trim() === ''}
              onClick={() => void send('change')}
            >
              Send changes
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setChanging(false)}
            >
              Back
            </button>
          </div>
        </div>
      ) : (
        <div className="plan-card-actions">
          <button
            type="button"
            className="plan-card-primary"
            disabled={!onDecide || busy || !plan}
            onClick={() => void send('start')}
          >
            Start plan
          </button>
          <button
            type="button"
            disabled={!onDecide || busy}
            onClick={() => setChanging(true)}
          >
            Revise
          </button>
          <button
            type="button"
            disabled={!onDecide || busy}
            onClick={() => void send('cancel')}
          >
            Cancel
          </button>
        </div>
      )}
      {error && (
        <p className="plan-card-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** A plan that already started, with Stop while the run works. */
export function PlanNoteCard({
  plan,
  working,
  onStop,
}: {
  plan: Plan;
  /** The run that made it is still working. */
  working: boolean;
  /** Stops that run; offered only while it works. */
  onStop?: () => void;
}) {
  return (
    <section
      className="plan-card plan-card-note"
      aria-label={`Plan: ${revealHiddenCharacters(plan.title)}`}
    >
      <PlanDetails plan={plan} />
      {working && (
        <div className="plan-card-status">
          <span className="plan-card-dot" aria-hidden="true" />
          <span>Working on it</span>
          {onStop && (
            <button type="button" onClick={onStop}>
              Stop
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function PlanDetails({ plan, context }: { plan: Plan; context?: ReactNode }) {
  return (
    <>
      <header className="plan-card-head">
        <strong>Plan · {revealHiddenCharacters(plan.title)}</strong>
        <span>
          {plan.steps.length} {plan.steps.length === 1 ? 'step' : 'steps'}
        </span>
        {context}
      </header>
      <ol className="plan-card-steps">
        {plan.steps.map((step, index) => (
          <li key={`${step.action}:${index}`}>
            <span className="plan-card-number">{index + 1}</span>
            <span className="plan-card-action">
              {revealHiddenCharacters(step.action)}
            </span>
            {step.asksFirst && (
              <span className="plan-card-asks">May ask again</span>
            )}
          </li>
        ))}
      </ol>
      {plan.estimate && (
        <p className="plan-card-estimate">
          {revealHiddenCharacters(plan.estimate)}
        </p>
      )}
    </>
  );
}
