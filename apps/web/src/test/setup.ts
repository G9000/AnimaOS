import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// jsdom does not lay out popovers or implement the browser animation APIs.
if (typeof document !== 'undefined') {
  HTMLElement.prototype.showPopover ??= () => undefined;
  HTMLElement.prototype.hidePopover ??= () => undefined;
  Element.prototype.getAnimations ??= () => [];
  Element.prototype.scrollIntoView ??= () => undefined;
  Element.prototype.checkVisibility ??= () => true;
  document.elementFromPoint ??= () => null;
  document.elementsFromPoint ??= () => [];
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  const popovers = document.createElement('style');
  popovers.textContent = '[popover]:not([hidden]) { display: block !important }';
  document.head.append(popovers);
}

afterEach(() => {
  cleanup();
});
