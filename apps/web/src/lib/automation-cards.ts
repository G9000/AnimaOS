import {
  automationMessageMeta,
  type Automation,
  type AutomationCardMeta,
  type AutomationDelivery,
  type AutomationMessageMeta,
  type AutomationResend,
  type AutomationMessageLike,
} from '@animaos/sdk';
import {
  destinationKey,
  needsRecipient,
  type AutomationDestination,
} from './automation-destinations';

export interface AutomationCardActions {
  automations: readonly Automation[];
  loaded: boolean;
  online: boolean;
  onEditAutomation?: (automation: Automation) => void;
  onResend?: (
    automation: Automation,
    input: AutomationResend,
  ) => Promise<boolean>;
  onDone: (automation: Automation) => Promise<boolean>;
  onSnooze: (automation: Automation, minutes: number) => Promise<boolean>;
  onOpenSession: (sessionId: string, messageId?: string) => void;
}

export type ReminderState = 'due' | 'snoozed' | 'done' | 'earlier' | 'gone';

// Why: the shortest snooze is a minute, so a closer time is the same firing.
const SUPERSEDED_AFTER_MS = 30_000;

export function reminderState(
  automation: Automation | undefined,
  card: Pick<AutomationCardMeta, 'firedAtMs'>,
): ReminderState {
  if (!automation) return 'gone';
  if (automation.doneAtMs != null) return 'done';
  const once = automation.trigger.type === 'once';
  const fired = automation.lastFiredAtMs;
  if (!once || fired == null) return 'gone';
  if (fired - card.firedAtMs > SUPERSEDED_AFTER_MS) return 'earlier';
  if (!automation.enabled) return 'due';
  return 'snoozed';
}

export const SNOOZE_MINUTES = 15;
export const LATER_CHOICES: readonly { minutes: number; label: string }[] = [
  { minutes: 60, label: '1 hour' },
  { minutes: 180, label: '3 hours' },
];

export function reminderNeedsYou(automation: Automation): boolean {
  return (
    !automation.goalCheck &&
    automation.trigger.type === 'once' &&
    automation.lastFiredAtMs != null &&
    automation.doneAtMs == null &&
    !automation.enabled
  );
}

export type DestinationChip =
  | { kind: 'main' | 'origin' | 'note' | 'connector' }
  | { kind: 'telegram' | 'discord'; label: string };

export function destinationChips(
  automation: Pick<Automation, 'target' | 'goalCheck'>,
  destinations: readonly AutomationDestination[],
): DestinationChip[] {
  const { target } = automation;
  if (automation.goalCheck) return [{ kind: 'origin' }];
  if (target.type === 'workspace') return [{ kind: 'main' }];
  const item = destinations.find(
    (d) => destinationKey(d.target) === destinationKey(target),
  );
  if (!item) return [{ kind: 'connector' }];
  if (item.target.recipient.kind === 'discordChannel')
    return [{ kind: 'discord', label: item.label }, { kind: 'note' }];
  return [{ kind: 'main' }, { kind: 'telegram', label: item.label }];
}

export function deliveryFor(
  automation: Automation | undefined,
  meta: AutomationMessageMeta,
): AutomationDelivery | undefined {
  if (!meta.occurrenceId || automation?.id !== meta.automationId)
    return undefined;
  return automation.deliveries?.find(
    (event) =>
      event.occurrenceId === meta.occurrenceId &&
      event.channel === meta.delivery,
  );
}

export function deliveryStatus(event?: AutomationDelivery): string {
  switch (event?.result) {
    case 'queued':
      return 'Queued';
    case 'sending':
      return 'Sending';
    case 'failed':
      return 'Failed';
    case 'sent':
      if (
        event.outboundId &&
        event.attemptedAtMs != null &&
        event.completedAtMs != null &&
        event.providerMessageIds?.length &&
        event.providerMessageIds.every((id) => id.trim())
      )
        return 'Sent';
  }
  return 'Unconfirmed';
}

export interface AutomationGroups {
  needsReview: Automation[];
  upcoming: Automation[];
  repeating: Automation[];
  done: Automation[];
}

export function isInterrupted(automation: Automation): boolean {
  return (
    automation.lastOutcome?.status === 'error' &&
    automation.lastOutcome.errorCode === 'schedule_run_interrupted'
  );
}

export function groupAutomations(
  automations: readonly Automation[],
): AutomationGroups {
  const groups: AutomationGroups = {
    needsReview: [],
    upcoming: [],
    repeating: [],
    done: [],
  };
  for (const automation of automations) {
    if (isInterrupted(automation) || needsRecipient(automation))
      groups.needsReview.push(automation);
    else if (automation.trigger.type !== 'once')
      groups.repeating.push(automation);
    else if (automation.doneAtMs != null || automation.lastFiredAtMs != null)
      groups.done.push(automation);
    else groups.upcoming.push(automation);
  }
  groups.upcoming.sort((left, right) => left.nextDueAtMs - right.nextDueAtMs);
  groups.done.sort(
    (left, right) =>
      (right.doneAtMs ?? right.lastFiredAtMs ?? 0) -
      (left.doneAtMs ?? left.lastFiredAtMs ?? 0),
  );
  return groups;
}

export function findAutomationMessage(
  messages: readonly (AutomationMessageLike & { id: string })[],
  target: { automationId: string; runId?: string | null },
): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const meta = automationMessageMeta(messages[index]);
    if (!meta) continue;
    if (
      target.runId
        ? meta.runId === target.runId
        : meta.automationId === target.automationId
    )
      return messages[index].id;
  }
  return null;
}
