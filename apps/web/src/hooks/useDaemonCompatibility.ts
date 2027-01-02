import { StatusTooOldError } from '@animaos/sdk';
import { daemon } from '../lib/daemon-api';
import { useResourceData } from './useResource';

async function readUnsupported(
  _signal: AbortSignal,
  current: () => boolean | undefined,
) {
  try {
    await daemon.status();
    return false;
  } catch (error) {
    return error instanceof StatusTooOldError || (current() ?? false);
  }
}

export function useDaemonCompatibility({
  enabled,
  epoch,
}: {
  enabled: boolean;
  epoch: number;
}) {
  const { data: statusUnsupported, refresh: check } = useResourceData(
    readUnsupported,
    false,
    { enabled, version: epoch },
  );
  return { statusUnsupported, check };
}
