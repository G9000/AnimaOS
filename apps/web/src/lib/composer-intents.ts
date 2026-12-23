import type { AutomationInput } from '@animaos/sdk';

import type { PhosphorIconName } from '../components/PhosphorIcon';
import {
  APPEARANCE_ACCENTS,
  type AppearanceAccent,
  type AppearanceDensity,
  type AppearanceTheme,
} from './appearance-preferences';
import { describeTrigger } from './automations';
import { LOOK_KEYS, describeLookChange, type OwnerLook } from './owner-look';
import { parseSchedule } from './schedule-parse';

/** Something the console can do itself the moment the owner asks, so the
 *  composer can say what it will be before anything happens. */
export type ComposerIntent = {
  icon: PhosphorIconName;
  /** What will happen, in a few words. */
  label: string;
  /** The button that does it. */
  action: string;
  /** Said once it is done; absent when the result speaks for itself. */
  done?: string;
} & (
  | { kind: 'look'; look: OwnerLook }
  | { kind: 'reminder'; input: AutomationInput }
  | { kind: 'permissions' }
);

export interface IntentContext {
  look: OwnerLook;
  nowMs: number;
  timeZone: string;
}

const LOOK_VERB = String.raw`(?:make|switch|use|change|set|turn|go)\b(?: (?:it|this|to|the|a|my|everything|theme|accent|colou?r|spacing|look))*`;
const THEME = new RegExp(
  String.raw`^(?:${LOOK_VERB} (dark|light)(?: mode| theme)?|(dark|light) (?:mode|theme))$`,
);
const ACCENT = new RegExp(
  String.raw`^${LOOK_VERB} (${APPEARANCE_ACCENTS.join('|')})(?: accent| colou?r)?$`,
);
const DENSITY = new RegExp(
  String.raw`^(?:${LOOK_VERB} )(compact|comfortable)(?: spacing)?$`,
);

function lookIntent(text: string, look: OwnerLook): ComposerIntent | null {
  const [, asked, named] = THEME.exec(text) ?? [];
  const theme = (asked ?? named) as AppearanceTheme | undefined;
  const accent = ACCENT.exec(text)?.[1] as AppearanceAccent | undefined;
  const density = DENSITY.exec(text)?.[1] as AppearanceDensity | undefined;
  if (!theme && !accent && !density) return null;
  const next: OwnerLook = {
    ...look,
    ...(theme ? { theme } : {}),
    ...(accent ? { accent } : {}),
    ...(density ? { density } : {}),
  };
  const changed = LOOK_KEYS.filter((key) => next[key] !== look[key]);
  if (changed.length === 0) return null;
  const change = describeLookChange({ look: next, previous: look, changed });
  return {
    kind: 'look',
    icon: 'palette',
    label: `Changes to ${change.toLowerCase()}`,
    action: 'Apply',
    done: `${change} is on.`,
    look: next,
  };
}

/** "today at 15:00", or the date once it is further away than tomorrow. */
function dayAndTime(ms: number, nowMs: number, timeZone: string): string {
  const day = (at: number) =>
    new Date(at).toLocaleDateString('en-CA', { timeZone });
  const time = new Date(ms).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    timeZone,
  });
  const name =
    day(ms) === day(nowMs)
      ? 'today'
      : day(ms) === day(nowMs + 86_400_000)
        ? 'tomorrow'
        : `on ${new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric', timeZone })}`;
  return `${name} at ${time}`;
}

/** A bare "at 3" could be either half of the day: the agent can ask. */
const UNCLEAR_CLOCK = /\bat (?:[1-9]|1[0-2])$/i;
/** Time words left in the task mean the schedule was only partly read. */
const TIME_WORDS =
  /\b(?:(?:mon|tues|wednes|thurs|fri|satur|sun)days?|today|tonight|tomorrow|next|every|each|daily|weekly|monthly|weekdays?|weekends?|weeks?|months?|mornings?|afternoons?|evenings?|nights?|jan(?:uary)?|feb(?:ruary)?|march|april|june|july|aug(?:ust)?|sept(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|\d{1,2}(?:st|nd|rd|th)|on|at|in|by|until|before|after)$|\b(?:today|tonight|tomorrow|every|each)\b/i;

function reminderIntent(
  text: string,
  { nowMs, timeZone }: IntentContext,
): ComposerIntent | null {
  const rest = /^remind me (.+)$/i.exec(text)?.[1];
  if (!rest) return null;
  const read = (phrase: string) =>
    UNCLEAR_CLOCK.test(phrase)
      ? null
      : parseSchedule(phrase, { nowMs, timeZone });

  let task = '';
  let trigger = null as ReturnType<typeof parseSchedule>;
  if (/^to /i.test(rest)) {
    // The longest ending that reads as a time: "tomorrow at 15:00", not
    // only "at 15:00".
    const words = rest.slice(3).split(' ');
    for (let start = 1; start < words.length && !trigger; start++) {
      trigger = read(words.slice(start).join(' '));
      if (trigger) task = words.slice(0, start).join(' ');
    }
  } else {
    const split = rest.search(/ to /i);
    if (split > 0) {
      trigger = read(rest.slice(0, split));
      task = rest.slice(split + 4);
    }
  }
  task = task.trim();
  if (!trigger || !task || TIME_WORDS.test(task)) return null;
  const when =
    trigger.type === 'once'
      ? dayAndTime(trigger.atMs, nowMs, timeZone)
      : describeTrigger(trigger);
  return {
    kind: 'reminder',
    icon: 'calendar',
    label: `Reminds you ${when}`,
    action: 'Set reminder',
    done: `Reminder set for ${when}.`,
    input: {
      name: task[0].toUpperCase() + task.slice(1),
      prompt: `Remind me to ${task}`,
      trigger,
      target: { type: 'workspace' },
    },
  };
}

/** What the console would do with this message, or null to send it to the
 *  agent. Only whole, plain requests match: a sentence that merely mentions
 *  a colour or a time is an ordinary message. */
export function readIntent(
  draft: string,
  context: IntentContext,
): ComposerIntent | null {
  const text = draft
    .trim()
    .replace(/[.!]+$/, '')
    .replace(/[^\S\n]+/g, ' ');
  if (!text || text.length > 200 || text.includes('\n')) return null;
  const lower = text.toLowerCase();
  if (/^(?:open|show|check)(?: me)?(?: my| the)? permissions$/.test(lower))
    return {
      kind: 'permissions',
      icon: 'secure',
      label: 'Opens Permissions',
      action: 'Open',
    };
  return lookIntent(lower, context.look) ?? reminderIntent(text, context);
}
