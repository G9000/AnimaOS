import { expect, it } from 'vitest';
import { idleTalk, type TalkStatus } from '../../lib/talk-session';
import { talkMood } from './talk-mood';

const live = { caption: '', ready: true };

it.each<[string, Partial<TalkStatus>, string]>([
  ['before a call', { active: false }, 'idle'],
  ['listening', {}, 'listening'],
  ['a reply on its way', { skip: true }, 'thinking'],
  ['a voice model starting', { live: { caption: '' } }, 'thinking'],
  [
    'choosing a screen',
    { live: { caption: '', selecting: true } },
    'listening',
  ],
  ['its voice playing', { speaking: true, skip: true, live }, 'speaking'],
  [
    'the owner talking over it',
    { speaking: true, live: { ...live, hearing: true } },
    'listening',
  ],
  ['the microphone off', { muted: true, live }, 'asleep'],
  ['a decision waiting', { approval: true, muted: true }, 'needs'],
  [
    'words to check before sending',
    { live: { ...live, offer: {} as never } },
    'needs',
  ],
  [
    'saying goodbye',
    { speaking: true, live: { ...live, ending: true } },
    'done',
  ],
])('acts out %s', (_, status, mood) => {
  expect(talkMood({ ...idleTalk, active: true, ...status })).toBe(mood);
});
