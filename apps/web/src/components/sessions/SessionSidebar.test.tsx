import {
  act,
  fireEvent,
  getConfig,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createAgent } from '@ui-sdk/react/agent';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { sessionFixture } from '../../test/sessions';
import { deferred } from '../../test/view-harness';
import { SessionSidebar, type SessionSidebarProps } from './SessionSidebar';

const NOW = new Date(2026, 8, 24, 12, 0, 0);
const HOUR = 60 * 60 * 1000;
const readOnly = {
  send: false,
  steer: false,
  stop: true,
  rename: false,
  archive: true,
  delete: false,
  compact: false,
  export: true,
};

function renderSidebar(overrides: Partial<SessionSidebarProps> = {}) {
  const props: SessionSidebarProps = {
    sessions: [],
    activeKey: null,
    query: '',
    onQueryChange: vi.fn(),
    showArchived: false,
    onShowArchivedChange: vi.fn(),
    now: NOW,
    onOpen: vi.fn(),
    onRename: vi.fn().mockResolvedValue(true),
    onArchive: vi.fn().mockResolvedValue(true),
    onExport: vi.fn().mockResolvedValue(undefined),
    onDelete: vi.fn().mockResolvedValue(true),
    ...overrides,
  };
  const view = render(<SessionSidebar {...props} />);
  const rerenderWith = (nextOverrides: Partial<SessionSidebarProps>) => {
    Object.assign(props, nextOverrides);
    view.rerender(<SessionSidebar {...props} />);
  };
  return { ...props, rerenderWith };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('SessionSidebar', () => {
  it('offers agent conversations in history and identifies both participants before opening the exchange', async () => {
    const incoming = sessionFixture('room:mom-contact', {
      kind: 'helper',
      origin: 'delegation',
      parentAgentId: 'anima',
      title: 'Ask about Julio',
      lastActivityAtMs: NOW.getTime(),
      capabilities: readOnly,
    });
    const props = renderSidebar({
      agents: [
        { id: 'agent-main', name: 'Mom' },
        { id: 'anima', name: 'Anima' },
      ],
      sessions: [
        sessionFixture('chat:other', { title: 'Another chat' }),
        incoming,
      ],
    });
    await userEvent.click(
      screen.getByRole('button', { name: 'Agent conversations' }),
    );
    expect(
      screen.queryByRole('button', { name: 'Another chat' }),
    ).not.toBeInTheDocument();
    const exchange = screen.getByRole('button', {
      name: 'Ask about Julio, Anima → Mom',
    });
    expect(within(exchange).getByText('Anima → Mom')).toBeVisible();
    await userEvent.click(exchange);
    expect(props.onOpen).toHaveBeenCalledWith(incoming);
  });

  it('keeps the agent conversations filter available when they are the only saved history', async () => {
    const outgoing = sessionFixture('room:outgoing', {
      agentId: 'anima',
      kind: 'helper',
      origin: 'peer',
      parentAgentId: 'agent-main',
      title: 'A question for Anima',
      lastActivityAtMs: NOW.getTime(),
      capabilities: readOnly,
    });
    renderSidebar({
      agents: [
        { id: 'agent-main', name: 'Mom' },
        { id: 'anima', name: 'Anima' },
      ],
      sessions: [outgoing],
    });
    await userEvent.click(
      screen.getByRole('button', { name: 'Agent conversations' }),
    );
    expect(
      screen.getByRole('button', { name: 'A question for Anima, Mom → Anima' }),
    ).toBeVisible();
  });

  it('tags an imported conversation with the app it came from', () => {
    const imported = sessionFixture('chat:imported-1', {
      title: 'Imported · Fix flaky upload test',
      origin: 'import',
      importedFrom: {
        tool: 'archived-source',
        foreignSessionId: 'c-1',
        pathHash: 'abc',
        cwd: '/Users/ana/code/uploader',
      },
      lastActivityAtMs: NOW.getTime() - HOUR,
    });
    renderSidebar({ sessions: [imported] });
    const row = screen.getByRole('button', {
      name: 'Imported · Fix flaky upload test',
    });
    expect(within(row).getByText('archived-source')).toBeInTheDocument();
  });

  it('groups by day, nests helpers, and marks unread, working, and current rows', async () => {
    const plans = sessionFixture('chat:plans', {
      title: 'Plans',
      unread: true,
      lastActivityAtMs: NOW.getTime() - HOUR,
    });
    const helper = sessionFixture('room-9', {
      agentId: 'helper-1',
      kind: 'helper',
      title: 'Draft a plan',
      parentAgentId: 'agent-main',
      parentSessionId: 'chat:plans',
      activeRuns: 1,
      capabilities: readOnly,
      lastActivityAtMs: NOW.getTime() - 2 * HOUR,
    });
    const old = sessionFixture('chat:old', {
      title: 'Old notes',
      lastActivityAtMs: NOW.getTime() - 40 * 24 * HOUR,
    });
    const props = renderSidebar({
      sessions: [plans, helper, old],
      activeKey: 'agent-main\u0000chat:plans',
    });

    const today = screen.getByRole('group', { name: 'Today' });
    expect(
      within(today).getByRole('button', { name: 'Plans, unread' }),
    ).toHaveAttribute('aria-current', 'page');
    expect(
      within(
        within(today).getByRole('list', { name: 'Helpers of Plans' }),
      ).getByRole('button', { name: 'Draft a plan, working' }),
    ).toBeVisible();
    expect(
      within(screen.getByRole('group', { name: 'Older' })).getByRole('button', {
        name: 'Old notes',
      }),
    ).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Old notes' }));
    expect(props.onOpen).toHaveBeenCalledWith(old);
  });

  it('filters by the kinds present and follows each kind’s capabilities', async () => {
    const user = userEvent.setup();
    renderSidebar({
      sessions: [
        sessionFixture('chat:1', {
          title: 'Chat one',
          lastActivityAtMs: NOW.getTime(),
        }),
        sessionFixture('job:1', {
          kind: 'job',
          title: 'Job · Report',
          capabilities: readOnly,
          lastActivityAtMs: NOW.getTime(),
        }),
      ],
    });

    const chips = screen.getByRole('group', { name: 'Session kinds' });
    expect(
      within(chips)
        .getAllByRole('button')
        .map((chip) => chip.textContent),
    ).toEqual(['All', 'Chats', 'Jobs']);
    await user.click(within(chips).getByRole('button', { name: 'Jobs' }));
    expect(
      screen.queryByRole('button', { name: 'Chat one' }),
    ).not.toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: 'Actions for Job · Report' }),
    );
    expect(
      screen.queryByRole('menuitem', { name: 'Rename' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('menuitem', { name: 'Delete' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('menuitem', { name: 'Export Markdown' }),
    ).toBeVisible();
  });

  it('waits for typing to settle before searching', async () => {
    const props = renderSidebar();
    fireEvent.change(
      screen.getByRole('searchbox', { name: 'Search sessions' }),
      {
        target: { value: 'budget' },
      },
    );
    expect(props.onQueryChange).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(props.onQueryChange).toHaveBeenCalledWith('budget'),
    );
  });

  it('keeps the selected filter visible when only another type matches', async () => {
    const user = userEvent.setup();
    const chat = sessionFixture('chat:a', { title: 'Trip plans' });
    const job = sessionFixture('job:b', { title: 'Build', kind: 'job' });
    const props = renderSidebar({ sessions: [chat, job] });
    await user.click(screen.getByRole('button', { name: 'Jobs' }));
    props.rerenderWith({ sessions: [chat], query: 'trip' });
    expect(screen.getByRole('button', { name: 'Jobs' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'No matches for this filter.',
    );
    expect(screen.queryByRole('button', { name: 'Trip plans' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'All' }));
    expect(screen.getByRole('button', { name: 'Trip plans' })).toBeVisible();
    expect(screen.getByRole('searchbox')).toHaveValue('trip');
    expect(screen.getByRole('searchbox')).toHaveFocus();
    props.rerenderWith({ sessions: [chat, job], query: '' });
    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('distinguishes a pending search from an empty result and clears it in place', async () => {
    const user = userEvent.setup();
    const props = renderSidebar({ query: 'report', loading: true });
    expect(screen.getByRole('status')).toHaveTextContent('Searching…');
    props.rerenderWith({ loading: false });
    expect(screen.getByRole('status')).toHaveTextContent('No sessions match.');
    await user.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(screen.getByRole('searchbox')).toHaveValue('');
    expect(screen.getByRole('searchbox')).toHaveFocus();
    expect(props.onQueryChange).toHaveBeenCalledWith('');
  });

  it('names the search for agents and moves between it and the first result', async () => {
    const user = userEvent.setup();
    const agent = createAgent();
    const props = renderSidebar({
      sessions: [sessionFixture('chat:a', { title: 'Trip' })],
    });
    const result = await getConfig().asyncWrapper(() =>
      agent.act({
        steps: [{ ref: 'Search sessions', action: 'setValue', args: ['trip'] }],
      }),
    );
    expect(result.ok, result.error?.message).toBe(true);
    const search = screen.getByRole('searchbox');
    expect(search).toHaveValue('trip');
    search.focus();
    await user.keyboard('{ArrowDown}');
    expect(search).toHaveFocus();
    props.rerenderWith({ query: 'trip' });
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('button', { name: 'Trip' })).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(search).toHaveFocus();
  });

  it('navigates row actions with the keyboard and cancels a rename without saving', async () => {
    const user = userEvent.setup();
    const props = renderSidebar({
      sessions: [sessionFixture('chat:a', { title: 'Plans' })],
    });
    const trigger = screen.getByRole('button', { name: 'Actions for Plans' });
    trigger.focus();
    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveFocus();
    await user.keyboard('{Home}');
    expect(screen.getByRole('menuitem', { name: 'Rename' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Archive' })).toHaveFocus();
    await user.keyboard('{ArrowUp}{Enter}');
    const input = screen.getByRole('textbox', { name: 'Rename Plans' });
    await user.clear(input);
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Cancel rename' }));
    expect(trigger).toHaveFocus();
    expect(props.onRename).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Plans' })).toBeVisible();
    await user.keyboard('{Enter}{Tab}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByRole('button', { name: 'Show archived' })).toHaveFocus();
  });

  it('submits a rename once and preserves focus taken elsewhere while saving', async () => {
    const user = userEvent.setup();
    const saved = deferred<boolean>();
    const session = sessionFixture('chat:a', { title: 'Plans' });
    const onRename = vi.fn(() => saved.promise);
    renderSidebar({ sessions: [session], onRename });
    await user.click(screen.getByRole('button', { name: 'Actions for Plans' }));
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const input = screen.getByRole('textbox', { name: 'Rename Plans' });
    await user.clear(input);
    await user.type(input, 'Trip{Enter}{Enter}');
    expect(screen.getByRole('button', { name: 'Saving…' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(onRename).toHaveBeenCalledExactlyOnceWith(session, 'Trip');
    const search = screen.getByRole('searchbox');
    await user.click(search);
    await act(async () => saved.resolve(true));
    expect(input).not.toBeInTheDocument();
    expect(search).toHaveFocus();
  });

  it('renames, archives, exports, and deletes after confirming that memories are kept', async () => {
    const user = userEvent.setup();
    const plans = sessionFixture('chat:plans', {
      title: 'Plans',
      lastActivityAtMs: NOW.getTime(),
    });
    const props = renderSidebar({ sessions: [plans] });
    const menu = () =>
      screen.getByRole('button', { name: 'Actions for Plans' });

    await user.click(menu());
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const input = screen.getByRole('textbox', { name: 'Rename Plans' });
    await user.clear(input);
    await user.type(input, 'Offsite{Enter}');
    expect(props.onRename).toHaveBeenCalledWith(plans, 'Offsite');

    await user.click(menu());
    await user.click(screen.getByRole('menuitem', { name: 'Archive' }));
    expect(props.onArchive).toHaveBeenCalledWith(plans, true);

    await user.click(menu());
    await user.click(screen.getByRole('menuitem', { name: 'Export Markdown' }));
    expect(props.onExport).toHaveBeenCalledWith(plans);

    await user.click(menu());
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(props.onDelete).not.toHaveBeenCalled();
    expect(screen.getByText(/memories are kept/i)).toBeVisible();
    await user.click(screen.getByRole('menuitem', { name: 'Delete session' }));
    expect(props.onDelete).toHaveBeenCalledWith(plans);
  });

  it('moves between rows with the arrow keys and asks for archived sessions', async () => {
    const props = renderSidebar({
      sessions: ['A', 'B', 'C'].map((title, index) =>
        sessionFixture(`chat:${title}`, {
          title,
          lastActivityAtMs: NOW.getTime() - index * 1_000,
        }),
      ),
    });

    screen.getByRole('button', { name: 'A' }).focus();
    fireEvent.keyDown(screen.getByRole('button', { name: 'A' }), {
      key: 'ArrowDown',
    });
    expect(screen.getByRole('button', { name: 'B' })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole('button', { name: 'B' }), {
      key: 'ArrowUp',
    });
    expect(screen.getByRole('button', { name: 'A' })).toHaveFocus();

    await userEvent.click(
      screen.getByRole('button', { name: 'Show archived' }),
    );
    expect(props.onShowArchivedChange).toHaveBeenCalledWith(true);
  });

  // Controller ruling 1 (M2 pre-flight audit): row menus — including nested
  // helper rows, which head their own "Helpers of <title>" list — close on
  // Escape and return focus to the trigger that opened them.
  it('closes the row menu on Escape and returns focus to its trigger', async () => {
    const user = userEvent.setup();
    const plans = sessionFixture('chat:plans', {
      title: 'Plans',
      lastActivityAtMs: NOW.getTime(),
    });
    const helper = sessionFixture('room-9', {
      agentId: 'helper-1',
      kind: 'helper',
      title: 'Draft a plan',
      parentAgentId: 'agent-main',
      parentSessionId: 'chat:plans',
      capabilities: readOnly,
      lastActivityAtMs: NOW.getTime(),
    });
    renderSidebar({ sessions: [plans, helper] });
    const rowTrigger = screen.getByRole('button', {
      name: 'Actions for Plans',
    });

    await user.click(rowTrigger);
    expect(screen.getByRole('menu', { name: 'Plans actions' })).toBeVisible();
    fireEvent.keyDown(screen.getByRole('menu', { name: 'Plans actions' }), {
      key: 'Escape',
    });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(rowTrigger).toHaveFocus();

    // Escape also closes the row menu's delete-confirmation sub-view.
    await user.click(rowTrigger);
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(screen.getByRole('menuitem', { name: 'Cancel' })).toHaveFocus();
    expect(screen.getByText(/memories are kept/i)).toBeVisible();
    fireEvent.keyDown(screen.getByRole('menu', { name: 'Plans actions' }), {
      key: 'Escape',
    });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(rowTrigger).toHaveFocus();

    // A nested helper row heads its own list but shares the same row menu.
    const helperTrigger = screen.getByRole('button', {
      name: 'Actions for Draft a plan',
    });
    await user.click(helperTrigger);
    expect(
      screen.getByRole('menu', { name: 'Draft a plan actions' }),
    ).toBeVisible();
    fireEvent.keyDown(
      screen.getByRole('menu', { name: 'Draft a plan actions' }),
      {
        key: 'Escape',
      },
    );
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(helperTrigger).toHaveFocus();
  });

  it('closes the row menu and its delete confirmation on a press outside it', async () => {
    const user = userEvent.setup();
    const plans = sessionFixture('chat:plans', {
      title: 'Plans',
      lastActivityAtMs: NOW.getTime(),
    });
    renderSidebar({ sessions: [plans] });
    const rowTrigger = screen.getByRole('button', {
      name: 'Actions for Plans',
    });

    await user.click(rowTrigger);
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(screen.getByText(/memories are kept/i)).toBeVisible();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    // Reopened, the menu shows its actions, not the confirmation.
    await user.click(rowTrigger);
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeVisible();
    expect(screen.queryByText(/memories are kept/i)).not.toBeInTheDocument();
  });

  // C: sidebar paging.
  it('shows a keyboard-reachable Load more sessions button while more sessions remain', async () => {
    const onLoadMore = vi.fn();
    const props = renderSidebar({
      sessions: [
        sessionFixture('chat:1', {
          title: 'One',
          lastActivityAtMs: NOW.getTime(),
        }),
      ],
      hasMore: true,
      loadingMore: false,
      onLoadMore,
    });

    const button = screen.getByRole('button', { name: 'Load more sessions' });
    expect(button).toBeEnabled();
    button.focus();
    expect(button).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(onLoadMore).toHaveBeenCalledOnce();

    props.rerenderWith({ loadingMore: true });
    expect(
      screen.getByRole('button', { name: 'Load more sessions' }),
    ).toBeDisabled();
  });

  it('hides the Load more sessions button once hasMore is false', () => {
    renderSidebar({
      sessions: [sessionFixture('chat:1', { title: 'One' })],
      hasMore: false,
    });
    expect(
      screen.queryByRole('button', { name: 'Load more sessions' }),
    ).not.toBeInTheDocument();
  });

  // D5: focus after a row menu action (Controller ruling 1's parity for the
  // other row actions, plus Delete's own destination).
  it('returns focus to the row trigger after Rename, Archive, and Export', async () => {
    const user = userEvent.setup();
    const plans = sessionFixture('chat:plans', {
      title: 'Plans',
      lastActivityAtMs: NOW.getTime(),
    });
    renderSidebar({ sessions: [plans] });
    const trigger = () =>
      screen.getByRole('button', { name: 'Actions for Plans' });

    await user.click(trigger());
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
    await user.type(
      screen.getByRole('textbox', { name: 'Rename Plans' }),
      '{Enter}',
    );
    await waitFor(() => expect(trigger()).toHaveFocus());

    await user.click(trigger());
    await user.click(screen.getByRole('menuitem', { name: 'Archive' }));
    expect(trigger()).toHaveFocus();

    await user.click(trigger());
    await user.click(screen.getByRole('menuitem', { name: 'Export Markdown' }));
    expect(trigger()).toHaveFocus();
  });

  it('moves focus to the next row, then the previous row, then the search box after Delete', async () => {
    const user = userEvent.setup();
    const make = (id: string, title: string) =>
      sessionFixture(`chat:${id}`, { title, lastActivityAtMs: NOW.getTime() });
    let sessions = [
      make('a', 'Alpha'),
      make('b', 'Bravo'),
      make('c', 'Charlie'),
    ];
    const props = renderSidebar({ sessions });
    const deleteRow = async (title: string) => {
      await user.click(
        screen.getByRole('button', { name: `Actions for ${title}` }),
      );
      await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
      await user.click(
        screen.getByRole('menuitem', { name: 'Delete session' }),
      );
    };

    // Deleting the middle row moves focus to the next row (Charlie).
    await deleteRow('Bravo');
    sessions = sessions.filter((item) => item.title !== 'Bravo');
    props.rerenderWith({ sessions });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Charlie' })).toHaveFocus(),
    );

    // Deleting the last row moves focus to the previous row (Alpha).
    await deleteRow('Charlie');
    sessions = sessions.filter((item) => item.title !== 'Charlie');
    props.rerenderWith({ sessions });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Alpha' })).toHaveFocus(),
    );

    // Deleting the only remaining row falls back to the search box.
    await deleteRow('Alpha');
    sessions = [];
    props.rerenderWith({ sessions });
    await waitFor(() =>
      expect(
        screen.getByRole('searchbox', { name: 'Search sessions' }),
      ).toHaveFocus(),
    );
  });
  // R4 (residual round): focus after a row leaves the list.
  it('moves focus to the next row once an archived or unarchived row leaves the list', async () => {
    const user = userEvent.setup();
    const make = (id: string, title: string, archived = false) =>
      sessionFixture(`chat:${id}`, {
        title,
        archived,
        lastActivityAtMs: NOW.getTime(),
      });
    let sessions = [
      make('a', 'Alpha'),
      make('b', 'Bravo'),
      make('c', 'Charlie'),
    ];
    const props = renderSidebar({ sessions });

    await user.click(screen.getByRole('button', { name: 'Actions for Bravo' }));
    await user.click(screen.getByRole('menuitem', { name: 'Archive' }));
    expect(props.onArchive).toHaveBeenCalledWith(sessions[1], true);
    // The refresh that follows lists Bravo no more.
    sessions = sessions.filter((item) => item.title !== 'Bravo');
    props.rerenderWith({ sessions });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Charlie' })).toHaveFocus(),
    );

    // Unarchive in the archived view does the same (the previous row here).
    sessions = [make('d', 'Delta', true), make('e', 'Echo', true)];
    props.rerenderWith({ sessions, showArchived: true });
    await user.click(screen.getByRole('button', { name: 'Actions for Echo' }));
    await user.click(screen.getByRole('menuitem', { name: 'Unarchive' }));
    expect(props.onArchive).toHaveBeenLastCalledWith(sessions[1], false);
    sessions = sessions.filter((item) => item.title !== 'Echo');
    props.rerenderWith({ sessions });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Delta' })).toHaveFocus(),
    );
  });

  it('forgets the focus target of a Delete or Archive that failed', async () => {
    const user = userEvent.setup();
    const make = (id: string, title: string) =>
      sessionFixture(`chat:${id}`, { title, lastActivityAtMs: NOW.getTime() });
    let sessions = [
      make('a', 'Alpha'),
      make('b', 'Bravo'),
      make('c', 'Charlie'),
    ];
    const props = renderSidebar({
      sessions,
      onDelete: vi.fn().mockResolvedValue(false),
      onArchive: vi.fn().mockResolvedValue(false),
    });

    await user.click(screen.getByRole('button', { name: 'Actions for Bravo' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete session' }));
    await waitFor(() => expect(props.onDelete).toHaveBeenCalledOnce());
    await act(async () => {});
    // Bravo leaves later for another reason (another tab deleted it): focus,
    // wherever it is, is not pulled to the row after it.
    sessions = sessions.filter((item) => item.title !== 'Bravo');
    props.rerenderWith({ sessions });
    await act(async () => {});
    expect(screen.getByRole('button', { name: 'Charlie' })).not.toHaveFocus();

    await user.click(screen.getByRole('button', { name: 'Actions for Alpha' }));
    await user.click(screen.getByRole('menuitem', { name: 'Archive' }));
    await waitFor(() => expect(props.onArchive).toHaveBeenCalledOnce());
    await act(async () => {});
    (document.activeElement as HTMLElement | null)?.blur();
    sessions = sessions.filter((item) => item.title !== 'Alpha');
    props.rerenderWith({ sessions });
    await act(async () => {});
    expect(screen.getByRole('button', { name: 'Charlie' })).not.toHaveFocus();
  });

  it('skips a deleted chat’s own helpers, which move to the top level, when choosing the next row', async () => {
    const user = userEvent.setup();
    const plans = sessionFixture('chat:plans', {
      title: 'Plans',
      lastActivityAtMs: NOW.getTime() - HOUR,
    });
    const helper = sessionFixture('room-9', {
      agentId: 'helper-1',
      kind: 'helper',
      title: 'Draft a plan',
      parentAgentId: 'agent-main',
      parentSessionId: 'chat:plans',
      capabilities: readOnly,
      lastActivityAtMs: NOW.getTime() - 2 * HOUR,
    });
    const old = sessionFixture('chat:old', {
      title: 'Old notes',
      lastActivityAtMs: NOW.getTime() - 40 * 24 * HOUR,
    });
    const props = renderSidebar({ sessions: [plans, helper, old] });

    await user.click(screen.getByRole('button', { name: 'Actions for Plans' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete session' }));
    props.rerenderWith({ sessions: [helper, old] });

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Old notes' })).toHaveFocus(),
    );
  });

  it('keeps one row menu open at a time and closes it on a press elsewhere', async () => {
    const user = userEvent.setup();
    renderSidebar({
      sessions: [
        sessionFixture('chat:a', { title: 'Plan A' }),
        sessionFixture('chat:b', { title: 'Plan B' }),
      ],
    });

    await user.click(
      screen.getByRole('button', { name: 'Actions for Plan A' }),
    );
    expect(screen.getByRole('menu', { name: 'Plan A actions' })).toBeVisible();
    await user.click(
      screen.getByRole('button', { name: 'Actions for Plan B' }),
    );
    expect(
      screen.queryByRole('menu', { name: 'Plan A actions' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('menu', { name: 'Plan B actions' })).toBeVisible();
    await user.click(
      screen.getByRole('searchbox', { name: 'Search sessions' }),
    );
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('marks a session that waits for an approval', () => {
    renderSidebar({
      sessions: [
        sessionFixture('chat:deploy', {
          title: 'Deploy',
          pendingApprovals: 2,
          lastActivityAtMs: NOW.getTime(),
        }),
      ],
    });

    const row = screen.getByRole('button', { name: 'Deploy, needs approval' });
    expect(within(row).getByText('2')).toBeVisible();
  });

  it('never lists an automation check-in thread: its words are in the main chat', () => {
    renderSidebar({
      sessions: [
        sessionFixture('chat:plans', {
          title: 'Plans',
          lastActivityAtMs: NOW.getTime(),
        }),
        sessionFixture('schedule:morning', {
          kind: 'checkin',
          title: 'Morning brief',
          lastActivityAtMs: NOW.getTime(),
        }),
      ],
    });

    expect(screen.getByRole('button', { name: 'Plans' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /Morning brief/ })).toBeNull();
    // Without a check-in left, the kind filter has nothing to offer for it.
    expect(screen.queryByRole('button', { name: 'Check-ins' })).toBeNull();
  });
});
