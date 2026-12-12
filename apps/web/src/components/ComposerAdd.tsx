import { useRef } from 'react';
import { useMenuButton } from '../hooks/useMenuButton';
import { MicIcon, PaperclipIcon, PlusIcon, TerminalIcon } from './icons';

/** Show only the actions available in this conversation. */
export function ComposerAdd({
  attachments,
  commands,
  onTranscription,
}: {
  attachments?: { disabled: boolean; onAdd(files: readonly File[]): void };
  onTranscription?: () => void;
  commands?: { disabled: boolean; onStart(): void };
}) {
  const { open, close, triggerProps, menuProps } = useMenuButton();
  const input = useRef<HTMLInputElement>(null);

  if (!attachments && !commands && !onTranscription) return null;

  return (
    <div className="composer-add">
      <button
        {...triggerProps}
        type="button"
        className="composer-icon composer-attach"
        aria-label="Add"
        title="Add"
      >
        <PlusIcon size={16} />
      </button>
      {open && (
        <div {...menuProps} className="composer-menu">
          {attachments && (
            <button
              type="button"
              role="menuitem"
              disabled={attachments.disabled}
              className="composer-menu-item"
              onClick={() => {
                close();
                input.current?.click();
              }}
            >
              <PaperclipIcon size={14} />
              <span>
                <strong>Attach files</strong>
                <small>Images, PDFs and documents</small>
              </span>
            </button>
          )}
          {onTranscription && (
            <button
              type="button"
              role="menuitem"
              className="composer-menu-item"
              disabled={attachments?.disabled}
              onClick={() => {
                close();
                onTranscription();
              }}
            >
              <MicIcon size={14} />
              <strong>Transcribe audio</strong>
            </button>
          )}
          {commands && (
            <button
              type="button"
              role="menuitem"
              disabled={commands.disabled}
              className="composer-menu-item"
              onClick={() => {
                close();
                commands.onStart();
              }}
            >
              <TerminalIcon size={14} />
              <span>
                <strong>Commands</strong>
                <small>
                  {commands.disabled
                    ? 'Start from an empty message'
                    : 'Or type / in the message'}
                </small>
              </span>
            </button>
          )}
        </div>
      )}
      {attachments && (
        <input
          ref={input}
          type="file"
          aria-label="Choose attachments"
          multiple
          disabled={attachments.disabled}
          className="sr-only"
          tabIndex={-1}
          onChange={(event) => {
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = '';
            if (!attachments.disabled && files.length) attachments.onAdd(files);
          }}
        />
      )}
    </div>
  );
}
