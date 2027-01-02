const OPEN = 'anima:open-inbox';
const REVIEWS_CHANGED = 'anima:learning-reviews-changed';

function listen(name: string, handler: (event: Event) => void): () => void {
  window.addEventListener(name, handler);
  return () => window.removeEventListener(name, handler);
}

export const openInbox = () => window.dispatchEvent(new Event(OPEN));
export const onOpenInbox = (handler: () => void) => listen(OPEN, handler);

let reviewsRevision = 0;
export const learningReviewsRevision = () => reviewsRevision;
export const learningReviewsChanged = (from?: object) => {
  reviewsRevision += 1;
  window.dispatchEvent(new CustomEvent(REVIEWS_CHANGED, { detail: from }));
};
export const onLearningReviewsChanged = (handler: () => void, self?: object) =>
  listen(REVIEWS_CHANGED, (event) => {
    if (!self || (event as CustomEvent).detail !== self) handler();
  });
