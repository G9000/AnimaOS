import { useRef } from 'react';
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuItemIcon,
  MenuTrigger,
} from '@ui-sdk/react/menu';
import { PhosphorIcon } from './PhosphorIcon';

export function ComposerAdd({
  attachments,
  commands,
  onTranscription,
  onBrowserTask,
}: {
  attachments?: { disabled: boolean; onAdd(files: readonly File[]): void };
  onTranscription?: () => void;
  onBrowserTask?: () => void;
  commands?: { disabled: boolean; onStart(): void };
}) {
  const input = useRef<HTMLInputElement>(null);

  if (!attachments && !commands && !onTranscription && !onBrowserTask)
    return null;

  return (
    <div className="composer-add">
      <Menu
        modal={false}
        onAction={(value) => {
          if (value === 'attach') input.current?.click();
          if (value === 'transcribe') onTranscription?.();
          if (value === 'browser') onBrowserTask?.();
          if (value === 'commands') commands?.onStart();
        }}
      >
        <MenuTrigger
          className="composer-icon composer-attach"
          aria-label="Add"
          title="Add"
        >
          <PhosphorIcon name="plus" />
        </MenuTrigger>
        <MenuContent
          className="composer-menu"
          align="start"
          sideOffset={8}
          collisionPadding={12}
        >
          {attachments && (
            <MenuItem
              value="attach"
              aria-description="Images, PDFs and documents"
              title="Images, PDFs and documents"
              disabled={attachments.disabled}
              className="composer-menu-item"
            >
              <MenuItemIcon>
                <PhosphorIcon name="attach" />
              </MenuItemIcon>
              <strong>Attach files</strong>
            </MenuItem>
          )}
          {onTranscription && (
            <MenuItem
              value="transcribe"
              className="composer-menu-item"
              disabled={attachments?.disabled}
            >
              <MenuItemIcon>
                <PhosphorIcon name="mic" />
              </MenuItemIcon>
              <strong>Transcribe audio</strong>
            </MenuItem>
          )}
          {onBrowserTask && (
            <MenuItem
              value="browser"
              label="Use a browser"
              className="composer-menu-item"
            >
              <MenuItemIcon>
                <PhosphorIcon name="globe" />
              </MenuItemIcon>
              <strong>Use a browser</strong>
            </MenuItem>
          )}
          {commands && (
            <MenuItem
              value="commands"
              label="Commands"
              aria-description={
                commands.disabled ? undefined : 'Or type / in the message'
              }
              title={commands.disabled ? undefined : 'Or type / in the message'}
              disabled={commands.disabled}
              className="composer-menu-item"
            >
              <MenuItemIcon>
                <PhosphorIcon name="terminal" />
              </MenuItemIcon>
              <span>
                <strong>Commands</strong>
                {commands.disabled && (
                  <small>Start from an empty message</small>
                )}
              </span>
            </MenuItem>
          )}
        </MenuContent>
      </Menu>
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
