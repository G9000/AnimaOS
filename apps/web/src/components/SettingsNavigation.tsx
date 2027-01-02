import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import { Tabs, TabsList, TabsPanel, TabsTab } from '@ui-sdk/react/tabs';
import {
  useCallback,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useResetOnChange } from '../hooks/useResetOnChange';
import type { Navigate } from '../lib/hash-route';
import { useLiveAllowed } from '../lib/live-allowed';
import {
  findSettings,
  PERSONAL_TABS,
  personalTab,
  SETTINGS_GROUPS,
  settingsPages,
  type PersonalTab,
  type SettingsPageId,
  type SettingsPageInfo,
} from '../lib/settings-pages';
import { PhosphorIcon } from './PhosphorIcon';

export type SettingsWaiting = Partial<Record<SettingsPageId, number>>;

interface ListProps {
  agentName: string;
  navigate: Navigate;
  now?: Partial<Record<SettingsPageId, ReactNode>>;
  waiting?: SettingsWaiting;
  locked?: boolean;
  workspace?: boolean;
  helper?: boolean;
}

export function SettingsNavigation({
  page,
  ...props
}: ListProps & { page: SettingsPageId }) {
  return (
    <nav className="settings-nav" aria-label="Settings pages">
      <Button
        className="settings-nav-up"
        disabled={props.locked}
        onClick={() => props.navigate({ kind: 'page', page: 'settings' })}
      >
        <PhosphorIcon name="left" />
        All settings
      </Button>
      <PageList {...props} page={page} />
    </nav>
  );
}

export function SettingsIndex(props: ListProps) {
  return <PageList {...props} />;
}

function PageList({
  page,
  agentName,
  navigate,
  now,
  waiting,
  locked = false,
  workspace = false,
  helper = false,
}: ListProps & { page?: SettingsPageId }) {
  const pages = settingsPages(agentName);
  const live = useLiveAllowed();
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const filtering = !!query.trim();
  const matches = filtering
    ? findSettings(query, pages, { workspace, helper, live })
    : [];
  useResetOnChange([page, agentName], () => setQuery(''));

  const revealCurrent = useCallback(
    (menu: HTMLDivElement | null) => {
      if (!page || !menu) return;
      if (filtering) {
        menu.scrollTop = 0;
        return;
      }
      const current = menu.querySelector<HTMLElement>('[aria-current="page"]');
      if (!current) return;
      const reveal = () => current.scrollIntoView?.({ block: 'nearest' });
      reveal();
      if (typeof ResizeObserver !== 'function') return;
      const observer = new ResizeObserver(reveal);
      observer.observe(menu);
      return () => observer.disconnect();
    },
    [page, filtering],
  );

  const go = (target: SettingsPageId, section?: string) => {
    if (locked) return;
    setQuery('');
    navigate({ kind: 'page', page: target, ...(section && { section }) });
  };

  const searchKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!query || locked || event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.stopPropagation();
      event.preventDefault();
      setQuery('');
      search.current?.focus();
      return;
    }
    if (!matches.length) return;
    if (event.key === 'Enter' && event.target === search.current) {
      event.preventDefault();
      go(matches[0].page, matches[0].section);
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const results = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>(
        '.settings-results button',
      ),
    );
    const index = results.findIndex((item) => item === event.target);
    const next =
      event.key === 'ArrowDown'
        ? index + 1
        : index < 0
          ? results.length - 1
          : index - 1;
    (results[next] ?? search.current)?.focus();
  };

  const destination = (item: SettingsPageInfo, index: number) => {
    const count = waiting?.[item.id] ?? 0;
    return (
      <li key={item.id}>
        {!page && pages[index - 1]?.group !== item.group && (
          <h3>{item.group}</h3>
        )}
        <Button
          disabled={locked}
          data-page={item.id}
          aria-current={item.id === page ? 'page' : undefined}
          aria-label={
            page && count > 0 ? `${item.label}, ${count} waiting` : undefined
          }
          onClick={() => go(item.id)}
        >
          <PhosphorIcon name={item.icon} />
          <span className="settings-destination">
            <strong>{item.label}</strong>
            {!page && ' '}
            {!page &&
              (count > 0 ? (
                <small className="settings-late">{count} waiting for you</small>
              ) : (
                now?.[item.id] && <small>{now[item.id]}</small>
              ))}
          </span>
          {page && count > 0 && (
            <span className="settings-waiting" aria-hidden>
              {count}
            </span>
          )}
          {!page && <PhosphorIcon name="right" />}
        </Button>
      </li>
    );
  };

  return (
    <div
      ref={revealCurrent}
      className={page ? 'settings-nav-list' : 'settings-index'}
      onKeyDown={searchKeys}
    >
      {page && <h2>Settings</h2>}
      <div className="settings-search">
        <PhosphorIcon name="search" />
        <Input
          ref={search}
          type="search"
          aria-label="Search settings"
          placeholder="Search settings"
          disabled={locked}
          value={query}
          onValueChange={setQuery}
        />
      </div>
      {filtering ? (
        matches.length ? (
          <ul className="settings-results" aria-label="Matching settings">
            {matches.map((match, index) => (
              <li key={match.page + '/' + match.section}>
                <Button
                  disabled={locked}
                  onClick={() => go(match.page, match.section)}
                >
                  <span className="settings-destination">
                    <strong>{match.title}</strong>
                    {match.section && <small>{match.label}</small>}
                  </span>
                  {index === 0 && <PhosphorIcon name="return" />}
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p role="status">No matching settings</p>
        )
      ) : page ? (
        SETTINGS_GROUPS.map((group) => (
          <div key={group}>
            <h3>{group}</h3>
            <ul aria-label={group}>
              {pages.filter((item) => item.group === group).map(destination)}
            </ul>
          </div>
        ))
      ) : (
        <ul aria-label="Settings pages">{pages.map(destination)}</ul>
      )}
    </div>
  );
}

export function PersonalSettings({
  section,
  navigate,
  locked,
  panels,
}: {
  section?: string;
  navigate: Navigate;
  locked: boolean;
  panels: Record<PersonalTab, ReactNode>;
}) {
  return (
    <Tabs<PersonalTab>
      className="settings-personal"
      value={personalTab(section)}
      onValueChange={(next) => {
        if (next && !locked)
          navigate(
            { kind: 'page', page: 'you', section: next },
            { replace: true },
          );
      }}
    >
      <TabsList className="section-tabs-list" aria-label="Personal settings">
        {PERSONAL_TABS.map(({ id, label }) => (
          <TabsTab
            className="section-tab"
            key={id}
            value={id}
            disabled={locked}
          >
            {label}
          </TabsTab>
        ))}
      </TabsList>
      {PERSONAL_TABS.map(({ id }) => (
        <TabsPanel
          className="section-tab-panel"
          key={id}
          value={id}
          keepMounted={id === 'agent' || id === 'look'}
        >
          {panels[id]}
        </TabsPanel>
      ))}
    </Tabs>
  );
}
