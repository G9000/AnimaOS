import type { TalkStatus } from '../../lib/talk-session';
import type { CharacterMood } from '../character/character-pose';

/** What the agent's character acts out while the owner talks with it. */
export function talkMood({
  active,
  muted,
  approval,
  speaking,
  skip,
  live,
}: TalkStatus): CharacterMood {
  if (!active) return 'idle';
  if (approval || live?.offer) return 'needs';
  if (live?.ending) return 'done';
  if (speaking && !live?.hearing) return 'speaking';
  if (muted) return 'asleep';
  // A reply on its way, or a voice model still starting.
  if (live ? !live.ready && !live.selecting : skip) return 'thinking';
  return 'listening';
}
