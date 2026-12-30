import { useEffect, useMemo, useState } from 'react';
import type { ProviderUsageLimit } from '@animaos/sdk';

export function limitExpiry(limit: ProviderUsageLimit): number {
  return Math.min(limit.observedAtMs + 300_000, limit.resetsAtMs ?? Infinity);
}

/** Expire received observations without polling or contacting providers. */
export function useCatalogClock(deadlines: number[]): number {
  const [now, setNow] = useState(Date.now);
  const next = useMemo(
    () => Math.min(...deadlines.filter((time) => time > now)),
    [deadlines, now],
  );
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.min(2_147_483_647, Math.max(0, next - Math.max(now, Date.now()))),
    );
    return () => window.clearTimeout(timer);
  }, [next, now]);
  return now;
}
