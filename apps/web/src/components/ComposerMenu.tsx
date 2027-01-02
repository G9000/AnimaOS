import { useCallback, type ReactNode } from 'react';
import type { useMenuButton } from '../hooks/useMenuButton';

function keepPlaced(element: HTMLElement) {
  const anchor = element.parentElement;
  const view = anchor?.closest('.studio-view');
  if (!anchor || !view) return;
  const place = () => {
    const bounds = view.getBoundingClientRect();
    const button = anchor.getBoundingClientRect();
    const bar = document
      .querySelector('.scenic-topbar')
      ?.getBoundingClientRect().bottom;
    const above = button.top - Math.max(bounds.top, bar ?? 0);
    const below = bounds.bottom - button.bottom;
    element.toggleAttribute('data-below', below > above);
    element.style.setProperty('--menu-space', `${Math.max(0, above, below)}px`);
  };
  place();
  if (typeof ResizeObserver === 'undefined') return;
  const observer = new ResizeObserver(place);
  observer.observe(view);
  observer.observe(anchor);
  const composer = anchor.closest('.studio-composer');
  if (composer) observer.observe(composer);
  return () => observer.disconnect();
}

export function ComposerMenu({
  menu,
  children,
}: {
  menu: ReturnType<typeof useMenuButton>['menuProps'];
  children: ReactNode;
}) {
  const { ref: openMenu } = menu;
  const attach = useCallback(
    (element: HTMLDivElement) => {
      const release = keepPlaced(element);
      const closeMenu = openMenu(element);
      return () => {
        release?.();
        closeMenu();
      };
    },
    [openMenu],
  );

  return (
    <div {...menu} ref={attach} className="composer-menu">
      {children}
    </div>
  );
}
