import { useState } from 'react';
import { DaemonHttpError, type Automation, type Session } from '@animaos/sdk';

import { COMPANION_UNREACHABLE } from '../../lib/approvals';
import {
  automationTimeZone,
  describeActiveHours,
  describeTrigger,
  formatWhenIn,
} from '../../lib/automations';
import { revealInvisible } from '../../lib/skills';
import { recipientLabel } from '../../lib/automation-destinations';

export function PendingGoalChecks({
  session,
  automations,
  onCancel,
}: {
  session: Pick<
    Session,
    | 'id'
    | 'agentId'
    | 'archived'
    | 'clearGeneration'
    | 'projectId'
    | 'projectBindingRevision'
  >;
  automations: readonly Automation[];
  onCancel?: (automation: Automation) => Promise<boolean>;
}) {
  if (session.archived) return null;
  const checks = automations.filter(
    ({ agentId, goalCheck, enabled, running }) =>
      (enabled || running) &&
      agentId === session.agentId &&
      goalCheck?.sessionId === session.id &&
      goalCheck.clearGeneration === (session.clearGeneration ?? 0) &&
      goalCheck.projectId === (session.projectId ?? null) &&
      goalCheck.projectBindingRevision ===
        (session.projectBindingRevision ?? 0),
  );
  if (checks.length === 0) return null;
  return (
    <details className="mx-4 my-1 text-sm">
      <summary>Pending follow-ups ({checks.length})</summary>
      {checks.map((automation) => (
        <AutomationNoticeCard
          key={automation.id}
          automation={automation}
          onUndo={onCancel}
          pending
        />
      ))}
    </details>
  );
}

/** An automation the companion created (spec §9.3, §15.2), with Undo. Its
 *  name and schedule are the companion's text: shown as text, with any
 *  invisible characters made visible. */
export function AutomationNoticeCard({
  automation,
  onUndo,
  pending = false,
}: {
  automation: Automation;
  onUndo?: (automation: Automation) => Promise<boolean>;
  pending?: boolean;
}) {
  const [undoing, setUndoing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const undo = async () => {
    if (!onUndo) return;
    setUndoing(true);
    setProblem(null);
    try {
      // On success the automation leaves the list, and this card with it.
      if (await onUndo(automation)) return;
      setProblem('The change could not be saved. Try again.');
    } catch (caught) {
      setProblem(
        caught instanceof DaemonHttpError
          ? caught.message
          : COMPANION_UNREACHABLE,
      );
    }
    setUndoing(false);
  };
  const name = revealInvisible(automation.name).text;
  const detail = revealInvisible(
    describeTrigger(automation.trigger) +
      (automation.activeHours
        ? ` · ${describeActiveHours(automation.activeHours)}`
        : '') +
      (automation.enabled
        ? automation.trigger.type === 'event'
          ? ' · waiting for event'
          : ` · next ${formatWhenIn(automation.nextDueAtMs, automationTimeZone(automation))}`
        : automation.running
          ? ' · checking now'
          : ' · paused'),
  ).text;
  return (
    <div
      className="automation-notice"
      role="note"
      aria-label={`Automation ${name}`}
    >
      <p className="automation-notice-title">
        {!pending && <span className="automation-badge">New automation </span>}
        {name}
      </p>
      <p className="automation-notice-detail">{detail}</p>
      {automation.target.type === 'connector' && (
        <p className="automation-notice-detail">
          {automation.target.recipient
            ? recipientLabel(automation.target.recipient)
            : 'Choose a recipient in Automations'}
        </p>
      )}
      {pending && automation.goalCheck && (
        <>
          <p className="automation-notice-detail">
            {revealInvisible(automation.goalCheck.reason).text}
            {' · '}
            {automation.goalCheck.claimedChecks} of{' '}
            {automation.goalCheck.maxChecks} checks started
          </p>
          {automation.prompt !== automation.goalCheck.reason && (
            <p className="automation-notice-detail">
              {revealInvisible(automation.prompt).text}
            </p>
          )}
        </>
      )}
      {onUndo && (
        <button
          type="button"
          className="studio-tool-button"
          disabled={undoing}
          onClick={() => void undo()}
        >
          {pending
            ? undoing
              ? 'Cancelling…'
              : 'Cancel follow-up'
            : undoing
              ? 'Undoing…'
              : 'Undo'}
        </button>
      )}
      {problem && (
        <p className="automation-problem" role="status">
          {problem}
        </p>
      )}
    </div>
  );
}
