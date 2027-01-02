import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useDeadlineClock, useIntervalClock } from './useClock';

const START = 1_000_000;

beforeEach(() => vi.useFakeTimers({ now: START }));
afterEach(() => vi.useRealTimers());

const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

it('moves on at each interval and stops when paused or closed', () => {
  const clock = renderHook(({ every }) => useIntervalClock(every), {
    initialProps: { every: 1_000 as number | null },
  });
  expect(clock.result.current).toBe(START);
  advance(2_500);
  expect(clock.result.current).toBe(START + 2_000);

  clock.rerender({ every: null });
  expect(vi.getTimerCount()).toBe(0);

  clock.rerender({ every: 1_000 });
  expect(vi.getTimerCount()).toBe(1);
  clock.unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it('catches up at once when it starts again after a long pause', () => {
  const clock = renderHook(({ every }) => useIntervalClock(every), {
    initialProps: { every: null as number | null },
  });
  advance(60_000);
  expect(clock.result.current).toBe(START);
  clock.rerender({ every: 250 });
  expect(clock.result.current).toBe(START + 60_000);
});

it('wakes at each deadline in turn, then rests', () => {
  const { result } = renderHook(() =>
    useDeadlineClock([START + 5_000, START + 1_000, Infinity, START - 1]),
  );
  advance(999);
  expect(result.current).toBe(START);
  advance(1);
  expect(result.current).toBe(START + 1_000);
  advance(4_000);
  expect(result.current).toBe(START + 5_000);
  expect(vi.getTimerCount()).toBe(0);
});

it('waits for a deadline beyond the longest browser timer', () => {
  const month = 30 * 24 * 60 * 60 * 1_000;
  const { result } = renderHook(() => useDeadlineClock([START + month]));
  advance(month - 1);
  expect(result.current).toBeLessThan(START + month);
  advance(1);
  expect(result.current).toBe(START + month);
});

it('redraws nothing when it opens before any deadline', () => {
  let renders = 0;
  renderHook(() => {
    renders += 1;
    return useDeadlineClock([START + 5_000]);
  });
  expect(renders).toBe(1);
});
