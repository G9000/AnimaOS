import { useCallback, useEffect, useRef, useState } from 'react';
import { StatusTooOldError } from '@animaos/sdk';
import { daemon } from '../lib/daemon-api';

export function useDaemonCompatibility({
  enabled,
  epoch,
}: {
  enabled: boolean;
  epoch: number;
}) {
  const [statusUnsupported, setStatusUnsupported] = useState(false);
  const generation = useRef(0);
  const check = useCallback(async () => {
    if (!enabled) return;
    const mine = ++generation.current;
    try {
      await daemon.status();
      if (mine === generation.current) setStatusUnsupported(false);
    } catch (error) {
      if (mine === generation.current && error instanceof StatusTooOldError)
        setStatusUnsupported(true);
    }
  }, [enabled]);
  useEffect(() => {
    // eslint-disable-next-line react/set-state-in-effect
    void check();
    return () => {
      generation.current += 1;
    };
  }, [check, epoch]);
  return { statusUnsupported, check };
}
