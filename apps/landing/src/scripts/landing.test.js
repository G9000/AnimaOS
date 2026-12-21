// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function checkSelection(id) {
  const tab = document.getElementById(id);
  const panel = document.querySelector('[role="tabpanel"]:not([hidden])');
  expect(
    document.querySelectorAll('[role="tabpanel"]:not([hidden])'),
  ).toHaveLength(1);
  expect(document.querySelector('[aria-selected="true"]')).toBe(tab);
  expect(tab.tabIndex).toBe(0);
  expect(panel.id).toBe(tab.getAttribute('aria-controls'));
  expect(panel.getAttribute('aria-labelledby')).toBe(id);
}

describe('landing page examples', () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener() {},
    }));
    document.body.innerHTML = `
      <section class="examples">
        <div class="example-controls" hidden>
          <span id="position"></span>
          <button data-step="-1"></button><button data-step="1"></button>
        </div>
        <div class="example-tabs" hidden>
          <button id="first" aria-controls="case-0">First</button>
          <button id="second" aria-controls="case-1">Second</button>
          <button id="third" aria-controls="case-2">Third</button>
        </div>
        <div class="previews">
          <div class="preview" id="case-0"><textarea></textarea></div>
          <div class="preview" id="case-1"></div>
          <div class="preview" id="case-2"></div>
        </div>
      </section>`;
    await import('./landing.js');
  });

  afterEach(() => {
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  it('rotates through the example buttons and preserves an edited draft', () => {
    checkSelection('first');
    document.querySelector('textarea').value = 'My edited reply';
    document.querySelector('[data-step="-1"]').click();
    checkSelection('third');
    expect(document.getElementById('position').textContent).toBe('03 / 03');
    document.querySelector('[data-step="1"]').click();
    checkSelection('first');
    expect(document.querySelector('textarea').value).toBe('My edited reply');
  });

  it('keeps the tab, visible content and keyboard focus together', () => {
    document.getElementById('first').focus();
    for (const [key, id] of [
      ['ArrowDown', 'second'],
      ['End', 'third'],
      ['ArrowRight', 'first'],
      ['ArrowLeft', 'third'],
      ['ArrowUp', 'second'],
      ['Home', 'first'],
    ]) {
      document.activeElement.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true }),
      );
      checkSelection(id);
      expect(document.activeElement.id).toBe(id);
    }
  });

  it('leaves normal text editing and browser shortcuts alone', () => {
    const textarea = document.querySelector('textarea');
    const edit = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
    });
    const shortcut = new KeyboardEvent('keydown', {
      key: 'ArrowLeft',
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    expect(textarea.dispatchEvent(edit)).toBe(true);
    expect(document.getElementById('first').dispatchEvent(shortcut)).toBe(true);
    checkSelection('first');
  });
});
