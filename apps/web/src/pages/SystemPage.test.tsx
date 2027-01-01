import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StatusTooOldError } from '@animaos/sdk';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { COMPANION_UNREACHABLE } from '../lib/approvals';
import { OwnerApiKeyGate } from '../components/OwnerApiKeyGate';
import {
  clearOwnerApiKey,
  ownerApiKeyHeaders,
  setOwnerApiKey,
} from '../lib/owner-api-key';
import { daemon, systemApi } from '../lib/daemon-api';
import { HEALTH_LOADING, HEALTH_TOO_OLD } from '../lib/status';
import type { AgentDetail } from '../lib/types';
import { render, renderClosed, row, toggleRow } from '../test/render-open';
import { statusFixture } from '../test/system';
import { SystemPage } from './SystemPage';

// Each has its own tests.
vi.mock('../components/usage/CostSection', () => ({ CostSection: () => null }));
vi.mock('../components/memory/MemorySearchStatus', () => ({
  MemorySearchStatus: () => null,
}));
const log = vi.hoisted(() => vi.fn());
vi.mock('./LogsPage', () => ({
  LogsPage: (props: { online: boolean }) => {
    log(props);
    return <p>Log lines</p>;
  },
}));

const agent = {
  id: 'agent-main',
  name: 'Nova',
  provider: 'openai',
  model: 'gpt-4.1',
  toolNames: [],
  created_at_ms: 1,
  status: 'Idle',
  token_usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 1_500 },
  system: '',
  messages: [],
} as AgentDetail;

const page = (online = true, selected = agent) => (
  <SystemPage
    agent={selected}
    agents={[selected]}
    workspace={{
      configured: true,
      workspace: {
        rootPath: 'C:/work/northwind',
        companyName: 'Northwind',
        mission: 'Map supply chains',
        values: [],
        hasAvatar: false,
      },
      defaultRoot: 'C:/work',
    }}
    online={online}
    epoch={1}
  />
);
const health = () => within(screen.getByRole('region', { name: 'Health' }));
const line = (name: string) =>
  within(row('What was checked')).getByText(name).closest('.sk-line')!;

beforeEach(() => {
  log.mockClear();
  vi.spyOn(daemon, 'capabilities').mockResolvedValue({
    schemaVersion: 1,
    tools: [],
    persistence: {
      controlPlane: 'local',
      memory: 'local',
      executionJournal: false,
    },
    extensions: [],
    limitations: [],
  });
  vi.spyOn(daemon, 'status').mockResolvedValue(statusFixture());
  vi.spyOn(systemApi, 'status').mockResolvedValue({
    supervised: false,
    version: '0.3.0',
  });
});
afterEach(() => {
  localStorage.clear();
  clearOwnerApiKey();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('forgets only this console after a successful owner-authorized sign-out', async () => {
  const user = userEvent.setup();
  localStorage.setItem('anima.consoleSession', 'browser-half');
  localStorage.setItem('other', 'keep');
  setOwnerApiKey('key');
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetch);
  render(<OwnerApiKeyGate>{page()}</OwnerApiKeyGate>);
  const button = await screen.findByRole('button', {
    name: 'Forget this browser',
  });
  expect(button).toHaveAttribute('data-agent-confirm');
  button.focus();
  await user.keyboard('{Enter}');
  expect(await screen.findByText(/Could not sign out/)).toBeVisible();
  expect(localStorage.getItem('anima.consoleSession')).toBe('browser-half');
  expect(fetch.mock.calls[1][0]).toBe('/api/system/session');
  expect(fetch.mock.calls[1][1]).toMatchObject({
    method: 'DELETE',
    credentials: 'same-origin',
  });
  expect(fetch.mock.calls[1][1].headers.get('x-anima-console-session')).toBe(
    'browser-half',
  );
  expect(fetch.mock.calls[1][1].headers.get('x-api-key')).toBe('key');
  await user.click(button);
  expect(
    await screen.findByText(/this tab will connect automatically/i),
  ).toBeVisible();
  expect(localStorage.getItem('anima.consoleSession')).toBeNull();
  expect(localStorage.getItem('other')).toBe('keep');
  expect(ownerApiKeyHeaders()).toEqual({});
});

it('labels an agent without reported token counts', async () => {
  render(
    page(true, {
      ...agent,
      token_usage: {
        ...agent.token_usage,
        total_tokens: 0,
        usage_status: 'unknown',
      },
    }),
  );
  expect(await screen.findByText('Unavailable')).toBeVisible();
});

it('says everything works, and what was checked behind it', async () => {
  render(page());
  expect(screen.getByText(HEALTH_LOADING)).toBeVisible();
  expect(await screen.findByText('Everything works')).toBeVisible();
  for (const name of [
    'Readiness',
    'Storage',
    'Providers',
    'Connectors',
    'Automations',
    'Pending approvals',
    'Runs',
    'Daemon',
  ])
    expect(line(name)).toHaveTextContent(/OK$/);
  expect(line('Providers')).toHaveTextContent('1 of 2 configured');
  expect(line('Daemon')).toHaveTextContent('Build abc1234');
  expect(line('Daemon')).toHaveTextContent('Up 3h 05m');
});

it('names what is wrong, with the page that puts it right', async () => {
  vi.mocked(daemon.status).mockResolvedValue(
    statusFixture({
      automations: { total: 4, enabled: 3, failing: 1, failuresTotal: 2 },
    }),
  );
  render(page());
  expect(
    await health().findByRole('link', { name: 'Review automations' }),
  ).toHaveAttribute('href', '#/automations');
  expect(screen.queryByText('Everything works')).toBeNull();
  expect(line('Automations')).toHaveTextContent(/Needs attention$/);
});

it('does not take a waiting question for something broken', async () => {
  vi.mocked(daemon.status).mockResolvedValue(
    statusFixture({ approvals: { pending: 2 } }),
  );
  render(page());
  expect(await screen.findByText('Everything works')).toBeVisible();
  expect(line('Pending approvals')).toHaveTextContent(
    '2 requests are waiting for you',
  );
});

it('shows a storage error as text, with hidden characters revealed', async () => {
  const base = statusFixture();
  vi.mocked(daemon.status).mockResolvedValue(
    statusFixture({
      storage: {
        ...base.storage,
        history: {
          ...base.storage.history,
          healthy: false,
          lastError: 'write failed <b>[redacted]</b>\u200b',
        },
      },
    }),
  );
  const { container } = render(page());
  await waitFor(() => expect(line('Storage')).toHaveTextContent(/Problem$/));
  expect(line('Storage')).toHaveTextContent(
    'Last error: write failed <b>[redacted]</b>⟨U+200B⟩',
  );
  expect(container.querySelector('b')).toBeNull();
});

it('says when it cannot tell, and tries again', async () => {
  const view = render(page(false));
  expect(health().getByText(COMPANION_UNREACHABLE)).toBeVisible();
  expect(daemon.status).not.toHaveBeenCalled();

  vi.mocked(daemon.status).mockRejectedValueOnce(new TypeError('offline'));
  view.rerender(page());
  expect(await health().findByRole('alert')).toHaveTextContent(
    COMPANION_UNREACHABLE,
  );
  await userEvent.click(health().getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Everything works')).toBeVisible();
});

it('asks for an update when the program is too old to say', async () => {
  vi.mocked(daemon.status).mockRejectedValue(new StatusTooOldError());
  render(page());
  expect(await screen.findByText(HEALTH_TOO_OLD)).toBeVisible();
});

it('copies a report without the log when the log cannot be read', async () => {
  const user = userEvent.setup();
  const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
  vi.spyOn(daemon, 'logs').mockRejectedValue(new Error('no log'));
  render(page());
  await user.click(await screen.findByRole('button', { name: 'Copy report' }));
  expect(await screen.findByText('Report copied.')).toBeVisible();
  expect(JSON.parse(copy.mock.calls[0][0])).toEqual({
    status: statusFixture(),
    recentLogs: [],
  });
});

it('says where commands run, and follows the log only once it is open', async () => {
  renderClosed(page());
  expect(row('Nova lives on')).toHaveTextContent('Anima host');
  expect(row('Commands run')).toHaveTextContent('C:/work/northwind');
  await screen.findByText('Everything works');
  expect(log).not.toHaveBeenCalled();
  toggleRow('Activity log');
  expect(await screen.findByText('Log lines')).toBeInTheDocument();
  expect(log).toHaveBeenLastCalledWith({ online: true });
});

it('separates the Anima host from configured command targets', async () => {
  vi.mocked(daemon.capabilities).mockResolvedValue({
    ...(await daemon.capabilities()),
    runtime: {
      instanceId: 'instance-test',
      observedAtMs: 1,
      daemonVersion: '0.1.0',
      images: {
        ledgerVersion: 1,
        observationVersion: 1,
        configuration: { state: 'unconfigured', reason: '' },
      },
      pdfPages: { version: 1 },
      limits: '',
    },
    executionTargets: [
      { id: 'work', label: 'Default', backend: 'local', maxTimeoutMs: 5000 },
      { id: 'box', label: 'Build', backend: 'docker', maxTimeoutMs: 5000 },
      { id: 'worker', label: 'Remote', backend: 'ssh', maxTimeoutMs: 5000 },
    ],
  });
  render(page());
  expect(await screen.findByText('instance-test')).toBeVisible();
  const execution = row('Commands run');
  expect(execution).toHaveTextContent('C:/work/northwind');
  expect(execution).toHaveTextContent('work · Local');
  expect(execution).toHaveTextContent('box · Docker');
  expect(execution).toHaveTextContent('worker · SSH');
  expect(execution).not.toHaveTextContent(/not available yet/);
});

it('does not present a partial list of command targets as confirmed', async () => {
  vi.mocked(daemon.capabilities).mockResolvedValue({
    ...(await daemon.capabilities()),
    executionTargets: [
      { id: 'work', label: 'Default', backend: 'local', maxTimeoutMs: 5000 },
      {
        id: 'future',
        label: 'Unknown',
        backend: 'new' as 'ssh',
        maxTimeoutMs: 5000,
      },
    ],
  });
  render(page());
  await screen.findByText('Everything works');
  const execution = row('Commands run');
  expect(execution).toHaveTextContent(
    'Command targets could not be confirmed.',
  );
  expect(execution).not.toHaveTextContent('work · Local');
});
