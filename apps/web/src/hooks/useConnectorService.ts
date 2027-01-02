import {
  createContext,
  useCallback,
  useContext,
  useSyncExternalStore,
} from 'react';
import { createDaemonClient } from '@animaos/sdk';
import {
  createConnectorService,
  type LoadConnector,
} from '../lib/connector-service';
import { ownerFetch } from '../lib/owner-fetch';
import { useLatest } from './useLatest';
import { useScopedValue } from './useScopedValue';

export const connectorClient = createDaemonClient({
  baseUrl: '',
  fetch: ownerFetch,
}).connectors;

export const ConnectorContext = createContext({
  owner: '',
  online: true,
  epoch: 0,
  disabled: false,
});

export function useConnectorService<T>(load: LoadConnector<T>) {
  const { owner, online, epoch, disabled } = useContext(ConnectorContext);
  const allowed = useLatest(!disabled);
  const loader = useLatest(load);
  const service = useScopedValue(
    () => createConnectorService<T>(online),
    owner,
    online,
    epoch,
  );
  const subscribe = useCallback(
    (notify: () => void) =>
      service.subscribe(notify, (explicit, isCurrent) =>
        loader.current(explicit, isCurrent),
      ),
    [service, loader],
  );
  const { data, error, busy, loading } = useSyncExternalStore(
    subscribe,
    service.get,
  );
  return {
    data,
    error,
    busy: busy || !online || disabled,
    loading,
    refresh: service.refresh,
    run: async <R>(action: () => Promise<R>, onSuccess?: (result: R) => void) =>
      allowed.current && service.run(action, onSuccess),
  };
}
