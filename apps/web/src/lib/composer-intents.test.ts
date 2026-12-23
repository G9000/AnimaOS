import { describe, expect, it } from 'vitest';

import { DEFAULT_APPEARANCE_PREFERENCES } from './appearance-preferences';
import { readIntent } from './composer-intents';

const context = {
  look: { ...DEFAULT_APPEARANCE_PREFERENCES, theme: 'dark' as const },
  nowMs: Date.UTC(2026, 11, 23, 9, 0),
  timeZone: 'UTC',
};
const read = (text: string) => readIntent(text, context);

describe('readIntent', () => {
  it.each([
    ['Make it light', { theme: 'light' }],
    ['light mode', { theme: 'light' }],
    ['use sage.', { accent: 'sage' }],
    ['change the accent to lavender', { accent: 'lavender' }],
    ['Make spacing compact', { density: 'compact' }],
  ])('reads "%s" as a look change', (text, change) => {
    expect(read(text)).toMatchObject({
      kind: 'look',
      look: { ...context.look, ...change },
    });
  });

  it.each([
    'Order a light lunch',
    'light',
    'sage',
    'Make it dark',
    'Use coral in the logo I sent you',
    'Make it light and book the room',
    'Turn the lights off',
    'Remind me to call Lena',
    'Remind me to call Lena at 3',
    'Remind me to pay rent on Friday at 9:00',
    'Remind me to pay rent next week at 9:00',
    'Remind me to review the plan for tomorrow at noon at 9:00',
    'Remind me at 25:00 to call Lena',
    'Can you remind me to call Lena at 15:00?',
    'Remind me to call Lena at 15:00\nand Noor',
    'Why does it open permissions?',
  ])('leaves "%s" to the agent', (text) => {
    expect(read(text)).toBeNull();
  });

  it.each([
    ['Remind me to call Lena at 15:00', 'Call Lena', 23, 15],
    ['Remind me to call Lena at 8am', 'Call Lena', 24, 8],
    ['remind me tomorrow at 5pm to pay rent', 'Pay rent', 24, 17],
    ['Remind me to pay rent tomorrow at 5pm', 'Pay rent', 24, 17],
    ['Remind me in 2 hours to stretch', 'Stretch', 23, 11],
  ])('reads "%s"', (text, name, day, hour) => {
    expect(read(text)).toMatchObject({
      kind: 'reminder',
      label: expect.stringMatching(
        day === 23 ? /^Reminds you today at / : /^Reminds you tomorrow at /,
      ),
      action: 'Set reminder',
      input: {
        name,
        trigger: { type: 'once', atMs: Date.UTC(2026, 11, day, hour) },
      },
    });
  });

  it('keeps a repeating reminder repeating', () => {
    expect(
      read('Remind me every monday at 9:30 to send the report'),
    ).toMatchObject({
      input: {
        name: 'Send the report',
        trigger: { type: 'cron', expression: '30 9 * * 1', timeZone: 'UTC' },
      },
    });
  });

  it('opens Permissions', () => {
    expect(read('Show my permissions')).toMatchObject({ kind: 'permissions' });
  });
});
