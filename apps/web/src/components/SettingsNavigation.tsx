import type { ReactNode } from 'react';

import type { Navigate } from '../lib/hash-route';
import {
  settingsPages,
  type SettingsPageId,
  type SettingsPageInfo,
} from '../lib/settings-pages';
import { PhosphorIcon } from './PhosphorIcon';

/** How many things wait on a page, for its badge. */
export type SettingsWaiting = Partial<Record<SettingsPageId, number>>;

/** The page list beside the open page. A narrow window shows only the way
 *  back to the full list. */
export function SettingsNavigation({
  page,
  agentName,
  navigate,
  waiting = {},
  locked,
}: {
  page: SettingsPageId;
  agentName: string;
  navigate: Navigate;
  waiting?: SettingsWaiting;
  locked: boolean;
}) {
  const pages = settingsPages(agentName);
  const destination = (item: SettingsPageInfo) => {
    const count = waiting[item.id] ?? 0;
    const current = item.id === page;
    return (
      <li key={item.id}>
        <button
          type="button"
          disabled={locked}
          aria-current={current ? 'page' : undefined}
          aria-label={count > 0 ? `${item.label}, ${count} waiting` : undefined}
          onClick={() => navigate({ kind: 'page', page: item.id })}
        >
          <PhosphorIcon name={item.icon} />
          <span>{item.label}</span>
          {count > 0 && (
            <span className="settings-waiting" aria-hidden>
              {count}
            </span>
          )}
        </button>
        {current && item.parts && (
          <ul className="settings-nav-parts" aria-label={`In ${item.label}`}>
            {item.parts.map((part) => (
              <li key={part.id}>
                <button
                  type="button"
                  disabled={locked}
                  onClick={() =>
                    navigate(
                      { kind: 'page', page: item.id, section: part.id },
                      { replace: true },
                    )
                  }
                >
                  {part.label}
                </button>
              </li>
            ))}
          </ul>
        )}
      </li>
    );
  };
  return (
    <nav className="settings-nav" aria-label="Settings pages">
      <button
        type="button"
        className="settings-nav-up"
        disabled={locked}
        onClick={() => navigate({ kind: 'page', page: 'settings' })}
      >
        <PhosphorIcon name="left" />
        All settings
      </button>
      <div className="settings-nav-list">
        <ul>{pages.filter((item) => !item.advanced).map(destination)}</ul>
        <h2 id="settings-nav-advanced">Advanced</h2>
        <ul aria-labelledby="settings-nav-advanced">
          {pages.filter((item) => item.advanced).map(destination)}
        </ul>
      </div>
    </nav>
  );
}

/** Every page with how it stands now, for a phone. */
export function SettingsIndex({
  agentName,
  navigate,
  now = {},
  waiting = {},
}: {
  agentName: string;
  navigate: Navigate;
  /** One line per page on its current state. */
  now?: Partial<Record<SettingsPageId, ReactNode>>;
  waiting?: SettingsWaiting;
}) {
  return (
    <ul className="settings-index sk-card" aria-label="Settings pages">
      {settingsPages(agentName).map((item) => {
        const count = waiting[item.id] ?? 0;
        return (
          <li key={item.id}>
            <button
              type="button"
              onClick={() => navigate({ kind: 'page', page: item.id })}
            >
              <PhosphorIcon name={item.icon} />
              <span>
                <strong>{item.label}</strong>
                {count > 0 ? (
                  <small className="settings-late">{count} waiting for you</small>
                ) : (
                  now[item.id] && <small>{now[item.id]}</small>
                )}
              </span>
              <PhosphorIcon name="right" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
