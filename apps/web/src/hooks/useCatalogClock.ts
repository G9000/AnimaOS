import type { ProviderUsageLimit } from '@animaos/sdk';

export function limitExpiry(limit: ProviderUsageLimit): number {
  return Math.min(limit.observedAtMs + 300_000, limit.resetsAtMs ?? Infinity);
}

export { useDeadlineClock as useCatalogClock } from './useClock';
