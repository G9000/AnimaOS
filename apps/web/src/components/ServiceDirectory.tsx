import { createContext, useCallback, useMemo, useState } from 'react';

export interface ServiceEntry {
  id: string;
  group: string;
  title: string;
  status: string;
}

export interface ServiceDirectory {
  entries: readonly ServiceEntry[];
  report(entry: ServiceEntry): void;
  forget(id: string): void;
}

export const ServiceDirectoryContext = createContext<ServiceDirectory | null>(
  null,
);

export function useServiceDirectory(): ServiceDirectory {
  const [entries, setEntries] = useState<Record<string, ServiceEntry>>({});
  const report = useCallback((entry: ServiceEntry) => {
    setEntries((current) => {
      const known = current[entry.id];
      if (
        known &&
        known.title === entry.title &&
        known.group === entry.group &&
        known.status === entry.status
      )
        return current;
      return { ...current, [entry.id]: entry };
    });
  }, []);
  const forget = useCallback((id: string) => {
    setEntries((current) => {
      if (!(id in current)) return current;
      const { [id]: _removed, ...rest } = current;
      return rest;
    });
  }, []);
  return useMemo(
    () => ({ entries: Object.values(entries), report, forget }),
    [entries, report, forget],
  );
}

export type ServiceTone = 'ok' | 'idle' | 'attention';

export function serviceTone(status: string): ServiceTone {
  if (/^(connected|configured)$/i.test(status)) return 'ok';
  if (
    /reconnect|reauth|consent|unavailable|waiting|awaiting|token|error|degraded|elsewhere/i.test(
      status,
    )
  )
    return 'attention';
  return 'idle';
}

export function isListed(status: string): boolean {
  return serviceTone(status) !== 'idle';
}

export function isSettled(status: string): boolean {
  return status !== '' && !/^(checking|loading)/i.test(status);
}

export function serviceStatusLabel(status: string): string {
  if (status === '') return 'Checking…';
  if (status === 'Setup required') return 'Not connected';
  if (/reconnect|reauth|fresh .*consent/i.test(status))
    return 'Needs you to sign in again';
  if (/awaiting|waiting for .*consent/i.test(status))
    return 'Sign-in was not finished';
  return status;
}
