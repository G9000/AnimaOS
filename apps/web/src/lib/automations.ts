import type {
  ActiveHours,
  Automation,
  AutomationOutcome,
  AutomationRunOutcome,
  AutomationTrigger,
} from '@animaos/sdk';

import { formatWhen } from './approvals';
import type { ToolStep } from './transcript';

export const DAY_NAMES = [
  'Sun',
  'Mon',
  'Tue',
  'Wed',
  'Thu',
  'Fri',
  'Sat',
] as const;

export const PHRASE_NOT_UNDERSTOOD =
  'Try “every 2 hours”, “weekdays at 9am”, “every monday at 8:30”, “tomorrow at 15:00”, or “in 20 minutes”, or enter a cron expression.';
export const AGENT_CREATED_NOTE = 'Created by your companion';

export function localTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function automationTimeZone(
  automation: Pick<Automation, 'trigger' | 'activeHours'>,
): string {
  const { trigger } = automation;
  if (trigger.type === 'daily' || trigger.type === 'cron')
    return trigger.timeZone;
  return automation.activeHours?.timeZone ?? localTimeZone();
}

// Why: the zone is named so a time set elsewhere is never read as local.
export function formatWhenIn(ms: number, timeZone: string): string {
  try {
    return new Date(ms).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone,
      timeZoneName: 'short',
    });
  } catch {
    return formatWhen(ms);
  }
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

export function describeTrigger(trigger: AutomationTrigger): string {
  switch (trigger.type) {
    case 'interval': {
      const ms = trigger.intervalMs;
      if (ms % 86_400_000 === 0)
        return ms === 86_400_000
          ? 'every day'
          : `every ${ms / 86_400_000} days`;
      if (ms % 3_600_000 === 0)
        return ms === 3_600_000
          ? 'every hour'
          : `every ${ms / 3_600_000} hours`;
      if (ms % 60_000 === 0) return `every ${ms / 60_000} min`;
      return `every ${Math.round(ms / 1000)} sec`;
    }
    case 'daily':
      return `daily at ${pad(trigger.hour)}:${pad(trigger.minute)} (${trigger.timeZone})`;
    case 'cron':
      return `cron ${trigger.expression} (${trigger.timeZone})`;
    case 'once':
      return `once, ${formatWhenIn(trigger.atMs, localTimeZone())}`;
    case 'event':
      return `when ${trigger.topic} occurs`;
  }
}

const DAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

function cronDays(field: string): string | null {
  if (field === '*') return 'Every day';
  if (field === '1-5') return 'Weekdays';
  if (field === '0,6' || field === '6,0') return 'Weekends';
  return /^[0-7]$/.test(field) ? `Every ${DAYS[Number(field) % 7]}` : null;
}

export function scheduleSentence(trigger: AutomationTrigger): string {
  const at = (days: string, hour: number, minute: number, zone: string) =>
    `${days} at ${pad(hour)}:${pad(minute)}${zone === localTimeZone() ? '' : ` (${zone})`}`;
  if (trigger.type === 'daily')
    return at('Every day', trigger.hour, trigger.minute, trigger.timeZone);
  if (trigger.type === 'cron') {
    const [minute, hour, day, month, week, ...rest] = trigger.expression
      .trim()
      .split(/\s+/);
    const days = week === undefined ? null : cronDays(week);
    if (
      days &&
      rest.length === 0 &&
      day === '*' &&
      month === '*' &&
      /^\d{1,2}$/.test(minute) &&
      /^\d{1,2}$/.test(hour)
    )
      return at(days, Number(hour), Number(minute), trigger.timeZone);
  }
  const words = describeTrigger(trigger);
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function describeActiveHours(hours: ActiveHours): string {
  const days = [...hours.days].sort((left, right) => left - right);
  const key = days.join(',');
  const label =
    days.length === 7
      ? 'every day'
      : key === '1,2,3,4,5'
        ? 'weekdays'
        : key === '0,6'
          ? 'weekends'
          : days.map((day) => DAY_NAMES[day]).join(', ');
  return `${hours.start}–${hours.end}, ${label} (${hours.timeZone})`;
}

export const OUTCOME_LABELS: Record<AutomationOutcome['status'], string> = {
  silent: 'Nothing to report',
  spoke: 'Replied',
  error: 'Failed',
  stopped: 'Stopped',
};

export const RUN_OUTCOME_LABELS: Record<AutomationRunOutcome, string> = {
  silent: 'Nothing to report',
  spoke: 'Replied',
  failed: 'Failed',
  stopped: 'Stopped',
};

export function automationNoticeFor(
  step: ToolStep,
  automations: readonly Automation[],
): Automation | null {
  if (step.name !== 'create_automation' || step.status !== 'success')
    return null;
  return (
    automations.find(
      (automation) =>
        automation.createdBy.kind === 'agent' &&
        automation.createdBy.toolCallId === step.toolCallId &&
        (step.runId === null || automation.createdBy.runId === step.runId),
    ) ?? null
  );
}

export function checkinScheduleId(sessionId: string): string | null {
  const id = sessionId.startsWith('schedule:')
    ? sessionId.slice('schedule:'.length)
    : '';
  return id || null;
}
