import type { TalkStatus } from '../../lib/talk-session';
import type { CharacterMood } from '../character/character-pose';

/** What the agent's character acts out while the owner talks with it. */
export function talkMood({
  active,
  muted,
  approval,
  speaking,
  skip,
}: TalkStatus): CharacterMood {
  if (!active) return 'idle';
  if (approval) return 'needs';
  if (speaking) return 'speaking';
  if (muted) return 'asleep';
  // `skip` without a voice means a reply is on its way.
  return skip ? 'thinking' : 'listening';
}
