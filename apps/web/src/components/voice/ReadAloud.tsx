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
  const preparing = controller.preparingMessageId === messageId;
  const active = speaking || preparing;
  return (
    <button
      type="button"
      disabled={
        disabled ||
        controller.disabled ||
        Boolean(controller.preparingMessageId && !preparing)
      }
      aria-pressed={active}
      onClick={() => controller.read(messageId, text)}
      className="studio-read-aloud"
    >
      <PhosphorIcon name={active ? 'stop' : 'speaker'} />
      {preparing ? 'Cancel speech' : speaking ? 'Stop reading' : 'Read aloud'}
    </button>
  );
}
