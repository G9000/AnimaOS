import { useCallback, useMemo, useSyncExternalStore } from 'react';

import {
  createResource,
  type LoadResource,
  type NextRead,
} from '../lib/resource';

const notRead = () => undefined;

interface ResourceOptions<T, V> {
  enabled?: boolean;
  nextRead?: NextRead<T>;
  version?: V;
}

// Why: a new `load` is a different thing and starts empty, so keep its
// identity. A new `version` reads the same thing again.
function useStore<T, V>(
  load: LoadResource<T, V> | null,
  options: ResourceOptions<T, V>,
) {
  const { enabled = true, nextRead } = options;
  const version = options.version as V;
  const resource = useMemo(
    () => createResource(load, nextRead),
    [load, nextRead],
  );
  const subscribe = useCallback(
    (notify: () => void) =>
      enabled ? resource.subscribe(notify, version) : notRead,
    [enabled, resource, version],
  );
  return { enabled, resource, subscribe, version };
}

export function useResource<T, V = unknown>(
  load: LoadResource<T, V> | null,
  options: ResourceOptions<T, V> = {},
) {
  const { enabled, resource, subscribe, version } = useStore(load, options);
  const state = useSyncExternalStore(subscribe, resource.get);
  const waiting =
    load !== null && (state.loading || !Object.is(state.version, version));
  return {
    data: state.data,
    error: state.error,
    loading: enabled && waiting,
    reads: state.reads,
    isCurrent: resource.isCurrent,
    signal: resource.signal,
    refresh: resource.refresh,
    restart: resource.restart,
    setData: resource.setData,
    setError: resource.setError,
  };
}

// Why: this draws again only when the data itself changes, not for each read.
export function useResourceData<T, V = unknown>(
  load: LoadResource<T, V> | null,
  fallback: T,
  options: ResourceOptions<T, V> = {},
) {
  const { resource, subscribe } = useStore(load, options);
  const data = useSyncExternalStore(
    subscribe,
    () => resource.get().data ?? fallback,
  );
  return { data, refresh: resource.refresh };
}
