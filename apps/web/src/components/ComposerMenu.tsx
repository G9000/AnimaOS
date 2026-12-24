import { useLayoutEffect, type ReactNode } from 'react';
import type { useMenuButton } from '../hooks/useMenuButton';

/** Measure before the menu button focuses an item. The writing line can be
 * near the top of a new chat or at the bottom of an existing one. */
export function ComposerMenu({
  menu,
  children,
}: {
  menu: ReturnType<typeof useMenuButton>['menuProps'];
  children: ReactNode;
}) {
  const { ref } = menu;
  useLayoutEffect(() => {
    const element = ref.current;
    const anchor = element?.parentElement;
    const view = anchor?.closest('.studio-view');
    if (!element || !anchor || !view) return;
    const place = () => {
      const bounds = view.getBoundingClientRect();
      const button = anchor.getBoundingClientRect();
      // In a chat the view runs up behind the top bar.
      const bar = document
        .querySelector('.scenic-topbar')
        ?.getBoundingClientRect().bottom;
      const above = button.top - Math.max(bounds.top, bar ?? 0);
      const below = bounds.bottom - button.bottom;
      element.toggleAttribute('data-below', below > above);
      element.style.setProperty(
        '--menu-space',
        `${Math.max(0, above, below)}px`,
      );
    };
    place();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(place);
    observer.observe(view);
    observer.observe(anchor);
    const composer = anchor.closest('.studio-composer');
    if (composer) observer.observe(composer);
    return () => observer.disconnect();
  }, [ref]);

  return (
    <div {...menu} className="composer-menu">
      {children}
    </div>
  );
}
