import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@ui-sdk/react/button';
import { useOptionsButton } from '../../hooks/useMenuButton';
import { useHeaderContextState } from '../../lib/header-context';
import { PhosphorIcon } from '../PhosphorIcon';

export function ChatOptions({
  keepOpen = false,
  children,
}: {
  keepOpen?: boolean;
  children: ReactNode;
}) {
  const header = useHeaderContextState();
  const { open, close, triggerProps, menuProps } = useOptionsButton(keepOpen);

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
