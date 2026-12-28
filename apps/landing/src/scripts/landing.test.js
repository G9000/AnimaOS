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

function stage(id, ...choices) {
  const buttons = choices
    .map((next) => `<button data-next="${next}">${next}</button>`)
    .join('');
  return `<div data-stage="${id}" ${id === 'edit' ? '' : 'hidden'}>
    <p tabindex="-1">${id}</p>
    <div class="decision-buttons" hidden>${buttons}</div>
  </div>`;
}

function swipe(target) {
  for (const [type, clientX] of [
    ['pointerdown', 110],
    ['pointerup', 40],
  ]) {
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        pointerType: 'touch',
        pointerId: 1,
        isPrimary: true,
        clientX,
      }),
    );
  }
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
          <div class="preview" id="case-0">
            <div class="file-demo">
              <input type="checkbox" value="Willow Bend" disabled>
              <input type="checkbox" value="Stone Bridge" checked disabled>
              <input type="checkbox" value="North Lookout" disabled>
              <div class="file-controls" hidden><button>Reset stops</button></div>
              <output></output>
              <textarea></textarea>
            </div>
          </div>
          <div class="preview" id="case-1">
            <div class="approval-demo">
              ${stage('edit', 'check', 'declined')}
              ${stage('check', 'verified', 'unchecked')}
              ${stage('verified', 'edit')}
              ${stage('declined', 'edit')}
              ${stage('unchecked', 'edit')}
            </div>
          </div>
          <div class="preview" id="case-2">
            <div class="browser-demo">
              <label class="sailing-picker" hidden>
                <select><option>Weekdays</option><option>Weekends</option></select>
              </label>
              <div class="sailings"><time class="next" datetime="09:20"></time></div>
              <div class="sailings"><time class="next" datetime="09:40"></time></div>
              <output></output>
            </div>
          </div>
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

  it('compares the selected stops and resets them without erasing notes', () => {
    const demo = document.querySelector('.file-demo');
    const stops = demo.querySelectorAll('input');
    const result = demo.querySelector('output');
    const draft = demo.querySelector('textarea');
    draft.value = 'Check the new route.';
    expect(result.textContent).toBe(
      'Willow Bend and North Lookout are missing from route.txt.',
    );
    stops[0].click();
    expect(result.textContent).toBe('North Lookout is missing from route.txt.');
    stops[2].click();
    expect(result.textContent).toBe('Every stop in trail.csv is in route.txt.');
    stops[1].click();
    expect(result.textContent).toBe('Stone Bridge is missing from route.txt.');
    demo.querySelector('button').click();
    expect([...stops].map((stop) => stop.checked)).toEqual([
      false,
      true,
      false,
    ]);
    expect(draft.value).toBe('Check the new route.');
  });

  it.each([
    { outcome: 'declined', steps: ['declined', 'edit'] },
    { outcome: 'verified', steps: ['check', 'verified', 'edit'] },
    { outcome: 'unchecked', steps: ['check', 'unchecked', 'edit'] },
  ])('allows restarting after a $outcome result', ({ steps }) => {
    document.getElementById('second').click();
    const visible = '.approval-demo [data-stage]:not([hidden])';
    for (const target of steps) {
      const button = document.querySelector(
        `${visible} [data-next="${target}"]`,
      );
      expect(button.closest('[hidden]')).toBeNull();
      button.click();
      expect(document.querySelectorAll(visible)).toHaveLength(1);
      expect(document.querySelector(visible).dataset.stage).toBe(target);
      expect(document.activeElement).toBe(
        document.querySelector(`${visible} p`),
      );
    }
  });

  it('keeps the highlighted sailing and the answer in sync across tabs', () => {
    document.getElementById('third').click();
    const picker = document.querySelector('select');
    const result = document.querySelector('.browser-demo output');
    expect(result.textContent).toContain('09:20');
    picker.selectedIndex = 1;
    picker.dispatchEvent(new Event('change'));
    document.getElementById('first').click();
    document.getElementById('third').click();
    expect(result.textContent).toContain('weekends');
    expect(result.textContent).toContain('09:40');
    expect(
      document.querySelector('.sailings:not([hidden]) time').dateTime,
    ).toBe('09:40');
  });

  it('ignores swipes on controls and still lets visitors swipe the preview', () => {
    swipe(document.querySelector('.file-demo input'));
    checkSelection('first');
    swipe(document.getElementById('case-0'));
    checkSelection('second');
    expect(document.getElementById('position').textContent).toBe('02 / 03');
    swipe(document.querySelector('[data-next="check"]'));
    checkSelection('second');
    document.getElementById('third').click();
    swipe(document.querySelector('select'));
    checkSelection('third');
  });
});
