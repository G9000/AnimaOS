import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProviderCatalog } from '@animaos/sdk';
import { daemon, type DaemonProvider } from '../lib/daemon-api';
import { isLocalProvider } from '../lib/model-catalog';
import { limitExpiry, useCatalogClock } from './useCatalogClock';
import { useLatest } from './useLatest';
import { useRenderScope } from './useRenderScope';

interface Listing {
  scope: object;
  rows: ProviderCatalog[];
  error?: string;
  failedProvider?: string;
}

function asOf(row: ProviderCatalog, now: number): ProviderCatalog {
  const expired = row.expiresAtMs !== null && row.expiresAtMs <= now;
  return {
    ...row,
    state: expired ? 'stale' : row.state,
    limits: row.limits.filter((limit) => now < limitExpiry(limit)),
  };
}

export function useProviderCatalog(
  providers: readonly DaemonProvider[] | null,
  enabled: boolean,
  owner: string,
) {
  const scope = useRenderScope(providers, enabled, owner);
  const latest = useLatest(scope);
  const [listing, setListing] = useState<Listing | null>(null);
  const [refreshing, setRefreshing] = useState<{
    scope: object;
    id: string;
  } | null>(null);
  const active = useRef<AbortController | null>(null);
  const request = useCallback(
    (id?: string) => {
      if (!enabled || !providers || latest.current !== scope)
        return Promise.resolve();
      active.current?.abort();
      const controller = new AbortController();
      active.current = controller;
      const current = () =>
        latest.current === scope && !controller.signal.aborted;
      const options = { signal: controller.signal };
      const read = id
        ? daemon.providerCatalog.refresh(id, options).then((row) => {
            if (row.id !== id) throw new Error('Unexpected provider');
            return [row];
          })
        : daemon.providerCatalog
            .list(options)
            .then((snapshot) => snapshot.providers);
      return read
        .then((rows) => {
          if (!current()) return;
          setListing((previous) => ({
            scope,
            rows:
              id && previous?.scope === scope
                ? [...previous.rows.filter((row) => row.id !== id), ...rows]
                : rows,
          }));
        })
        .catch(() => {
          if (!current()) return;
          setListing((previous) => ({
            scope,
            rows:
              id && previous?.scope === scope
                ? previous.rows.filter((row) => row.id !== id)
                : [],
            failedProvider: id,
            error:
              'Could not read the model catalog. Check the connection to Anima and retry.',
          }));
        })
        .finally(() => {
          if (current()) {
            setRefreshing(null);
            active.current = null;
          }
        });
    },
    [enabled, providers, latest, scope],
  );

  useEffect(() => {
    void request();
    return () => active.current?.abort();
  }, [request]);

  const result = listing?.scope === scope ? listing : null;
  const now = useCatalogClock(
    result?.rows.flatMap((row) => [
      row.expiresAtMs ?? 0,
      ...row.limits.map(limitExpiry),
    ]) ?? [],
  );

  const annotated =
    providers?.map((provider) => {
      const row = result?.rows.find((item) => item.id === provider.id);
      if (!row) return provider;
      const catalog = asOf(row, now);
      return {
        ...provider,
        catalog,
        configured: isLocalProvider(provider.id)
          ? catalog.state === 'ready'
          : provider.configured &&
            !['resting', 'not_configured', 'auth'].includes(catalog.state),
      };
    }) ?? null;
  function refresh(id?: string) {
    if (!enabled || !providers || latest.current !== scope)
      return Promise.resolve();
    setRefreshing({ scope, id: id ?? '' });
    return request(id);
  }
  return {
    providers: annotated,
    busy:
      refreshing?.scope === scope
        ? refreshing.id
        : enabled && providers && !result
          ? ''
          : null,
    error: (id: string) =>
      result?.failedProvider && result.failedProvider !== id
        ? undefined
        : result?.error,
    reload: () => refresh(),
    refresh,
  };
}
