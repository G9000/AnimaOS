// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('early access wave', () => {
  let wave;
  let draw;
  let intersect;
  let reduced;
  let hidden;

  beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.stubGlobal('document', document.implementation.createHTMLDocument());
    document.body.innerHTML = `
      <div class="wave" aria-hidden="true">
        <img alt=""><canvas></canvas>
      </div>`;
    wave = document.querySelector('.wave');
    hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({});
    reduced = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal('matchMedia', () => reduced);
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback) {
          this.callback = callback;
        }
        observe(target) {
          intersect = (isIntersecting) =>
            this.callback([{ target, isIntersecting }]);
        }
      },
    );
    draw = vi.fn();
    vi.stubGlobal('drawPhosphorVoice', draw);
    await import('./wave.js');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('draws only while visible and never starts a second animation loop', () => {
    expect(draw).not.toHaveBeenCalled();
    expect(wave.hasAttribute('data-live')).toBe(false);
    intersect(true);
    intersect(true);
    expect(draw).toHaveBeenCalledWith(wave.querySelector('canvas'), 0);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(1000);
    expect(draw.mock.calls.length).toBeGreaterThan(1);
    expect(draw.mock.calls.length).toBeLessThanOrEqual(23);
    intersect(false);
    expect(vi.getTimerCount()).toBe(0);
    intersect(true);
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(vi.getTimerCount()).toBe(0);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(vi.getTimerCount()).toBe(1);
  });

  it('resumes automatically without counting time spent offscreen', () => {
    intersect(true);
    vi.advanceTimersByTime(100);
    const elapsed = draw.mock.lastCall[1];
    intersect(false);
    vi.advanceTimersByTime(5000);
    expect(draw.mock.lastCall[1]).toBe(elapsed);
    expect(vi.getTimerCount()).toBe(0);
    intersect(true);
    expect(draw.mock.lastCall[1]).toBe(elapsed);
    vi.advanceTimersByTime(100);
    expect(draw.mock.lastCall[1]).toBeGreaterThan(elapsed);
    expect(draw.mock.lastCall[1]).toBeLessThanOrEqual(elapsed + 100);
  });

  it('switches between the still and live wave with the motion preference', () => {
    reduced.matches = true;
    intersect(true);
    expect(HTMLCanvasElement.prototype.getContext).not.toHaveBeenCalled();
    expect(wave.hasAttribute('data-live')).toBe(false);
    reduced.matches = false;
    reduced.dispatchEvent(new Event('change'));
    expect(wave.hasAttribute('data-live')).toBe(true);
    reduced.matches = true;
    reduced.dispatchEvent(new Event('change'));
    expect(wave.hasAttribute('data-live')).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the artwork visible when 2D canvas is unavailable', () => {
    HTMLCanvasElement.prototype.getContext.mockReturnValue(null);
    intersect(true);
    expect(draw).not.toHaveBeenCalled();
    expect(wave.hasAttribute('data-live')).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
