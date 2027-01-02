import { useCallback } from 'react';
import type { DaemonStatus } from '@animaos/sdk';

import { daemon } from '../lib/daemon-api';
import type { ResourceState } from '../lib/resource';
import { STATUS_POLL_MS, statusErrorMessage } from '../lib/status';
import { useResourceData } from './useResource';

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

interface StatusRead {
  status: DaemonStatus | null;
  loaded: boolean;
  failure: { message: string; status: number | null } | null;
}

const NOT_READ: StatusRead = { status: null, loaded: false, failure: null };

async function readStatus(
  _signal: AbortSignal,
  current: () => StatusRead | undefined,
): Promise<StatusRead> {
  const shown = current() ?? NOT_READ;
  try {
    const next = await daemon.status();
    const same = JSON.stringify(shown.status) === JSON.stringify(next);
    return same && shown.failure === null
      ? shown
      : {
          status: same ? shown.status : next,
          loaded: true,
          failure: null,
        };
  } catch (error) {
    return { ...shown, loaded: true, failure: statusErrorMessage(error) };
  }
}

// Why: an older daemon will not gain this route while the page is open.
const nextRead = ({ data }: ResourceState<StatusRead>) =>
  data?.failure?.status === 404 ? null : STATUS_POLL_MS;

export function useStatus({ enabled, epoch }: StatusOptions): StatusView {
  const {
    data: { status, loaded, failure },
    refresh: load,
  } = useResourceData(readStatus, NOT_READ, {
    enabled,
    nextRead,
    version: epoch,
  });
  const refresh = useCallback(() => void load(), [load]);

  return {
    status,
    loaded,
    error: failure?.message ?? null,
    errorStatus: failure?.status ?? null,
    refresh,
  };
}
