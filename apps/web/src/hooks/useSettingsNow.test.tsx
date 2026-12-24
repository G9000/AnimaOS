import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { daemon } from '../lib/daemon-api';
import type { AgentDetail } from '../lib/types';
import { summaryFixture, totalsFixture } from '../test/usage';
import { connectorClient } from './useConnectorService';
import { useMemory } from './useMemory';
import { useSettingsNow } from './useSettingsNow';

vi.mock('./useMemory', () => ({ useMemory: vi.fn() }));

const agent = { id: 'agent-main', name: 'Nova', model: 'gpt-5' } as AgentDetail;
const read = (over: Partial<Parameters<typeof useSettingsNow>[0]> = {}) =>
  renderHook((props) => useSettingsNow(props), {
    initialProps: {
      agent,
      agents: [agent],
      enabled: true,
      epoch: 1,
      automationsOn: 2,
      channels: { connected: 1, trouble: 0 },
      ...over,
    },
  });
type Status = Awaited<ReturnType<typeof connectorClient.mailStatus>>;
const mail = (status: string | null, id = 'mail-1') =>
  ({ configured: true, connector: status && { id, status } }) as Status;

beforeEach(() => {
  vi.mocked(useMemory).mockReturnValue({
    loaded: true,
    memories: [{ tags: [] }, { tags: [] }],
    facts: [],
    entities: [{}],
  } as unknown as ReturnType<typeof useMemory>);
  vi.spyOn(daemon, 'coreMemory').mockResolvedValue({
    user: { entries: [{}] },
    notes: { entries: [] },
  } as unknown as Awaited<ReturnType<typeof daemon.coreMemory>>);
  vi.spyOn(daemon, 'usageSummary').mockResolvedValue(
    summaryFixture({ totals: totalsFixture({ costMicros: 1_230_000 }) }),
  );
  vi.spyOn(daemon, 'agentTasks').mockResolvedValue({
    revision: '1',
    tasks: [
      { content: 'A', activeForm: 'A', status: 'in_progress' },
      { content: 'B', activeForm: 'B', status: 'pending' },
    ],
  });
  vi.spyOn(connectorClient, 'mailStatus').mockImplementation(
    async (_agent, provider) => mail(provider === 'gmail' ? 'active' : null),
  );
  vi.spyOn(connectorClient, 'calendarStatus').mockResolvedValue({
    configured: true,
    connector: { id: 'cal-1', status: 'active' },
  } as Awaited<ReturnType<typeof connectorClient.calendarStatus>>);
  vi.spyOn(connectorClient, 'mailDrafts').mockResolvedValue([
    { state: 'pending' },
    { state: 'sent' },
    { state: 'failed' },
  ] as Awaited<ReturnType<typeof connectorClient.mailDrafts>>);
});
afterEach(() => vi.restoreAllMocks());

it('says in a line how each page stands', async () => {
  const { result } = read();
  await waitFor(() =>
    expect(result.current).toMatchObject({
      memory: 'Remembers 4 things',
      permissions: 'Earlier settings',
      // Gmail and its calendar are one account, beside one chat app.
      connections: '2 connected',
      automations: '2 on',
      work: '1 task in progress, 2 drafts to send',
      models: 'gpt-5',
      system: '$1.23 this month',
    }),
  );
});

it('reads nothing until the list of pages shows', () => {
  const { result } = read({ enabled: false });
  expect(result.current).toEqual({});
  expect(daemon.usageSummary).not.toHaveBeenCalled();
  expect(connectorClient.mailStatus).not.toHaveBeenCalled();
});

it('leaves out what it could not read, rather than guess', async () => {
  vi.mocked(daemon.agentTasks).mockRejectedValue(new Error('no'));
  vi.mocked(connectorClient.mailStatus).mockRejectedValue(new Error('no'));
  vi.mocked(daemon.usageSummary).mockRejectedValue(new Error('no'));
  const { result } = read({ automationsOn: null });
  await waitFor(() => expect(result.current.memory).toBeDefined());
  expect(result.current.work).toBeUndefined();
  expect(result.current.connections).toBeUndefined();
  expect(result.current.automations).toBeUndefined();
  expect(result.current.system).toBeUndefined();
});

it('puts a connection that needs the owner first', async () => {
  vi.mocked(connectorClient.mailStatus).mockImplementation(
    async (_agent, provider) =>
      mail(provider === 'outlook' ? 'reauthRequired' : null),
  );
  const { result } = read({ channels: { connected: 0, trouble: 1 } });
  await waitFor(() =>
    expect(result.current.connections).toMatchObject({
      props: { children: '2 need you' },
    }),
  );
});

it('drops one agent’s lines when another is shown', async () => {
  const { result, rerender } = read();
  await waitFor(() => expect(result.current.system).toBeDefined());
  vi.mocked(daemon.usageSummary).mockReturnValue(new Promise(() => undefined));
  const other = { ...agent, id: 'agent-b', name: 'Bo' };
  rerender({
    agent: other,
    agents: [other],
    enabled: true,
    epoch: 1,
    automationsOn: 0,
    channels: { connected: 0, trouble: 0 },
  });
  expect(result.current.system).toBeUndefined();
  expect(result.current.automations).toBe('Nothing runs on its own');
});

it('names an agent’s own mode, and gives a helper none', () => {
  const now = (permissionMode: typeof agent.permissionMode, helper = false) => {
    const shown = {
      ...agent,
      permissionMode,
      workspaceRole: helper ? ('helper' as const) : agent.workspaceRole,
    };
    return read({ agent: shown, agents: [shown] }).result.current.permissions;
  };
  expect(now('full_access')).toBe('Full access');
  expect(now(null)).toBe('Earlier settings');
  expect(now(null, true)).toBeUndefined();
});
