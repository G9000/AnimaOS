import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { useResetOnChange } from '../hooks/useResetOnChange';
import type { Navigate } from '../lib/hash-route';
import type { AgentDetail } from '../lib/types';
import type { AvailablePage } from './WorkspaceShell';
import { isMacPlatform } from '../lib/platform';
import { SettingsAgentPicker } from './SettingsAgentPicker';
import { PhosphorIcon } from './PhosphorIcon';

interface Destination {
  page: AvailablePage;
  label: string;
  icon: ReactNode;
}

interface DestinationGroup {
  label: string;
  advanced?: boolean;
  items: Destination[];
}

/** Settings are grouped by what the owner is deciding, not by daemon feature. */
const DESTINATION_GROUPS: DestinationGroup[] = [
  {
    label: 'Personal',
    items: [
      {
        page: 'profile',
        label: 'Profile',
        icon: <PhosphorIcon name="user" />,
      },
      {
        page: 'appearance',
        label: 'Appearance',
        icon: <PhosphorIcon name="palette" />,
      },
      {
        page: 'notifications',
        label: 'Notifications',
        icon: <PhosphorIcon name="bell" />,
      },
      {
        page: 'memory',
        label: 'Memory',
        icon: <PhosphorIcon name="memory" />,
      },
    ],
  },
  {
    label: 'Workspace',
    items: [
      {
        page: 'approvals',
        label: 'Permissions',
        icon: <PhosphorIcon name="secure" />,
      },
      {
        page: 'connectors',
        label: 'Connections',
        icon: <PhosphorIcon name="plug" />,
      },
      {
        page: 'automations',
        label: 'Automations',
        icon: <PhosphorIcon name="calendar" />,
      },
      {
        page: 'work',
        label: 'Work',
        icon: <PhosphorIcon name="list" />,
      },
      {
        page: 'files',
        label: 'Files',
        icon: <PhosphorIcon name="folder" />,
      },
    ],
  },
  {
    label: 'Advanced',
    advanced: true,
    items: [
      {
        page: 'model',
        label: 'Model',
        icon: <PhosphorIcon name="chip" />,
      },
      {
        page: 'skills',
        label: 'Skills',
        icon: <PhosphorIcon name="idea" />,
      },
      {
        page: 'capabilities',
        label: 'Tools',
        icon: <PhosphorIcon name="tool" />,
      },
      {
        page: 'runtime',
        label: 'Runtime',
        icon: <PhosphorIcon name="drive" />,
      },
      {
        page: 'usage',
        label: 'Usage',
        icon: <PhosphorIcon name="chart" />,
      },
      {
        page: 'health',
        label: 'Diagnostics',
        icon: <PhosphorIcon name="pulse" />,
      },
      {
        page: 'logs',
        label: 'Logs',
        icon: <PhosphorIcon name="logs" />,
      },
    ],
  },
];
export const SETTINGS_DESTINATIONS = DESTINATION_GROUPS.flatMap(
  (group) => group.items,
);

function isAdvancedPage(page: AvailablePage | null): boolean {
  return DESTINATION_GROUPS.some(
    (group) => group.advanced && group.items.some((item) => item.page === page),
  );
}

/** Whose a page is, and what it is for, under its title. */
export const SETTINGS_PAGE_META: Partial<
  Record<
    AvailablePage,
    {
      scope: 'agent' | 'all';
      description: (
        agent: string,
        mainAgent?: string,
        isHelper?: boolean,
      ) => string;
    }
  >
> = {
  profile: {
    scope: 'agent',
    description: (agent, _mainAgent, isHelper) =>
      isHelper
        ? `Who ${agent} is, what it's for, and what it can touch.`
        : `Change ${agent}’s name, personality, model and voice.`,
  },
  model: {
    scope: 'agent',
    description: (agent) =>
      `Choose the main model for ${agent} and what to use if it’s unavailable.`,
  },
  approvals: {
    scope: 'agent',
    description: (agent) =>
      `What ${agent} can do on its own, and when it has to ask you first.`,
  },
  skills: {
    scope: 'agent',
    description: (agent) =>
      `Review what ${agent} has learned and decide which skills it can use.`,
  },
  memory: {
    scope: 'agent',
    description: (agent) =>
      `What ${agent} remembers about you. Edit or forget anything.`,
  },
  capabilities: {
    scope: 'agent',
    description: (agent) =>
      `Manage ${agent}’s built-in tools and the servers you connect.`,
  },
  connectors: {
    scope: 'agent',
    description: (agent) =>
      `Choose the services and chat apps ${agent} can use.`,
  },
  automations: {
    scope: 'agent',
    description: (agent) =>
      `Things ${agent} does on a schedule, without being asked. Everything lands in the main chat.`,
  },
  work: {
    scope: 'all',
    description: (_agent, mainAgent = 'anima') =>
      `Tasks ${mainAgent} is tracking, across every agent.`,
  },
  files: {
    scope: 'agent',
    description: (agent) => `Everything in ${agent}'s workspace folder.`,
  },
  appearance: {
    scope: 'all',
    description: () =>
      'Choose how anima looks and behaves on this computer.',
  },
  notifications: {
    scope: 'all',
    description: () =>
      'What anima tells you about while you are in another tab or app.',
  },
  runtime: {
    scope: 'all',
    description: (_agent, mainAgent = 'anima') =>
      `Where ${mainAgent} lives, and where its commands run.`,
  },
  usage: {
    scope: 'all',
    description: (_agent, mainAgent = 'anima') =>
      `What ${mainAgent} costs, by day, by agent and by chat.`,
  },
  health: {
    scope: 'all',
    description: () => `How the daemon is doing, and what it's saying.`,
  },
  logs: {
    scope: 'all',
    description: () => `What the daemon is saying, live.`,
  },
};

export function DestinationNavigation({
  page,
  navigate,
  placement,
  pendingApprovals,
  pendingSkills = 0,
  locked,
  query = '',
}: {
  page: AvailablePage | null;
  navigate: Navigate;
  placement: 'sidebar' | 'mobile';
  pendingApprovals: number;
  pendingSkills?: number;
  locked: boolean;
  query?: string;
}) {
  const sidebar = placement === 'sidebar';
  const search = query.trim().toLowerCase();
  const advancedId = useId();
  const [advancedOpen, setAdvancedOpen] = useState(() => isAdvancedPage(page));
  useResetOnChange([page], () => {
    if (isAdvancedPage(page)) setAdvancedOpen(true);
  });
  const activeItem = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (sidebar && !search && (!isAdvancedPage(page) || advancedOpen)) {
      activeItem.current?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [advancedOpen, page, search, sidebar]);
  const groups = DESTINATION_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter(
      (item) =>
        group.label.toLowerCase().includes(search) ||
        item.label.toLowerCase().includes(search),
    ),
  })).filter((group) => group.items.length > 0);
  const waitingFor = (item: Destination) =>
    item.page === 'approvals'
      ? pendingApprovals
      : item.page === 'skills'
        ? pendingSkills
        : 0;
  if (!sidebar) {
    const selected = SETTINGS_DESTINATIONS.find((item) => item.page === page);
    return (
      <nav
        aria-label="Workspace navigation"
        data-placement="mobile"
        className="settings-mobile-navigation"
      >
        <label>
          <span className="sr-only">Settings section</span>
          {selected?.icon}
          <select
            value={selected?.page ?? ''}
            disabled={locked}
            onChange={(event) => {
              const item = SETTINGS_DESTINATIONS.find(
                (candidate) => candidate.page === event.target.value,
              );
              if (item) navigate({ kind: 'page', page: item.page });
            }}
          >
            <option value="" disabled>
              Choose a section
            </option>
            {DESTINATION_GROUPS.map((group) => (
              <optgroup key={group.label} label={group.label}>
                {group.items.map((item) => (
                  <option key={item.page} value={item.page}>
                    {item.label}
                    {waitingFor(item) > 0
                      ? ` · ${waitingFor(item)} waiting`
                      : ''}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
      </nav>
    );
  }
  const destination = (item: Destination) => {
    const waiting = waitingFor(item);
    return (
      <button
        key={item.page}
        ref={page === item.page ? activeItem : undefined}
        type="button"
        disabled={locked}
        onClick={() => navigate({ kind: 'page', page: item.page })}
        aria-current={page === item.page ? 'page' : undefined}
        aria-label={
          waiting > 0 ? `${item.label}, ${waiting} waiting` : item.label
        }
        className="studio-nav-item is-row"
      >
        {item.icon}
        <span>{item.label}</span>
        {waiting > 0 && (
          <span className="nav-badge" aria-hidden>
            {waiting}
          </span>
        )}
      </button>
    );
  };
  return (
    <nav
      aria-label="Workspace navigation"
      aria-orientation="vertical"
      data-placement={placement}
      className="studio-navigation"
    >
      {groups.length === 0 && (
        <p role="status" className="settings-search-empty">
          No settings found.
        </p>
      )}
      {groups.map((group) => (
        <div
          key={group.label}
          role="group"
          aria-label={group.label}
          className="settings-navigation-group"
        >
          {group.advanced && !search ? (
            <button
              type="button"
              className="settings-advanced-toggle"
              disabled={locked}
              aria-label={
                pendingSkills > 0
                  ? `Advanced, ${pendingSkills} waiting`
                  : 'Advanced'
              }
              aria-expanded={advancedOpen}
              aria-controls={advancedId}
              onClick={() => setAdvancedOpen((open) => !open)}
            >
              <span>Advanced</span>
              {pendingSkills > 0 && (
                <span className="nav-badge" aria-hidden>
                  {pendingSkills}
                </span>
              )}
              <PhosphorIcon name="down" />
            </button>
          ) : (
            <p className="studio-nav-group">{group.label}</p>
          )}
          <div
            id={group.advanced ? advancedId : undefined}
            hidden={group.advanced && !advancedOpen && !search}
          >
            {group.items.map((item) => destination(item))}
          </div>
        </div>
      ))}
    </nav>
  );
}

export function SettingsSidebar({
  agent,
  agents,
  onSelectAgent,
  onCreateAgent,
  searchRef,
  query,
  onQueryChange,
  page,
  navigate,
  pendingApprovals,
  pendingSkills = 0,
  locked,
}: {
  agent: AgentDetail;
  agents: readonly AgentDetail[];
  onSelectAgent?: (agentId: string) => void;
  onCreateAgent?: () => void;
  searchRef: RefObject<HTMLInputElement | null>;
  query: string;
  onQueryChange: (query: string) => void;
  page: AvailablePage | null;
  navigate: Navigate;
  pendingApprovals: number;
  pendingSkills?: number;
  locked: boolean;
}) {
  return (
    <aside className="studio-sidebar settings-window-nav">
      <p className="settings-window-title">Settings</p>
      <SettingsAgentPicker
        agent={agent}
        agents={agents}
        onSelect={onSelectAgent}
        onCreateAgent={onCreateAgent}
        locked={locked}
      />
      <label className="settings-search">
        <PhosphorIcon name="search" />
        <input
          ref={searchRef}
          type="search"
          aria-label="Search settings"
          placeholder="Search settings"
          value={query}
          disabled={locked}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && query) {
              event.preventDefault();
              event.stopPropagation();
              onQueryChange('');
            }
          }}
        />
        <kbd aria-hidden>{isMacPlatform() ? '⌘K' : 'Ctrl K'}</kbd>
      </label>
      <DestinationNavigation
        page={page}
        navigate={navigate}
        pendingApprovals={pendingApprovals}
        pendingSkills={pendingSkills}
        locked={locked}
        placement="sidebar"
        query={query}
      />
    </aside>
  );
}
