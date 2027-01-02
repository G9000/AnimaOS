import { useCallback, useRef } from 'react';

// Why: rows keep their place and tab order
// so keyboard users can scroll to them.
export function useListEdges(selector: string) {
  const ref = useRef<HTMLDivElement>(null);
  const attach = useCallback(
    (root: HTMLDivElement) => {
      ref.current = root;
      const detach = () => {
        ref.current = null;
      };
      if (typeof IntersectionObserver === 'undefined') return detach;
      const threshold = 0.96;
      const rows = new IntersectionObserver(
        (entries) => {
          // Why: in a very short list even the middle row can be partly visible.
          const maxHeight = root.clientHeight / 2;
          for (const entry of entries) {
            const fits = entry.boundingClientRect.height <= maxHeight;
            entry.target.toggleAttribute(
              'data-clipped',
              fits &&
                entry.isIntersecting &&
                entry.intersectionRatio < threshold,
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
        detach();
        changes.disconnect();
        rows.disconnect();
      };
    },
    [selector],
  );
  return [ref, attach] as const;
}
