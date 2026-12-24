import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createDaemonClient } from '@animaos/sdk';
import { ownerFetch } from '../lib/owner-fetch';
import { useConnectorLifetime } from './useConnectorLifetime';
import { useLatest } from './useLatest';
import { useResetOnChange } from './useResetOnChange';

export const connectorClient = createDaemonClient({
  baseUrl: '',
  fetch: ownerFetch,
}).connectors;

/** Whose connections a card reads, and whether it may change them. */
export const ConnectorContext = createContext({
  owner: '',
  online: true,
  epoch: 0,
  disabled: false,
});

// Reads and submitted writes belong to one owner/connection lifetime.
export function useConnectorService<T>(
  load: (explicit: boolean, current: () => boolean) => Promise<T>,
) {
  const context = useContext(ConnectorContext);
  const lifetime = useConnectorLifetime(
    context.owner,
    context.online,
    context.epoch,
  );
  const allowed = useLatest(!context.disabled);
  const loader = useLatest(load);
  const alive = useRef(false),
    generation = useRef({ value: 0 }),
    locked = useRef(false);
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  async function refresh(clearError = true, explicit = false, initial = false) {
    if (!lifetime.isCurrent(lifetime.token) || locked.current) return;
    const counter = generation.current;
    const current = ++counter.value;
    const valid = () =>
      alive.current &&
      current === counter.value &&
      lifetime.isCurrent(lifetime.token);
    if (!initial) setLoading(true);
    try {
      const next = await loader.current(explicit, valid);
      if (valid()) {
        setData(next);
        if (clearError) setError(null);
      }
    } catch {
      if (valid()) setError('Could not refresh this connection. Try again.');
    } finally {
      if (valid()) setLoading(false);
    }
  }
  useResetOnChange([lifetime.token], () => {
    setData(null);
    setError(null);
    setBusy(false);
    setLoading(context.online);
  });
  useLayoutEffect(() => {
    const counter = generation.current;
    alive.current = true;
    counter.value++;
    locked.current = false;
    if (!context.online)
      return () => {
        alive.current = false;
        counter.value++;
      };
    void refresh(true, false, true);
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') void refresh();
    }, 15000);
    return () => {
      alive.current = false;
      counter.value++;
      window.clearInterval(timer);
    };
    // Refresh captures this exact connection lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lifetime.token]);
  async function run<R>(
    action: () => Promise<R>,
    onSuccess?: (result: R) => void,
  ) {
    if (
      !lifetime.isCurrent(lifetime.token) ||
      !allowed.current ||
      locked.current ||
      !alive.current
    )
      return false;
    locked.current = true;
    const counter = generation.current;
    const submittedGeneration = ++counter.value;
    const current = () =>
      alive.current &&
      submittedGeneration === counter.value &&
      lifetime.isCurrent(lifetime.token);
    setBusy(true);
    setError(null);
    let success = false;
    try {
      const result = await action();
      success = true;
      if (current()) onSuccess?.(result);
    } catch (cause) {
      if (current())
        setError(
          cause instanceof Error &&
            cause.message ===
              'The provider returned an invalid authorization link.'
            ? cause.message
            : 'This action could not be completed. Refresh the connection before trying again.',
        );
    } finally {
      if (current()) {
        locked.current = false;
        await refresh(false);
        if (lifetime.isCurrent(lifetime.token)) setBusy(false);
      }
    }
    return success && lifetime.isCurrent(lifetime.token) && alive.current;
  }
  return {
    data,
    error,
    busy: busy || !context.online || context.disabled,
    loading,
    refresh,
    run,
  };
}
