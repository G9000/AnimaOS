// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('landing hero', () => {
  let intersect;
  let reduced;
  let frame;
  let message;
  let stage;
  let card;
  let toggle;
  const second = 'Scout found three hotels.';
  const current = () => message.querySelector('[data-current]');
  const shown = () => current().firstElementChild.textContent;
  const first = 'Still on the Lisbon plan.';

  beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers();
    document.body.innerHTML = `
      <section class="hero">
        <canvas id="field"></canvas>
        <div class="stage">
          <div class="drag"></div>
        </div>
        <div class="hero-preview drag">
          <button class="preview-toggle" aria-label="Pause preview" hidden><img alt=""></button>
          <div id="pv">
            <p data-current><span>${first}</span><span class="pending"></span></p>
            <p><span>${second}</span><span class="pending"></span></p>
          </div>
        </div>
      </section>`;
    stage = document.querySelector('.stage');
    card = document.querySelector('.hero-preview');
    card.setPointerCapture = vi.fn();
    toggle = card.querySelector('button');
    frame = document.querySelector('.drag');
    frame.setPointerCapture = vi.fn();
    message = document.querySelector('#pv');
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    reduced = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal('matchMedia', (query) =>
      query.includes('reduced-motion')
        ? reduced
        : { matches: false, addEventListener() {} },
    );
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        targets = new Set();
        constructor(observe) {
          intersect = (isIntersecting, element) =>
            observe(
              [...this.targets]
                .filter((target) => !element || target === element)
                .map((target) => ({
                  isIntersecting,
                  target,
                })),
            );
        }
        observe(target) {
          this.targets.add(target);
        }
      },
    );
    await import('./hero.js');
  });

  afterEach(() => {
    document.body.replaceChildren();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function pointer(type, id, x = 20, y = 50) {
    frame.dispatchEvent(
      new PointerEvent(type, {
        pointerId: id,
        button: 0,
        clientX: x,
        clientY: y,
      }),
    );
  }

  it.each(['pointerup', 'pointercancel', 'lostpointercapture'])(
    'tilts the dragged window and returns it on %s',
    (event) => {
      pointer('pointerdown', 1);
      pointer('pointermove', 2, 100, 150);
      expect(frame.style.translate).toBe('');
      pointer('pointermove', 1, 100, 150);
      expect(frame.style.translate).toBe('80px 100px');
      expect(frame.style.rotate).toBe('8deg');
      pointer(event, 1);
      expect(frame.style.translate).toBe('');
      expect(frame.style.rotate).toBe('');
      expect(frame.classList.contains('dragging')).toBe(false);
    },
  );

  it('reserves every word and cycles the original messages without WebGL', () => {
    intersect(true);
    expect(shown()).toBe('S');
    expect(current().textContent).toBe(first);
    vi.advanceTimersByTime(2000);
    expect(shown()).toBe(first);
    vi.advanceTimersByTime(3000);
    expect(shown()).toMatch(/^Scout/);
    expect(current().textContent).toBe(second);
    vi.advanceTimersByTime(5000);
    expect(shown()).toBe(first);
    expect(message.querySelectorAll('[data-current]')).toHaveLength(1);
  });

  it('pauses on the selected character and continues without starting a drag', () => {
    intersect(true);
    vi.advanceTimersByTime(170);
    const before = shown();
    toggle.querySelector('img').dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        pointerId: 1,
        button: 0,
      }),
    );
    expect(card.setPointerCapture).not.toHaveBeenCalled();
    toggle.click();
    expect(toggle.getAttribute('aria-label')).toBe('Play preview');
    intersect(false);
    intersect(true);
    vi.advanceTimersByTime(8000);
    expect(shown()).toBe(before);
    toggle.click();
    expect(toggle.getAttribute('aria-label')).toBe('Pause preview');
    expect(shown()).toBe(first.slice(0, before.length + 1));
    expect(vi.getTimerCount()).toBe(1);
  });

  it('waits for the text to enter the viewport and leaves no timers offscreen', () => {
    intersect(true, stage);
    intersect(true, card);
    expect(vi.getTimerCount()).toBe(0);
    intersect(true, message);
    expect(shown()).toBe('S');
    intersect(false, stage);
    expect(shown()).toBe('S');
    vi.advanceTimersByTime(180);
    const before = shown();
    intersect(false, message);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(10000);
    expect(shown()).toBe(before);
    intersect(true, message);
    expect(shown()).toBe(first.slice(0, before.length + 1));
  });

  it('keeps a complete message with reduced motion and no playback controls', () => {
    reduced.matches = true;
    intersect(true);
    expect(HTMLCanvasElement.prototype.getContext).not.toHaveBeenCalled();
    expect(shown()).toBe(first);
    expect(toggle.hidden).toBe(true);
    reduced.matches = false;
    reduced.dispatchEvent(new Event('change'));
    expect(shown()).toBe('S');
    expect(toggle.hidden).toBe(false);
    vi.advanceTimersByTime(5000);
    reduced.matches = true;
    reduced.dispatchEvent(new Event('change'));
    expect(shown()).toBe(second);
    expect(toggle.hidden).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
