import { expect, it } from 'vitest';
import { idleTalk, type TalkStatus } from '../../lib/talk-session';
import { talkMood } from './talk-mood';

it.each<[string, Partial<TalkStatus>, string]>([
  ['before a conversation', { active: false }, 'idle'],
  ['listening', {}, 'listening'],
  ['a reply on its way', { skip: true }, 'thinking'],
  ['its voice playing', { speaking: true, skip: true }, 'speaking'],
  ['the microphone off', { muted: true }, 'asleep'],
  ['a decision waiting', { approval: true, muted: true }, 'needs'],
])('acts out %s', (_, status, mood) => {
  expect(talkMood({ ...idleTalk, active: true, ...status })).toBe(mood);
});
