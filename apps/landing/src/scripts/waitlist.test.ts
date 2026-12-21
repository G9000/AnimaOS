// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const track = vi.fn();

async function submitSignup(ok = true) {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok,
      json: async () => (ok ? {} : { error: 'Waitlist unavailable' }),
    }),
  );
  await import('./waitlist');
  document
    .getElementById('wl-form')!
    .dispatchEvent(new Event('submit', { cancelable: true }));
  await vi.waitFor(() => {
    expect(
      document.querySelector('.joined') || document.querySelector('.err'),
    ).not.toBeNull();
  });
}

describe('waitlist analytics', () => {
  beforeEach(() => {
    vi.resetModules();
    track.mockReset();
    localStorage.clear();
    document.body.innerHTML = `
      <div id="wl-slot"><form id="wl-form">
        <input id="wl-email" value="person@example.com">
        <input name="website" value="">
        <button id="wl-submit"></button><p id="wl-status"></p>
      </form></div>`;
    Object.assign(window, { umami: { track } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(window, 'umami');
  });

  it('records one signup event after the server accepts the signup', async () => {
    await submitSignup();
    expect(track).toHaveBeenCalledExactlyOnceWith('waitlist-signup');
    expect(document.querySelector('.joined')?.textContent).toContain(
      'person@example.com',
    );
  });

  it('does not record a signup when the server refuses it', async () => {
    await submitSignup(false);
    expect(track).not.toHaveBeenCalled();
  });

  it('keeps signup working when the tracker is unavailable', async () => {
    Reflect.deleteProperty(window, 'umami');
    await submitSignup();
    expect(document.querySelector('.joined')).not.toBeNull();
  });

  it.each(['throw', 'reject'])(
    'keeps signup successful when analytics fails: %s',
    async (failure) => {
      track.mockImplementation(() => {
        if (failure === 'throw') throw new Error('Analytics blocked');
        return Promise.reject(new Error('Analytics blocked'));
      });
      await submitSignup();
      expect(track).toHaveBeenCalledOnce();
      expect(document.querySelector('.err')).toBeNull();
    },
  );

  it('links the invalid field to the error and allows corrections', async () => {
    vi.stubGlobal('fetch', vi.fn());
    await import('./waitlist');
    const form = document.querySelector('form')!;
    const input = document.querySelector<HTMLInputElement>('#wl-email')!;
    input.value = 'mistyped';
    form.requestSubmit();

    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(input);
    expect(document.querySelector('#wl-status')!.textContent).toContain(
      'email address',
    );
    expect(fetch).not.toHaveBeenCalled();

    input.value = 'keyboard@example.com';
    input.dispatchEvent(new Event('input'));
    expect(input.hasAttribute('aria-invalid')).toBe(false);
    expect(document.querySelector('#wl-status')!.textContent).toBe('');
  });

  it('ignores repeat submissions while saving and re-enables the form after a failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true }) }),
    );
    await import('./waitlist');
    const form = document.querySelector('form')!;
    const input = document.querySelector<HTMLInputElement>('#wl-email')!;
    const submit = document.querySelector<HTMLButtonElement>('#wl-submit')!;
    form.requestSubmit();
    form.requestSubmit();
    expect(input.readOnly).toBe(true);
    expect(submit.disabled).toBe(true);
    await vi.waitFor(() => expect(submit.disabled).toBe(false));
    expect(input.readOnly).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('anima.waitlist')).toBeNull();
    form.requestSubmit();
    await vi.waitFor(() =>
      expect(document.querySelector('.joined')).not.toBeNull(),
    );
    expect(document.activeElement).toBe(document.querySelector('.joined'));
    expect(track).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('anima.waitlist')).toBe('person@example.com');
  });

  it('restores an existing signup without stealing focus or recording another event', async () => {
    localStorage.setItem('anima.waitlist', 'saved@example.com');
    await import('./waitlist');
    expect(document.querySelector('.joined')?.textContent).toContain(
      'saved@example.com',
    );
    expect(document.activeElement).toBe(document.body);
    document.querySelector<HTMLButtonElement>('.joined button')!.click();
    expect(localStorage.getItem('anima.waitlist')).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('#wl-email'));
    expect(
      document.querySelector<HTMLButtonElement>('#wl-submit')?.disabled,
    ).toBe(false);
    expect(track).not.toHaveBeenCalled();
  });
});
