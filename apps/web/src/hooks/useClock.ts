import { useCallback, useState, useSyncExternalStore } from 'react';

const LONGEST_TIMER_MS = 2_147_483_647;

function createClock() {
  let now = Date.now();
  return {
    read: () => now,
    run(notify: () => void, nextTick: (now: number) => number) {
      let timer: number | undefined;
      const schedule = () => {
        const wait = nextTick(now) - Date.now();
        if (wait === Infinity) return;
        timer = window.setTimeout(
          tick,
          Math.min(LONGEST_TIMER_MS, Math.max(0, wait)),
        );
      };
      const tick = () => {
        now = Date.now();
        notify();
        schedule();
      };
      if (nextTick(now) <= Date.now()) now = Date.now();
      schedule();
      return () => window.clearTimeout(timer);
    },
  };
}

export function useIntervalClock(everyMs: number | null): number {
  const [clock] = useState(createClock);
  const subscribe = useCallback(
    (notify: () => void) =>
      everyMs === null
        ? () => undefined
        : clock.run(notify, (now) => now + everyMs),
    [clock, everyMs],
  );
  return useSyncExternalStore(subscribe, clock.read);
}

export function useDeadlineClock(deadlines: readonly number[]): number {
  const [clock] = useState(createClock);
  const key = JSON.stringify(deadlines.filter(Number.isFinite));
  const subscribe = useCallback(
    (notify: () => void) => {
      const times = JSON.parse(key) as number[];
      return clock.run(notify, (now) =>
        Math.min(...times.filter((time) => time > now)),
      );
    },
    [clock, key],
  );
  return useSyncExternalStore(subscribe, clock.read);
}
