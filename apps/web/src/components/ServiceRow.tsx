import {
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

import { SettingsMore } from './settings/SettingsKit';
import {
  ServiceDirectoryContext,
  isListed,
  isSettled,
  serviceStatusLabel,
  serviceTone,
} from './ServiceDirectory';

const joined = (names: readonly string[]) =>
  names.length < 2
    ? names.join('')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

/**
 * One service inside its account's row (Gmail under Google): where it stands,
 * and its settings when opened.
 */
export function ServiceRow({
  id,
  group,
  title,
  summary,
  status,
  icon,
  alone = false,
  children,
}: {
  id: string;
  group: string;
  title: string;
  summary: string;
  status: string;
  icon: ReactNode;
  /** The only service of its account, whose row already names it. */
  alone?: boolean;
  children: ReactNode;
}) {
  const directory = useContext(ServiceDirectoryContext);
  const report = directory?.report;
  const forget = directory?.forget;
  useLayoutEffect(() => {
    report?.({ id, group, title, status });
  }, [report, id, group, title, status]);
  useLayoutEffect(() => () => forget?.(id), [forget, id]);
  const tone = serviceTone(status);
  if (alone) return <>{children}</>;
  return (
    <SettingsMore
      eager
      className="service-row"
      title={title}
      icon={icon}
      value={
        <span
          role="status"
          className={tone === 'attention' ? 'settings-late' : undefined}
        >
          {serviceStatusLabel(status)}
        </span>
      }
    >
      <p>{summary}</p>
      {children}
    </SettingsMore>
  );
}

/** Where a connection's row is drawn. */
export interface ServicePlaces {
  connected: HTMLElement | null;
  available: HTMLElement | null;
}

/**
 * One connection on the page: under Connected once it is, or once it needs
 * the owner, and under Available until then. It moves between the two whole, so a
 * sign-in under way, an open row and anything typed all survive the move.
 */
export function ConnectionRow({
  id,
  order,
  title,
  summary,
  icon,
  status,
  places,
  children,
}: {
  /** The group its services report, or its own when it has none. */
  id: string;
  order: number;
  title: string;
  summary: string;
  icon: ReactNode;
  /** Only for a connection that has no services of its own. */
  status?: string;
  places: ServicePlaces;
  children: ReactNode;
}) {
  const directory = useContext(ServiceDirectoryContext);
  const services = (directory?.entries ?? []).filter(
    (entry) => entry.group === id,
  );
  const states = status === undefined ? services : [{ title, status }];
  const listed = states.some((entry) => isListed(entry.status));
  // Until every service has answered, a row that is not known to be
  // connected waits out of sight, so nothing appears under Available and jumps.
  const known =
    listed ||
    (states.length > 0 && states.every((entry) => isSettled(entry.status)));

  const [node] = useState(() => {
    const element = document.createElement('div');
    element.className = 'sk-row-slot';
    element.hidden = true;
    return element;
  });
  const target = listed ? places.connected : places.available;
  useLayoutEffect(() => {
    if (!target) return;
    node.setAttribute('data-order', String(order));
    const focused = node.contains(document.activeElement)
      ? (document.activeElement as HTMLElement)
      : null;
    const next = [...target.children].find(
      (item) =>
        item !== node &&
        item instanceof HTMLElement &&
        Number(item.dataset.order) > order,
    );
    target.insertBefore(node, next ?? null);
    focused?.focus({ preventScroll: true });
  }, [node, order, target]);
  useEffect(() => () => node.remove(), [node]);
  useLayoutEffect(() => {
    if (known) node.removeAttribute('hidden');
  }, [node, known]);

  const wrong = states.filter(
    (entry) => serviceTone(entry.status) === 'attention',
  );
  const working = states.filter((entry) => serviceTone(entry.status) === 'ok');
  return createPortal(
    <SettingsMore
      eager
      part={id}
      title={title}
      icon={icon}
      value={
        wrong.length > 0 ? (
          <span className="settings-late">
            {services.length > 1
              ? `${joined(wrong.map((e) => e.title))}: `
              : ''}
            {serviceStatusLabel(wrong[0].status)}
          </span>
        ) : working.length > 0 && services.length > 0 ? (
          services.length === 1 ? (
            serviceStatusLabel(working[0].status)
          ) : (
            joined(working.map((entry) => entry.title))
          )
        ) : (
          summary
        )
      }
    >
      {children}
    </SettingsMore>,
    node,
  );
}
