import { useLayoutEffect, useRef } from 'react';

/** Keep cropped labels out of the gap next to fixed controls. Rows stay in
 * the layout and tab order so keyboard navigation can scroll them into view. */
export function useListEdges(selector: string) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root || typeof IntersectionObserver === 'undefined') return;
    const threshold = 0.96;
    const rows = new IntersectionObserver(
      (entries) => {
        // In a very short list even the middle row can be partially visible.
        const maxHeight = root.clientHeight / 2;
        for (const entry of entries) {
          const fits = entry.boundingClientRect.height <= maxHeight;
          entry.target.toggleAttribute(
            'data-clipped',
            fits && entry.isIntersecting && entry.intersectionRatio < threshold,
          );
        }
      },
      { root, threshold: [0, threshold] },
    );
    const observeRows = () => {
      rows.disconnect();
      root.querySelectorAll(selector).forEach((row) => rows.observe(row));
    };
    observeRows();
    const changes = new MutationObserver(observeRows);
    changes.observe(root, { childList: true, subtree: true });
    return () => {
      changes.disconnect();
      rows.disconnect();
    };
  }, [selector]);
  return ref;
}
