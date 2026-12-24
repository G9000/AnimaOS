import { createContext, useCallback, useMemo, useState } from 'react';

/** One connection as the page sees it. */
export interface ServiceEntry {
  id: string;
  /** The row it belongs to: several services can sign in with one account. */
  group: string;
  title: string;
  /** The status the service itself reports, before any wording is softened. */
  status: string;
}

export interface ServiceDirectory {
  entries: readonly ServiceEntry[];
  report(entry: ServiceEntry): void;
  forget(id: string): void;
}

/** Null outside a connections page: a service then stands alone. */
export const ServiceDirectoryContext = createContext<ServiceDirectory | null>(
  null,
);

/** The directory a connections page offers to the services inside it. */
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

/** How a connection stands. */
export type ServiceTone = 'ok' | 'idle' | 'attention';

/** The tone a status line names; anything unknown reads as not set up. */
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

/** A connection counts as connected once it is, or once it needs the owner's
 *  attention; everything else waits under Add. */
export function isListed(status: string): boolean {
  return serviceTone(status) !== 'idle';
}

/** Whether the service has said where it stands yet. */
export function isSettled(status: string): boolean {
  return status !== '' && !/^(checking|loading)/i.test(status);
}

/** The status as the owner reads it: not set up is simply not connected. */
export function serviceStatusLabel(status: string): string {
  if (status === '') return 'Checking…';
  if (status === 'Setup required') return 'Not connected';
  if (/reconnect|reauth|fresh .*consent/i.test(status))
    return 'Needs you to sign in again';
  if (/awaiting|waiting for .*consent/i.test(status))
    return 'Sign-in was not finished';
  return status;
}
