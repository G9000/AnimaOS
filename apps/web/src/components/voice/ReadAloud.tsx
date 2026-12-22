import type { ReadAloudController } from '../../hooks/useReadAloud';
import { PhosphorIcon } from '../PhosphorIcon';

export interface ReadAloudProps {
  messageId: string;
  text: string;
  controller: ReadAloudController;
  disabled?: boolean;
}
export function ReadAloud({
  messageId,
  text,
  controller,
  disabled = false,
}: ReadAloudProps) {
  if (!controller.supported || !text.trim()) return null;
  const speaking = controller.speakingMessageId === messageId;
  return (
    <button
      type="button"
      disabled={disabled || controller.disabled}
      aria-pressed={speaking}
      onClick={() => controller.read(messageId, text)}
      className="studio-read-aloud"
    >
      <PhosphorIcon name={speaking ? 'stop' : 'speaker'} />
      {speaking ? 'Stop reading' : 'Read aloud'}
    </button>
  );
}
