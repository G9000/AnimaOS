export function focusOnMount(element: HTMLElement | null) {
  element?.focus();
}

export function borrowFocus(element: HTMLElement | null) {
  const previous = document.activeElement;
  element?.focus();
  return () => {
    if (previous instanceof HTMLElement && previous.isConnected)
      previous.focus();
  };
}

// Why: jsdom has no scrollIntoView.
export function revealNearest(element: HTMLElement | null) {
  element?.scrollIntoView?.({ block: 'nearest' });
}
