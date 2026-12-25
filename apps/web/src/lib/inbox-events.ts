/** Page-wide signals between the chat and the header's Inbox, which live in
 *  separate trees. */
const OPEN = 'anima:open-inbox';
const REVIEWS_CHANGED = 'anima:learning-reviews-changed';

function listen(name: string, handler: (event: Event) => void): () => void {
  window.addEventListener(name, handler);
  return () => window.removeEventListener(name, handler);
}

export const openInbox = () => window.dispatchEvent(new Event(OPEN));
export const onOpenInbox = (handler: () => void) => listen(OPEN, handler);

/** A review or one of its lessons settled: whoever shows them reads again.
 *  `from` names a teller that has the change already, so it does not. */
export const learningReviewsChanged = (from?: object) =>
  window.dispatchEvent(new CustomEvent(REVIEWS_CHANGED, { detail: from }));
export const onLearningReviewsChanged = (handler: () => void, self?: object) =>
  listen(REVIEWS_CHANGED, (event) => {
    if (!self || (event as CustomEvent).detail !== self) handler();
  });
