import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  DEFAULT_REPLY_PREFERENCES,
  saveReplyPreferences,
  useReplyPreferences,
} from './reply-preferences';

const key = 'anima.replyDisplay';

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.removeItem(key);
  window.dispatchEvent(new StorageEvent('storage', { key }));
});

it('applies only valid booleans and recovers from malformed or cleared storage', () => {
  localStorage.setItem(key, '{');
  const { result } = renderHook(useReplyPreferences);
  expect(result.current).toEqual(DEFAULT_REPLY_PREFERENCES);
  const replace = (value: string | null) =>
    act(() => {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
      window.dispatchEvent(
        new StorageEvent('storage', { key: value === null ? null : key }),
      );
    });
  replace('{"diagrams":false,"math":"yes","wrapCode":true,"other":true}');
  expect(result.current).toEqual({
    ...DEFAULT_REPLY_PREFERENCES,
    diagrams: false,
    wrapCode: true,
  });
  replace(null);
  expect(result.current).toEqual(DEFAULT_REPLY_PREFERENCES);
});

it('synchronizes viewers, retains other choices and works when storage is denied', () => {
  const first = renderHook(useReplyPreferences);
  const second = renderHook(useReplyPreferences);
  act(() => saveReplyPreferences({ math: false }));
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('Storage denied');
  });
  act(() => saveReplyPreferences({ lineNumbers: true }));
  const saved = {
    ...DEFAULT_REPLY_PREFERENCES,
    math: false,
    lineNumbers: true,
  };
  expect(first.result.current).toEqual(saved);
  expect(second.result.current).toEqual(saved);
  first.unmount();
  vi.restoreAllMocks();
  act(() => saveReplyPreferences({ wrapCode: true }));
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({
    ...saved,
    wrapCode: true,
  });
  expect(localStorage.getItem('anima.appearance')).toBeNull();
});

it('avoids synchronous storage reads on every streamed update', () => {
  const read = vi.spyOn(Storage.prototype, 'getItem');
  const { result, rerender } = renderHook(useReplyPreferences);
  const initial = result.current;
  read.mockClear();
  for (let i = 0; i < 100; i++) rerender();
  expect(result.current).toBe(initial);
  expect(read).not.toHaveBeenCalled();
  act(() => saveReplyPreferences({ wrapCode: true }));
  expect(result.current.wrapCode).toBe(true);
});
