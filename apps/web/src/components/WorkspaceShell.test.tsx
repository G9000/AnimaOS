import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode, useState, type ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { toolNamesForProfile } from '../lib/agent-access';
import { saveAppearancePreferences } from '../lib/appearance-preferences';
import { daemon, systemApi } from '../lib/daemon-api';
import type { HashPage, HashRoute } from '../lib/hash-route';
import type { AgentDetail } from '../lib/types';
import { sessionFixture } from '../test/sessions';
import { SessionSidebar } from './sessions/SessionSidebar';
import {
  SettingsMore,
  SettingsRows,
  SettingsSection,
} from './settings/SettingsKit';
import { WorkspaceShell } from './WorkspaceShell';

function agent(
  id: string,
  name: string,
  createdAt: number,
  overrides: Partial<AgentDetail> = {},
): AgentDetail {
  return {
    id,
    name,
    provider: 'openai',
    model: 'gpt-4.1',
    toolNames: toolNamesForProfile('collaborate'),
    created_at_ms: createdAt,
    status: 'Idle',
    token_usage: {
      prompt_tokens: 3,
      completion_tokens: 5,
      total_tokens: 8,
    },
    messages: [],
    ...overrides,
  };
}

type ShellProps = Partial<ComponentProps<typeof WorkspaceShell>> & {
  initialRoute?: HashRoute;
};

/** Holds the route the way `useHashRoute` does in the app. */
function Shell({ initialRoute = { kind: 'home' }, ...props }: ShellProps) {
  const [route, setRoute] = useState<HashRoute>(initialRoute);
  const main = props.mainAgent ?? agent('agent-main', 'Nova', 1);
  return (
    <WorkspaceShell
      {...props}
      mainAgent={main}
      agents={props.agents ?? [main]}
      connection={props.connection ?? 'online'}
      conversation={props.conversation ?? <div>Workspace canvas</div>}
      route={route}
      navigate={(next) => setRoute(next)}
    />
  );
}

/** The agent's menu in the top bar: open it and pick an item. */
async function pickFromAgentMenu(
  user: ReturnType<typeof userEvent.setup>,
  name: string | RegExp,
) {
  await user.click(screen.getByRole('button', { name: /, menu$/ }));
  await user.click(screen.getByRole('menuitem', { name }));
}

function mobile() {
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({
      matches: false,
      media: '(min-width: 768px)',
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
}

beforeEach(() => {
  vi.spyOn(daemon, 'agentJobs').mockResolvedValue([]);
  vi.spyOn(daemon, 'agentTasks').mockResolvedValue({
    tasks: [],
    revision: '1',
  });
  vi.spyOn(daemon, 'listSchedules').mockResolvedValue({ schedules: [] });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  localStorage.clear();
});

describe('WorkspaceShell', () => {
  it('offers a verified update without taking focus or disturbing a chat draft', async () => {
    vi.stubEnv('DEV', false);
    const status = vi.spyOn(systemApi, 'status').mockResolvedValue({
      version: '0.3.0',
      state: { kind: 'running' },
      serverUrl: 'http://127.0.0.1:8080',
      workspace: null,
      workspaceProblem: null,
      dataDir: 'data',
      autostart: false,
      connectors: 0,
      pending: null,
      update: { channel: 'stable', available: '0.4.0', lastError: null },
    });
    const action = vi.spyOn(systemApi, 'action');
    const user = userEvent.setup();
    render(
      <StrictMode>
        <Shell
          conversation={<textarea aria-label="Draft" defaultValue="Unsent" />}
        />
      </StrictMode>,
    );
    const draft = screen.getByRole('textbox', { name: 'Draft' });
    draft.focus();
    expect(
      await screen.findByRole('button', { name: 'Restart to update' }),
    ).toBeVisible();
    expect(draft).toHaveFocus();
    expect(status).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Remind me later' }));
    expect(draft).toHaveValue('Unsent');
    expect(action).not.toHaveBeenCalled();
    expect(screen.queryByText(/Anima v0.4.0 is ready/)).toBeNull();
  });

  it('does not start an update poll in the development console', async () => {
    vi.stubEnv('DEV', true);
    const status = vi.spyOn(systemApi, 'status');
    render(<Shell />);
    await Promise.resolve();
    expect(status).not.toHaveBeenCalled();
  });

  it('lands on the conversation naming the agent and what it is doing', () => {
    render(<Shell />);
    expect(screen.getByText('Workspace canvas')).toBeVisible();
    expect(
      screen.queryByRole('navigation', { name: 'Settings pages' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Operations' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Nova, menu' })).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('Ready');
    // Already in the main chat: no control to go back to it.
    expect(
      screen.queryByRole('button', { name: 'Main chat', exact: true }),
    ).not.toBeInTheDocument();
  });

  it('keeps the same draft across direct visits to projects, settings and history', async () => {
    const user = userEvent.setup();
    render(
      <Shell
        conversation={<textarea aria-label="Draft" />}
        projectPage={<div>Project list</div>}
        sidebar={<div>Other chats</div>}
      />,
    );
    const draft = screen.getByRole('textbox', { name: 'Draft' });
    await user.type(draft, 'Keep this');
    await pickFromAgentMenu(user, 'Projects');
    expect(screen.getByText('Project list')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Close projects' }));
    expect(draft).toBeVisible();
    await pickFromAgentMenu(user, 'Settings');
    expect(screen.getByRole('region', { name: 'Settings' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    await pickFromAgentMenu(user, 'See all chats');
    expect(screen.getByRole('dialog', { name: 'History' })).toBeVisible();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Nova, menu' })).toHaveFocus();
    expect(screen.getByRole('textbox', { name: 'Draft' })).toBe(draft);
    expect(draft).toHaveValue('Keep this');
  });

  it('opens the inbox and returns focus to the header on dismissal', async () => {
    const user = userEvent.setup();
    render(
      <Shell
        inbox={{
          count: 2,
          render: (close) => (
            <button type="button" onClick={close}>
              Inbox contents
            </button>
          ),
        }}
      />,
    );
    const button = screen.getByRole('button', { name: 'Inbox, 2 waiting' });
    await user.click(button);
    expect(screen.getByRole('dialog', { name: 'Inbox' })).toBeVisible();
    await user.keyboard('{Escape}');
    expect(
      screen.queryByRole('dialog', { name: 'Inbox' }),
    ).not.toBeInTheDocument();
    expect(button).toHaveFocus();
  });

  it('switches to another companion and keeps helpers out of the list', async () => {
    const user = userEvent.setup();
    const onSelectAgent = vi.fn();
    const main = agent('agent-main', 'Nova', 1);
    render(
      <Shell
        mainAgent={main}
        agents={[
          main,
          agent('agent-scout', 'Scout', 2, { status: 'Running' }),
          agent('helper', 'Research', 3, { workspaceRole: 'helper' }),
        ]}
        onSelectAgent={onSelectAgent}
      />,
    );
    const trigger = screen.getByRole('button', { name: 'Nova, menu' });
    await user.click(trigger);
    const menu = screen.getByRole('menu', { name: 'Nova menu' });
    expect(
      within(menu).getByRole('menuitemradio', { name: /Nova/ }),
    ).toHaveAttribute('aria-checked', 'true');
    expect(
      within(menu).getByRole('menuitemradio', { name: /Scout/ }),
    ).toHaveTextContent('Working');
    expect(
      within(menu).queryByRole('menuitemradio', { name: /Research/ }),
    ).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    await user.click(trigger);
    await user.click(screen.getByRole('menuitemradio', { name: /Scout/ }));
    expect(onSelectAgent).toHaveBeenCalledWith('agent-scout');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('names the open side chat and goes back to the main chat from the menu', async () => {
    const user = userEvent.setup();
    render(
      <Shell
        initialRoute={{ kind: 'session', sessionId: 'chat:plans' }}
        sidebar={<div>Sessions list</div>}
        sessions={[sessionFixture('chat:plans', { title: 'Weekend plans' })]}
        onOpenSession={vi.fn()}
      />,
    );
    expect(
      screen.getByRole('heading', { name: 'Weekend plans', level: 1 }),
    ).toBeVisible();
    expect(screen.queryByText('Sessions list')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Nova, menu' }));
    expect(
      screen.getByRole('menuitem', { name: 'Weekend plans' }),
    ).toHaveAttribute('aria-current', 'page');
    const main = screen.getByRole('menuitem', { name: 'Main chat' });
    expect(main).not.toHaveAttribute('aria-current');
    await user.click(main);
    expect(
      screen.getByRole('heading', { name: 'Main chat', level: 1 }),
    ).toBeVisible();
  });

  it('opens agent creation from the menu and management from Search', async () => {
    const user = userEvent.setup();
    render(<Shell newAgent={<div>New agent setup</div>} />);
    await pickFromAgentMenu(user, 'New agent');
    expect(screen.getByText('New agent setup')).toBeVisible();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await user.type(
      screen.getByRole('combobox', { name: 'Search commands' }),
      'Manage agents',
    );
    await user.keyboard('{Enter}');
    expect(screen.getByRole('heading', { name: 'Agents' })).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Chat with Nova' }),
    ).toBeVisible();
    await user.click(
      screen.getByRole('button', { name: 'New agent', exact: true }),
    );
    expect(screen.getByText('New agent setup')).toBeVisible();
  });

  it('applies a theme change while it is open', () => {
    render(<Shell />);
    const root = document.documentElement;
    act(() => saveAppearancePreferences({ theme: 'light' }));
    expect(root).toHaveAttribute('data-appearance-theme', 'light');
    act(() => saveAppearancePreferences({ theme: 'dark' }));
    expect(root).toHaveAttribute('data-appearance-theme', 'dark');
  });

  it('keeps a ready agent quiet in the menu and gives it a character of its own', async () => {
    const user = userEvent.setup();
    const main = agent('nova', 'Nova', 1);
    const view = render(
      <Shell
        mainAgent={main}
        agents={[
          main,
          agent('scout', 'Scout', 2, { bio: 'Research and news' }),
        ]}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Nova, menu' }));
    const scout = screen.getByRole('menuitemradio', { name: 'Scout' });
    expect(scout).toHaveTextContent(/^Scout$/);
    expect(scout).toHaveAttribute('title', 'Research and news');
    for (const img of view.container.querySelectorAll('.agent-switch-menu img'))
      fireEvent.error(img);
    expect(scout.querySelector('.halo-orb')).toHaveAttribute(
      'data-body',
      'ghost',
    );
  });

  it('holds places that would leave Settings while a change is saving', async () => {
    render(<Shell locked />);
    await userEvent.click(screen.getByRole('button', { name: 'Nova, menu' }));
    for (const name of ['New agent', 'Memory', 'Settings'])
      expect(screen.getByRole('menuitem', { name })).toBeDisabled();
  });

  it('opens commands with Control K, filters actions and navigates with Enter', async () => {
    const user = userEvent.setup();
    render(<Shell settings={{ connections: <div>Manage connections</div> }} />);
    await user.keyboard('{Control>}k{/Control}');
    expect(screen.getByRole('dialog', { name: 'Command menu' })).toBeVisible();
    await user.type(
      screen.getByRole('combobox', { name: 'Search commands' }),
      'connections',
    );
    await user.keyboard('{Enter}');
    expect(screen.getByText('Manage connections')).toBeVisible();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('offers Export in commands only when the conversation can be exported', async () => {
    const user = userEvent.setup();
    const onExportConversation = vi.fn();
    const view = render(<Shell />);
    await user.keyboard('{Control>}k{/Control}');
    expect(
      screen.queryByRole('option', { name: /Export this conversation/ }),
    ).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    view.unmount();

    render(<Shell onExportConversation={onExportConversation} />);
    await user.keyboard('{Control>}k{/Control}');
    await user.type(
      screen.getByRole('combobox', { name: 'Search commands' }),
      'export',
    );
    await user.keyboard('{Enter}');
    expect(onExportConversation).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('contains keyboard focus in commands and restores the opener on Escape', async () => {
    const user = userEvent.setup();
    render(<Shell />);
    const opener = screen.getByRole('button', { name: 'Search' });
    await user.click(opener);
    const search = screen.getByRole('combobox', { name: 'Search commands' });
    expect(search).toHaveFocus();
    await user.tab();
    expect(
      screen.getByRole('button', { name: 'Close command menu' }),
    ).toHaveFocus();
    await user.tab();
    expect(search).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(opener).toHaveFocus();
  });

  it('opens saved message search with Meta K and forwards the exact selected match', async () => {
    const match = {
      sessionId: 'chat:plans',
      title: 'Saved conversation',
      messageId: 'deep-message',
      role: 'user' as const,
      createdAtMs: 1_725_000_000_000,
      snippet: 'Unique saved message match',
    };
    const searchMessages = vi.fn(async () => ({
      results: [match],
      hasMore: false,
    }));
    const onOpenMessage = vi.fn();
    render(
      <Shell searchMessages={searchMessages} onOpenMessage={onOpenMessage} />,
    );
    const user = userEvent.setup();
    await user.keyboard('{Meta>}k{/Meta}');
    await user.type(
      screen.getByRole('combobox', { name: 'Search commands' }),
      'needle',
    );
    await user.click(
      await screen.findByRole('option', { name: /Unique saved message match/ }),
    );
    expect(searchMessages).toHaveBeenCalledWith(
      'needle',
      expect.any(AbortSignal),
    );
    expect(onOpenMessage).toHaveBeenCalledWith(match);
    expect(
      screen.queryByRole('dialog', { name: 'Command menu' }),
    ).not.toBeInTheDocument();
  });

  it('returns from Projects to the draft when inserting a prompt without sending', async () => {
    const user = userEvent.setup();
    const pick = vi.fn();
    render(
      <Shell
        onPickPrompt={pick}
        projectPage={<div>Project list</div>}
        conversation={<textarea aria-label="Draft" data-workspace-composer />}
      />,
    );
    await pickFromAgentMenu(user, 'Projects');
    expect(screen.getByText('Project list')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await user.type(
      screen.getByRole('combobox', { name: 'Search commands' }),
      'Plan my next hour',
    );
    await user.keyboard('{Enter}');
    expect(pick).toHaveBeenCalledWith(
      expect.stringContaining('Help me plan my next hour'),
    );
    const draft = screen.getByRole('textbox', { name: 'Draft' });
    expect(draft).toBeVisible();
    await waitFor(() => expect(draft).toHaveFocus());
  });

  it('keeps helpers out of the navigation', () => {
    const nova = agent('agent-main', 'Nova', 1);
    render(
      <Shell
        mainAgent={nova}
        agents={[nova, agent('scout', 'Scout', 2)]}
        initialRoute={{ kind: 'page', page: 'memory' }}
      />,
    );
    expect(
      screen.queryByRole('button', { name: 'Team' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Message Scout' }),
    ).not.toBeInTheDocument();
  });

  it('opens a page with the message box still under it, and closes to the chat', async () => {
    const user = userEvent.setup();
    render(
      <Shell
        initialRoute={{ kind: 'page', page: 'work' }}
        conversation={<textarea aria-label="Draft" />}
      />,
    );
    const page = screen.getByRole('region', { name: 'Settings' });
    expect(
      within(
        within(page).getByRole('navigation', { name: 'Settings pages' }),
      ).getByRole('button', { name: 'Work' }),
    ).toHaveAttribute('aria-current', 'page');
    const draft = screen.getByRole('textbox', { name: 'Draft' });
    expect(draft).toBeVisible();
    await user.type(draft, 'Make it light');
    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    expect(screen.queryByRole('region', { name: 'Settings' })).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Draft' })).toBe(draft);
    expect(draft).toHaveValue('Make it light');
  });

  it('keeps the message box off the agent setup pages', () => {
    render(
      <Shell
        initialRoute={{ kind: 'page', page: 'new-agent' }}
        newAgent={<div>New agent setup</div>}
      />,
    );
    expect(screen.getByText('New agent setup')).toBeVisible();
    expect(screen.getByText('Workspace canvas')).not.toBeVisible();
  });

  it('shows the conversation for a page the shell does not offer', () => {
    // Every page of the route table is built now; an unknown one still falls back.
    render(
      <Shell
        initialRoute={{ kind: 'page', page: 'later' as unknown as HashPage }}
      />,
    );
    expect(screen.getByText('Workspace canvas')).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Close settings' }),
    ).not.toBeInTheDocument();
  });

  it('names the agent a page is about', () => {
    render(<Shell initialRoute={{ kind: 'page', page: 'permissions' }} />);
    expect(
      screen.getByRole('heading', { name: 'Permissions', level: 2 }),
    ).toBeVisible();
    expect(
      screen.getByText(
        'What Nova may do on its own, and when it asks you first.',
      ),
    ).toBeVisible();
  });

  it('opens a page at one of its parts, with the row open', async () => {
    render(
      <Shell
        initialRoute={{ kind: 'page', page: 'memory' }}
        settings={{
          system: (
            <SettingsRows>
              <SettingsMore title="Cost" part="cost" eager>
                <p>This month</p>
              </SettingsMore>
              <SettingsMore title="Log" part="log" eager>
                <p>What happened</p>
              </SettingsMore>
            </SettingsRows>
          ),
        }}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'System' }));
    expect(screen.getByText('What happened')).not.toBeVisible();
    const search = screen.getByRole('searchbox', { name: 'Search settings' });
    await user.type(search, 'log{Enter}');
    expect(screen.getByText('What happened')).toBeVisible();
    expect(screen.getByText('This month')).not.toBeVisible();
    expect(search).toHaveValue('');
    expect(screen.getByText('Log').closest('summary')).toHaveFocus();
  });

  it('holds the window on its page while a save or reset settles', () => {
    render(
      <Shell
        locked
        settings={{ you: <p>Profile page</p> }}
        initialRoute={{ kind: 'page', page: 'you' }}
      />,
    );
    const nav = screen.getByRole('navigation', { name: 'Settings pages' });
    for (const button of within(nav).getAllByRole('button'))
      expect(button).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Close settings' }),
    ).toBeDisabled();
  });

  it('holds the mobile settings list during a save too', () => {
    mobile();
    render(<Shell locked initialRoute={{ kind: 'page', page: 'settings' }} />);
    const list = screen.getByRole('list', { name: 'Settings pages' });
    for (const button of within(list).getAllByRole('button'))
      expect(button).toBeDisabled();
  });

  it.each([
    ['You and Nova', 'you'],
    ['Memory', 'memory'],
    ['Permissions', 'permissions'],
    ['Connections', 'connections'],
    ['Automations', 'automations'],
    ['Work', 'work'],
    ['Model and skills', 'models'],
    ['System', 'system'],
  ] as const)(
    'opens %s from the page list and the command menu',
    async (label, page) => {
      const user = userEvent.setup();
      render(
        <Shell
          initialRoute={{
            kind: 'page',
            page: page === 'work' ? 'memory' : 'work',
          }}
          settings={{ [page]: <div>The {page} page</div> }}
        />,
      );
      const nav = screen.getByRole('navigation', { name: 'Settings pages' });
      await user.click(within(nav).getByRole('button', { name: label }));
      expect(screen.getByText(`The ${page} page`)).toBeVisible();
      expect(within(nav).getByRole('button', { name: label })).toHaveAttribute(
        'aria-current',
        'page',
      );

      await user.click(screen.getByRole('button', { name: 'Close settings' }));
      await user.click(screen.getByRole('button', { name: 'Search' }));
      await user.type(
        screen.getByRole('combobox', { name: 'Search commands' }),
        label,
      );
      await user.click(
        screen.getByRole('option', { name: `${label}Settings` }),
      );
      expect(screen.getByText(`The ${page} page`)).toBeVisible();
    },
  );

  it('shows waiting approvals in the top bar and on Permissions', async () => {
    const user = userEvent.setup();
    render(
      <Shell
        settings={{ permissions: <div>Approvals page</div> }}
        pendingApprovals={2}
      />,
    );
    await user.click(
      screen.getByRole('button', { name: 'Approvals, 2 waiting' }),
    );
    expect(screen.getByText('Approvals page')).toBeVisible();
    expect(
      within(
        screen.getByRole('navigation', { name: 'Settings pages' }),
      ).getByRole('button', { name: 'Permissions, 2 waiting' }),
    ).toHaveAttribute('aria-current', 'page');
  });

  it('keeps the top bar quiet and names Permissions plainly when nothing waits', () => {
    render(
      <Shell
        settings={{ permissions: <div>Approvals page</div> }}
        initialRoute={{ kind: 'page', page: 'permissions' }}
      />,
    );
    expect(
      screen.queryByRole('button', { name: /waiting/ }),
    ).not.toBeInTheDocument();
    expect(
      within(
        screen.getByRole('navigation', { name: 'Settings pages' }),
      ).getByRole('button', { name: 'Permissions' }),
    ).toBeVisible();
  });

  it('reviews approvals and opens sessions by title from commands', async () => {
    const user = userEvent.setup();
    const onOpenSession = vi.fn();
    const plans = sessionFixture('chat:plans', { title: 'Weekend plans' });
    render(
      <Shell
        settings={{ permissions: <div>Approvals page</div> }}
        pendingApprovals={1}
        sessions={[
          plans,
          sessionFixture('chat:old', { title: 'Old archive', archived: true }),
        ]}
        onOpenSession={onOpenSession}
      />,
    );

    await user.keyboard('{Control>}k{/Control}');
    expect(
      screen.getByRole('option', { name: /Review tool approvals/ }),
    ).toHaveTextContent('1 waiting for you');
    expect(screen.getByRole('option', { name: /^Permissions/ })).toBeVisible();
    expect(
      screen.queryByRole('option', { name: /Old archive/ }),
    ).not.toBeInTheDocument();
    await user.type(
      screen.getByRole('combobox', { name: 'Search commands' }),
      'weekend',
    );
    await user.keyboard('{Enter}');
    expect(onOpenSession).toHaveBeenCalledWith(plans);

    await user.keyboard('{Control>}k{/Control}');
    await user.type(
      screen.getByRole('combobox', { name: 'Search commands' }),
      'review',
    );
    await user.keyboard('{Enter}');
    expect(screen.getByText('Approvals page')).toBeVisible();
  });

  it('opens the thread switcher from the thread button', async () => {
    const user = userEvent.setup();
    render(<Shell sidebar={<div>Sessions list</div>} />);
    expect(screen.queryByText('Sessions list')).not.toBeInTheDocument();
    await pickFromAgentMenu(user, 'See all chats');
    const drawer = screen.getByRole('dialog', { name: 'History' });
    expect(within(drawer).getByText('Sessions list')).toBeVisible();
    await user.click(
      within(drawer).getByRole('button', { name: 'Close history' }),
    );
    expect(
      screen.queryByRole('dialog', { name: 'History' }),
    ).not.toBeInTheDocument();
  });

  it('moves focus into the sessions drawer, keeps it there, and closes on Escape', async () => {
    mobile();
    const user = userEvent.setup();
    render(<Shell sidebar={<input aria-label="Search sessions" />} />);
    const opener = screen.getByRole('button', { name: 'Nova, menu' });
    await pickFromAgentMenu(user, 'See all chats');
    const drawer = screen.getByRole('dialog', { name: 'History' });
    const newChat = within(drawer).getByRole('button', { name: 'Main chat' });
    const search = within(drawer).getByRole('textbox', {
      name: 'Search sessions',
    });
    expect(newChat).toHaveFocus();
    await user.tab();
    expect(
      within(drawer).getByRole('button', { name: 'Close history' }),
    ).toHaveFocus();
    await user.tab();
    expect(search).toHaveFocus();
    await user.tab();
    expect(newChat).toHaveFocus();
    await user.tab({ shift: true });
    expect(search).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(
      screen.queryByRole('dialog', { name: 'History' }),
    ).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it('keeps the sessions drawer modal after a row action and lets row controls handle their own Escape', async () => {
    mobile();
    const user = userEvent.setup();
    const onArchive = vi.fn().mockResolvedValue(undefined);
    render(
      <Shell
        sidebar={
          <SessionSidebar
            sessions={[
              sessionFixture('chat:trip', {
                title: 'Trip ideas',
                lastActivityAtMs: Date.now(),
              }),
            ]}
            activeKey={null}
            query=""
            onQueryChange={vi.fn()}
            showArchived={false}
            onShowArchivedChange={vi.fn()}
            onOpen={vi.fn()}
            onRename={vi.fn().mockResolvedValue(true)}
            onArchive={onArchive}
            onExport={vi.fn().mockResolvedValue(undefined)}
            onDelete={vi.fn().mockResolvedValue(undefined)}
          />
        }
      />,
    );
    const opener = screen.getByRole('button', { name: 'Nova, menu' });
    await pickFromAgentMenu(user, 'See all chats');
    const drawer = screen.getByRole('dialog', { name: 'History' });
    // Everything behind the drawer is out of reach while it is open.
    expect(opener.closest('[inert]')).not.toBeNull();
    expect(screen.queryByRole('banner')).not.toBeInTheDocument();

    // Archive closes its menu and returns focus to its own trigger (D5),
    // rather than falling through to the panel's generic body-focus rescue.
    await user.click(
      within(drawer).getByRole('button', { name: 'Actions for Trip ideas' }),
    );
    await user.click(within(drawer).getByRole('menuitem', { name: 'Archive' }));
    expect(onArchive).toHaveBeenCalledOnce();
    expect(
      within(drawer).getByRole('button', { name: 'Actions for Trip ideas' }),
    ).toHaveFocus();
    await user.tab();
    expect(drawer).toContainElement(document.activeElement as HTMLElement);
    await user.keyboard('{Escape}');
    expect(
      screen.queryByRole('dialog', { name: 'History' }),
    ).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
    expect(opener.closest('[inert]')).toBeNull();

    // Escape in a row menu or the rename field closes only that.
    await pickFromAgentMenu(user, 'See all chats');
    const reopened = screen.getByRole('dialog', { name: 'History' });
    await user.click(
      within(reopened).getByRole('button', { name: 'Actions for Trip ideas' }),
    );
    await user.keyboard('{Escape}');
    expect(within(reopened).queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'History' })).toBe(reopened);
    await user.click(
      within(reopened).getByRole('button', { name: 'Actions for Trip ideas' }),
    );
    await user.click(
      within(reopened).getByRole('menuitem', { name: 'Rename' }),
    );
    expect(
      within(reopened).getByRole('textbox', { name: 'Rename Trip ideas' }),
    ).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(
      within(reopened).queryByRole('textbox', { name: 'Rename Trip ideas' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'History' })).toBe(reopened);
  });

  it('moves focus to the next row in the sessions drawer once an archived row leaves the list', async () => {
    // R4 (residual round): the archived row's own trigger unmounts once the
    // refresh drops it; focus goes to the next row, not the drawer panel.
    mobile();
    const user = userEvent.setup();
    function ListedSidebar() {
      const [sessions, setSessions] = useState(() =>
        ['Trip ideas', 'Budget'].map((title, index) =>
          sessionFixture(`chat:${index}`, {
            title,
            lastActivityAtMs: Date.now() - index * 1_000,
          }),
        ),
      );
      return (
        <SessionSidebar
          sessions={sessions}
          activeKey={null}
          query=""
          onQueryChange={vi.fn()}
          showArchived={false}
          onShowArchivedChange={vi.fn()}
          onOpen={vi.fn()}
          onRename={vi.fn().mockResolvedValue(true)}
          onArchive={async (session) => {
            // The refresh after the archive no longer lists it.
            setSessions((current) =>
              current.filter((item) => item.id !== session.id),
            );
            return true;
          }}
          onExport={vi.fn().mockResolvedValue(undefined)}
          onDelete={vi.fn().mockResolvedValue(true)}
        />
      );
    }
    render(<Shell sidebar={<ListedSidebar />} />);
    await pickFromAgentMenu(user, 'See all chats');
    const drawer = screen.getByRole('dialog', { name: 'History' });

    await user.click(
      within(drawer).getByRole('button', { name: 'Actions for Trip ideas' }),
    );
    await user.click(within(drawer).getByRole('menuitem', { name: 'Archive' }));

    await waitFor(() =>
      expect(
        within(drawer).getByRole('button', { name: 'Budget' }),
      ).toHaveFocus(),
    );
    expect(
      within(drawer).queryByRole('button', { name: 'Trip ideas' }),
    ).not.toBeInTheDocument();
  });

  it('shows working helpers as status without introducing another persona', () => {
    const main = agent('agent-main', 'Nova', 1);
    render(
      <Shell
        mainAgent={main}
        agents={[
          agent('helper', 'Research', 2, {
            status: 'Running',
            workspaceRole: 'helper',
          }),
          main,
        ]}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('1 helper working');
    expect(
      screen.queryByRole('article', { name: 'Research agent' }),
    ).not.toBeInTheDocument();
  });

  it('opens Settings from the menu on the agent’s own page', async () => {
    render(<Shell settings={{ you: <p>Profile page</p> }} />);
    await pickFromAgentMenu(userEvent.setup(), 'Settings');
    expect(screen.getByText('Profile page')).toBeVisible();
    expect(screen.getByRole('region', { name: 'Settings' })).toBeVisible();
  });

  it('opens Settings on the whole list where there is no room beside a page', async () => {
    mobile();
    const user = userEvent.setup();
    render(
      <Shell
        settings={{ system: <p>System page</p> }}
        settingsNow={{ system: 'All well' }}
      />,
    );
    await pickFromAgentMenu(user, 'Settings');
    expect(
      screen.getByRole('heading', { name: 'Settings', level: 2 }),
    ).toBeVisible();
    await user.click(
      within(screen.getByRole('list', { name: 'Settings pages' })).getByRole(
        'button',
        { name: /^System/ },
      ),
    );
    expect(screen.getByText('System page')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'System' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'All settings' }));
    expect(screen.getByText('All well')).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'System All well' }),
    ).toHaveFocus();
  });
});

it('finds one setting by name and opens the page at it', async () => {
  const user = userEvent.setup();
  render(
    <Shell
      initialRoute={{ kind: 'page', page: 'memory' }}
      settings={{
        you: (
          <SettingsSection title="Look" part="look">
            <button type="button">Change accent</button>
          </SettingsSection>
        ),
      }}
    />,
  );
  await user.keyboard('{Control>}k{/Control}');
  await user.type(
    screen.getByRole('combobox', { name: 'Search commands' }),
    'accent',
  );
  await user.keyboard('{Enter}');
  expect(screen.getByRole('heading', { name: 'Look' })).toHaveFocus();
  await user.tab();
  expect(screen.getByRole('button', { name: 'Change accent' })).toHaveFocus();
});

it('keeps search closed while a settings change is saving', () => {
  render(<Shell locked initialRoute={{ kind: 'page', page: 'you' }} />);
  expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled();
  fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
  expect(
    screen.queryByRole('combobox', { name: 'Search commands' }),
  ).toBeNull();
});

it('omits the workspace editor from search when the workspace is unavailable', async () => {
  render(<Shell />);
  await userEvent.click(screen.getByRole('button', { name: 'Search' }));
  expect(
    screen.queryByRole('option', { name: /Workspace name and picture/ }),
  ).toBeNull();
});
