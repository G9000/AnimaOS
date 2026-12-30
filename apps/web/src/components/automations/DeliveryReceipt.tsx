import { useState } from 'react';
import { Button } from '@ui-sdk/react/button';
import {
  DaemonHttpError,
  type Automation,
  type AutomationDelivery,
} from '@animaos/sdk';
import {
  deliveryStatus,
  type AutomationCardActions,
} from '../../lib/automation-cards';
import {
  needsRecipient,
  recipientLabel,
} from '../../lib/automation-destinations';
import { revealInvisible } from '../../lib/skills';

export function DeliveryReceipt({
  automation,
  event,
  fallback,
  online,
  onResend,
}: {
  automation?: Automation;
  event?: AutomationDelivery;
  fallback?: string;
  online: boolean;
  onResend?: AutomationCardActions['onResend'];
}) {
  const [review, setReview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!event && !fallback) return null;
  const recipient = event?.recipient;
  const where = recipient
    ? recipientLabel(recipient, event?.destinationName)
    : (fallback ?? event?.channel);
  const status = deliveryStatus(event);
  const current =
    automation?.target.type === 'connector'
      ? automation.target.recipient
      : null;
  const canReview =
    event?.result === 'unknown' &&
    event.outboundId &&
    event.attemptedAtMs != null &&
    recipient &&
    current &&
    automation &&
    !needsRecipient(automation) &&
    onResend &&
    recipient.kind === current.kind &&
    recipient.botId === current.botId &&
    recipient.chatId === current.chatId;
  const key = JSON.stringify([
    event?.occurrenceId,
    event?.outboundId,
    event?.attemptedAtMs,
  ]);
  const send = async () => {
    if (
      !canReview ||
      !automation ||
      !event?.outboundId ||
      event.attemptedAtMs == null ||
      !onResend ||
      busy ||
      !online ||
      review !== key
    )
      return;
    setBusy(true);
    setProblem(null);
    try {
      await onResend(automation, {
        occurrenceId: event.occurrenceId,
        outboundId: event.outboundId,
        attemptedAtMs: event.attemptedAtMs,
        acceptDuplicateRisk: true,
      });
    } catch (error) {
      setProblem(
        error instanceof DaemonHttpError
          ? error.message
          : 'The request could not be confirmed. Refresh the receipt before trying again.',
      );
    } finally {
      setReview(null);
      setBusy(false);
    }
  };
  return (
    <div className="automation-delivery" data-delivery={status}>
      <span aria-live="polite">
        {revealInvisible(where ?? 'Delivery').text} · {status}
      </span>
      {canReview &&
        (review === key ? (
          <div className="automation-delivery-review" data-agent-hidden>
            <p>
              Check the destination first. Part or all of the report may have
              arrived. Sending again could create a duplicate.
            </p>
            <Button
              className="studio-tool-button"
              type="button"
              disabled={!online || busy}
              onClick={send}
            >
              Send again anyway
            </Button>
            <Button
              className="studio-tool-button"
              type="button"
              disabled={busy}
              onClick={() => setReview(null)}
            >
              Cancel
            </Button>
          </div>
        ) : (
          <Button
            className="studio-tool-button"
            type="button"
            disabled={!online || busy}
            onClick={() => setReview(key)}
          >
            Review delivery
          </Button>
        ))}
      {problem && (
        <p className="automation-problem" role="status">
          {problem}
        </p>
      )}
    </div>
  );
}
