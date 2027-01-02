import { useCallback, useEffect, useRef, useState } from 'react';
import type { DaemonStatus } from '@animaos/sdk';

import { daemon } from '../lib/daemon-api';
import { STATUS_POLL_MS, statusErrorMessage } from '../lib/status';

export interface StatusOptions {
  enabled: boolean;
  epoch: number;
}

export interface StatusView {
  status: DaemonStatus | null;
  loaded: boolean;
  error: string | null;
  errorStatus: number | null;
  refresh: () => void;
}

export function useStatus({ enabled, epoch }: StatusOptions): StatusView {
  const [status, setStatus] = useState<DaemonStatus | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [failure, setFailure] = useState<{
    message: string;
    status: number | null;
  } | null>(null);
  const sequence = useRef(0);
  const unmounted = useRef(false);
  const stopped = useRef(false);

  const load = useCallback(async () => {
    const mine = ++sequence.current;
    try {
      const next = await daemon.status();
      if (unmounted.current || mine !== sequence.current) return;
      stopped.current = false;
      setStatus((previous) =>
        previous && JSON.stringify(previous) === JSON.stringify(next)
          ? previous
          : next,
      );
      setFailure(null);
    } catch (error) {
      if (unmounted.current || mine !== sequence.current) return;
      const failed = statusErrorMessage(error);
      // Why: an older daemon will not gain this route while the page is open.
      stopped.current = failed.status === 404;
      setFailure(failed);
    }
    setLoaded(true);
  }, []);

  useEffect(() => {
    unmounted.current = false;
    return () => {
      unmounted.current = true;
    };
  }, []);

  useEffect(() => {
    if (!enabled) return;
    stopped.current = false;
    // eslint-disable-next-line react/set-state-in-effect
    void load();
    const timer = setInterval(() => {
      if (!stopped.current) void load();
    }, STATUS_POLL_MS);
    return () => clearInterval(timer);
  }, [enabled, epoch, load]);

  const refresh = useCallback(() => {
    void load();
  }, [load]);

  return {
    status,
    loaded,
    error: failure?.message ?? null,
    errorStatus: failure?.status ?? null,
    refresh,
  };
}
