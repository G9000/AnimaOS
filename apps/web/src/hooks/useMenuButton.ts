import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react';

function choices(menu: HTMLDivElement | null, role: 'menu' | 'group') {
  const selector =
    role === 'menu'
      ? 'button:enabled'
      : 'button:enabled:not(details:not([open]) *), details > summary';
  return Array.from(menu?.querySelectorAll<HTMLElement>(selector) ?? []);
}

/** A menu of buttons beside its trigger. Tab leaves the whole menu, arrows
 * navigate within it, and a selection or Escape returns to the opener. */
export function useMenuButton(
  triggerRef?: RefObject<HTMLButtonElement | null>,
) {
  return useButtonPanel('menu', false, triggerRef);
}

/** A group can also contain disclosures and fields, so retain native Tab and editing keys. */
export function useOptionsButton(keepOpen: boolean) {
  return useButtonPanel('group', keepOpen);
}

function useButtonPanel(
  role: 'menu' | 'group',
  keepOpen: boolean,
  triggerRef?: RefObject<HTMLButtonElement | null>,
) {
  const ownTrigger = useRef<HTMLButtonElement>(null);
  const trigger = triggerRef ?? ownTrigger;
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const [start, setStart] = useState<'first' | 'last' | null>(null);
  const open = start !== null;

  const close = useCallback(() => {
    setStart(null);
    trigger.current?.focus();
  }, [trigger]);

  useLayoutEffect(() => {
    if (!start || keepOpen) return;
    choices(menu.current, role)
      .at(start === 'first' ? 0 : -1)
      ?.focus();
    const outside = (event: Event) => {
      if (!trigger.current?.parentElement?.contains(event.target as Node))
        setStart(null);
    };
    // A file picker or a disabled item can leave focus outside the menu.
    // Dismiss this layer before Escape reaches a parent dialog.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    document.addEventListener('keydown', escape, true);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('keydown', escape, true);
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [start, trigger, close, role, keepOpen]);

  const onKeyDown = (event: ReactKeyboardEvent) => {
    const { key } = event;
    if (
      keepOpen ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.nativeEvent.isComposing
    )
      return;
    if (
      role === 'group' &&
      !(event.target as Element).matches('button, summary')
    )
      return;
    if (!open) {
      if (key !== 'ArrowDown' && key !== 'ArrowUp') return;
      event.preventDefault();
      setStart(key === 'ArrowUp' ? 'last' : 'first');
      return;
    }
    if (key === 'Tab' && role === 'menu') {
      close();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) return;
    event.preventDefault();
    const items = choices(menu.current, role);
    const index = items.findIndex((item) => item === document.activeElement);
    if (key === 'Home') items[0]?.focus();
    if (key === 'End') items.at(-1)?.focus();
    if (key === 'ArrowDown') (items[index + 1] ?? items[0])?.focus();
    if (key === 'ArrowUp') (items[index - 1] ?? items.at(-1))?.focus();
  };

  return {
    open,
    close,
    triggerProps: {
      ref: trigger,
      'aria-haspopup': role === 'menu' ? role : undefined,
      'aria-expanded': open,
      'aria-controls': open ? id : undefined,
      onClick: () => setStart(open && !keepOpen ? null : 'first'),
      onKeyDown,
    },
    menuProps: { ref: menu, role, id, onKeyDown },
  };
}
