import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AgentTasks } from '@animaos/sdk';
import { createAgent } from '@ui-sdk/react/agent';

import { daemon } from '../lib/daemon-api';
import type { AgentDetail } from '../lib/types';
import { render, renderClosed, row, toggleRow } from '../test/render-open';
import { deferred } from '../test/view-harness';
import { WorkPage } from './WorkPage';

const agents: AgentDetail[] = ['Alpha', 'Beta'].map((name) => ({
  id: name.toLowerCase(),
  name,
  provider: 'test',
  model: 'test',
  status: 'Idle',
  toolNames: [],
  messages: [],
  created_at_ms: 0,
  token_usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
}));
const list = (
  content: string,
  status: 'pending' | 'in_progress' | 'completed' | 'cancelled' = 'pending',
): AgentTasks => ({
  revision: content,
  tasks: [{ id: content, content, activeForm: `${content} now`, status }],
});
const empty: AgentTasks = { revision: '0', tasks: [] };
const onOpenChat = vi.fn();

function Page({
  team = [agents[0]],
  online = true,
}: {
  team?: AgentDetail[];
  online?: boolean;
}) {
  return (
    <WorkPage
      agent={team[0]}
      agents={team}
      online={online}
      epoch={0}
      disabled={false}
      onOpenChat={onOpenChat}
      onUseFile={async () => undefined}
    />
  );
}
/** The Tasks card without the editor, which reads its list by itself. */
const tasks = () => within(row('Tasks'));
const rowTitles = () =>
  [
    ...document.querySelectorAll('#settings-tasks .sk-more-body .sk-row-title'),
  ].map((item) => item.textContent);

beforeEach(() => {
  sessionStorage.clear();
  onOpenChat.mockReset();
  // Only the tasks are under test; the rest of the page stays loading.
  vi.spyOn(daemon, 'listWorkspaceFiles').mockReturnValue(new Promise(() => {}));
  vi.spyOn(daemon, 'agentJobs').mockReturnValue(new Promise(() => {}));
  vi.spyOn(daemon, 'goals').mockReturnValue(new Promise(() => {}));
  vi.spyOn(globalThis, 'fetch').mockReturnValue(new Promise(() => {}));
});
afterEach(() => vi.restoreAllMocks());

it('summarizes empty tasks and a partial file list without opening their editors', async () => {
  vi.spyOn(daemon, 'agentTasks').mockResolvedValue(empty);
  vi.mocked(daemon.listWorkspaceFiles).mockResolvedValue({
    files: [
      { path: 'notes.md', name: 'notes.md', sizeBytes: 4, modifiedAtMs: null },
    ],
    truncated: true,
  });
  renderClosed(<Page />);
  await screen.findByText('None open');
  expect(await screen.findByText('1+ files')).toBeVisible();
  for (const title of ['Tasks', 'Email drafts', 'Files']) {
    expect(row(title).open).toBe(false);
  }
  expect(row('Files')).toHaveAttribute('id', 'settings-files');
  expect(row('Email drafts')).toHaveAttribute('id', 'settings-drafts');
  expect(screen.getByText('notes.md')).not.toBeVisible();
  toggleRow('Files');
  expect(screen.getByText('notes.md')).toBeVisible();
  expect(daemon.agentTasks).toHaveBeenCalledTimes(1);
});

it('reveals current work and opens the right agent’s chat through its named action', async () => {
  vi.spyOn(daemon, 'agentTasks').mockResolvedValue(
    list('Review plan', 'in_progress'),
  );
  renderClosed(<Page />);
  expect(await screen.findByText('1 open')).toBeVisible();
  expect(row('Tasks').open).toBe(true);
  expect(row('Review plan').open).toBe(false);
  toggleRow('Review plan');
  const ui = createAgent();
  expect(ui.snapshot().some((item) => item.label === 'Open chat')).toBe(true);
  await act(async () => {
    const result = await ui.act({
      steps: [{ ref: 'Open chat', action: 'press' }],
    });
    expect(result.ok, result.error?.message).toBe(true);
  });
  expect(onOpenChat).toHaveBeenCalledExactlyOnceWith('alpha');
});

it('shows what is being worked on first, and calls a cancelled task cancelled', async () => {
  vi.spyOn(daemon, 'agentTasks').mockResolvedValue({
    revision: '1',
    tasks: [
      ...list('Later').tasks,
      ...list('Now', 'in_progress').tasks,
      ...list('Retired experiment', 'cancelled').tasks,
      ...list('Shipped', 'completed').tasks,
    ],
  });
  render(<Page />);
  await waitFor(() =>
    expect(rowTitles()).toEqual([
      'Now',
      'Later',
      '2 finished',
      'Add or change tasks',
    ]),
  );
  expect(row('Now')).toHaveTextContent('Working on it');
  expect(row('Later')).toHaveTextContent('Not started');
  const finished = within(row('2 finished'));
  expect(
    finished.getByText('Retired experiment').closest('.sk-line'),
  ).toHaveTextContent('Cancelled');
  expect(finished.getByText('Shipped').closest('.sk-line')).toHaveTextContent(
    'Done',
  );
});

it('says whose task it is when there are several agents, and opens that chat', async () => {
  vi.spyOn(daemon, 'agentTasks').mockImplementation(async (id) =>
    list(`${id} task`),
  );
  render(<Page team={agents} />);
  await waitFor(() => expect(row('beta task')).toHaveTextContent('Beta'));
  expect(row('alpha task')).toHaveTextContent('Alpha');
  fireEvent.click(
    within(row('beta task')).getByRole('button', { name: 'Open chat' }),
  );
  expect(onOpenChat).toHaveBeenCalledExactlyOnceWith('beta');
});

it('keeps one agent’s tasks when another’s cannot be read, and tries again', async () => {
  let broken = true;
  vi.spyOn(daemon, 'agentTasks').mockImplementation(async (id) => {
    if (id === 'beta' && broken) throw new Error('Unavailable');
    return id === 'beta' ? empty : list('Write campaign');
  });
  render(<Page team={agents} />);
  expect(await tasks().findByRole('alert')).toHaveTextContent(
    'Could not load Beta’s tasks: Unavailable',
  );
  expect(row('Write campaign')).toBeVisible();
  broken = false;
  fireEvent.click(tasks().getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(tasks().queryByRole('alert')).toBeNull());
  expect(row('Write campaign')).toBeVisible();
  expect(tasks().queryByRole('button', { name: 'Try again' })).toBeNull();
});

it('reads nothing while offline', () => {
  const read = vi.spyOn(daemon, 'agentTasks');
  render(<Page online={false} />);
  expect(tasks().getByText('Reconnect to see the tasks.')).toBeVisible();
  expect(read).not.toHaveBeenCalled();
});

it.each(['success', 'error'] as const)(
  'ignores a read from before the connection dropped that ends in %s',
  async (outcome) => {
    const old = deferred<AgentTasks>();
    const fresh = deferred<AgentTasks>();
    const read = vi
      .spyOn(daemon, 'agentTasks')
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(fresh.promise)
      // The editor's own read, once the list is there.
      .mockResolvedValue(empty);
    const view = render(<Page />);
    view.rerender(<Page online={false} />);
    view.rerender(<Page />);
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => {
      if (outcome === 'success') old.resolve(list('Obsolete task'));
      else old.reject(new Error('Obsolete list error'));
    });
    expect(tasks().getByText('Loading tasks…')).toBeVisible();
    expect(screen.queryByText('Obsolete task')).toBeNull();
    expect(tasks().queryByRole('alert')).toBeNull();
    await act(async () => fresh.resolve(list('Current task')));
    expect(row('Current task')).toBeVisible();
  },
);

it('hides saved tasks on disconnect, then reads them once more', async () => {
  const fresh = deferred<AgentTasks>();
  vi.spyOn(daemon, 'agentTasks').mockResolvedValue(list('Saved task'));
  const view = render(<Page />);
  await waitFor(() => expect(row('Saved task')).toBeVisible());
  view.rerender(<Page online={false} />);
  expect(screen.queryByText('Not started')).toBeNull();
  const read = vi.mocked(daemon.agentTasks).mockReturnValue(fresh.promise);
  read.mockClear();
  view.rerender(<Page />);
  expect(rowTitles()).not.toContain('Saved task');
  await act(async () => fresh.resolve(empty));
  expect(tasks().getByText(/No open tasks/)).toBeVisible();
});

it('reads the list again when an agent starts or stops, not on every poll', async () => {
  const read = vi
    .spyOn(daemon, 'agentTasks')
    .mockResolvedValue(list('Saved task'));
  const view = render(<Page />);
  await waitFor(() => expect(row('Saved task')).toBeVisible());
  const settled = async () => {
    await act(async () => undefined);
    return read.mock.calls.length;
  };
  const before = await settled();
  // The same agents, polled again.
  view.rerender(<Page team={[{ ...agents[0] }]} />);
  expect(await settled()).toBe(before);
  view.rerender(<Page team={[{ ...agents[0], status: 'Running' }]} />);
  expect(await settled()).toBeGreaterThan(before);
});

it('keeps an unsaved change in the editor through a lost connection', async () => {
  vi.spyOn(daemon, 'agentTasks').mockResolvedValue(list('Saved task'));
  const save = vi.spyOn(daemon, 'updateAgentTasks');
  const view = render(<Page />);
  const task = await screen.findByLabelText('Task 1');
  fireEvent.change(task, { target: { value: 'Unsaved Work task' } });
  view.rerender(<Page online={false} />);
  expect(screen.getByLabelText('Task 1')).toBe(task);
  expect(task).toHaveValue('Unsaved Work task');
  expect(task).toBeDisabled();
  expect(save).not.toHaveBeenCalled();
});
