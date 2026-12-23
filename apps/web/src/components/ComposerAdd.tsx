import { useState, type RefObject } from 'react';
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuItemIcon,
  MenuTrigger,
} from '@ui-sdk/react/menu';
import { PhosphorIcon, type PhosphorIconName } from './PhosphorIcon';

/** One thing the owner can add or start from the composer. The + menu and
 *  the / list both show these, so they never drift apart. */
export interface ComposerAction {
  id: string;
  icon: PhosphorIconName;
  label: string;
  detail?: string;
  disabled?: boolean;
  onSelect(): void;
}

export function ComposerAdd({
  actions,
  anchor,
  attachments,
  fileInput,
}: {
  actions: readonly ComposerAction[];
  /** The box the menu lines up with. */
  anchor?: HTMLElement | null;
  attachments?: { disabled: boolean; onAdd(files: readonly File[]): void };
  fileInput: RefObject<HTMLInputElement | null>;
}) {
  const [room, setRoom] = useState<number>();
  if (!actions.length) return null;

  // The larger space beside the box, so the menu fits the side it opens on
  // and never covers the header.
  const measure = () => {
    if (!anchor) return;
    const box = anchor.getBoundingClientRect();
    const header =
      document.querySelector('.scenic-topbar')?.getBoundingClientRect()
        .bottom ?? 0;
    const height = window.visualViewport?.height ?? window.innerHeight;
    setRoom(Math.max(box.top - header, height - box.bottom - 12) - 8);
  };

  return (
    <div className="composer-add">
      <Menu
        modal={false}
        onOpenChange={(open) => {
          if (open) measure();
        }}
        onAction={(value) =>
          actions.find((action) => action.id === value)?.onSelect()
        }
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
          anchor={anchor ?? undefined}
          sideOffset={8}
          collisionPadding={12}
          style={room ? { maxHeight: Math.max(44, room) } : undefined}
        >
          {actions.map((action) => (
            <MenuItem
              key={action.id}
              value={action.id}
              label={action.label}
              aria-label={action.label}
              aria-description={action.detail}
              disabled={action.disabled}
              className="composer-menu-item"
            >
              <MenuItemIcon>
                <PhosphorIcon name={action.icon} />
              </MenuItemIcon>
              {/* ui-sdk names an item by its text, so CSS draws the detail. */}
              <span data-detail={action.detail}>
                <strong>{action.label}</strong>
              </span>
            </MenuItem>
          ))}
        </MenuContent>
      </Menu>
      {attachments && (
        <input
          ref={fileInput}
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
