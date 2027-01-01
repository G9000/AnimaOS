import type { SecondOpinionSettings } from './daemon-api';

/** The tool an agent calls before a reply worth checking. */
export const OFFER_SECOND_OPINION = 'offer_second_opinion';

const CHANGED = 'anima:second-opinion';

/** Tells every open view in this tab what was just saved. */
export function announceSecondOpinion(settings: SecondOpinionSettings): void {
  window.dispatchEvent(new CustomEvent(CHANGED, { detail: settings }));
}

export function onSecondOpinionChange(
  listener: (settings: SecondOpinionSettings) => void,
): () => void {
  const handle = (event: Event) =>
    listener((event as CustomEvent<SecondOpinionSettings>).detail);
  window.addEventListener(CHANGED, handle);
  return () => window.removeEventListener(CHANGED, handle);
}
