import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@ui-sdk/react/button';
import { useOptionsButton } from '../../hooks/useMenuButton';
import { useHeaderContextState } from '../../lib/header-context';
import { PhosphorIcon } from '../PhosphorIcon';

/** The open chat's own actions, behind one button in the top bar, so nothing
 *  stands between the bar and the messages. Outside the shell the button
 *  shows where it is rendered. */
export function ChatOptions({
  keepOpen = false,
  children,
}: {
  /** Stays open while the owner edits something in it. */
  keepOpen?: boolean;
  children: ReactNode;
}) {
  const header = useHeaderContextState();
  const { open, close, triggerProps, menuProps } = useOptionsButton(keepOpen);

  // An action closes the panel; one that edits in place marks itself.
  const act = (event: ReactMouseEvent) => {
    const button = (event.target as Element).closest('button');
    if (!button || button.dataset.stays !== undefined) return;
    close();
  };

  const options = (
    <div className="chat-options">
      <Button {...triggerProps} aria-label="Chat options" title="Chat options">
        <PhosphorIcon name="more" />
      </Button>
      {open && (
        <div
          {...menuProps}
          className="chat-options-panel"
          aria-label="Chat options"
          onClick={act}
        >
          {children}
        </div>
      )}
    </div>
  );
  if (!header) return options;
  return header.optionsSlot ? createPortal(options, header.optionsSlot) : null;
}
