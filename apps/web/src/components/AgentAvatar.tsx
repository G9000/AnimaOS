import { AgentCharacter } from './character/AgentCharacter';
import type { CharacterMood } from './character/character-pose';

/** An agent's character or picture at a fixed size. */
export function AgentAvatar({
  id,
  name,
  size = 28,
  mood,
  dozes,
}: {
  id: string;
  name: string;
  size?: number;
  mood?: CharacterMood;
  /** Naps after the owner has been away for a while. */
  dozes?: boolean;
}) {
  return (
    <span
      className="agent-avatar inline-flex shrink-0 items-center justify-center"
      style={{ width: size, height: size }}
      title={name}
    >
      <AgentCharacter agentId={id} mood={mood} dozes={dozes} />
    </span>
  );
}
