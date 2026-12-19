import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ChatCapabilities, ChatToolReadiness } from '@animaos/sdk';
import { chatCapabilitiesApi } from '../lib/daemon-api';
import { sessionFixture } from '../test/sessions';
import { deferred } from '../test/view-harness';
import { ChatReadiness } from './ChatReadiness';

vi.mock('../lib/daemon-api', () => ({ chatCapabilitiesApi: { get: vi.fn() } }));
afterEach(() => vi.resetAllMocks());

const get = vi.mocked(chatCapabilitiesApi.get);
const agent = { id: 'agent-main', name: 'Nova', toolNames: ['read_file'] };
const session = sessionFixture('chat:one', { title: 'Project launch' });
const props = { agent, session, online: true, epoch: 1, navigate: vi.fn() };
const native: ChatToolReadiness = {
  name: 'read_file',
  origin: 'native',
  installed: true,
  configured: true,
  permitted: true,
  verified: true,
  stale: false,
  available: true,
  approval: 'allow',
  check: 'Checked the local workspace and grants.',
  reason: null,
  repair: null,
};
const snapshot: ChatCapabilities = {
  agentId: agent.id,
  sessionId: session.id,
  basis: 'next_owner_turn',
  preparing: false,
  runId: null,
  notice: 'Each call is checked again.',
  tools: [
    {
      name: 'read_file',
      origin: 'native',
      description: 'Read workspace files',
      approval: 'allow',
      risk: 'read',
      argumentDependent: false,
      available: true,
      reason: null,
    },
  ],
  connections: [{ id: 'server-2', label: 'Research library', state: 'ready' }],
  readiness: { checkedAtMs: 1700000000000, tools: [native] },
};

function refresh() {
  fireEvent.click(screen.getByRole('button', { name: 'Recheck chat tools' }));
}

it('shows local checks, source, approval and reasons, and searches scoped tools', async () => {
  get.mockResolvedValue({
    ...snapshot,
    readiness: {
      checkedAtMs: 1700000000000,
      tools: [
        native,
        {
          ...native,
          name: 'mcp_lookup',
          origin: 'mcp',
          connectionId: 'server-2',
          approval: 'ask',
        },
        {
          ...native,
          name: 'search_mail',
          configured: false,
          verified: false,
          available: false,
          check: 'Checked saved accounts.',
          reason: 'Mail is disconnected.',
          repair: 'connections',
        },
      ],
    },
  });
  render(<ChatReadiness {...props} />);
  expect(await screen.findByText('read_file')).toBeVisible();
  expect(screen.getByText(/2 of 3 available/)).toBeVisible();
  expect(screen.getByText(/Nova.*Project launch.*next/i)).toBeVisible();
  expect(screen.getByRole('time')).toHaveAttribute(
    'datetime',
    new Date(1700000000000).toISOString(),
  );
  expect(screen.getByText(/no tools or external services/i)).toBeVisible();
  expect(screen.getByText(/MCP.*Research library/)).toBeVisible();
  expect(screen.getByText(/needs approval/i)).toBeVisible();
  const mail = within(screen.getByText('search_mail').closest('li')!);
  expect(mail.getByText('Unavailable')).toBeVisible();
  expect(
    mail.getByText(/Installed.*Not configured.*Permitted.*Unverified/),
  ).toBeVisible();
  expect(mail.getByText('Mail is disconnected.')).toBeVisible();
  expect(mail.getByText('Checked saved accounts.')).toBeVisible();
  fireEvent.click(mail.getByRole('button', { name: /open connections/i }));
  expect(props.navigate).toHaveBeenCalledWith({
    kind: 'page',
    page: 'connectors',
  });
  const search = screen.getByRole('searchbox', { name: /search chat tools/i });
  fireEvent.change(search, { target: { value: 'workspace files' } });
  expect(screen.getByText('read_file')).toBeVisible();
  expect(screen.queryByText('search_mail')).toBeNull();
  fireEvent.change(search, { target: { value: 'RESEARCH LIBRARY' } });
  expect(screen.getByText('mcp_lookup')).toBeVisible();
  expect(screen.queryByText('read_file')).toBeNull();
  expect(get).toHaveBeenCalledTimes(1);
});

it('preserves stale and revoked evidence in an active turn and targets only its server or permissions', async () => {
  get.mockResolvedValue({
    ...snapshot,
    basis: 'active_turn',
    runId: 'run-1',
    readiness: {
      checkedAtMs: 1700000000000,
      tools: [
        {
          ...native,
          name: 'mcp_lookup',
          origin: 'mcp',
          connectionId: 'server-2',
          stale: true,
          verified: false,
          available: false,
          reason: 'The saved tool changed.',
          repair: 'mcp',
        },
        {
          ...native,
          permitted: false,
          available: false,
          approval: 'deny',
          reason: 'Owner policy denies this tool.',
          repair: 'permissions',
        },
      ],
    },
  });
  render(
    <>
      <ChatReadiness {...props} />
      <article id="mcp-server-server-1" tabIndex={-1}>
        Other server
      </article>
      <article id="mcp-server-server-2" tabIndex={-1}>
        Selected server
      </article>
    </>,
  );
  expect(await screen.findByText(/0 of 2 available/)).toBeVisible();
  expect(screen.getByText(/current turn/i)).toBeVisible();
  expect(screen.getByText(/stale/i)).toBeVisible();
  expect(screen.getByText(/not permitted/i)).toBeVisible();
  expect(screen.getByText('Owner policy denies this tool.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /review mcp/i }));
  expect(screen.getByText('Selected server')).toHaveFocus();
  fireEvent.click(screen.getByRole('button', { name: /open permissions/i }));
  expect(props.navigate).toHaveBeenCalledWith({
    kind: 'page',
    page: 'approvals',
  });
  expect(get).toHaveBeenCalledTimes(1);
});

it('clears results and ignores superseded responses across chat, connection, grant and agent changes', async () => {
  const old = deferred<ChatCapabilities>();
  const next = sessionFixture('chat:two', { origin: 'api' });
  const scoped = { ...snapshot, sessionId: next.id };
  get.mockReturnValueOnce(old.promise).mockResolvedValue(scoped);
  const { rerender } = render(<ChatReadiness {...props} />);
  const firstSignal = get.mock.calls[0][2]?.signal;
  rerender(<ChatReadiness {...props} session={next} />);
  expect(firstSignal?.aborted).toBe(true);
  expect(await screen.findByText('read_file')).toBeVisible();
  await act(async () => old.resolve({ ...snapshot, readiness: undefined }));
  expect(screen.getByText('read_file')).toBeVisible();
  rerender(<ChatReadiness {...props} session={next} online={false} />);
  expect(screen.queryByText('read_file')).toBeNull();
  expect(screen.getByText(/offline/i)).toBeVisible();
  expect(get).toHaveBeenCalledTimes(2);
  rerender(<ChatReadiness {...props} session={next} />);
  expect(await screen.findByText('read_file')).toBeVisible();
  const pending = deferred<ChatCapabilities>();
  get
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue({ ...scoped, readiness: undefined });
  rerender(<ChatReadiness {...props} session={next} epoch={2} />);
  expect(screen.queryByText('read_file')).toBeNull();
  rerender(
    <ChatReadiness
      {...props}
      session={next}
      epoch={2}
      agent={{ ...agent, toolNames: [] }}
    />,
  );
  await act(async () => pending.resolve(scoped));
  expect(screen.queryByText('read_file')).toBeNull();
  expect(get).toHaveBeenCalledTimes(5);
  rerender(<ChatReadiness {...props} agent={{ ...agent, id: 'second' }} />);
  expect(screen.getByText(/open a direct chat/i)).toBeVisible();
  expect(get).toHaveBeenCalledTimes(5);
});

it('does not substitute another session for a missing, archived, delegated or imported chat', () => {
  const { rerender } = render(<ChatReadiness {...props} session={null} />);
  for (const blocked of [
    sessionFixture('mail', { kind: 'email', origin: 'email' }),
    sessionFixture('archived', { archived: true }),
    sessionFixture('imported', { origin: 'import' }),
    sessionFixture('delegated', { parentRunId: 'run-2' }),
    sessionFixture('helper', { parentAgentId: 'agent-main' }),
    sessionFixture('other', { agentId: 'agent-2' }),
  ])
    rerender(<ChatReadiness {...props} session={blocked} />);
  expect(get).not.toHaveBeenCalled();
});

it('keeps an older or failed check separate from inventory and retries only this chat', async () => {
  get
    .mockResolvedValueOnce({ ...snapshot, readiness: undefined })
    .mockRejectedValueOnce(new Error('private provider detail'))
    .mockResolvedValueOnce({ ...snapshot, agentId: 'another' })
    .mockResolvedValueOnce({
      ...snapshot,
      readiness: {
        checkedAtMs: 1700000000000,
        tools: [
          {
            ...native,
            available: false,
            repair: 'refresh',
            reason: 'Check again.',
          },
        ],
      },
    })
    .mockResolvedValue(snapshot);
  render(<ChatReadiness {...props} />);
  expect(
    await screen.findByText(/does not report tool readiness/i),
  ).toBeVisible();
  expect(screen.queryByText('read_file')).toBeNull();
  refresh();
  expect(await screen.findByRole('alert')).not.toHaveTextContent(
    'private provider detail',
  );
  refresh();
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(screen.queryByText('read_file')).toBeNull();
  refresh();
  fireEvent.click(
    await screen.findByRole('button', { name: /recheck read_file/i }),
  );
  expect(await screen.findByText(/1 of 1 available/)).toBeVisible();
  expect(get).toHaveBeenCalledTimes(5);
  for (const [owner, chat, options] of get.mock.calls) {
    expect([owner, chat]).toEqual([agent.id, session.id]);
    expect(options?.signal).toBeInstanceOf(AbortSignal);
  }
});

it.each([
  { installed: false },
  { configured: false },
  { permitted: false },
  { stale: true },
  { approval: null },
  { approval: 'deny' as const },
  { origin: 'mcp' as const, connectionId: undefined },
])('rejects contradictory availability evidence %o', async (change) => {
  get.mockResolvedValue({
    ...snapshot,
    readiness: {
      checkedAtMs: 1700000000000,
      tools: [{ ...native, ...change }],
    },
  });
  render(<ChatReadiness {...props} />);
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(screen.queryByText(/1 of 1 available/)).toBeNull();
});

it('does not promote incomplete, mismatched or preparing checks to available', async () => {
  get
    .mockResolvedValueOnce({ ...snapshot, sessionId: 'old' })
    .mockResolvedValueOnce({
      ...snapshot,
      readiness: { checkedAtMs: NaN, tools: [native] },
    })
    .mockResolvedValueOnce({
      ...snapshot,
      basis: 'active_turn',
      preparing: true,
    })
    .mockResolvedValueOnce({
      ...snapshot,
      readiness: { checkedAtMs: 1700000000000, tools: [] },
    });
  render(<ChatReadiness {...props} />);
  expect(await screen.findByRole('alert')).toBeVisible();
  refresh();
  expect(await screen.findByRole('alert')).toBeVisible();
  refresh();
  expect(await screen.findByText(/preparing its tools/i)).toBeVisible();
  expect(screen.queryByText('read_file')).toBeNull();
  refresh();
  expect(await screen.findByText(/no tools were reported/i)).toBeVisible();
  expect(screen.queryByText('read_file')).toBeNull();
});

it('previews available tools first and searches beyond the collapsed rows', async () => {
  const tools = Array.from({ length: 12 }, (_, i) => ({
    ...native,
    name: `tool_${i}`,
    available: i >= 6,
    verified: false,
  }));
  get.mockResolvedValue({
    ...snapshot,
    readiness: { checkedAtMs: 1700000000000, tools },
  });
  render(<ChatReadiness {...props} />);
  const expand = await screen.findByRole('button', {
    name: 'Show all 12 tools',
  });
  expect(screen.getAllByRole('listitem')).toHaveLength(4);
  expect(screen.getByText('tool_6')).toBeVisible();
  expect(screen.queryByText('tool_0')).toBeNull();
  expect(screen.getAllByText(/unverified/i)).toHaveLength(4);
  fireEvent.click(expand);
  expect(screen.getAllByRole('listitem')).toHaveLength(12);
  fireEvent.click(screen.getByRole('button', { name: 'Show fewer tools' }));
  fireEvent.change(screen.getByRole('searchbox'), {
    target: { value: 'tool_11' },
  });
  expect(screen.getByText('tool_11')).toBeVisible();
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  expect(get).toHaveBeenCalledTimes(1);
});
