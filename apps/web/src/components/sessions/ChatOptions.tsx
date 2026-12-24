import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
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
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open || keepOpen) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open, keepOpen]);

  // An action closes the panel; one that edits in place marks itself.
  const act = (event: ReactMouseEvent) => {
    const button = (event.target as Element).closest('button');
    if (!button || button.dataset.stays !== undefined) return;
    setOpen(false);
    trigger.current?.focus();
  };

  const options = (
    <div className="chat-options" ref={root}>
      <button
        ref={trigger}
        type="button"
        aria-label="Chat options"
        aria-expanded={open}
        title="Chat options"
        onClick={() => setOpen((value) => !value || keepOpen)}
      >
        <PhosphorIcon name="more" />
      </button>
      {open && (
        <div
          className="chat-options-panel"
          role="group"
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
