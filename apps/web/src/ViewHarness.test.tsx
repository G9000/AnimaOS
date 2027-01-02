import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createAgent } from '@ui-sdk/react/agent';
import { render, row } from './test/render-open';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveAppearancePreferences } from './lib/appearance-preferences';
import {
  DaemonConnectionError,
  DaemonHttpError,
  DaemonTooOldError,
  StatusTooOldError,
  type Session,
  type SessionMessage,
  type BrowserPolicy,
  type ChatResult,
  type SessionImages,
} from '@animaos/sdk';

import { toolNamesForProfile } from './lib/agent-access';
import { deferred, lifecyclePreview, snapshot } from './test/view-harness';
import { communityBundle } from './test/community-bundles';
import {
  chatCapabilitiesApi,
  daemon,
  mcpOwnerApi,
  communityBundlesOwnerApi,
  type McpConnection,
  type DaemonProvider,
  type DaemonSnapshot,
} from './lib/daemon-api';
import {
  SESSION_LIST_LIVE_POLL_MS,
  SESSION_LIST_POLL_MS,
} from './hooks/useCompanionSessions';
import { STREAM_RETRY_MIN_MS } from './hooks/useAgentEvents';
import { LIVE_REFRESH_DELAY_MS } from './hooks/useLiveSession';
import {
  SESSION_MESSAGES_LIVE_POLL_MS,
  SESSION_MESSAGES_POLL_MS,
} from './hooks/useSessionMessages';
import { SEND_RETRY_DELAYS_MS } from './hooks/useSessionSends';
import {
  BOOTSTRAP_POLL_MS,
  BOOTSTRAP_SUMMARY_POLL_MS,
} from './hooks/useDaemonBootstrap';
import { automationFixture } from './test/automations';
import { memoryFixture } from './test/memory';
import { sessionFixture } from './test/sessions';
import { discordFixture } from './test/discord';
import { skillFixture } from './test/skills';
import { logLineFixture, statusFixture } from './test/system';
import { groupFixture, summaryFixture, totalsFixture } from './test/usage';
import {
  approvalEvent,
  approvalFixture,
  deltaEvent,
  idleAgentEvents,
  messageCreatedEvent,
  resyncEvent,
  runEvent,
  runFixture,
  scriptedAgentEvents,
  sessionEvent,
  snapshotEvent,
  snapshotRun,
  steeredEvent,
  toolFinishedEvent,
  toolStartedEvent,
} from './test/live';
import { ViewHarness } from './ViewHarness';
import { registerAttachmentJourneys } from './test/view-harness-attachments';

/** The custom tools Permissions shows as chips, in name order. */
const shownTools = () =>
  [...document.querySelectorAll('.access-tool-chip')]
    .map((chip) => chip.textContent ?? '')
    .sort();

// The controller journeys exercise the real child panel against an offline preview.
// Error and stale-response behavior is covered in AgentFilesPanel.test.tsx.
beforeEach(() => {
  vi.spyOn(daemon, 'workspaceContext').mockResolvedValue({
    revision: 'offline-workspace-context',
    status: 'independent',
    binding: null,
    connections: [],
  });
  vi.spyOn(daemon, 'archivedAgents').mockResolvedValue([]);
  vi.spyOn(daemon, 'agentLifecycle').mockResolvedValue(lifecyclePreview);
  vi.spyOn(daemon, 'personalityGrowth').mockResolvedValue({
    available: true,
    evolving: false,
    traits: [],
    maxChars: 600,
  });
  vi.spyOn(daemon, 'agentPersonality').mockResolvedValue({
    source: 'agent_config',
    path: null,
    content: '## Communication\nSaved instructions.',
    revision: 'offline-personality',
    maxChars: 16000,
  });
  vi.spyOn(daemon, 'agentFilesPreview').mockResolvedValue({
    mode: 'current_preview',
    availability: 'unavailable_workspace',
    capturedAtMs: 1,
    snapshotDigest: 'offline-fixture',
    identitySource: 'legacy',
    projectSourceKind: null,
    estimatedTokens: 0,
    entries: [],
  });
});

registerAttachmentJourneys({
  openLiveSession,
  mockProviders,
  routes: {
    get sessions() {
      return routes.sessions;
    },
  },
});

/** Every Markdown render, by its text: the real component still renders. */
const markdownRenders = vi.hoisted(() => vi.fn<(text: string) => void>());
vi.mock('./components/MarkdownMessage', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('./components/MarkdownMessage')>();
  return {
    ...actual,
    MarkdownMessage: (props: { children: string }) => {
      markdownRenders(props.children);
      return <actual.MarkdownMessage {...props} />;
    },
  };
});

const providers: DaemonProvider[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    requiresKey: true,
    configured: true,
    apiKeyEnvs: ['OPENAI_API_KEY'],
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    requiresKey: true,
    configured: true,
    apiKeyEnvs: ['ANTHROPIC_API_KEY'],
  },
];

const nativeSetTimeout = window.setTimeout.bind(window);

/** Waits for the shell: home opens the main chat on its own. */
async function openChat() {
  await screen.findByRole('button', { name: /, menu$/ });
}

/** Opens an item of the agent's menu in the top bar. */
async function pickFromAgentMenu(
  user: ReturnType<typeof userEvent.setup>,
  name: string | RegExp,
) {
  await user.click(await screen.findByRole('button', { name: /, menu$/ }));
  await user.click(await screen.findByRole('menuitem', { name }));
}

/** The chat remounts once the main chat's address settles, replacing the
 *  first composer; wait for that, then return the composer that stays. */
async function readyComposer(placeholder: string) {
  await waitFor(() => expect(window.location.hash).toMatch(/^#\/s\//));
  const input = screen.getByPlaceholderText(placeholder);
  await waitFor(() => expect(input).toBeEnabled());
  return input;
}

/** Opens the thread switcher, where the sessions list lives. */
async function openSessions(user: ReturnType<typeof userEvent.setup>) {
  if (screen.queryByRole('dialog', { name: 'History' })) return;
  await pickFromAgentMenu(user, 'See all chats');
}

/** Opens the agent's settings from its menu, on You and it. */
async function openSettings(user: ReturnType<typeof userEvent.setup>) {
  await pickFromAgentMenu(user, 'Settings');
  await screen.findByRole('textbox', { name: 'Name' });
}

/** What it may use, and when it asks. */
async function openPermissions(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Permissions' }));
  await screen.findByRole('checkbox', { name: 'Allow removing saved facts' });
}

/** Deleting an agent asks first: open it, then confirm. */
async function confirmDelete(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Delete…' }));
  await user.click(
    within(screen.getByRole('alertdialog')).getByRole('button', {
      name: 'Delete agent',
    }),
  );
}

/** Opens a settings page the way the owner does: through the command menu. */
async function goToPage(
  user: ReturnType<typeof userEvent.setup>,
  label: string,
) {
  await screen.findByRole('button', { name: /, menu$/ });
  const close = screen.queryByRole('button', { name: 'Close settings' });
  if (close) await user.click(close);
  await user.click(screen.getByRole('button', { name: 'Search' }));
  await user.type(
    screen.getByRole('combobox', { name: 'Search commands' }),
    `Go to ${label}`,
  );
  await user.keyboard('{Enter}');
}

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

interface SessionRoutes {
  sessions: Session[];
}

let routes: SessionRoutes;

/** Durable main-chat resolution stays separate from explicit session creation. */
function mockSessionRoutes(): SessionRoutes {
  const state: SessionRoutes = { sessions: [] };
  let created = 0;
  vi.spyOn(daemon, 'listSessions').mockImplementation(async () => ({
    sessions: [...state.sessions],
    nextCursor: null,
  }));
  vi.spyOn(daemon, 'getSession').mockImplementation(
    async (_agentId, sessionId) => {
      const found = state.sessions.find((item) => item.id === sessionId);
      if (!found) throw Object.assign(new Error('not found'), { status: 404 });
      return found;
    },
  );
  vi.spyOn(daemon, 'createSession').mockImplementation(async (agentId) => {
    created += 1;
    const session = sessionFixture(`chat:new-${created}`, { agentId });
    state.sessions.unshift(session);
    return session;
  });
  vi.spyOn(daemon, 'ensureMainSession').mockImplementation(async (agentId) => {
    const existing = state.sessions.find(
      (session) => session.agentId === agentId && session.mainChat === true,
    );
    if (existing) return existing;
    created += 1;
    const session = sessionFixture(`chat:new-${created}`, {
      agentId,
      title: 'Main chat',
      mainChat: true,
      capabilities: {
        ...sessionFixture('main').capabilities,
        archive: false,
        delete: false,
      },
    });
    state.sessions.unshift(session);
    return session;
  });
  vi.spyOn(daemon, 'updateSession').mockImplementation(
    async (_agentId, sessionId, patch) => {
      const index = state.sessions.findIndex((item) => item.id === sessionId);
      const updated: Session = {
        ...state.sessions[index],
        ...patch,
        unread:
          patch.lastReadAtMs !== undefined
            ? false
            : state.sessions[index].unread,
      };
      state.sessions[index] = updated;
      return updated;
    },
  );
  vi.spyOn(daemon, 'deleteSession').mockImplementation(
    async (_agentId, sessionId) => {
      state.sessions = state.sessions.filter((item) => item.id !== sessionId);
    },
  );
  vi.spyOn(daemon, 'sessionMessages').mockResolvedValue({
    messages: [],
    nextBefore: null,
  });
  return state;
}

/** Changes a mocked session's derived fields, such as its active runs. */
function setSessionFields(sessionId: string, patch: Partial<Session>) {
  routes.sessions = routes.sessions.map((item) =>
    item.id === sessionId ? { ...item, ...patch } : item,
  );
}

/** Session messages read from an agent snapshot's room, like the daemon route. */
function messagesFromSnapshot(snapshotOf: () => DaemonSnapshot) {
  vi.spyOn(daemon, 'sessionMessages').mockImplementation(
    async (_agentId, sessionId) => ({
      messages: snapshotOf()
        .messages.filter((message) => message.roomId === sessionId)
        .map((message): SessionMessage => ({
          id: message.id,
          role: message.role as SessionMessage['role'],
          text: message.content.text,
          attachments: [],
          metadata: message.content.metadata ?? {},
          createdAtMs: message.createdAtMs,
        })),
      nextBefore: null,
    }),
  );
}

function mockProviders() {
  vi.spyOn(daemon, 'listProviders').mockResolvedValue({ providers });
}

/** `daemon.startRun` accepting every message as a queued run (spec §4.2). */
function mockRuns() {
  let accepted = 0;
  vi.spyOn(daemon, 'startRun').mockImplementation(
    async (agentId, sessionId, input) => {
      accepted += 1;
      return {
        run: runFixture(`run_${accepted}`, {
          agentId,
          sessionId,
          input: { text: input.text, attachmentIds: [], skill: null },
        }),
      };
    },
  );
}

function mockBrowserPolicy(): BrowserPolicy {
  const policy: BrowserPolicy = {
    id: 'local-exports',
    origin: 'http://127.0.0.1:43220',
    routes: [{ id: 'home', method: 'GET', path: '/' }],
    policyDigest: 'a'.repeat(64),
    installationId: 'edge',
    installationDigest: 'b'.repeat(64),
    workerAvailable: true,
    authenticated: false,
    interactive: false,
    allowedOrigins: ['http://127.0.0.1:43220'],
    version: 1,
    limits: {
      actions: 40,
      requests: 80,
      scopeMs: 120000,
      frameBytes: 65536,
      wireBytes: 1048576,
      observationNodes: 128,
      observationTextBytes: 8192,
      inputBytes: 16384,
      outputBytes: 16384,
      screenshotBytes: 262144,
    },
  };
  vi.spyOn(daemon.browserScopes, 'policies').mockResolvedValue([policy]);
  vi.spyOn(daemon.browserScopes, 'get').mockResolvedValue(null);
  return policy;
}

function expectNoComposerBrowserControls() {
  expect(screen.queryByText('Browser task')).not.toBeInTheDocument();
  expect(
    screen.queryByLabelText('Browser policy for next message'),
  ).not.toBeInTheDocument();
  expect(daemon.browserScopes.policies).not.toHaveBeenCalled();
  expect(daemon.browserScopes.get).not.toHaveBeenCalled();
}

it('offers browser access on request and applies the selected policy to just one message', async () => {
  const user = userEvent.setup();
  const ui = createAgent();
  const policy = mockBrowserPolicy();
  vi.spyOn(daemon.browserScopes, 'setup').mockResolvedValue({
    available: true,
    reason: null,
    setupCommand: 'bun run browser:setup',
  });
  vi.spyOn(daemon.browserScopes, 'profiles').mockResolvedValue([]);
  const { input } = await openLiveSession({ kind: 'chat' });
  const start = vi
    .mocked(daemon.startRun)
    .mockImplementation(async (agentId, sessionId, sent) =>
      acceptedRun(agentId, sessionId, sent.text),
    );
  await user.type(input, 'Check my permissions');
  expect(screen.getByText('Opens Permissions')).toBeVisible();
  expectNoComposerBrowserControls();
  expect(ui.snapshot().some((item) => item.label === 'Add')).toBe(true);
  await act(async () => {
    const result = await ui.act({
      steps: [{ ref: 'Add', action: 'setOpen', args: [true] }],
    });
    expect(result.ok, result.error?.message).toBe(true);
  });
  expect(screen.getByRole('menuitem', { name: 'Use a browser' })).toBeVisible();
  expectNoComposerBrowserControls();
  await act(async () => {
    const result = await ui.act({
      steps: [{ ref: 'Add', action: 'press', args: ['Use a browser'] }],
    });
    expect(result.ok, result.error?.message).toBe(true);
  });
  const choice = () =>
    screen.findByLabelText('Browser policy for next message');
  expect(await choice()).toHaveValue('');
  expect(daemon.browserScopes.policies).toHaveBeenCalledTimes(1);
  await user.selectOptions(await choice(), policy.id);
  expect(start).not.toHaveBeenCalled();
  await user.click(screen.getByText('Browser task'));
  await waitFor(() => expect(screen.queryByText('Browser task')).toBeNull());
  expect(screen.getByText('Opens Permissions')).toBeVisible();
  const add = screen.getByRole('button', { name: 'Add' });
  act(() => add.focus());
  await user.keyboard('{Enter}u{Enter}');
  expect(await choice()).toHaveValue('');
  await user.selectOptions(await choice(), policy.id);
  expect(input).toHaveValue('Check my permissions');
  expect(screen.queryByText('Opens Permissions')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
  expect(start.mock.calls[0][2].browserSelection).toEqual({
    policyId: policy.id,
    selectedInputIds: [],
  });
  expect(await choice()).toHaveValue('');
  await user.type(input, 'Ordinary follow-up');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
  expect(start.mock.calls[1][2]).not.toHaveProperty('browserSelection');
});

it('sends ordinary messages from an existing chat without browser selection or scope reads', async () => {
  const user = userEvent.setup();
  mockBrowserPolicy();
  const { input } = await openLiveSession({ kind: 'chat' });
  vi.mocked(daemon.startRun).mockImplementation(
    async (agentId, sessionId, input) =>
      acceptedRun(agentId, sessionId, input.text),
  );
  expectNoComposerBrowserControls();
  expect(daemon.startRun).not.toHaveBeenCalled();
  await user.type(input, 'Read the table');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(daemon.startRun).toHaveBeenCalledTimes(1));
  expect(daemon.startRun).toHaveBeenCalledWith(
    'agent-main',
    'room-7',
    expect.objectContaining({ text: 'Read the table' }),
    expect.any(String),
  );
  await user.type(input, 'Just a chat');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(daemon.startRun).toHaveBeenCalledTimes(2));
  for (const [, , sent] of vi.mocked(daemon.startRun).mock.calls)
    expect(sent).not.toHaveProperty('browserSelection');
  expectNoComposerBrowserControls();
});

it('does not read or attach a configured dedicated account from the simplified composer', async () => {
  const user = userEvent.setup();
  const base = mockBrowserPolicy();
  const website = {
    ...base,
    authenticated: true,
    interactive: true,
    origin: 'https://example.com',
    allowedOrigins: ['https://example.com'],
  };
  vi.mocked(daemon.browserScopes.policies).mockResolvedValue([website]);
  const setup = vi.spyOn(daemon.browserScopes, 'setup').mockResolvedValue({
    available: true,
    reason: null,
    setupCommand: 'bun run browser:setup',
  });
  const profiles = vi
    .spyOn(daemon.browserScopes, 'profiles')
    .mockResolvedValue([
      {
        id: 'account-ready',
        agentId: 'agent-main',
        policyId: website.id,
        origin: website.origin,
        revision: 2,
        digest: 'd'.repeat(64),
        ready: true,
        revoked: false,
        loginActive: false,
      },
    ]);
  const { input } = await openLiveSession({ kind: 'chat' });
  vi.mocked(daemon.startRun).mockImplementation(
    async (agentId, sessionId, sent) =>
      acceptedRun(agentId, sessionId, sent.text),
  );
  expectNoComposerBrowserControls();
  expect(
    screen.queryByLabelText('Account for next message'),
  ).not.toBeInTheDocument();
  await user.type(input, 'An ordinary request');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(daemon.startRun).toHaveBeenCalledTimes(1));
  expect(vi.mocked(daemon.startRun).mock.calls[0][2]).not.toHaveProperty(
    'browserSelection',
  );
  expect(setup).not.toHaveBeenCalled();
  expect(profiles).not.toHaveBeenCalled();
});

it('sends an ordinary message from the resolved main session without creating another chat', async () => {
  const user = userEvent.setup();
  mockBrowserPolicy();
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('alpha', 'Alpha', 1)],
  });
  mockProviders();
  render(<ViewHarness />);
  const input = await readyComposer('Message Alpha…');
  expectNoComposerBrowserControls();
  expect(daemon.startRun).not.toHaveBeenCalled();
  await user.type(input, 'First ordinary request');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(daemon.startRun).toHaveBeenCalledTimes(1));
  expect(daemon.startRun).toHaveBeenCalledWith(
    'alpha',
    expect.any(String),
    expect.objectContaining({ text: 'First ordinary request' }),
    expect.any(String),
  );
  expect(vi.mocked(daemon.startRun).mock.calls[0][2]).not.toHaveProperty(
    'browserSelection',
  );
  expect(daemon.ensureMainSession).toHaveBeenCalledExactlyOnceWith('alpha');
  expect(daemon.createSession).not.toHaveBeenCalled();
});

it('does not read, stop or expose browser scopes for active and queued chat runs', async () => {
  mockBrowserPolicy();
  const stopScope = vi
    .spyOn(daemon.browserScopes, 'stop')
    .mockRejectedValue(
      new Error(
        'Browser scope controls are not part of the simplified composer',
      ),
    );
  const active = runFixture('browser-active', {
    sessionId: 'room-7',
    status: 'running',
    createdAtMs: 100,
    startedAtMs: 100,
    input: { text: 'Comparison in progress', attachmentIds: [], skill: null },
  });
  const queued = runFixture('plain-follow-up', {
    sessionId: 'room-7',
    status: 'queued',
    createdAtMs: 200,
    input: {
      text: 'Queued ordinary follow-up',
      attachmentIds: [],
      skill: null,
    },
  });
  const { stream } = await openLiveSession({ kind: 'chat', activeRuns: 1 });
  act(() =>
    stream.push(snapshotEvent([snapshotRun(active), snapshotRun(queued)])),
  );
  await screen.findByText('Queued ordinary follow-up');
  expectNoComposerBrowserControls();
  expect(
    screen.queryByRole('region', { name: 'Browser task controls' }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'Stop browser' }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'Download browser-output.csv' }),
  ).not.toBeInTheDocument();
  expect(stopScope).not.toHaveBeenCalled();
});

it('keeps an opened historical chat and its ordinary draft when main resolution finishes', async () => {
  const user = userEvent.setup();
  mockBrowserPolicy();
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('alpha', 'Alpha', 1)],
  });
  mockProviders();
  routes.sessions.push(
    sessionFixture('existing-chat', {
      agentId: 'alpha',
      title: 'Existing exports',
      origin: 'api',
      lastActivityAtMs: Date.now(),
    }),
  );
  const creating = deferred<void>();
  const ensureMain = vi.mocked(daemon.ensureMainSession);
  const resolveMain = ensureMain.getMockImplementation()!;
  ensureMain.mockImplementationOnce(async (agentId) => {
    await creating.promise;
    return resolveMain(agentId);
  });
  const startRun = vi
    .mocked(daemon.startRun)
    .mockImplementation(async (agentId, sessionId, input) =>
      acceptedRun(agentId, sessionId, input.text),
    );
  render(<ViewHarness />);
  expect(await screen.findByPlaceholderText('Message Alpha…')).toBeDisabled();
  await waitFor(() => expect(ensureMain).toHaveBeenCalledTimes(1));
  expect(startRun).not.toHaveBeenCalled();
  await openSessions(user);
  await user.click(
    await screen.findByRole('button', { name: 'Existing exports' }),
  );
  await waitFor(() => expect(window.location.hash).toBe('#/s/existing-chat'));
  const input = screen.getByPlaceholderText('Message Alpha…');
  await waitFor(() => expect(input).toBeEnabled());
  await user.type(input, 'Existing chat request');
  await act(async () => creating.resolve());
  expect(window.location.hash).toBe('#/s/existing-chat');
  expect(screen.getByPlaceholderText('Message Alpha…')).toHaveValue(
    'Existing chat request',
  );
  expect(startRun).not.toHaveBeenCalled();
  expectNoComposerBrowserControls();
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(startRun).toHaveBeenCalledTimes(1));
  expect(startRun).toHaveBeenCalledWith(
    'alpha',
    'existing-chat',
    expect.objectContaining({ text: 'Existing chat request' }),
    expect.any(String),
  );
  expect(startRun.mock.calls[0][2]).not.toHaveProperty('browserSelection');
  expect(daemon.createSession).not.toHaveBeenCalled();
});

it('waits for explicit retry before sending an ordinary message after main resolution fails', async () => {
  const user = userEvent.setup();
  mockBrowserPolicy();
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('alpha', 'Alpha', 1)],
  });
  mockProviders();
  const ensureMain = vi.mocked(daemon.ensureMainSession);
  const resolveMain = ensureMain.getMockImplementation()!;
  ensureMain
    .mockRejectedValueOnce(new Error('Temporary main resolution failure'))
    .mockImplementation(resolveMain);
  const startRun = vi
    .mocked(daemon.startRun)
    .mockImplementation(async (agentId, sessionId, input) =>
      acceptedRun(agentId, sessionId, input.text),
    );
  render(<ViewHarness />);
  const input = await screen.findByPlaceholderText('Message Alpha…');
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Temporary main resolution failure',
  );
  expect(input).toBeDisabled();
  expect(startRun).not.toHaveBeenCalled();
  expectNoComposerBrowserControls();
  await user.click(screen.getByRole('button', { name: 'Retry main chat' }));
  await waitFor(() =>
    expect(screen.getByPlaceholderText('Message Alpha…')).toBeEnabled(),
  );
  expect(startRun).not.toHaveBeenCalled();
  await user.type(
    screen.getByPlaceholderText('Message Alpha…'),
    'Recover this first message',
  );
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(startRun).toHaveBeenCalledTimes(1));
  expect(ensureMain).toHaveBeenCalledTimes(2);
  expect(daemon.createSession).not.toHaveBeenCalled();
  const [agentId, sessionId, sentInput] = startRun.mock.calls[0];
  expect([agentId, sessionId, sentInput.text]).toEqual([
    'alpha',
    'chat:new-1',
    'Recover this first message',
  ]);
  expect(sentInput).not.toHaveProperty('browserSelection');
  expectNoComposerBrowserControls();
});

/** What the runs route answers for a message whose run already finished. */
function acceptedRun(agentId: string, sessionId: string, text: string) {
  return {
    run: runFixture('run_done', {
      agentId,
      sessionId,
      status: 'completed' as const,
      input: { text, attachmentIds: [], skill: null },
    }),
  };
}

/** Fake timers that keep pace with real time, so user-event and findBy work
 *  as usual, while `elapse` runs the polls that are due at once. */
function fakeClock() {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  return userEvent.setup({
    advanceTimers: (ms) => vi.advanceTimersByTime(ms),
  });
}

async function elapse(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

it('opens the main companion without automatically executing a prepared assignment', async () => {
  const alpha = snapshot('alpha', 'Alpha', 1);
  alpha.state.config.system =
    'Prepared first assignment (do not start until the owner asks):\\nDraft a weekly plan.';
  const beta = snapshot('beta', 'Beta', 2);
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [alpha, beta] });
  mockProviders();
  const send = vi.mocked(daemon.startRun);
  render(<ViewHarness />);
  expect(await readyComposer('Message Alpha…')).toBeVisible();
  expect(send).not.toHaveBeenCalled();
  expect(
    screen.queryByRole('button', { name: 'Team' }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'Message Beta' }),
  ).not.toBeInTheDocument();
});

it('keeps the companion draft and failed send while opening Work', async () => {
  const user = userEvent.setup();
  const alpha = snapshot('alpha', 'Alpha', 1);
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [alpha] });
  mockProviders();
  const run = deferred<Awaited<ReturnType<typeof daemon.startRun>>>();
  vi.mocked(daemon.startRun).mockReturnValue(run.promise);
  render(<ViewHarness />);
  const input = await readyComposer('Message Alpha…');
  // The main chat resolves first; typing before that goes nowhere.
  await waitFor(() => expect(input).toBeEnabled());
  await user.type(input, 'Alpha request');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await goToPage(user, 'Work');
  await act(async () => {
    run.reject(new Error('Alpha disconnected'));
  });
  await user.click(screen.getByRole('button', { name: 'Close settings' }));
  await user.click(
    await screen.findByRole('button', { name: 'Restore message' }),
  );
  expect(screen.getByPlaceholderText('Message Alpha…')).toHaveValue(
    'Alpha request',
  );
});

function withMessage(
  source: DaemonSnapshot,
  text: string,
  roomId = `room-${source.state.id}`,
): DaemonSnapshot {
  const updated = structuredClone(source);
  updated.messages = [
    {
      id: `message-${source.state.id}`,
      agentId: source.state.id,
      roomId,
      role: 'assistant',
      content: { text },
      createdAtMs: source.state.createdAtMs + 1,
    },
  ];
  updated.messageCount = 1;
  return updated;
}

it('retains a completed reply after opening Work and keeps settings on the companion', async () => {
  const user = userEvent.setup();
  const alpha = snapshot('alpha', 'Alpha', 1);
  const beta = snapshot('beta', 'Beta', 2);
  let current = alpha;
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [alpha, beta] });
  mockProviders();
  messagesFromSnapshot(() => current);
  const run = deferred<Awaited<ReturnType<typeof daemon.startRun>>>();
  vi.mocked(daemon.startRun).mockReturnValue(run.promise);
  render(<ViewHarness />);
  const input = await readyComposer('Message Alpha…');
  // The main chat resolves first; typing before that goes nowhere.
  await waitFor(() => expect(input).toBeEnabled());
  await user.type(input, 'Alpha request');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await goToPage(user, 'Work');
  current = withMessage(alpha, 'Alpha finished', 'chat:new-1');
  await act(async () =>
    run.resolve(acceptedRun('alpha', 'chat:new-1', 'Alpha request')),
  );
  expect(await screen.findByText('Alpha finished')).toBeInTheDocument();
  await openSettings(user);
  expect(
    within(screen.getByRole('region', { name: 'Settings' })).getByDisplayValue(
      'Alpha',
    ),
  ).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Close settings' }));
  expect(screen.getByText('Alpha finished')).toBeVisible();
});

it('lists peer requests as read-only helper sessions apart from the owner chat', async () => {
  const user = userEvent.setup();
  const alpha = withMessage(
    snapshot('alpha', 'Alpha', 1),
    'Owner reply',
    'chat:owner',
  );
  alpha.messages.push({
    id: 'peer-message',
    agentId: 'alpha',
    roomId: 'peer:beta:alpha',
    role: 'user',
    content: {
      text: 'Private teammate request',
      metadata: {
        communication: {
          kind: 'peer',
          fromAgentId: 'beta',
          toAgentId: 'alpha',
        },
      },
    },
    createdAtMs: 3,
  });
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [alpha, snapshot('beta', 'Beta', 2)],
  });
  mockProviders();
  routes.sessions.push(
    sessionFixture('chat:owner', {
      agentId: 'alpha',
      title: 'Owner chat',
      lastActivityAtMs: Date.now(),
    }),
    sessionFixture('peer:beta:alpha', {
      agentId: 'alpha',
      kind: 'helper',
      origin: 'peer',
      title: 'Messages from Beta',
      parentAgentId: 'beta',
      capabilities: readOnly,
      lastActivityAtMs: Date.now() - 1,
    }),
  );
  messagesFromSnapshot(() => alpha);
  window.history.replaceState(null, '', '/#/s/chat%3Aowner');
  render(<ViewHarness />);
  await screen.findByText('Owner reply');
  expect(
    within(screen.getByLabelText('Conversation with Alpha')).queryByText(
      'Private teammate request',
    ),
  ).not.toBeInTheDocument();
  await openSessions(user);
  await user.click(
    await screen.findByRole('button', {
      name: 'Messages from Beta, Beta → Alpha',
    }),
  );
  expect(await screen.findByText('Private teammate request')).toBeVisible();
  // The peer's request is credited to the peer that sent it.
  expect(screen.getByText('From Beta')).toBeVisible();
  expect(screen.getByRole('note')).toHaveTextContent(
    'Helper sessions are read-only.',
  );
  expect(
    screen.queryByPlaceholderText('Message Alpha…'),
  ).not.toBeInTheDocument();
});

function capturePollTimer() {
  let poll: (() => void) | undefined;
  vi.spyOn(window, 'setTimeout').mockImplementation(((
    handler: TimerHandler,
    timeout?: number,
  ) => {
    if (typeof handler === 'function' && timeout === 5_000) {
      poll = handler;
      return 1;
    }
    return nativeSetTimeout(handler, timeout);
  }) as typeof window.setTimeout);
  return () => {
    if (!poll) throw new Error('poll timer was not scheduled');
    poll();
  };
}

beforeEach(() => {
  vi.spyOn(daemon, 'learningPolicy').mockResolvedValue({
    autoEnabled: false,
    dailyLimit: 2,
    pendingLimit: 10,
    timeoutMs: 20_000,
  });
  vi.spyOn(daemon, 'listLearningReviews').mockResolvedValue([]);
  vi.spyOn(daemon, 'requestLearningReview').mockRejectedValue(
    new Error('No learning review fixture configured.'),
  );
  vi.spyOn(daemon, 'status').mockResolvedValue(statusFixture());
  vi.spyOn(daemon, 'agentTasks').mockResolvedValue({
    tasks: [],
    revision: '1',
  });
  vi.spyOn(daemon, 'listConnectors').mockResolvedValue({ connectors: [] });
  vi.spyOn(chatCapabilitiesApi, 'get').mockImplementation(
    async (agentId, sessionId) => ({
      agentId,
      sessionId,
      basis: 'next_owner_turn',
      runId: null,
      preparing: false,
      tools: [],
      connections: [],
      notice: '',
    }),
  );
  vi.spyOn(mcpOwnerApi, 'list').mockResolvedValue([]);
  vi.spyOn(mcpOwnerApi, 'toolNames').mockResolvedValue([]);
  vi.spyOn(communityBundlesOwnerApi, 'list').mockResolvedValue([]);
  vi.spyOn(daemon, 'discordConnectors').mockResolvedValue([]);
  vi.spyOn(daemon, 'listSchedules').mockResolvedValue({ schedules: [] });
  vi.spyOn(daemon, 'importLegacySchedules').mockResolvedValue({
    schedules: [],
  });
  vi.spyOn(daemon, 'listSkills').mockResolvedValue([]);
  vi.spyOn(daemon, 'listAutomations').mockResolvedValue([]);
  vi.spyOn(daemon, 'listWorkflows').mockResolvedValue([]);
  vi.spyOn(daemon, 'recentMemories').mockResolvedValue([]);
  vi.spyOn(daemon, 'searchMemories').mockResolvedValue([]);
  vi.spyOn(daemon, 'listFacts').mockResolvedValue([]);
  vi.spyOn(daemon.speech, 'mingStatus').mockResolvedValue({
    model: 'Ming-3.0-TTS-0.5B',
    status: 'not_installed',
    downloadBytes: 1_801_691_983,
    downloadedBytes: 0,
  });
  vi.spyOn(daemon, 'listMemoryEntities').mockResolvedValue([]);
  vi.spyOn(daemon, 'listMemoryRelationships').mockResolvedValue([]);
  routes = mockSessionRoutes();
  vi.spyOn(daemon.chatResults, 'list').mockImplementation(
    async (agentId, sessionId) => ({
      clearGeneration:
        routes.sessions.find(
          (session) => session.agentId === agentId && session.id === sessionId,
        )?.clearGeneration ?? 0,
      results: [],
    }),
  );
  vi.spyOn(daemon.images, 'list').mockImplementation(
    async (agentId, sessionId): Promise<SessionImages> => ({
      clearGeneration:
        routes.sessions.find(
          (session) => session.agentId === agentId && session.id === sessionId,
        )?.clearGeneration ?? 0,
      provider: 'openai',
      model: 'gpt-image-2.5-sunburst',
      operations: [],
    }),
  );
  mockRuns();
  // No stream events unless a test scripts them; the harness polls.
  idleAgentEvents();
  vi.spyOn(daemon, 'sessionRuns').mockResolvedValue([]);
  // These journeys check the queue, steering and send controls, which only
  // the detailed view shows.
  saveAppearancePreferences({ showWork: true });
});

afterEach(() => {
  vi.useRealTimers();
  // The store remembers its last save in memory, past localStorage.clear().
  saveAppearancePreferences({ advancedInput: false, showWork: false });
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
  vi.restoreAllMocks();
});

describe('persistent main conversation', () => {
  function mainFixture() {
    const main = sessionFixture('chat:primary', {
      agentId: 'agent-main',
      title: 'Our ongoing conversation',
      mainChat: true,
      capabilities: {
        ...sessionFixture('chat:primary').capabilities,
        archive: false,
        delete: false,
      },
    });
    routes.sessions.push(main);
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    vi.spyOn(daemon, 'listAgents').mockResolvedValue({
      agents: [snapshot('agent-main', 'Nova', 1)],
    });
    mockProviders();
    vi.spyOn(daemon, 'ensureMainSession').mockResolvedValue(main);
    return main;
  }

  it('previews a reset and navigates to exactly the fresh main chat in its receipt', async () => {
    const user = userEvent.setup();
    const old = mainFixture();
    const fresh = sessionFixture('chat:fresh', {
      agentId: old.agentId,
      mainChat: true,
    });
    const reset = vi
      .spyOn(daemon, 'resetAgent')
      .mockImplementation(async (_id, request) => {
        routes.sessions = [{ ...old, mainChat: false }, fresh];
        vi.mocked(daemon.ensureMainSession).mockResolvedValue(fresh);
        return { mainSessionId: fresh.id, resetToken: request.resetToken };
      });
    render(<ViewHarness />);
    await openChat();
    await openSettings(user);
    await user.click(screen.getByRole('button', { name: 'Reset…' }));
    const dialog = await screen.findByRole('alertdialog');
    await within(dialog).findByText(/clear 3 private memories/i);
    expect(dialog).toHaveTextContent('Keep 2 chats');
    expect(reset).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(window.location.hash).toBe('#/s/chat%3Afresh'));
    expect(reset).toHaveBeenCalledExactlyOnceWith(old.agentId, {
      resetToken: 'preview-1',
      personalityRevision: 'offline-personality',
    });
    expect(routes.sessions).toHaveLength(2);
    expect(daemon.createSession).not.toHaveBeenCalled();
  });

  it('keeps the confirmation disabled for a shared workspace identity', async () => {
    const user = userEvent.setup();
    mainFixture();
    const reset = vi.spyOn(daemon, 'resetAgent');
    vi.mocked(daemon.agentLifecycle).mockResolvedValue({
      privateMemories: 5,
      resetMemories: 5,
      chats: 2,
      helpers: 0,
      resetStage: null,
      resetBlocked: 'This profile reads a shared SOUL.md.',
      resetToken: null,
      personalityRevision: null,
    });
    render(<ViewHarness />);
    await openChat();
    await openSettings(user);
    await user.click(screen.getByRole('button', { name: 'Reset…' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(await within(dialog).findByText(/shared SOUL.md/)).toBeVisible();
    expect(
      within(dialog).getByRole('button', { name: 'Reset' }),
    ).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(reset).not.toHaveBeenCalled();
  });

  it('shows resume immediately after an interrupted reset and rechecks the remaining scope', async () => {
    const user = userEvent.setup();
    mainFixture();
    const reset = vi
      .spyOn(daemon, 'resetAgent')
      .mockImplementation(async () => {
        vi.mocked(daemon.agentLifecycle).mockResolvedValue({
          ...lifecyclePreview,
          resetMemories: 0,
          resetStage: 'personality',
        });
        throw new Error('The reset was interrupted.');
      });
    render(<ViewHarness />);
    await openChat();
    await openSettings(user);
    await user.click(screen.getByRole('button', { name: 'Reset…' }));
    const first = await screen.findByRole('alertdialog');
    await within(first).findByText(/clear 3 private memories/i);
    await user.click(within(first).getByRole('button', { name: 'Reset' }));
    expect(await screen.findByText('The reset was interrupted.')).toBeVisible();
    await user.click(
      await screen.findByRole('button', { name: 'Resume reset…' }),
    );
    const review = await screen.findByRole('alertdialog', {
      name: 'Resume reset for Nova?',
    });
    expect(
      await within(review).findByText(/Private memory cleanup finished/),
    ).toBeVisible();
    await user.click(within(review).getByRole('button', { name: 'Cancel' }));
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it('resumes only the pending part of a reset after a restart', async () => {
    const user = userEvent.setup();
    mainFixture();
    const reset = vi
      .spyOn(daemon, 'resetAgent')
      .mockRejectedValue(new Error('Reset incomplete'));
    vi.mocked(daemon.agentLifecycle).mockResolvedValue({
      privateMemories: 1,
      resetMemories: 0,
      chats: 2,
      helpers: 0,
      resetStage: 'personality',
      resetBlocked: null,
      resetToken: 'in-progress',
      personalityRevision: 'new-revision',
    });
    render(<ViewHarness />);
    await openChat();
    await openSettings(user);
    await user.click(
      await screen.findByRole('button', { name: 'Resume reset…' }),
    );
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Private memory cleanup finished.');
    await user.click(
      within(dialog).getByRole('button', { name: 'Resume reset' }),
    );
    expect(reset).toHaveBeenCalledExactlyOnceWith('agent-main', {
      resetToken: 'in-progress',
      personalityRevision: 'new-revision',
    });
    expect(await screen.findByText('Reset incomplete')).toBeVisible();
  });

  it('archives the final agent, keeps drafts and offers restore from first setup', async () => {
    const user = userEvent.setup();
    mainFixture();
    const steward = snapshot('system', 'Operator', 0);
    steward.state.config.settings = { additional: { agentKind: 'steward' } };
    vi.mocked(daemon.listAgents).mockResolvedValue({
      agents: [steward, snapshot('agent-main', 'Nova', 1)],
    });
    const archive = vi
      .spyOn(daemon, 'setAgentArchived')
      .mockImplementation(async (id, archived) => {
        vi.mocked(daemon.listAgents).mockResolvedValue({
          agents: archived ? [steward] : [steward, snapshot(id, 'Nova', 1)],
        });
        vi.mocked(daemon.archivedAgents).mockResolvedValue(
          archived ? [{ id, name: 'Nova', pendingErasure: false }] : [],
        );
        return { archived };
      });
    const remove = vi.spyOn(daemon, 'deleteAgent');
    sessionStorage.setItem(
      'animaos.draft.agent-main/session:other',
      'saved draft',
    );
    render(<ViewHarness />);
    await openChat();
    await openSettings(user);
    const archiveButton = screen.getByRole('button', { name: 'Archive…' });
    expect(archiveButton.closest('[data-agent-hidden]')).toBeTruthy();
    await user.click(archiveButton);
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.closest('[data-agent-hidden]')).toBeTruthy();
    await user.click(
      within(dialog).getByRole('button', { name: 'Archive agent' }),
    );
    const recovery = await screen.findByRole('region', {
      name: 'Archived agents',
    });
    expect(recovery).toHaveTextContent('Nova');
    expect(recovery.closest('[data-agent-hidden]')).toBeTruthy();
    expect(archive).toHaveBeenCalledExactlyOnceWith('agent-main', true);
    expect(remove).not.toHaveBeenCalled();
    expect(
      sessionStorage.getItem('animaos.draft.agent-main/session:other'),
    ).toBe('saved draft');
    await user.click(within(recovery).getByRole('button', { name: 'Restore' }));
    expect(
      await screen.findByRole('button', { name: 'Nova, menu' }),
    ).toBeVisible();
    expect(archive).toHaveBeenLastCalledWith('agent-main', false);
  });

  it('removes only the deleted agent’s drafts and lets the owner resume incomplete cleanup', async () => {
    const user = userEvent.setup();
    mainFixture();
    const remove = vi
      .spyOn(daemon, 'deleteAgent')
      .mockImplementationOnce(async (id) => {
        vi.mocked(daemon.archivedAgents).mockResolvedValue([
          { id, name: null, pendingErasure: true },
        ]);
        throw Object.assign(new Error('Local cleanup pending'), {
          status: 503,
        });
      })
      .mockResolvedValue({ deleted: true });
    sessionStorage.setItem(
      'animaos.draft.agent-main/session:other',
      'erase this',
    );
    sessionStorage.setItem(
      'animaos.draft.agent-main/session:other.literal',
      '1',
    );
    sessionStorage.setItem(
      'animaos.draft.agent-main-2/session:other',
      'preserve this',
    );
    render(<ViewHarness />);
    await openChat();
    await openSettings(user);
    await confirmDelete(user);
    const recovery = await screen.findByRole('region', {
      name: 'Archived agents',
    });
    expect(
      within(recovery).queryByRole('button', { name: 'Restore' }),
    ).toBeNull();
    expect(
      sessionStorage.getItem('animaos.draft.agent-main/session:other'),
    ).toBeNull();
    expect(
      sessionStorage.getItem('animaos.draft.agent-main/session:other.literal'),
    ).toBeNull();
    expect(
      sessionStorage.getItem('animaos.draft.agent-main-2/session:other'),
    ).toBe('preserve this');
    await user.click(
      within(recovery).getByRole('button', { name: 'Resume cleanup' }),
    );
    expect(remove).toHaveBeenCalledTimes(2);
    expect(
      screen.queryByText('Local deletion is incomplete.'),
    ).not.toBeInTheDocument();
  });

  it('does not append saved report cards or dismissed-result controls to chat', async () => {
    mainFixture();
    const readResults = vi.mocked(daemon.chatResults.list).mockResolvedValue({
      clearGeneration: 0,
      results: [
        { title: 'Unwanted credit card report', pinned: true } as ChatResult,
      ],
    });
    render(<ViewHarness />);
    await screen.findByPlaceholderText('Message Nova…');
    expect(
      screen.queryByText('Unwanted credit card report'),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Pin report' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Show dismissed results/),
    ).not.toBeInTheDocument();
    expect(readResults).not.toHaveBeenCalled();
  });

  it.each(['slash', 'another window'] as const)(
    'clears an anchored main chat after reset from %s',
    async (source) => {
      const user = userEvent.setup();
      const main = mainFixture();
      const events = scriptedAgentEvents();
      let cleared = false;
      const reset = () => {
        cleared = true;
        const session = {
          ...main,
          clearGeneration: 1,
          messageCount: 0,
          preview: null,
        };
        routes.sessions.splice(routes.sessions.indexOf(main), 1, session);
        return session;
      };
      vi.spyOn(daemon, 'clearSession').mockImplementation(async () => reset());
      vi.mocked(daemon.sessionMessages).mockImplementation(
        async (_agent, _session, options = {}) => {
          if (cleared && options.anchor)
            throw new DaemonHttpError(404, 'Old anchor deleted');
          return options.anchor
            ? {
                messages: [
                  {
                    id: 'old-anchor',
                    role: 'assistant',
                    text: 'Private old anchored reply',
                    attachments: [],
                    metadata: {},
                    createdAtMs: 1,
                  },
                ],
                nextBefore: 'older',
                anchorMessageId: 'old-anchor',
                hasNewer: true,
              }
            : { messages: [], nextBefore: null };
        },
      );
      window.history.replaceState(
        null,
        '',
        '/#/s/chat%3Aprimary?messageId=old-anchor',
      );
      render(<ViewHarness />);
      expect(
        await screen.findByText('Private old anchored reply'),
      ).toBeVisible();
      await waitFor(() => expect(events.streams).toHaveLength(1));
      if (source === 'slash') {
        await user.type(
          screen.getByPlaceholderText('Message Nova…'),
          '/clear{Enter}',
        );
      } else {
        reset();
        act(() =>
          events.streams[0].push(sessionEvent('session.cleared', main.id, 1)),
        );
      }
      await waitFor(() => {
        expect(window.location.hash).toBe('#/s/chat%3Aprimary');
        expect(
          screen.queryByText('Private old anchored reply'),
        ).not.toBeInTheDocument();
        expect(
          screen.queryByRole('button', { name: 'Return to latest messages' }),
        ).not.toBeInTheDocument();
      });
      expect(vi.mocked(daemon.clearSession).mock.calls).toEqual(
        source === 'slash' ? [['agent-main', main.id]] : [],
      );
      expect(daemon.startRun).not.toHaveBeenCalled();
    },
  );

  it('opens an exact old message through Ctrl K and restores latest without losing the draft', async () => {
    const user = userEvent.setup();
    mainFixture();
    routes.sessions.push(
      sessionFixture('chat:archive', {
        agentId: 'agent-main',
        title: 'Earlier decisions',
        archived: true,
      }),
    );
    const search = vi.spyOn(daemon, 'searchSessionMessages').mockResolvedValue({
      results: [
        {
          sessionId: 'chat:archive',
          title: 'Earlier decisions',
          messageId: 'old-1',
          role: 'user',
          createdAtMs: 1,
          snippet: 'cobalt original decision',
        },
        {
          sessionId: 'chat:archive',
          title: 'Earlier decisions',
          messageId: 'old-2',
          role: 'assistant',
          createdAtMs: 2,
          snippet: 'cobalt follow-up',
        },
      ],
      hasMore: false,
    });
    vi.mocked(daemon.sessionMessages).mockImplementation(
      async (_agent, sessionId, options = {}) =>
        options.anchor
          ? {
              messages: [
                {
                  id: 'old-1',
                  role: 'user',
                  text: 'Exact old decision from the saved transcript.',
                  attachments: [],
                  metadata: {},
                  createdAtMs: 1,
                },
              ],
              nextBefore: 'older-cursor',
              anchorMessageId: 'old-1',
              hasNewer: true,
            }
          : {
              messages:
                sessionId === 'chat:archive'
                  ? [
                      {
                        id: 'latest-1',
                        role: 'assistant',
                        text: 'Latest saved reply.',
                        attachments: [],
                        metadata: {},
                        createdAtMs: 1000,
                      },
                    ]
                  : [],
              nextBefore: null,
            },
    );
    render(<ViewHarness />);
    await waitFor(() =>
      expect(window.location.hash).toBe('#/s/chat%3Aprimary'),
    );
    await user.keyboard('{Control>}k{/Control}');
    await user.type(
      screen.getByRole('combobox', { name: 'Search commands' }),
      'cobalt',
    );
    await user.click(await screen.findByText('cobalt original decision'));
    await waitFor(() =>
      expect(window.location.hash).toBe('#/s/chat%3Aarchive?messageId=old-1'),
    );
    const oldText = await screen.findByText(
      'Exact old decision from the saved transcript.',
    );
    expect(oldText.closest('.studio-message-anchor')).toHaveAttribute(
      'data-search-match',
      'true',
    );
    expect(screen.queryByText('Latest saved reply.')).not.toBeInTheDocument();
    expect(search).toHaveBeenCalledWith('agent-main', {
      q: 'cobalt',
      limit: 20,
      signal: expect.any(AbortSignal),
    });
    expect(
      vi
        .mocked(daemon.sessionMessages)
        .mock.calls.filter((call) => call[2]?.anchor),
    ).toHaveLength(1);
    const field = screen.getByPlaceholderText('Message Nova…');
    await user.type(field, 'Keep this thought');
    await user.keyboard('{Control>}k{/Control}');
    await user.type(
      screen.getByRole('combobox', { name: 'Search commands' }),
      'cobalt',
    );
    await user.click(await screen.findByText('cobalt original decision'));
    await waitFor(() =>
      expect(
        vi
          .mocked(daemon.sessionMessages)
          .mock.calls.filter((call) => call[2]?.anchor),
      ).toHaveLength(2),
    );
    expect(
      await screen.findByText('Exact old decision from the saved transcript.'),
    ).toBeVisible();
    await user.click(
      screen.getByRole('button', { name: 'Return to latest messages' }),
    );
    await waitFor(() =>
      expect(window.location.hash).toBe('#/s/chat%3Aarchive'),
    );
    expect(await screen.findByText('Latest saved reply.')).toBeVisible();
    expect(screen.getByPlaceholderText('Message Nova…')).toHaveValue(
      'Keep this thought',
    );
    expect(
      screen.queryByText('Exact old decision from the saved transcript.'),
    ).not.toBeInTheDocument();
    expect(daemon.createSession).not.toHaveBeenCalled();
  });

  it('resumes the saved main identity from home and after reload without creating a chat', async () => {
    mainFixture();
    const first = render(<ViewHarness />);
    await waitFor(() =>
      expect(window.location.hash).toBe('#/s/chat%3Aprimary'),
    );
    expect(
      // The main chat has no title row: the top bar names it.
      await screen.findByRole('region', { name: 'Our ongoing conversation' }),
    ).toBeVisible();
    first.unmount();
    window.history.replaceState(null, '', '/#/');
    render(<ViewHarness />);
    await waitFor(() =>
      expect(window.location.hash).toBe('#/s/chat%3Aprimary'),
    );
    expect(daemon.createSession).not.toHaveBeenCalled();
    expect(routes.sessions).toHaveLength(1);
  });

  it('keeps a historical deep link and returns to the same main chat', async () => {
    mainFixture();
    routes.sessions.push(
      sessionFixture('chat:old', { title: 'Previous conversation' }),
    );
    window.history.replaceState(null, '', '/#/s/chat%3Aold');
    render(<ViewHarness />);
    expect(
      await screen.findByRole('heading', { name: 'Previous conversation' }),
    ).toBeVisible();
    expect(window.location.hash).toBe('#/s/chat%3Aold');
    await pickFromAgentMenu(userEvent.setup(), 'Main chat');
    await waitFor(() =>
      expect(window.location.hash).toBe('#/s/chat%3Aprimary'),
    );
    expect(routes.sessions).toHaveLength(2);
    expect(daemon.createSession).not.toHaveBeenCalled();
  });

  it('preserves both a saved primary draft and a legacy home draft when home resolves', async () => {
    mainFixture();
    sessionStorage.setItem(
      'animaos.draft.agent-main/home',
      'Legacy home thought',
    );
    sessionStorage.setItem(
      'animaos.draft.agent-main/session:chat:primary',
      'Existing primary thought',
    );
    const first = render(<ViewHarness />);
    await waitFor(() =>
      expect(window.location.hash).toBe('#/s/chat%3Aprimary'),
    );
    const expected = 'Existing primary thought\n\nLegacy home thought';
    await waitFor(() =>
      expect(screen.getByPlaceholderText('Message Nova…')).toHaveValue(
        expected,
      ),
    );
    first.unmount();
    render(<ViewHarness />);
    expect(await screen.findByPlaceholderText('Message Nova…')).toHaveValue(
      expected,
    );
    expect(daemon.createSession).not.toHaveBeenCalled();
  });

  it('blocks a failed main resolution until explicit retry without creating a fallback session', async () => {
    const main = mainFixture();
    vi.mocked(daemon.ensureMainSession)
      .mockRejectedValueOnce(new Error('main store unavailable'))
      .mockResolvedValue(main);
    render(<ViewHarness />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'main store unavailable',
    );
    expect(screen.getByPlaceholderText('Message Nova…')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry main chat' }));
    await waitFor(() =>
      expect(window.location.hash).toBe('#/s/chat%3Aprimary'),
    );
    expect(daemon.createSession).not.toHaveBeenCalled();
  });

  it('ignores the previous companion main resolution after Reset promotes another companion', async () => {
    const user = userEvent.setup();
    const first = snapshot('agent-first', 'First', 1);
    const next = snapshot('agent-next', 'Next', 2);
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [first, next] });
    vi.spyOn(daemon, 'deleteAgent').mockResolvedValue({ deleted: true });
    mockProviders();
    const oldMain = deferred<Session>();
    vi.mocked(daemon.ensureMainSession).mockReturnValueOnce(oldMain.promise);
    render(<ViewHarness />);
    expect(await screen.findByPlaceholderText('Message First…')).toBeDisabled();
    await openSettings(user);
    await confirmDelete(user);
    await screen.findByRole('heading', { name: 'Say something to Next' });
    await waitFor(() => expect(window.location.hash).toBe('#/s/chat%3Anew-1'));
    await act(async () =>
      oldMain.resolve(
        sessionFixture('chat:old-main', {
          agentId: first.state.id,
          mainChat: true,
        }),
      ),
    );
    expect(window.location.hash).toBe('#/s/chat%3Anew-1');
    expect(screen.getByPlaceholderText('Message Next…')).toBeEnabled();
    expect(daemon.ensureMainSession).toHaveBeenCalledWith('agent-next');
    expect(daemon.createSession).not.toHaveBeenCalled();
    expect(daemon.startRun).not.toHaveBeenCalled();
  });
});

describe('ViewHarness workspace controller', () => {
  it('passes an initially offline connection into Work Tasks without a GET', async () => {
    const nova = snapshot('agent-main', 'Nova', 1);
    vi.spyOn(daemon, 'health').mockRejectedValue(new Error('offline'));
    vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [nova] });
    mockProviders();
    window.history.replaceState(null, '', '/#/work');
    render(<ViewHarness />);
    expect(
      await screen.findByText('Reconnect to see the tasks.'),
    ).toBeVisible();
    expect(daemon.agentTasks).not.toHaveBeenCalled();
  });

  it('passes bootstrap disconnect and recovery into the existing Work Tasks editor', async () => {
    const nova = snapshot('agent-main', 'Nova', 1);
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    const listAgents = vi
      .spyOn(daemon, 'listAgents')
      .mockResolvedValue({ agents: [nova] });
    const tasks = vi.mocked(daemon.agentTasks).mockResolvedValue({
      revision: '1',
      tasks: [
        { content: 'Saved task', activeForm: 'Saved task', status: 'pending' },
      ],
    });
    const save = vi.spyOn(daemon, 'updateAgentTasks');
    mockProviders();
    const poll = capturePollTimer();
    window.history.replaceState(null, '', '/#/work');
    render(<ViewHarness />);
    const task = await screen.findByLabelText('Task 1');
    const readsBeforeDisconnect = tasks.mock.calls.length;
    fireEvent.change(task, { target: { value: 'Keep this Tasks draft' } });
    const offline = deferred<Awaited<ReturnType<typeof daemon.listAgents>>>();
    listAgents.mockReturnValueOnce(offline.promise);
    act(() => poll());
    await act(async () => offline.reject(new Error('Disconnected')));
    expect(screen.getByLabelText('Task 1')).toBe(task);
    expect(task).toHaveValue('Keep this Tasks draft');
    expect(task).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Refresh tasks' }),
    ).toBeDisabled();
    expect(tasks).toHaveBeenCalledTimes(readsBeforeDisconnect);

    const recovery = deferred<Awaited<ReturnType<typeof daemon.listAgents>>>();
    listAgents.mockReturnValueOnce(recovery.promise);
    act(() => poll());
    await act(async () => recovery.resolve({ agents: [nova] }));
    await waitFor(() => expect(task).toBeEnabled());
    expect(screen.getByLabelText('Task 1')).toBe(task);
    expect(task).toHaveValue('Keep this Tasks draft');
    expect(tasks.mock.calls.length).toBeGreaterThan(readsBeforeDisconnect);
    expect(tasks).toHaveBeenLastCalledWith('agent-main');
    expect(save).not.toHaveBeenCalled();
  });

  it('uploads a workspace avatar and refreshes daemon-owned workspace state', async () => {
    const user = userEvent.setup();
    const nova = snapshot('agent-main', 'Nova', 1);
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [nova] });
    mockProviders();
    const getWorkspace = vi
      .spyOn(daemon, 'getWorkspace')
      .mockResolvedValueOnce({
        configured: true,
        workspace: {
          rootPath: '/workspaces/northwind',
          companyName: 'Northwind Research',
          mission: 'Map supply chains',
          values: ['rigor'],
          hasAvatar: false,
        },
        defaultRoot: '/workspaces',
      })
      .mockResolvedValue({
        configured: true,
        workspace: {
          rootPath: '/workspaces/northwind',
          companyName: 'Northwind Research',
          mission: 'Map supply chains',
          values: ['rigor'],
          hasAvatar: true,
        },
        defaultRoot: '/workspaces',
      });
    const uploadWorkspaceAvatar = vi
      .spyOn(daemon, 'uploadWorkspaceAvatar')
      .mockResolvedValue(undefined);
    Object.defineProperties(URL, {
      createObjectURL: {
        configurable: true,
        value: vi.fn(() => 'blob:workspace-avatar-preview'),
      },
      revokeObjectURL: {
        configurable: true,
        value: vi.fn(),
      },
    });

    render(<ViewHarness />);
    await openSettings(user);

    const input = await screen.findByLabelText('Workspace picture file');
    const file = new File(['avatar'], 'avatar.png', { type: 'image/png' });
    await user.upload(input, file);

    await waitFor(() =>
      expect(uploadWorkspaceAvatar).toHaveBeenCalledWith(file),
    );
    await waitFor(() => expect(getWorkspace).toHaveBeenCalledTimes(2));
  });

  it('imports legacy prompts into the daemon without starting a browser execution timer', async () => {
    const nova = snapshot('agent-main', 'Nova', 1);
    localStorage.setItem(
      'animaos.checkins.agent-main',
      JSON.stringify([
        {
          id: 'legacy',
          prompt: 'Check goals',
          intervalSecs: 60,
          createdAtMs: 1,
        },
      ]),
    );
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [nova] });
    mockProviders();
    const interval = vi.spyOn(window, 'setInterval');
    const startRun = vi.mocked(daemon.startRun);

    render(<ViewHarness />);
    await openChat();
    await screen.findByRole('heading', { name: 'Say something to Nova' });
    await waitFor(() =>
      expect(daemon.importLegacySchedules).toHaveBeenCalled(),
    );
    expect(interval.mock.calls.some(([, delay]) => delay === 10_000)).toBe(
      false,
    );
    expect(startRun).not.toHaveBeenCalled();
  });
  it('opens Settings on You and the agent, and returns to the same chat', async () => {
    const user = userEvent.setup();
    const nova = snapshot('agent-main', 'Nova', 1);
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [nova] });
    mockProviders();

    render(<ViewHarness />);

    // The main chat resolves and its address settles first; typing before
    // that goes into a composer that is about to be replaced.
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/s\//));
    const composer = screen.getByPlaceholderText('Message Nova…');
    await waitFor(() => expect(composer).toBeEnabled());
    await user.type(composer, 'Half-written thought');
    await openSettings(user);
    expect(window.location.hash).toBe('#/you');
    const settings = screen.getByRole('region', { name: 'Settings' });
    expect(within(settings).getByDisplayValue('Nova')).toBeVisible();
    expect(
      within(settings).getByRole('button', { name: 'You and Nova' }),
    ).toHaveAttribute('aria-current', 'page');

    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    expect(
      screen.queryByRole('region', { name: 'Settings' }),
    ).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText('Message Nova…')).toHaveValue(
      'Half-written thought',
    );
  });

  it('renders neutral connecting copy for unknown connection state and never claims connected', () => {
    vi.spyOn(daemon, 'health').mockReturnValue(new Promise(() => undefined));
    vi.spyOn(daemon, 'listAgents').mockReturnValue(
      new Promise(() => undefined),
    );
    vi.spyOn(daemon, 'listProviders').mockReturnValue(
      new Promise(() => undefined),
    );

    render(<ViewHarness />);

    expect(screen.getByText('Connecting to anima-daemon…')).toBeVisible();
    expect(screen.getByText('Checking daemon availability')).toBeVisible();
    expect(screen.queryByText(/connected/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  it('renders a focused offline retry state with the desktop start command', async () => {
    const user = userEvent.setup();
    vi.spyOn(daemon, 'health').mockRejectedValue(new Error('offline'));
    const listAgents = vi
      .spyOn(daemon, 'listAgents')
      .mockRejectedValue(new Error('offline'));
    mockProviders();

    render(<ViewHarness />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Offline');
    expect(alert).toHaveTextContent('anima start');
    const retry = screen.getByRole('button', { name: 'Retry connection' });
    expect(retry).toHaveFocus();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Create your agent' }),
    ).not.toBeInTheDocument();

    await user.click(retry);
    expect(listAgents).toHaveBeenCalledTimes(2);
  });

  it('recovers first-run setup with independent retries and keeps the chosen model', async () => {
    const user = userEvent.setup();
    const runPoll = capturePollTimer();
    const health = vi
      .spyOn(daemon, 'health')
      .mockRejectedValue(new Error('Offline'));
    const agents = vi
      .spyOn(daemon, 'listAgents')
      .mockRejectedValue(new Error('Offline'));
    const workspace = vi
      .spyOn(daemon, 'getWorkspace')
      .mockRejectedValue(new Error('Workspace unavailable'));
    const catalog = vi
      .spyOn(daemon, 'listProviders')
      .mockRejectedValue(new Error('Provider unavailable'));
    const nova = snapshot('agent-nova', 'Nova', 1);
    const create = vi
      .spyOn(daemon, 'createAgent')
      .mockResolvedValue({ agent: nova });
    vi.spyOn(daemon, 'localProviders').mockResolvedValue({ servers: [] });
    vi.spyOn(daemon, 'testProvider').mockResolvedValue({
      ok: true,
      latencyMs: 5,
    });

    render(<ViewHarness />);
    const retryConnection = await screen.findByRole('button', {
      name: 'Retry connection',
    });
    health.mockResolvedValue({ status: 'ok' });
    agents.mockResolvedValue({ agents: [] });
    await user.click(retryConnection);

    const retryWorkspace = await screen.findByRole('button', {
      name: 'Retry workspace',
    });
    expect(health).toHaveBeenCalledTimes(2);
    expect(catalog).toHaveBeenCalledTimes(1);
    workspace.mockResolvedValue({
      configured: true,
      workspace: {
        rootPath: '/saved',
        companyName: 'Saved',
        mission: 'Keep the workspace',
        values: [],
        hasAvatar: false,
      },
      defaultRoot: '/default',
    });
    await user.click(retryWorkspace);
    await user.click(screen.getByRole('button', { name: 'Set up Anima' }));
    await user.click(screen.getByRole('button', { name: 'Choose model' }));

    const retryProviders = await screen.findByRole('button', {
      name: 'Retry providers',
    });
    expect(health).toHaveBeenCalledTimes(2);
    const workspaceChecks = workspace.mock.calls.length;
    catalog.mockResolvedValue({ providers });
    await user.click(retryProviders);
    expect(workspace).toHaveBeenCalledTimes(workspaceChecks);
    await user.selectOptions(
      await screen.findByLabelText('Model'),
      '__custom__',
    );
    const model = screen.getByLabelText('Custom model');
    await user.type(model, 'gpt-custom');

    agents.mockRejectedValue(new Error('Offline'));
    await act(async () => runPoll());
    expect(model).toHaveValue('gpt-custom');
    const reconnect = screen.getByRole('button', { name: 'Retry connection' });
    agents.mockResolvedValue({ agents: [] });
    await user.click(reconnect);
    expect(model).toHaveValue('gpt-custom');
    expect(catalog).toHaveBeenCalledTimes(2);

    await user.click(screen.getByRole('button', { name: 'Create agent' }));
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'gpt-custom' }),
      ),
    );
    await openChat();
    await user.type(
      await screen.findByRole('textbox', { name: 'Message Nova' }),
      'Hello',
    );
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(daemon.startRun).toHaveBeenCalledWith(
      'agent-nova',
      expect.any(String),
      expect.objectContaining({ text: 'Hello' }),
      expect.any(String),
    );
  });

  it('renders only onboarding when the online daemon has zero agents', async () => {
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [] });
    mockProviders();

    render(<ViewHarness />);

    expect(
      await screen.findByRole('heading', { name: "I'm at your command" }),
    ).toBeVisible();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.queryByText('Welcome back')).not.toBeInTheDocument();
  });

  it('sends in Plan mode only while Plan is chosen', async () => {
    const user = userEvent.setup();
    localStorage.setItem(
      'anima.appearance',
      JSON.stringify({ advancedInput: true }),
    );
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    vi.spyOn(daemon, 'listAgents').mockResolvedValue({
      agents: [snapshot('agent-a', 'Alpha', 10)],
    });
    mockProviders();
    const startRun = vi.mocked(daemon.startRun);
    // Do/Plan is on the input only with Advanced input.
    saveAppearancePreferences({ advancedInput: true });

    render(<ViewHarness />);
    await openChat();
    await screen.findByRole('heading', { name: 'Say something to Alpha' });

    await user.click(screen.getByRole('button', { name: /^Do, gpt-4\.1/ }));
    await user.click(screen.getByRole('menuitemradio', { name: /^Plan/ }));
    await user.type(screen.getByPlaceholderText('Message Alpha…'), 'Trip');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(startRun).toHaveBeenCalledWith(
        'agent-a',
        expect.any(String),
        {
          text: 'Trip',
          mode: 'queue',
          plan: true,
          timeZone: expect.any(String),
        },
        expect.any(String),
      ),
    );
  });

  it('selects the oldest agent by creation time then id for chat, settings, and Main', async () => {
    const user = userEvent.setup();
    const alpha = snapshot('agent-a', 'Alpha', 10);
    const beta = snapshot('agent-b', 'Beta', 10);
    const later = snapshot('agent-later', 'Later', 20);
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    vi.spyOn(daemon, 'listAgents').mockResolvedValue({
      agents: [later, beta, alpha],
    });
    mockProviders();
    const startRun = vi.mocked(daemon.startRun);

    render(<ViewHarness />);
    await openChat();

    const input = await readyComposer('Message Alpha…');
    expect(
      screen.getByRole('heading', { name: 'Say something to Alpha' }),
    ).toBeVisible();
    await user.type(input, 'Hello');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(startRun).toHaveBeenCalledWith(
        'agent-a',
        'chat:new-1',
        { text: 'Hello', mode: 'queue', timeZone: expect.any(String) },
        expect.any(String),
      ),
    );
    expect(daemon.ensureMainSession).toHaveBeenCalledWith('agent-a');
    expect(daemon.createSession).not.toHaveBeenCalled();

    expect(screen.getByRole('button', { name: 'Alpha, menu' })).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Message Beta' }),
    ).not.toBeInTheDocument();

    await openSettings(user);
    expect(screen.getByRole('region', { name: 'Settings' })).toBeVisible();
    expect(screen.getByDisplayValue('Alpha')).toBeVisible();
  });

  it('promotes the next-oldest agent after deleting Main and reloads its workspace', async () => {
    const user = userEvent.setup();
    const first = snapshot('agent-first', 'First', 1);
    const next = snapshot('agent-next', 'Next', 2);
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [next, first] });
    mockProviders();
    vi.spyOn(daemon, 'deleteAgent').mockResolvedValue({ deleted: true });

    render(<ViewHarness />);
    await openChat();

    await screen.findByRole('heading', { name: 'Say something to First' });
    await openSettings(user);
    await confirmDelete(user);

    expect(
      await screen.findByRole('heading', { name: 'Say something to Next' }),
    ).toBeVisible();
    expect(daemon.deleteAgent).toHaveBeenCalledWith('agent-first');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('promotes the next agent and keeps its controller usable when local cleanup fails after DELETE', async () => {
    const user = userEvent.setup();
    const first = snapshot('agent-first', 'First', 1);
    const next = snapshot('agent-next', 'Next', 2);
    let current = next;
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [next, first] });
    mockProviders();
    vi.spyOn(daemon, 'deleteAgent').mockResolvedValue({ deleted: true });
    messagesFromSnapshot(() => current);
    const startRun = vi
      .mocked(daemon.startRun)
      .mockImplementation(async (id, sessionId, input) => {
        current = withMessage(next, 'Next is responsive', sessionId);
        return acceptedRun(id, sessionId, input.text);
      });
    const removeItem = vi
      .spyOn(Storage.prototype, 'removeItem')
      .mockImplementation(() => {
        throw new DOMException('Storage access denied', 'SecurityError');
      });

    render(<ViewHarness />);
    await openChat();

    await screen.findByRole('heading', { name: 'Say something to First' });
    await openSettings(user);
    await confirmDelete(user);

    expect(
      await screen.findByRole('heading', { name: 'Say something to Next' }),
    ).toBeVisible();
    expect(removeItem).toHaveBeenCalledWith('animaos.checkins.agent-first');
    const nextMain = routes.sessions.find(
      (session) =>
        session.agentId === 'agent-next' && session.mainChat === true,
    );
    expect(nextMain).toBeDefined();
    expect(daemon.ensureMainSession).toHaveBeenCalledWith('agent-next');
    await user.type(screen.getByPlaceholderText('Message Next…'), 'Continue');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(startRun).toHaveBeenCalledWith(
        'agent-next',
        nextMain!.id,
        { text: 'Continue', mode: 'queue', timeZone: expect.any(String) },
        expect.any(String),
      ),
    );
    expect(daemon.createSession).not.toHaveBeenCalled();
    expect(await screen.findByText('Next is responsive')).toBeVisible();
  });

  it('patches main identity, personality, provider, model, and deliberate access while preserving its messages', async () => {
    const user = userEvent.setup();
    const nova = snapshot('agent-main', 'Nova', 1);
    nova.messages = [
      {
        id: 'message-1',
        agentId: 'agent-main',
        roomId: 'room-1',
        role: 'assistant',
        content: { text: 'Existing conversation' },
        createdAtMs: 2,
      },
    ];
    nova.messageCount = 1;
    let current = nova;
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [nova] });
    mockProviders();
    routes.sessions.push(
      sessionFixture('room-1', { title: 'Earlier chat', origin: 'api' }),
    );
    messagesFromSnapshot(() => nova);
    const updateAgent = vi
      .spyOn(daemon, 'updateAgent')
      .mockImplementation(async (_id, patch) => {
        const next = structuredClone(current);
        if (patch.name) {
          next.state.name = patch.name;
          next.state.config.name = patch.name;
        }
        if (patch.provider) next.state.config.provider = patch.provider;
        if (patch.model) next.state.config.model = patch.model;
        if (patch.system !== undefined) next.state.config.system = patch.system;
        if (patch.permissionMode)
          next.state.config.permissionMode = patch.permissionMode;
        if (patch.tools)
          next.state.config.tools = patch.tools.map((tool) => ({
            name: tool,
            description: tool,
            parameters: {},
          }));
        current = next;
        return { agent: next };
      });
    window.history.replaceState(null, '', '/#/s/room-1');

    render(<ViewHarness />);

    await screen.findByText('Existing conversation');
    await openSettings(user);
    const name = screen.getByDisplayValue('Nova');
    await user.clear(name);
    await user.type(name, 'Nova Prime');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(updateAgent).toHaveBeenLastCalledWith('agent-main', {
      name: 'Nova Prime',
    });
    expect(
      await screen.findByRole('heading', { name: 'Nova Prime' }),
    ).toBeVisible();

    // In its own words: one markdown document.
    const savePersonality = vi
      .spyOn(daemon, 'saveAgentPersonality')
      .mockImplementation(async (_id, input) => ({
        source: 'agent_config',
        path: null,
        content: input.content,
        revision: 'saved-personality',
        maxChars: 16000,
      }));
    const soul = await screen.findByRole('textbox', {
      name: 'Personality document',
    });
    await user.clear(soul);
    await user.type(soul, '## Communication{Enter}Be concise');
    await user.click(screen.getByRole('button', { name: 'Save personality' }));
    expect(savePersonality).toHaveBeenCalledWith('agent-main', {
      content: '## Communication\nBe concise',
      revision: 'offline-personality',
    });

    await user.click(screen.getByRole('button', { name: 'Model and skills' }));
    await user.selectOptions(
      await screen.findByRole('combobox', { name: 'Provider' }),
      'anthropic',
    );
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Model' }),
      'claude-sonnet-4-6',
    );
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(updateAgent).toHaveBeenLastCalledWith('agent-main', {
      provider: 'anthropic',
      model: 'claude-sonnet-4-6',
    });

    await user.click(screen.getByRole('button', { name: 'Permissions' }));
    await user.click(await screen.findByRole('radio', { name: /^Operate/ }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(updateAgent).toHaveBeenLastCalledWith('agent-main', {
      permissionMode: 'operate',
    });
    expect(updateAgent).toHaveBeenCalledTimes(3);
    await waitFor(() =>
      expect(screen.getByRole('radio', { name: /^Operate/ })).toBeChecked(),
    );
    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    expect(screen.getByText('Existing conversation')).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Nova Prime, menu' }),
    ).toBeVisible();
  });

  it('locks the settings transaction and ignores Reset until a deferred PATCH is adopted', async () => {
    const user = userEvent.setup();
    const nova = snapshot('agent-main', 'Nova', 1);
    const updated = structuredClone(nova);
    updated.state.name = 'Nova Prime';
    updated.state.config.name = 'Nova Prime';
    updated.state.config.tools = toolNamesForProfile('operate').map((tool) => ({
      name: tool,
      description: tool,
      parameters: {},
    }));
    const update = deferred<Awaited<ReturnType<typeof daemon.updateAgent>>>();
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [nova] });
    mockProviders();
    const updateAgent = vi
      .spyOn(daemon, 'updateAgent')
      .mockReturnValue(update.promise);
    const deleteAgent = vi
      .spyOn(daemon, 'deleteAgent')
      .mockResolvedValue({ deleted: true });

    render(<ViewHarness />);
    await openChat();

    await screen.findByRole('heading', { name: 'Say something to Nova' });
    await openSettings(user);
    const name = screen.getByDisplayValue('Nova');
    await user.clear(name);
    await user.type(name, 'Nova Prime');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(updateAgent).toHaveBeenCalledWith('agent-main', {
      name: 'Nova Prime',
    });
    const panel = screen.getByRole('region', { name: 'Settings' });
    expect(within(panel).getByDisplayValue('Nova Prime')).toBeDisabled();
    // The window stays on this page until the save settles.
    expect(
      within(panel).getByRole('button', { name: 'Permissions' }),
    ).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Close settings' }),
    ).toBeDisabled();
    const remove = within(panel).getByRole('button', { name: 'Delete…' });
    expect(remove).toBeDisabled();
    remove.removeAttribute('disabled');
    fireEvent.click(remove);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(deleteAgent).not.toHaveBeenCalled();

    await act(async () => {
      update.resolve({ agent: updated });
      await update.promise;
    });

    expect(
      await screen.findByRole('heading', { name: 'Nova Prime' }),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Delete…' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Permissions' })).toBeEnabled();
  });

  it('locks settings during reset and rejects a forced save until DELETE settles', async () => {
    const user = userEvent.setup();
    const nova = snapshot('agent-main', 'Nova', 1);
    const deletion = deferred<Awaited<ReturnType<typeof daemon.deleteAgent>>>();
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [nova] });
    mockProviders();
    vi.spyOn(daemon, 'deleteAgent').mockReturnValue(deletion.promise);
    const updateAgent = vi.spyOn(daemon, 'updateAgent');

    render(<ViewHarness />);
    await openChat();

    await screen.findByRole('heading', { name: 'Say something to Nova' });
    await openSettings(user);
    const name = screen.getByDisplayValue('Nova');
    await user.clear(name);
    await user.type(name, 'Unsaved Nova');
    const save = screen.getByRole('button', { name: 'Save changes' });
    await confirmDelete(user);

    expect(screen.getByRole('button', { name: 'Working…' })).toBeDisabled();
    expect(screen.getByDisplayValue('Unsaved Nova')).toBeDisabled();
    expect(save).toBeDisabled();
    save.removeAttribute('disabled');
    fireEvent.click(save);
    expect(updateAgent).not.toHaveBeenCalled();

    await act(async () => {
      deletion.resolve({ deleted: true });
      await deletion.promise;
    });
    expect(
      await screen.findByRole('heading', { name: "I'm at your command" }),
    ).toBeVisible();
  });

  it('recovers a failed message without overwriting a newer draft or sending automatically', async () => {
    const user = userEvent.setup();
    const nova = snapshot('agent-main', 'Nova', 1);
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [nova] });
    mockProviders();
    const run = deferred<Awaited<ReturnType<typeof daemon.startRun>>>();
    const send = vi.mocked(daemon.startRun).mockReturnValue(run.promise);
    render(<ViewHarness />);
    await openChat();
    const input = await readyComposer('Message Nova…');
    await user.type(input, 'Original request');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    await user.type(input, 'New thought');
    await act(async () => {
      run.reject(new Error('Connection lost'));
    });
    await user.click(
      await screen.findByRole('button', { name: 'Restore message' }),
    );
    expect(input).toHaveValue('New thought\n\nOriginal request');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('keeps every failed message until explicitly restored or dismissed', async () => {
    const user = userEvent.setup();
    const nova = snapshot('agent-main', 'Nova', 1);
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [nova] });
    mockProviders();
    vi.mocked(daemon.startRun).mockRejectedValue(new Error('Network failed'));
    render(<ViewHarness />);
    await openChat();
    const input = await readyComposer('Message Nova…');
    await user.type(input, 'First');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByRole('button', { name: 'Restore message' });
    await user.type(input, 'Second');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await user.click(
      await screen.findByRole('button', { name: 'Restore message' }),
    );
    expect(input).toHaveValue('First');
    await user.click(screen.getByRole('button', { name: 'Restore message' }));
    expect(input).toHaveValue('First\n\nSecond');
  });

  it('recovers a send failure even when settings were saved during the request', async () => {
    const user = userEvent.setup();
    const nova = snapshot('agent-main', 'Nova', 1);
    const updated = snapshot('agent-main', 'Nova Prime', 1);
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [nova] });
    mockProviders();
    vi.spyOn(daemon, 'updateAgent').mockResolvedValue({ agent: updated });
    const run = deferred<Awaited<ReturnType<typeof daemon.startRun>>>();
    const send = vi.mocked(daemon.startRun).mockReturnValue(run.promise);
    render(<ViewHarness />);
    await openChat();
    const input = await readyComposer('Message Nova…');
    await user.type(input, 'Keep this request');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    await openSettings(user);
    const nameField = screen.getByDisplayValue('Nova');
    await user.clear(nameField);
    await user.type(nameField, 'Nova Prime');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Nova Prime, menu' }),
      ).toBeInTheDocument(),
    );
    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    await act(async () => {
      run.reject(new Error('Connection lost'));
    });
    await user.click(
      await screen.findByRole('button', { name: 'Restore message' }),
    );
    expect(screen.getByPlaceholderText('Message Nova Prime…')).toHaveValue(
      'Keep this request',
    );
  });

  it('does not surface a pre-existing workspace error as a settings failure', async () => {
    const user = userEvent.setup();
    const nova = snapshot('agent-main', 'Nova', 1);
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [nova] });
    mockProviders();
    vi.mocked(daemon.startRun).mockRejectedValue(
      new Error('workspace connection failed'),
    );

    render(<ViewHarness />);
    await openChat();

    await screen.findByRole('heading', { name: 'Say something to Nova' });
    await user.type(
      screen.getByPlaceholderText('Message Nova…'),
      'Trigger failure',
    );
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(
      await screen.findByText('workspace connection failed'),
    ).toBeVisible();
    await openSettings(user);

    const panel = screen.getByRole('region', { name: 'Settings' });
    expect(
      within(panel).queryByText('workspace connection failed'),
    ).not.toBeInTheDocument();
    expect(within(panel).queryByRole('alert')).not.toBeInTheDocument();
    expect(
      within(panel).getByRole('button', { name: 'No changes' }),
    ).not.toHaveAttribute('aria-describedby');
  });

  it('keeps the full draft mounted through a deferred reset failure, then allows close', async () => {
    const user = userEvent.setup();
    const nova = snapshot('agent-main', 'Nova', 1);
    const deletion = deferred<Awaited<ReturnType<typeof daemon.deleteAgent>>>();
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [nova] });
    mockProviders();
    vi.spyOn(daemon, 'deleteAgent').mockReturnValue(deletion.promise);

    render(<ViewHarness />);
    await openChat();

    await screen.findByRole('heading', { name: 'Say something to Nova' });
    await openSettings(user);
    const name = screen.getByDisplayValue('Nova');
    await user.clear(name);
    await user.type(name, 'Unsaved Nova');
    await confirmDelete(user);

    const close = screen.getByRole('button', { name: 'Close settings' });
    expect(close).toBeDisabled();
    expect(close).toHaveAccessibleDescription(/until the change finishes/i);
    expect(screen.getByRole('button', { name: 'Permissions' })).toBeDisabled();
    await user.click(close);
    expect(screen.getByRole('region', { name: 'Settings' })).toBeVisible();

    await act(async () => {
      deletion.reject(new Error('DELETE denied'));
      await deletion.promise.catch(() => undefined);
    });

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('DELETE denied');
    expect(alert).toHaveAttribute('id', 'settings-reset-error');
    expect(alert).toHaveAttribute('aria-live', 'assertive');
    expect(alert).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Delete…' })).toHaveAttribute(
      'aria-describedby',
      'settings-reset-error',
    );
    expect(
      screen.getByRole('button', { name: 'Save changes' }),
    ).not.toHaveAttribute('aria-describedby');
    expect(screen.getByDisplayValue('Unsaved Nova')).toBeVisible();
    expect(close).toBeEnabled();
    await user.click(close);
    expect(
      screen.queryByRole('region', { name: 'Settings' }),
    ).not.toBeInTheDocument();
  });

  it('keeps the full draft mounted through a deferred save failure, then allows close', async () => {
    const user = userEvent.setup();
    const nova = snapshot('agent-main', 'Nova', 1);
    nova.messages = [
      {
        id: 'message-1',
        agentId: 'agent-main',
        roomId: 'room-1',
        role: 'assistant',
        content: { text: 'Existing conversation' },
        createdAtMs: 2,
      },
    ];
    nova.messageCount = 1;
    const update = deferred<Awaited<ReturnType<typeof daemon.updateAgent>>>();
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [nova] });
    mockProviders();
    routes.sessions.push(
      sessionFixture('room-1', { title: 'Earlier chat', origin: 'api' }),
    );
    messagesFromSnapshot(() => nova);
    const updateAgent = vi
      .spyOn(daemon, 'updateAgent')
      .mockReturnValue(update.promise);
    window.history.replaceState(null, '', '/#/s/room-1');

    render(<ViewHarness />);

    await screen.findByText('Existing conversation');
    expect(screen.getByRole('button', { name: 'Nova, menu' })).toBeVisible();
    await openSettings(user);
    const name = screen.getByDisplayValue('Nova');
    await user.clear(name);
    await user.type(name, 'Unsaved Nova');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(updateAgent).toHaveBeenCalledWith('agent-main', {
      name: 'Unsaved Nova',
    });
    const close = screen.getByRole('button', { name: 'Close settings' });
    expect(close).toBeDisabled();
    expect(close).toHaveAccessibleDescription(/until the change finishes/i);
    await user.click(close);
    expect(screen.getByRole('region', { name: 'Settings' })).toBeVisible();

    await act(async () => {
      update.reject(new Error('PATCH denied'));
      await update.promise.catch(() => undefined);
    });

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('PATCH denied');
    expect(alert).toHaveAttribute('aria-live', 'assertive');
    expect(alert).toHaveFocus();
    expect(screen.getByDisplayValue('Unsaved Nova')).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Nova, menu', hidden: true }),
    ).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Settings' })).toBeVisible();
    expect(close).toBeEnabled();
    await user.click(close);
    expect(
      screen.queryByRole('region', { name: 'Settings' }),
    ).not.toBeInTheDocument();
    expect(screen.getByText('Existing conversation')).toBeVisible();
  });

  it('returns to onboarding after deleting the final agent', async () => {
    const user = userEvent.setup();
    const only = snapshot('agent-only', 'Only', 1);
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [only] });
    mockProviders();
    vi.spyOn(daemon, 'deleteAgent').mockResolvedValue({ deleted: true });

    render(<ViewHarness />);
    await openChat();

    await screen.findByRole('heading', { name: 'Say something to Only' });
    await openSettings(user);
    await confirmDelete(user);

    expect(
      await screen.findByRole('heading', { name: "I'm at your command" }),
    ).toBeVisible();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  it('returns to onboarding when local cleanup fails after the final DELETE', async () => {
    const user = userEvent.setup();
    const only = snapshot('agent-only', 'Only', 1);
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [only] });
    mockProviders();
    vi.spyOn(daemon, 'deleteAgent').mockResolvedValue({ deleted: true });
    const removeItem = vi
      .spyOn(Storage.prototype, 'removeItem')
      .mockImplementation(() => {
        throw new DOMException('Storage access denied', 'SecurityError');
      });

    render(<ViewHarness />);
    await openChat();

    await screen.findByRole('heading', { name: 'Say something to Only' });
    await openSettings(user);
    await confirmDelete(user);

    expect(
      await screen.findByRole('heading', { name: "I'm at your command" }),
    ).toBeVisible();
    expect(removeItem).toHaveBeenCalledWith('animaos.checkins.agent-only');
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  it('keeps reset authoritative when an older poll resolves after deletion', async () => {
    const user = userEvent.setup();
    const nova = snapshot('agent-main', 'Nova', 1);
    const stalePoll = deferred<{ agents: DaemonSnapshot[] }>();
    const deletion = deferred<{ deleted: boolean }>();
    const listAgents = vi
      .spyOn(daemon, 'listAgents')
      .mockResolvedValueOnce({ agents: [nova] })
      .mockReturnValueOnce(stalePoll.promise);
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    mockProviders();
    vi.spyOn(daemon, 'deleteAgent').mockReturnValue(deletion.promise);
    let runPoll: (() => void) | undefined;
    vi.spyOn(window, 'setTimeout').mockImplementation(((
      handler: TimerHandler,
      timeout?: number,
    ) => {
      if (typeof handler === 'function' && timeout === 5_000) {
        runPoll = handler;
        return 1;
      }
      return nativeSetTimeout(handler, timeout);
    }) as typeof window.setTimeout);

    render(<ViewHarness />);
    await openChat();

    await screen.findByRole('heading', { name: 'Say something to Nova' });
    await openSettings(user);
    await confirmDelete(user);
    act(() => runPoll?.());
    expect(listAgents).toHaveBeenCalledTimes(2);

    await act(async () => {
      deletion.resolve({ deleted: true });
      await deletion.promise;
    });
    expect(
      await screen.findByRole('heading', { name: "I'm at your command" }),
    ).toBeVisible();

    await act(async () => {
      stalePoll.resolve({ agents: [nova] });
      await stalePoll.promise;
    });
    expect(
      screen.getByRole('heading', { name: "I'm at your command" }),
    ).toBeVisible();
    expect(
      screen.queryByRole('heading', { name: 'Say something to Nova' }),
    ).not.toBeInTheDocument();
  });

  it('keeps the last-known shell after a late poll failure', async () => {
    vi.useFakeTimers();
    const nova = snapshot('agent-main', 'Nova', 1);
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    vi.spyOn(daemon, 'listAgents')
      .mockResolvedValueOnce({ agents: [nova] })
      .mockRejectedValueOnce(new Error('poll failed'));
    mockProviders();

    render(<ViewHarness />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByRole('button', { name: 'Nova, menu' })).toBeVisible();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });

    expect(
      screen.getByRole('heading', { name: 'Say something to Nova' }),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: /, menu$/ })).toBeVisible();
    expect(daemon.listAgents).toHaveBeenCalledTimes(2);
    const startRun = vi.mocked(daemon.startRun);
    const input = screen.getByPlaceholderText('Message Nova…');
    fireEvent.change(input, { target: { value: 'Keep drafting offline' } });
    expect(input).toHaveValue('Keep drafting offline');
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(startRun).not.toHaveBeenCalled();
  });

  it('ignores a message accepted after the companion changed', async () => {
    const user = userEvent.setup();
    const first = snapshot('agent-a', 'Alpha', 1);
    const next = snapshot('agent-b', 'Beta', 2);
    const replacement = deferred<{ agents: DaemonSnapshot[] }>();
    const run = deferred<Awaited<ReturnType<typeof daemon.startRun>>>();
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    vi.spyOn(daemon, 'listAgents')
      .mockResolvedValueOnce({ agents: [first] })
      .mockReturnValueOnce(replacement.promise);
    mockProviders();
    vi.mocked(daemon.startRun).mockReturnValue(run.promise);
    const poll = capturePollTimer();

    render(<ViewHarness />);
    await openChat();
    await screen.findByRole('heading', { name: 'Say something to Alpha' });
    await user.type(
      screen.getByPlaceholderText('Message Alpha…'),
      'Alpha work',
    );
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(daemon.startRun).toHaveBeenCalledWith(
        'agent-a',
        'chat:new-1',
        { text: 'Alpha work', mode: 'queue', timeZone: expect.any(String) },
        expect.any(String),
      ),
    );

    act(() => poll());
    await act(async () => {
      replacement.resolve({ agents: [next] });
      await replacement.promise;
    });
    await screen.findByRole('heading', { name: 'Say something to Beta' });

    await act(async () => {
      run.resolve(acceptedRun('agent-a', 'chat:new-1', 'Alpha work'));
      await run.promise;
    });

    expect(
      screen.getByRole('heading', { name: 'Say something to Beta' }),
    ).toBeVisible();
    expect(screen.queryByText('Alpha work')).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText('Message Beta…')).toBeVisible();
    expect(
      screen.queryByPlaceholderText('Message Alpha…'),
    ).not.toBeInTheDocument();
  });

  it('does not re-add the previous main when its pending PATCH resolves after poll replacement', async () => {
    const user = userEvent.setup();
    const first = snapshot('agent-a', 'Alpha', 1);
    const next = snapshot('agent-b', 'Beta', 2);
    const replacement = deferred<{ agents: DaemonSnapshot[] }>();
    const update = deferred<Awaited<ReturnType<typeof daemon.updateAgent>>>();
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    vi.spyOn(daemon, 'listAgents')
      .mockResolvedValueOnce({ agents: [first] })
      .mockReturnValueOnce(replacement.promise);
    mockProviders();
    vi.spyOn(daemon, 'updateAgent').mockReturnValue(update.promise);
    const poll = capturePollTimer();

    render(<ViewHarness />);
    await openChat();
    await screen.findByRole('heading', { name: 'Say something to Alpha' });
    await openSettings(user);
    const name = screen.getByDisplayValue('Alpha');
    await user.clear(name);
    await user.type(name, 'Alpha draft');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    act(() => poll());
    await act(async () => {
      replacement.resolve({ agents: [next] });
      await replacement.promise;
    });
    await screen.findByRole('heading', { name: 'Say something to Beta' });

    const staleUpdate = structuredClone(first);
    staleUpdate.state.name = 'Alpha draft';
    staleUpdate.state.config.name = 'Alpha draft';
    await act(async () => {
      update.resolve({ agent: staleUpdate });
      await update.promise;
    });

    expect(
      screen.getByRole('heading', { name: 'Say something to Beta' }),
    ).toBeVisible();
    expect(
      screen.queryByRole('region', { name: 'Settings' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByPlaceholderText('Message Alpha draft…'),
    ).not.toBeInTheDocument();
  });
});

it('retries a message that did not reach the daemon with the same key', async () => {
  const user = fakeClock();
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  const startRun = vi.mocked(daemon.startRun);
  startRun.mockRejectedValueOnce(
    new DaemonConnectionError('', new TypeError('Failed to fetch')),
  );
  render(<ViewHarness />);
  await openChat();
  await user.type(await readyComposer('Message Nova…'), 'Plan the week');
  await user.click(screen.getByRole('button', { name: 'Send' }));

  expect(
    await screen.findByText('Not delivered yet · retrying…'),
  ).toBeVisible();
  expect(screen.getByText('Plan the week')).toBeVisible();
  await elapse(SEND_RETRY_DELAYS_MS[0]);
  await waitFor(() => expect(startRun).toHaveBeenCalledTimes(2));
  expect(startRun.mock.calls[1][3]).toBe(startRun.mock.calls[0][3]);
  await waitFor(() =>
    expect(
      screen.queryByText('Not delivered yet · retrying…'),
    ).not.toBeInTheDocument(),
  );
  expect(
    screen.queryByRole('button', { name: 'Restore message' }),
  ).not.toBeInTheDocument();
});

it('cancels a message that is still retrying and offers it back with its key', async () => {
  const user = fakeClock();
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  const startRun = vi.mocked(daemon.startRun);
  startRun.mockRejectedValueOnce(
    new DaemonConnectionError('', new TypeError('Failed to fetch')),
  );
  render(<ViewHarness />);
  await openChat();
  const input = await readyComposer('Message Nova…');
  await user.type(input, 'Plan the week');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  expect(
    await screen.findByText('Not delivered yet · retrying…'),
  ).toBeVisible();

  await user.click(screen.getByRole('button', { name: 'Cancel sending' }));
  expect(
    screen.queryByText('Not delivered yet · retrying…'),
  ).not.toBeInTheDocument();
  await elapse(SEND_RETRY_DELAYS_MS[0] * 2);
  // Its retry never fires.
  expect(startRun).toHaveBeenCalledTimes(1);
  await user.click(
    await screen.findByRole('button', { name: 'Restore message' }),
  );
  expect(input).toHaveValue('Plan the week');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(startRun).toHaveBeenCalledTimes(2));
  // Resent unedited, it joins the first request rather than doubling it.
  expect(startRun.mock.calls[1][3]).toBe(startRun.mock.calls[0][3]);
});

it('returns a message the daemon refused to the recovery panel without retrying', async () => {
  const user = userEvent.setup();
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  const startRun = vi.mocked(daemon.startRun).mockRejectedValue(
    new DaemonHttpError(429, {
      error:
        'This companion already has 8 queued messages; wait for one to start',
    }),
  );
  render(<ViewHarness />);
  await openChat();
  await user.type(await readyComposer('Message Nova…'), 'One more thing');
  await user.click(screen.getByRole('button', { name: 'Send' }));

  expect(startRun).toHaveBeenCalledTimes(1);
  expect(
    await screen.findByText(
      'This companion already has 8 queued messages; wait for one to start',
    ),
  ).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Restore message' }));
  expect(screen.getByPlaceholderText('Message Nova…')).toHaveValue(
    'One more thing',
  );
  expect(startRun).toHaveBeenCalledTimes(1);
});

it('keeps the composer usable while the session has a reply in progress', async () => {
  const user = userEvent.setup();
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  routes.sessions.push(
    sessionFixture('room-7', {
      title: 'Weekend plans',
      origin: 'api',
      activeRuns: 1,
      lastActivityAtMs: Date.now(),
    }),
  );
  window.history.replaceState(null, '', '/#/s/room-7');
  render(<ViewHarness />);

  await waitFor(() =>
    expect(screen.getByPlaceholderText('Message Nova…')).toBeEnabled(),
  );
  const input = screen.getByPlaceholderText('Message Nova…');
  await user.type(input, 'And one more{Enter}');

  expect(daemon.startRun).toHaveBeenCalledWith(
    'agent-main',
    'room-7',
    { text: 'And one more', mode: 'queue', timeZone: expect.any(String) },
    expect.any(String),
  );
});

it('sends a /skill message from the composer with its skill', async () => {
  const user = userEvent.setup();
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  vi.mocked(daemon.listSkills).mockResolvedValue([
    skillFixture('notes', { description: 'Take notes' }),
  ]);
  mockProviders();
  routes.sessions.push(
    sessionFixture('room-7', {
      title: 'Weekend plans',
      origin: 'api',
      lastActivityAtMs: Date.now(),
    }),
  );
  window.history.replaceState(null, '', '/#/s/room-7');
  render(<ViewHarness />);

  await waitFor(() =>
    expect(screen.getByPlaceholderText('Message Nova…')).toBeEnabled(),
  );
  const input = screen.getByPlaceholderText('Message Nova…');
  await user.type(input, '/no');
  const commands = await screen.findByRole('listbox', { name: 'Commands' });
  expect(
    within(commands).getByRole('option', { name: /\/notes/ }),
  ).toBeVisible();
  await user.type(input, 'tes plan the week{Enter}');

  expect(daemon.startRun).toHaveBeenCalledWith(
    'agent-main',
    'room-7',
    {
      text: '/notes plan the week',
      mode: 'queue',
      skill: 'notes',
      timeZone: expect.any(String),
    },
    expect.any(String),
  );
});

it('sends a session’s messages one at a time, in the order written', async () => {
  const user = userEvent.setup();
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  routes.sessions.push(
    sessionFixture('room-7', {
      title: 'Weekend plans',
      origin: 'api',
      lastActivityAtMs: Date.now(),
    }),
  );
  const first = deferred<Awaited<ReturnType<typeof daemon.startRun>>>();
  const startRun = vi.mocked(daemon.startRun);
  startRun.mockReturnValueOnce(first.promise);
  window.history.replaceState(null, '', '/#/s/room-7');
  render(<ViewHarness />);

  await waitFor(() =>
    expect(screen.getByPlaceholderText('Message Nova…')).toBeEnabled(),
  );
  const input = screen.getByPlaceholderText('Message Nova…');
  await user.type(input, 'First{Enter}');
  await user.type(input, 'Second{Enter}');

  expect(screen.getByText('Second')).toBeVisible();
  expect(startRun).toHaveBeenCalledTimes(1);
  await act(async () =>
    first.resolve(acceptedRun('agent-main', 'room-7', 'First')),
  );
  await waitFor(() => expect(startRun).toHaveBeenCalledTimes(2));
  expect(startRun.mock.calls.map(([, , body]) => body.text)).toEqual([
    'First',
    'Second',
  ]);
});

it('gives a restored message that was edited a new key', async () => {
  const user = userEvent.setup();
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  routes.sessions.push(
    sessionFixture('room-7', {
      title: 'Weekend plans',
      origin: 'api',
      lastActivityAtMs: Date.now(),
    }),
  );
  const startRun = vi.mocked(daemon.startRun);
  startRun.mockRejectedValueOnce(
    new DaemonHttpError(503, { error: 'The control plane could not be saved' }),
  );
  window.history.replaceState(null, '', '/#/s/room-7');
  render(<ViewHarness />);

  await waitFor(() =>
    expect(screen.getByPlaceholderText('Message Nova…')).toBeEnabled(),
  );
  const input = screen.getByPlaceholderText('Message Nova…');
  await user.type(input, 'Book the train{Enter}');
  await user.click(
    await screen.findByRole('button', { name: 'Restore message' }),
  );
  await user.type(input, ' tonight{Enter}');

  await waitFor(() => expect(startRun).toHaveBeenCalledTimes(2));
  const [, , , firstKey] = startRun.mock.calls[0];
  const [, , body, editedKey] = startRun.mock.calls[1];
  expect(body.text).toBe('Book the train tonight');
  expect(editedKey).not.toBe(firstKey);
});

it.each(['original', 'edited', 'declined'])(
  'binds %s recovered checks to the reviewed message and key',
  async (action) => {
    const user = userEvent.setup();
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    vi.spyOn(daemon, 'listAgents').mockResolvedValue({
      agents: [snapshot('agent-main', 'Nova', 1)],
    });
    mockProviders();
    routes.sessions.push(
      sessionFixture('room-7', {
        title: 'Reports',
        origin: 'api',
        lastActivityAtMs: Date.now(),
      }),
    );
    const outcome = {
      criteria: [{ kind: 'file_exists', id: 'file', path: 'report.txt' }],
      maxCorrections: 0,
    };
    const text = 'Write report.txt';
    sessionStorage.setItem(
      'animaos.pendingSends',
      JSON.stringify([
        {
          key: 'checked-message',
          text,
          conversation: 'agent-main\u0000session:room-7',
          agentId: 'agent-main',
          sessionId: 'room-7',
          createdAtMs: 1,
          outcome,
        },
      ]),
    );
    window.history.replaceState(null, '', '/#/s/room-7');
    render(<ViewHarness />);
    await waitFor(() =>
      expect(screen.getByPlaceholderText('Message Nova…')).toBeEnabled(),
    );
    const input = screen.getByPlaceholderText('Message Nova…');
    const restore = await screen.findByRole('button', {
      name: 'Restore message',
    });
    fireEvent.change(input, { target: { value: 'My draft' } });
    await user.click(restore);
    expect(input).toHaveValue('My draft');
    fireEvent.change(input, { target: { value: '' } });
    await user.click(restore);
    expect(input).toHaveValue(text);
    expect(
      screen.getByRole('region', { name: 'Recovered success criteria' }),
    ).toHaveTextContent('report.txt');
    if (action === 'edited')
      fireEvent.change(input, { target: { value: 'Write another.txt' } });
    if (action === 'declined')
      await user.click(screen.getByRole('button', { name: 'Remove checks' }));
    expect(daemon.startRun).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(daemon.startRun).toHaveBeenCalledOnce());
    const [, , body, key] = vi.mocked(daemon.startRun).mock.calls[0];
    expect(body.text).toBe(action === 'edited' ? 'Write another.txt' : text);
    expect(body.outcome).toEqual(action === 'original' ? outcome : undefined);
    expect(key === 'checked-message').toBe(action === 'original');
  },
);

it('replies to a check-in through the runs route', async () => {
  const user = userEvent.setup();
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  routes.sessions.push(
    sessionFixture('schedule:daily', {
      kind: 'checkin',
      origin: 'schedule',
      title: 'Daily check-in',
      lastActivityAtMs: Date.now(),
    }),
  );
  window.history.replaceState(null, '', '/#/s/schedule%3Adaily');
  render(<ViewHarness />);

  const input = await screen.findByPlaceholderText('Reply to this check-in…');
  await waitFor(() => expect(input).toBeEnabled());
  await user.type(input, 'Goals are on track{Enter}');

  expect(daemon.startRun).toHaveBeenCalledWith(
    'agent-main',
    'schedule:daily',
    { text: 'Goals are on track', mode: 'queue', timeZone: expect.any(String) },
    expect.any(String),
  );
});

it('opens an existing session from the sidebar, marks it read, and sends to it', async () => {
  const user = userEvent.setup();
  let current = withMessage(
    snapshot('agent-main', 'Nova', 1),
    'Earlier answer',
    'room-7',
  );
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockImplementation(async () => ({
    agents: [current],
  }));
  mockProviders();
  routes.sessions.push(
    sessionFixture('room-7', {
      title: 'Weekend plans',
      origin: 'api',
      unread: true,
      lastActivityAtMs: Date.now(),
    }),
  );
  messagesFromSnapshot(() => current);
  const run = vi
    .mocked(daemon.startRun)
    .mockImplementation(async (id, sessionId, input) => {
      current = structuredClone(current);
      current.messages.push(
        {
          id: 'user-2',
          agentId: id,
          roomId: sessionId,
          role: 'user',
          content: { text: input.text },
          createdAtMs: 3,
        },
        {
          id: 'reply-2',
          agentId: id,
          roomId: sessionId,
          role: 'assistant',
          content: { text: 'Saturday works' },
          createdAtMs: 4,
        },
      );
      return acceptedRun(id, sessionId, input.text);
    });
  render(<ViewHarness />);

  await openSessions(user);
  await user.click(
    await screen.findByRole('button', { name: 'Weekend plans, unread' }),
  );
  expect(await screen.findByText('Earlier answer')).toBeVisible();
  await waitFor(() =>
    expect(daemon.updateSession).toHaveBeenCalledWith('agent-main', 'room-7', {
      lastReadAtMs: 2,
    }),
  );
  await user.type(
    screen.getByPlaceholderText('Message Nova…'),
    'Does Saturday work?',
  );
  await user.click(screen.getByRole('button', { name: 'Send' }));

  expect(run).toHaveBeenCalledWith(
    'agent-main',
    'room-7',
    {
      text: 'Does Saturday work?',
      mode: 'queue',
      timeZone: expect.any(String),
    },
    expect.any(String),
  );
  expect(daemon.createSession).not.toHaveBeenCalled();
  expect(await screen.findByText('Saturday works')).toBeVisible();
});

it('keeps the composer disabled until the open session record loads', async () => {
  const user = userEvent.setup();
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  // An archived legacy session is not listed, so its record is read on its own.
  const record = deferred<Session>();
  vi.mocked(daemon.getSession).mockReturnValue(record.promise);
  const startRun = vi.mocked(daemon.startRun);
  window.history.replaceState(null, '', '/#/s/legacy-room%3Aabc');
  render(<ViewHarness />);

  const input = await screen.findByPlaceholderText('Message Nova…');
  expect(input).toBeDisabled();
  await act(async () => {
    record.resolve(
      sessionFixture('legacy-room:abc', {
        roomId: 'direct:agent-main',
        title: 'Earlier chat',
        archived: true,
      }),
    );
  });
  await waitFor(() =>
    expect(screen.getByPlaceholderText('Message Nova…')).toBeEnabled(),
  );
  await user.type(screen.getByPlaceholderText('Message Nova…'), 'Hello again');
  await user.click(screen.getByRole('button', { name: 'Send' }));

  expect(startRun).toHaveBeenCalledWith(
    'agent-main',
    'legacy-room:abc',
    { text: 'Hello again', mode: 'queue', timeZone: expect.any(String) },
    expect.any(String),
  );
});

it('retries an unlisted session record that fails to load and says why', async () => {
  fakeClock();
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  // An archived legacy session is not listed, so its record is read on its own.
  vi.mocked(daemon.getSession)
    .mockRejectedValueOnce(
      Object.assign(new Error('daemon unavailable'), { status: 503 }),
    )
    .mockResolvedValue(
      sessionFixture('legacy-room:abc', {
        roomId: 'direct:agent-main',
        title: 'Earlier chat',
        archived: true,
      }),
    );
  window.history.replaceState(null, '', '/#/s/legacy-room%3Aabc');
  render(<ViewHarness />);

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Session details could not be loaded: daemon unavailable',
  );
  const input = screen.getByPlaceholderText('Message Nova…');
  expect(input).toBeDisabled();

  await elapse(SESSION_MESSAGES_POLL_MS);
  await waitFor(() =>
    expect(screen.getByPlaceholderText('Message Nova…')).toBeEnabled(),
  );
  expect(
    screen.queryByText(/Session details could not be loaded/),
  ).not.toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Earlier chat' })).toBeVisible();
});

it('keeps the current messages and offers a retry when scrolling back fails', async () => {
  const user = userEvent.setup();
  let attempts = 0;
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  routes.sessions.push(
    sessionFixture('chat:long', {
      title: 'Long history',
      lastActivityAtMs: Date.now(),
    }),
  );
  vi.mocked(daemon.sessionMessages).mockImplementation(
    async (_agentId, _sessionId, options = {}) => {
      if (options.before) {
        if (++attempts === 1) {
          throw Object.assign(new Error('history store is unavailable'), {
            status: 503,
          });
        }
        return {
          messages: [
            {
              id: 'm1',
              role: 'user',
              text: 'Earlier question',
              attachments: [],
              metadata: {},
              createdAtMs: 1,
            },
          ],
          nextBefore: null,
        };
      }
      return {
        messages: [
          {
            id: 'm2',
            role: 'assistant',
            text: 'Latest answer',
            attachments: [],
            metadata: {},
            createdAtMs: 2,
          },
        ],
        nextBefore: 'm2',
      };
    },
  );
  window.history.replaceState(null, '', '/#/s/chat%3Along');
  render(<ViewHarness />);

  await screen.findByText('Latest answer');
  const scroller = screen.getByLabelText('Conversation with Nova');
  Object.defineProperties(scroller, {
    scrollHeight: { value: 1600 },
    clientHeight: { value: 500 },
  });
  scroller.scrollTop = 110;
  fireEvent.scroll(scroller);

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Messages could not be loaded: history store is unavailable',
  );
  fireEvent.scroll(scroller);
  expect(attempts).toBe(1);
  expect(screen.getByText('Latest answer')).toBeVisible();
  await user.click(
    screen.getByRole('button', { name: 'Retry older messages' }),
  );
  expect(await screen.findByText('Earlier question')).toBeVisible();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(attempts).toBe(2);
});

it('keeps each conversation draft across a reload', async () => {
  const user = userEvent.setup();
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  routes.sessions.push(
    sessionFixture('room-7', {
      title: 'Weekend plans',
      origin: 'api',
      lastActivityAtMs: Date.now(),
    }),
  );
  window.history.replaceState(null, '', '/#/s/room-7');
  const first = render(<ViewHarness />);
  await waitFor(() =>
    expect(screen.getByPlaceholderText('Message Nova…')).toBeEnabled(),
  );
  const input = screen.getByPlaceholderText('Message Nova…');
  await user.type(input, 'Half-written thought');
  first.unmount();

  render(<ViewHarness />);
  expect(await screen.findByPlaceholderText('Message Nova…')).toHaveValue(
    'Half-written thought',
  );
  // The way back appears once the side thread is known from the session list.
  await pickFromAgentMenu(user, 'Main chat');
  expect(screen.getByPlaceholderText('Message Nova…')).toHaveValue('');
});

it('keeps drafts in memory when session storage refuses them', async () => {
  const user = userEvent.setup();
  const setItem = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
    this: Storage,
    key: string,
    value: string,
  ) {
    if (this === window.sessionStorage)
      throw new DOMException(
        'The quota has been exceeded.',
        'QuotaExceededError',
      );
    setItem.call(this, key, value);
  });
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  routes.sessions.push(
    sessionFixture('room-7', {
      title: 'Weekend plans',
      origin: 'api',
      lastActivityAtMs: Date.now(),
    }),
  );
  render(<ViewHarness />);

  await user.type(await readyComposer('Message Nova…'), 'Keep this thought');
  await goToPage(user, 'Work');
  await user.click(screen.getByRole('button', { name: 'Close settings' }));
  expect(screen.getByPlaceholderText('Message Nova…')).toHaveValue(
    'Keep this thought',
  );
  await openSessions(user);
  await user.click(
    await screen.findByRole('button', { name: 'Weekend plans' }),
  );
  await waitFor(() =>
    expect(screen.getByPlaceholderText('Message Nova…')).toHaveValue(''),
  );
  await pickFromAgentMenu(user, 'Main chat');
  expect(screen.getByPlaceholderText('Message Nova…')).toHaveValue(
    'Keep this thought',
  );
});

it('offers a message still retrying when the page reloads before it is answered (S3b-A)', async () => {
  const user = userEvent.setup();
  const alpha = snapshot('alpha', 'Alpha', 1);
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [alpha] });
  mockProviders();
  vi.mocked(daemon.startRun).mockReturnValue(new Promise(() => {}));
  const first = render(<ViewHarness />);
  const firstInput = await readyComposer('Message Alpha…');
  await waitFor(() => expect(firstInput).toBeEnabled());
  await user.type(firstInput, 'Still on its way');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(daemon.startRun).toHaveBeenCalledTimes(1));
  first.unmount();

  render(<ViewHarness />);
  // Restore waits until the chat has loaded, instead of dropping the click.
  const restore = () => screen.getByRole('button', { name: 'Restore message' });
  await waitFor(() => expect(restore()).toBeEnabled());
  await user.click(restore());
  expect(screen.getByPlaceholderText('Message Alpha…')).toHaveValue(
    'Still on its way',
  );
  await waitFor(() =>
    expect(screen.getByPlaceholderText('Message Alpha…')).toBeEnabled(),
  );
  // The restored key is reused: sending it again joins, not doubles.
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(daemon.startRun).toHaveBeenCalledTimes(2));
  const keys = vi.mocked(daemon.startRun).mock.calls.map(([, , , key]) => key);
  expect(keys[1]).toBe(keys[0]);
});

it('keeps a follow-up draft in the same main session while the first send is accepted', async () => {
  const user = userEvent.setup();
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  const accepting = deferred<void>();
  const startRun = vi
    .mocked(daemon.startRun)
    .mockImplementation(async (id, sessionId, input) => {
      // The daemon titles a new chat from its first message.
      setSessionFields(sessionId, { title: input.text });
      await accepting.promise;
      return acceptedRun(id, sessionId, input.text);
    });
  render(<ViewHarness />);
  await openChat();
  const input = await readyComposer('Message Nova…');
  await waitFor(() => expect(input).toBeEnabled());
  await user.type(input, 'First question');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await user.type(input, 'A follow-up');

  await act(async () => accepting.resolve());
  await waitFor(() => expect(window.location.hash).toBe('#/s/chat%3Anew-1'));
  expect(screen.getByPlaceholderText('Message Nova…')).toHaveValue(
    'A follow-up',
  );
  expect(daemon.ensureMainSession).toHaveBeenCalledOnce();
  expect(daemon.createSession).not.toHaveBeenCalled();
  expect(startRun).toHaveBeenCalledTimes(1);
  expect(startRun).toHaveBeenCalledWith(
    'agent-main',
    'chat:new-1',
    { text: 'First question', mode: 'queue', timeZone: expect.any(String) },
    expect.any(String),
  );
  // The main chat is where you are, so History lists only other chats.
  await openSessions(user);
  expect(
    screen.queryByRole('button', { name: 'First question' }),
  ).not.toBeInTheDocument();
  await user.click(
    within(screen.getByRole('dialog', { name: 'History' })).getByRole(
      'button',
      { name: 'Main chat', exact: true },
    ),
  );
  await waitFor(() =>
    expect(screen.getByPlaceholderText('Message Nova…')).toHaveValue(
      'A follow-up',
    ),
  );
  expect(window.location.hash).toBe('#/s/chat%3Anew-1');
});

it('stays in a historical session opened while the main identity is resolving', async () => {
  const user = userEvent.setup();
  const current = withMessage(
    snapshot('agent-main', 'Nova', 1),
    'Earlier answer',
    'room-7',
  );
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [current] });
  mockProviders();
  routes.sessions.push(
    sessionFixture('room-7', {
      title: 'Weekend plans',
      origin: 'api',
      lastActivityAtMs: Date.now(),
    }),
  );
  messagesFromSnapshot(() => current);
  const creating = deferred<void>();
  const ensureMain = vi.mocked(daemon.ensureMainSession);
  const resolveMain = ensureMain.getMockImplementation()!;
  ensureMain.mockImplementationOnce(async (agentId) => {
    await creating.promise;
    return resolveMain(agentId);
  });
  const startRun = vi.mocked(daemon.startRun);
  render(<ViewHarness />);
  await openChat();
  expect(await screen.findByPlaceholderText('Message Nova…')).toBeDisabled();
  await openSessions(user);
  await user.click(
    await screen.findByRole('button', { name: 'Weekend plans' }),
  );

  await act(async () => creating.resolve());
  expect(startRun).not.toHaveBeenCalled();
  expect(window.location.hash).toBe('#/s/room-7');
  expect(screen.getByText('Earlier answer')).toBeVisible();
  expect(daemon.createSession).not.toHaveBeenCalled();
  await pickFromAgentMenu(user, 'Main chat');
  await waitFor(() => expect(window.location.hash).toBe('#/s/chat%3Anew-1'));
  await user.type(
    screen.getByPlaceholderText('Message Nova…'),
    'Plan the launch',
  );
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() =>
    expect(startRun).toHaveBeenCalledWith(
      'agent-main',
      'chat:new-1',
      { text: 'Plan the launch', mode: 'queue', timeZone: expect.any(String) },
      expect.any(String),
    ),
  );
});

it('canonicalizes home to the main session before sending so a reload finds it', async () => {
  const user = userEvent.setup();
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  // Every page is built now, so only the home route shows the chat.
  window.history.replaceState(null, '', '/#/');
  render(<ViewHarness />);

  await waitFor(() => expect(window.location.hash).toBe('#/s/chat%3Anew-1'));
  expect(daemon.startRun).not.toHaveBeenCalled();
  await user.type(await screen.findByPlaceholderText('Message Nova…'), 'Hello');
  await user.click(screen.getByRole('button', { name: 'Send' }));

  // A reload of the page must find the session, not a new chat.
  await waitFor(() => expect(window.location.hash).toBe('#/s/chat%3Anew-1'));
  expect(daemon.createSession).not.toHaveBeenCalled();
});

it('shows the companion’s automations at #/automations', async () => {
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  vi.mocked(daemon.listAutomations).mockResolvedValue([
    automationFixture('schedule-1', { name: 'Morning brief' }),
  ]);
  window.history.replaceState(null, '', '/#/automations');
  render(<ViewHarness />);

  await waitFor(() => expect(row('Morning brief')).toBeVisible());
  expect(daemon.listAutomations).toHaveBeenCalledWith('agent-main', {
    signal: expect.any(AbortSignal),
  });
});

it('shows the companion’s memory at #/memory', async () => {
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  vi.mocked(daemon.recentMemories).mockResolvedValue([
    memoryFixture('mem-1', { content: 'Likes green tea' }),
  ]);
  window.history.replaceState(null, '', '/#/memory');
  render(<ViewHarness />);

  expect(await screen.findByText('Likes green tea')).toBeVisible();
  expect(daemon.recentMemories).toHaveBeenCalledWith('agent-main', 200);
});

it('shows usage for all agents at #/usage', async () => {
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  vi.spyOn(daemon, 'usageSummary').mockImplementation(async (query) =>
    summaryFixture({
      groupBy: query.groupBy ?? null,
      totals: totalsFixture({ calls: 4, totalTokens: 4_200 }),
      groups:
        query.groupBy === 'model'
          ? [groupFixture('openai/gpt-5.4', { calls: 4, totalTokens: 4_200 })]
          : [],
    }),
  );
  window.history.replaceState(null, '', '/#/usage');
  render(<ViewHarness />);

  expect(await screen.findByText('openai/gpt-5.4')).toBeVisible();
  expect(screen.getByRole('region', { name: 'Cost' })).toBeVisible();
  expect(daemon.usageSummary).toHaveBeenCalledWith(
    expect.objectContaining({ groupBy: 'day' }),
  );
});

it('#/logs and #/health show their pages', async () => {
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  vi.spyOn(daemon, 'logs').mockResolvedValue({
    lines: [logLineFixture(1, { message: 'Daemon is listening' })],
    newestSeq: 1,
  });
  vi.spyOn(daemon, 'logStream').mockImplementation(async function* (options) {
    await new Promise<void>((resolve) =>
      options.signal?.addEventListener('abort', () => resolve(), {
        once: true,
      }),
    );
    yield* [];
  });
  vi.spyOn(daemon, 'status').mockResolvedValue(statusFixture());
  window.history.replaceState(null, '', '/#/logs');
  render(<ViewHarness />);

  expect(await screen.findByText('Daemon is listening')).toBeVisible();
  expect(row('Activity log')).toBeVisible();

  window.history.replaceState(null, '', '/#/health');
  act(() => {
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
  expect(await screen.findByRole('region', { name: 'Health' })).toBeVisible();
  await waitFor(() =>
    expect(row('What was checked')).toHaveTextContent('Version 0.9.1'),
  );
  expect(daemon.status).toHaveBeenCalled();
});

it('keeps a page open while main resolution finishes and returns to that same session', async () => {
  const user = userEvent.setup();
  let current = snapshot('agent-main', 'Nova', 1);
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockImplementation(async () => ({
    agents: [current],
  }));
  mockProviders();
  messagesFromSnapshot(() => current);
  const creating = deferred<void>();
  const ensureMain = vi.mocked(daemon.ensureMainSession);
  const resolveMain = ensureMain.getMockImplementation()!;
  ensureMain.mockImplementationOnce(async (agentId) => {
    await creating.promise;
    return resolveMain(agentId);
  });
  const startRun = vi
    .mocked(daemon.startRun)
    .mockImplementation(async (id, sessionId, input) => {
      current = withMessage(
        snapshot(id, 'Nova', 1),
        'Launch plan ready',
        sessionId,
      );
      return acceptedRun(id, sessionId, input.text);
    });
  render(<ViewHarness />);
  await openChat();
  expect(await screen.findByPlaceholderText('Message Nova…')).toBeDisabled();
  await goToPage(user, 'Work');

  await act(async () => creating.resolve());
  expect(startRun).not.toHaveBeenCalled();
  expect(window.location.hash).toBe('#/work');
  expect(
    screen.getByRole('button', { name: 'Work', exact: true }),
  ).toHaveAttribute('aria-current', 'page');

  await user.click(screen.getByRole('button', { name: 'Close settings' }));
  await waitFor(() => expect(window.location.hash).toBe('#/s/chat%3Anew-1'));
  await user.type(
    screen.getByPlaceholderText('Message Nova…'),
    'Plan the launch',
  );
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() =>
    expect(startRun).toHaveBeenCalledWith(
      'agent-main',
      'chat:new-1',
      { text: 'Plan the launch', mode: 'queue', timeZone: expect.any(String) },
      expect.any(String),
    ),
  );
  expect(await screen.findByText('Launch plan ready')).toBeVisible();
  expect(daemon.createSession).not.toHaveBeenCalled();
});

it('asks for a daemon update instead of failing sends when sessions are missing', async () => {
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  vi.mocked(daemon.listSessions).mockRejectedValue(
    new DaemonTooOldError('agent-main'),
  );
  const startRun = vi.mocked(daemon.startRun);
  render(<ViewHarness />);

  expect(await screen.findByText('Update the daemon')).toBeVisible();
  const input = screen.getByPlaceholderText('Message Nova…');
  expect(input).toBeDisabled();
  fireEvent.change(input, { target: { value: 'Hello' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  // Nothing can be sent: Send is either not offered or disabled.
  const send = screen.queryByRole('button', { name: 'Send' });
  expect(send === null || (send as HTMLButtonElement).disabled).toBe(true);
  expect(daemon.createSession).not.toHaveBeenCalled();
  expect(startRun).not.toHaveBeenCalled();
});

it('keeps an opened page when the open session finishes deleting behind it', async () => {
  const user = userEvent.setup();
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  routes.sessions.push(
    sessionFixture('chat:old', {
      title: 'Old plan',
      lastActivityAtMs: Date.now(),
    }),
  );
  const deletion = deferred<void>();
  const deleteSession = vi.mocked(daemon.deleteSession);
  const deleteListed = deleteSession.getMockImplementation()!;
  deleteSession.mockImplementationOnce(async (agentId, sessionId) => {
    await deletion.promise;
    return deleteListed(agentId, sessionId);
  });
  window.history.replaceState(null, '', '/#/s/chat%3Aold');
  render(<ViewHarness />);

  await openSessions(user);
  await user.click(
    await screen.findByRole('button', { name: 'Actions for Old plan' }),
  );
  await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
  await user.click(screen.getByRole('menuitem', { name: 'Delete chat' }));
  await user.keyboard('{Escape}');
  await goToPage(user, 'Work');
  await act(async () => deletion.resolve());

  expect(window.location.hash).toBe('#/work');
  await user.click(screen.getByRole('button', { name: 'Close settings' }));
  await waitFor(() => expect(window.location.hash).toBe('#/s/chat%3Anew-1'));
  expect(
    await screen.findByRole('heading', { name: 'Say something to Nova' }),
  ).toBeVisible();
});

it('keeps the open session while a sidebar search filters it out', async () => {
  const user = userEvent.setup();
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  routes.sessions.push(
    sessionFixture('schedule:daily', {
      kind: 'checkin',
      origin: 'schedule',
      title: 'Daily check-in',
      capabilities: readOnly,
      lastActivityAtMs: Date.now(),
    }),
  );
  // A search lists only matches, and the record cannot be read on its own now.
  vi.mocked(daemon.listSessions).mockImplementation(
    async (_agentId, options = {}) => ({
      sessions: options.q ? [] : [...routes.sessions],
      nextCursor: null,
    }),
  );
  vi.mocked(daemon.getSession).mockRejectedValue(
    Object.assign(new Error('history store is unavailable'), { status: 503 }),
  );
  window.history.replaceState(null, '', '/#/s/schedule%3Adaily');
  render(<ViewHarness />);

  expect(
    await screen.findByRole('heading', { name: 'Daily check-in' }),
  ).toBeVisible();
  await openSessions(user);
  await user.type(
    screen.getByRole('searchbox', { name: 'Search sessions' }),
    'budget',
  );
  await screen.findByText('No sessions match.');
  expect(
    screen.getByRole('heading', { name: 'Daily check-in', hidden: true }),
  ).toBeInTheDocument();
  await user.keyboard('{Escape}');
  expect(
    screen.getByRole('searchbox', { name: 'Search sessions' }),
  ).toHaveValue('');
  expect(screen.getByRole('dialog', { name: 'History' })).toBeVisible();
  await user.keyboard('{Escape}');

  expect(screen.getByRole('heading', { name: 'Daily check-in' })).toBeVisible();
  // The next look at the list starts from every chat again.
  await openSessions(user);
  expect(
    screen.getByRole('searchbox', { name: 'Search sessions' }),
  ).toHaveValue('');
  await user.keyboard('{Escape}');
  // Check-ins take replies from M3 on (spec §15.3).
  expect(screen.getByPlaceholderText('Reply to this check-in…')).toBeVisible();
});

it('shows a failed header action in the session view', async () => {
  const user = userEvent.setup();
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  routes.sessions.push(
    sessionFixture('chat:old', {
      title: 'Old plan',
      lastActivityAtMs: Date.now(),
    }),
  );
  vi.mocked(daemon.updateSession).mockRejectedValue(
    new Error('archive refused'),
  );
  window.history.replaceState(null, '', '/#/s/chat%3Aold');
  render(<ViewHarness />);

  // On mobile the sidebar sits in a closed drawer, so the view says it too.
  const view = await screen.findByRole('region', { name: 'Old plan' });
  await user.click(screen.getByRole('button', { name: 'Chat options' }));
  await user.click(screen.getByRole('button', { name: 'Archive' }));
  expect(await within(view).findByRole('alert')).toHaveTextContent(
    'archive refused',
  );
});

it('shows a failed session action in the sidebar instead of rejecting', async () => {
  const user = userEvent.setup();
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  routes.sessions.push(
    sessionFixture('chat:old', {
      title: 'Old plan',
      lastActivityAtMs: Date.now(),
    }),
  );
  vi.mocked(daemon.updateSession).mockRejectedValue(
    new Error('archive refused'),
  );
  render(<ViewHarness />);

  await openSessions(user);
  await user.click(
    await screen.findByRole('button', { name: 'Actions for Old plan' }),
  );
  await user.click(screen.getByRole('menuitem', { name: 'Archive' }));

  expect(
    await within(
      screen.getByRole('navigation', { name: 'Sessions' }),
    ).findByRole('alert'),
  ).toHaveTextContent('archive refused');
});

it('marks a session read only once it is back on screen', async () => {
  const user = userEvent.setup();
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  routes.sessions.push(
    sessionFixture('room-7', {
      title: 'Weekend plans',
      origin: 'api',
      unread: true,
      lastActivityAtMs: Date.now(),
    }),
  );
  const page = deferred<Awaited<ReturnType<typeof daemon.sessionMessages>>>();
  vi.mocked(daemon.sessionMessages).mockReturnValueOnce(page.promise);
  window.history.replaceState(null, '', '/#/s/room-7');
  render(<ViewHarness />);

  await openSessions(user);
  await screen.findByRole('button', { name: 'Weekend plans, unread' });
  await user.keyboard('{Escape}');
  await goToPage(user, 'Work');
  await act(async () =>
    page.resolve({
      messages: [
        {
          id: 'm1',
          role: 'assistant',
          text: 'Saturday works',
          attachments: [],
          metadata: {},
          createdAtMs: 2,
        },
      ],
      nextBefore: null,
    }),
  );
  // Settings leaves only the message box of the open chat on screen.
  expect(
    (await screen.findByText('Saturday works')).closest('[data-docked]'),
  ).not.toBeNull();
  expect(daemon.updateSession).not.toHaveBeenCalled();

  await user.click(screen.getByRole('button', { name: 'Close settings' }));
  await waitFor(() =>
    expect(daemon.updateSession).toHaveBeenCalledWith('agent-main', 'room-7', {
      lastReadAtMs: 2,
    }),
  );
});

it.each([
  {
    action: 'rename',
    fail: () =>
      vi
        .mocked(daemon.updateSession)
        .mockRejectedValue(new Error('rename refused')),
    run: async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
      const field = screen.getByRole('textbox', { name: 'Rename Old plan' });
      await user.clear(field);
      await user.type(field, 'New plan');
      await user.click(screen.getByRole('button', { name: 'Save' }));
    },
    message: 'rename refused',
    // The rename stays open with the typed title, ready to retry.
    kept: () =>
      expect(
        screen.getByRole('textbox', { name: 'Rename Old plan' }),
      ).toHaveValue('New plan'),
  },
  {
    action: 'export',
    fail: () =>
      vi
        .spyOn(daemon, 'exportSession')
        .mockRejectedValue(new Error('export refused')),
    run: async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(
        screen.getByRole('menuitem', { name: 'Export Markdown' }),
      );
    },
    message: 'export refused',
    kept: () =>
      expect(
        screen.getByRole('button', { name: 'Old plan' }),
      ).toBeInTheDocument(),
  },
  {
    action: 'delete',
    fail: () =>
      vi
        .mocked(daemon.deleteSession)
        .mockRejectedValue(new Error('delete refused')),
    run: async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
      await user.click(screen.getByRole('menuitem', { name: 'Delete chat' }));
    },
    message: 'delete refused',
    kept: () =>
      expect(
        screen.getByRole('button', { name: 'Old plan' }),
      ).toBeInTheDocument(),
  },
])(
  'shows a failed sidebar $action instead of rejecting',
  async ({ fail, run, message, kept }) => {
    const user = userEvent.setup();
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    vi.spyOn(daemon, 'listAgents').mockResolvedValue({
      agents: [snapshot('agent-main', 'Nova', 1)],
    });
    mockProviders();
    routes.sessions.push(
      sessionFixture('chat:old', {
        title: 'Old plan',
        lastActivityAtMs: Date.now(),
      }),
    );
    fail();
    render(<ViewHarness />);

    await openSessions(user);
    await user.click(
      await screen.findByRole('button', { name: 'Actions for Old plan' }),
    );
    await run(user);

    const sidebar = screen.getByRole('navigation', { name: 'Sessions' });
    expect(await within(sidebar).findByRole('alert')).toHaveTextContent(
      message,
    );
    kept();
  },
);

it('keeps each session’s own messages and draft when switching between them', async () => {
  const user = userEvent.setup();
  const current = snapshot('agent-main', 'Nova', 1);
  current.messages = [
    {
      id: 'a1',
      agentId: 'agent-main',
      roomId: 'chat:a',
      role: 'assistant',
      content: { text: 'Answer in A' },
      createdAtMs: 2,
    },
    {
      id: 'b1',
      agentId: 'agent-main',
      roomId: 'chat:b',
      role: 'assistant',
      content: { text: 'Answer in B' },
      createdAtMs: 3,
    },
  ];
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [current] });
  mockProviders();
  routes.sessions.push(
    sessionFixture('chat:a', { title: 'Plan A', lastActivityAtMs: Date.now() }),
    sessionFixture('chat:b', {
      title: 'Plan B',
      lastActivityAtMs: Date.now() - 1,
    }),
  );
  messagesFromSnapshot(() => current);
  render(<ViewHarness />);
  const composer = () => screen.getByPlaceholderText('Message Nova…');

  await openSessions(user);
  await user.click(await screen.findByRole('button', { name: 'Plan A' }));
  expect(await screen.findByText('Answer in A')).toBeVisible();
  await waitFor(() => expect(composer()).toBeEnabled());
  await user.type(composer(), 'Draft for A');

  await openSessions(user);
  await user.click(screen.getByRole('button', { name: 'Plan B' }));
  expect(await screen.findByText('Answer in B')).toBeVisible();
  expect(screen.queryByText('Answer in A')).not.toBeInTheDocument();
  expect(composer()).toHaveValue('');
  await user.type(composer(), 'Draft for B');

  await openSessions(user);
  await user.click(screen.getByRole('button', { name: 'Plan A' }));
  expect(await screen.findByText('Answer in A')).toBeVisible();
  expect(screen.queryByText('Answer in B')).not.toBeInTheDocument();
  expect(composer()).toHaveValue('Draft for A');
  await openSessions(user);
  await user.click(screen.getByRole('button', { name: 'Plan B' }));
  expect(await screen.findByText('Answer in B')).toBeVisible();
  expect(composer()).toHaveValue('Draft for B');
});

it('replies to a Telegram session through the runs route', async () => {
  const user = userEvent.setup();
  const input = await openTelegramSession();
  await user.type(input, 'On my way');
  await user.click(screen.getByRole('button', { name: 'Send' }));

  expect(daemon.startRun).toHaveBeenCalledWith(
    'agent-main',
    'telegram:tg-1',
    { text: 'On my way', mode: 'queue', timeZone: expect.any(String) },
    expect.any(String),
  );
});

function mcpReviewFixture(agentId: string): McpConnection {
  return {
    id: 'mcp-1',
    agentId,
    label: 'Synthetic external tools',
    transport: 'streamableHttp',
    stdio: null,
    endpoint: 'http://127.0.0.1:8089/mcp',
    enabled: true,
    version: 3,
    hasBearerCredential: false,
    state: 'ready',
    wireGeneration: 1,
    discoveryId: 'discovery-1',
    physicalCallsActive: false,
    error: null,
    candidates: [
      {
        remoteName: 'lookup',
        description: 'Lookup',
        inputSchema: {},
        outputSchema: null,
        descriptorDigest: 'a'.repeat(64),
      },
    ],
    reviewedTools: [
      {
        remoteName: 'lookup',
        description: 'Lookup',
        inputSchema: {},
        outputSchema: null,
        descriptorDigest: 'a'.repeat(64),
        alias: `mcp_${'1'.repeat(32)}_${'a'.repeat(16)}`,
      },
    ],
  };
}

it('checks the open side chat only in Permissions and opens the tool servers without calling it', async () => {
  const user = userEvent.setup();
  const server = mcpReviewFixture('agent-main');
  vi.mocked(mcpOwnerApi.list).mockResolvedValue([server]);
  const connect = vi.spyOn(mcpOwnerApi, 'connect');
  const discover = vi.spyOn(mcpOwnerApi, 'discover');
  const grant = vi.spyOn(mcpOwnerApi, 'setGrant');
  const get = vi.mocked(chatCapabilitiesApi.get).mockResolvedValue({
    agentId: 'agent-main',
    sessionId: 'room-7',
    basis: 'next_owner_turn',
    runId: null,
    preparing: false,
    tools: [],
    notice: '',
    connections: [{ id: server.id, label: server.label, state: server.state }],
    readiness: {
      checkedAtMs: 1700000000000,
      tools: [
        {
          name: server.reviewedTools[0].alias,
          origin: 'mcp',
          connectionId: server.id,
          installed: true,
          configured: true,
          verified: false,
          stale: false,
          permitted: false,
          available: false,
          approval: null,
          check: 'Checked local grants.',
          reason: 'Grant required.',
          repair: 'mcp',
        },
        {
          name: 'write_file',
          origin: 'native',
          installed: true,
          configured: true,
          verified: false,
          stale: false,
          permitted: false,
          available: false,
          approval: null,
          check: 'Checked local grants.',
          reason: 'Grant required.',
          repair: 'permissions',
        },
        {
          name: 'create_workflow',
          origin: 'native',
          installed: true,
          configured: true,
          verified: false,
          stale: false,
          permitted: false,
          available: false,
          approval: null,
          check: 'Checked local grants.',
          reason: 'Grant required.',
          repair: 'permissions',
        },
      ],
    },
  });
  await openLiveSession();
  expect(get).not.toHaveBeenCalled();
  await goToPage(user, 'Permissions');
  await waitFor(() => row('Tools for this chat'));
  const chatTools = row('Tools for this chat');
  expect(chatTools).toHaveTextContent('Weekend plans');
  const review = await within(chatTools).findByRole('button', {
    name: /review mcp/i,
  });
  expect(get).toHaveBeenCalledTimes(1);
  expect(get).toHaveBeenCalledWith('agent-main', 'room-7', {
    signal: expect.any(AbortSignal),
  });
  const files = await screen.findByRole('switch', { name: 'Workspace files' });
  const before = files.getAttribute('aria-checked');
  row('Built-in tools').open = false;
  await user.click(
    within(chatTools).getByRole('button', {
      name: /review tool access write_file/i,
    }),
  );
  expect(files).toHaveFocus();
  expect(row('Built-in tools').open).toBe(true);
  expect(files).toHaveAttribute('aria-checked', before);
  const work = screen.getByRole('switch', { name: 'Connected work' });
  const grants = work.getAttribute('aria-checked');
  row('Specific permissions').open = false;
  await user.click(
    within(chatTools).getByRole('button', {
      name: /review tool access create_workflow/i,
    }),
  );
  const workflows = screen.getByRole('checkbox', {
    name: 'Allow workflows in chat',
  });
  expect(row('Specific permissions').open).toBe(true);
  expect(workflows).toHaveFocus();
  expect(workflows).toHaveAccessibleDescription(/create and list workflows/i);
  expect(work).toHaveAttribute('aria-checked', grants);
  await user.click(review);
  expect(window.location.hash).toBe('#/connections/servers');
  await screen.findByRole(
    'article',
    { name: 'External server Synthetic external tools' },
    { timeout: 5_000 },
  );
  expect(connect).not.toHaveBeenCalled();
  expect(discover).not.toHaveBeenCalled();
  expect(grant).not.toHaveBeenCalled();
  expect(daemon.startRun).not.toHaveBeenCalled();
});

it('M45 reconciles acknowledged bundle removal permissions without overwriting newer polled settings', async () => {
  const user = userEvent.setup();
  const ownedAlias = mcpReviewFixture('agent-main').reviewedTools[0].alias;
  const initial = snapshot('agent-main', 'Nova', 1, [
    'read_file',
    ownedAlias,
    'unknown_custom',
  ]);
  const latest = structuredClone(initial);
  latest.state.name = 'Nova Prime';
  latest.state.config.name = 'Nova Prime';
  latest.state.config.system = 'Newer instructions';
  latest.state.config.model = 'gpt-4.1-mini';
  const canonical = structuredClone(initial);
  canonical.state.config.tools = canonical.state.config.tools!.filter(
    (tool) => tool.name !== ownedAlias,
  );
  const ownerRead = deferred<{ agent: DaemonSnapshot }>();
  const bundle = communityBundle({ agentId: 'agent-main' });
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents')
    .mockResolvedValueOnce({ agents: [initial] })
    .mockResolvedValue({ agents: [latest] });
  vi.spyOn(daemon, 'getAgent').mockReturnValue(ownerRead.promise);
  vi.mocked(communityBundlesOwnerApi.list).mockResolvedValue([bundle]);
  vi.spyOn(communityBundlesOwnerApi, 'get').mockResolvedValue(bundle);
  vi.spyOn(communityBundlesOwnerApi, 'remove').mockResolvedValue({
    bundleId: bundle.id,
    removed: true,
    trashPaths: ['.trash/owned'],
    toolNames: canonical.state.config.tools!.map((tool) => tool.name),
  });
  mockProviders();
  const poll = capturePollTimer();
  window.history.replaceState(null, '', '/#/connections');
  render(<ViewHarness />);
  const card = within(
    await screen.findByRole('article', {
      name: 'Community bundle Violet bundle',
    }),
  );
  await user.click(card.getByRole('button', { name: 'Inspect bundle' }));
  await waitFor(() =>
    expect(card.getByRole('button', { name: 'Remove bundle' })).toBeEnabled(),
  );
  await user.click(card.getByRole('button', { name: 'Remove bundle' }));
  await user.click(
    card.getByRole('button', { name: 'Confirm bundle removal' }),
  );
  await waitFor(() =>
    expect(daemon.getAgent).toHaveBeenCalledWith('agent-main'),
  );
  act(() => poll());
  await waitFor(() => expect(daemon.listAgents).toHaveBeenCalledTimes(2));
  await act(async () => {
    ownerRead.resolve({ agent: canonical });
    await ownerRead.promise;
  });
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Refresh bundle status' }),
    ).toBeEnabled(),
  );
  await openSettings(user);
  expect(screen.getByDisplayValue('Nova Prime')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Model and skills' }));
  expect(await screen.findByRole('combobox', { name: 'Model' })).toHaveValue(
    'gpt-4.1-mini',
  );
  await openPermissions(user);
  expect(shownTools()).toEqual(['read_file', 'unknown_custom'].sort());
  expect(communityBundlesOwnerApi.remove).toHaveBeenCalledTimes(1);
});

it('M45 unmounted removal keeps Settings fenced until an explicit canonical bundle refresh', async () => {
  const user = userEvent.setup();
  const ownedAlias = mcpReviewFixture('agent-main').reviewedTools[0].alias;
  const initial = snapshot('agent-main', 'Nova', 1, [
    'read_file',
    ownedAlias,
    'unknown_custom',
  ]);
  const canonical = structuredClone(initial);
  canonical.state.config.tools = canonical.state.config.tools!.filter(
    (tool) => tool.name !== ownedAlias,
  );
  const bundle = communityBundle({ agentId: 'agent-main' });
  const removal =
    deferred<Awaited<ReturnType<typeof communityBundlesOwnerApi.remove>>>();
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [initial] });
  vi.spyOn(daemon, 'getAgent').mockImplementation(async () => {
    vi.mocked(daemon.listAgents).mockResolvedValue({ agents: [canonical] });
    return { agent: canonical };
  });
  vi.spyOn(daemon, 'updateAgent').mockResolvedValue({ agent: canonical });
  vi.mocked(communityBundlesOwnerApi.list).mockResolvedValue([bundle]);
  vi.spyOn(communityBundlesOwnerApi, 'get').mockResolvedValue(bundle);
  vi.spyOn(communityBundlesOwnerApi, 'remove').mockReturnValue(removal.promise);
  mockProviders();
  window.history.replaceState(null, '', '/#/connections');
  render(<ViewHarness />);
  const card = within(
    await screen.findByRole('article', {
      name: 'Community bundle Violet bundle',
    }),
  );
  await user.click(card.getByRole('button', { name: 'Inspect bundle' }));
  await waitFor(() =>
    expect(card.getByRole('button', { name: 'Remove bundle' })).toBeEnabled(),
  );
  await user.click(card.getByRole('button', { name: 'Remove bundle' }));
  await user.click(
    card.getByRole('button', { name: 'Confirm bundle removal' }),
  );
  await user.click(screen.getByRole('button', { name: 'Close settings' }));
  expect(
    screen.queryByRole('region', { name: 'Connections' }),
  ).not.toBeInTheDocument();
  await act(async () => {
    removal.resolve({
      bundleId: bundle.id,
      removed: true,
      trashPaths: [],
      toolNames: ['read_file', 'unknown_custom'],
    });
    await removal.promise;
  });
  expect(daemon.getAgent).not.toHaveBeenCalled();
  await openSettings(user);
  await openPermissions(user);
  await user.click(
    await screen.findByRole('checkbox', { name: 'Allow removing saved facts' }),
  );
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(daemon.updateAgent).not.toHaveBeenCalled();
  expect(
    screen.getByText(/External tool permissions need a fresh read/),
  ).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Close settings' }));
  vi.mocked(communityBundlesOwnerApi.list).mockResolvedValue([]);
  vi.mocked(mcpOwnerApi.toolNames).mockResolvedValue([
    'read_file',
    'unknown_custom',
  ]);
  await goToPage(user, 'Connections');
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Refresh bundle status' }),
    ).toBeEnabled(),
  );
  await user.click(
    screen.getByRole('button', { name: 'Refresh bundle status' }),
  );
  await waitFor(() =>
    expect(
      screen.queryByText(/After the current request finishes, refresh status/),
    ).not.toBeInTheDocument(),
  );
  expect(daemon.getAgent).toHaveBeenCalledWith('agent-main');
  await openSettings(user);
  await openPermissions(user);
  await user.click(
    await screen.findByRole('checkbox', { name: 'Allow removing saved facts' }),
  );
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(daemon.updateAgent).toHaveBeenCalledWith('agent-main', {
    tools: ['read_file', 'unknown_custom', 'memory_remove'],
  });
  expect(communityBundlesOwnerApi.remove).toHaveBeenCalledTimes(1);
});

it('M43 reconciles canonical grant descriptors without overwriting newer settings from a poll', async () => {
  const user = userEvent.setup();
  const initial = snapshot('agent-main', 'Nova', 1, [
    'read_file',
    'unknown_custom',
  ]);
  const latest = structuredClone(initial);
  latest.state.name = 'Nova Prime';
  latest.state.config.name = 'Nova Prime';
  latest.state.config.system = 'Newer instructions';
  latest.state.config.model = 'gpt-4.1-mini';
  const canonical = structuredClone(initial);
  const external = mcpReviewFixture('agent-main');
  canonical.state.config.tools!.push({
    name: external.reviewedTools[0].alias,
    description: 'Canonical remote descriptor',
    parameters: { type: 'object', properties: { query: { type: 'string' } } },
  });
  const ownerRead = deferred<{ agent: DaemonSnapshot }>();
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents')
    .mockResolvedValueOnce({ agents: [initial] })
    .mockResolvedValue({ agents: [latest] });
  vi.spyOn(daemon, 'getAgent').mockReturnValue(ownerRead.promise);
  vi.mocked(mcpOwnerApi.list).mockResolvedValue([external]);
  vi.mocked(mcpOwnerApi.toolNames).mockResolvedValue([
    'read_file',
    'unknown_custom',
  ]);
  vi.spyOn(mcpOwnerApi, 'setGrant').mockResolvedValue({
    connection: { ...external, version: 4 },
    granted: true,
    toolNames: canonical.state.config.tools!.map((tool) => tool.name),
  });
  mockProviders();
  const poll = capturePollTimer();
  window.history.replaceState(null, '', '/#/connections');
  render(<ViewHarness />);
  await user.click(await screen.findByRole('button', { name: 'Grant lookup' }));
  await waitFor(() =>
    expect(daemon.getAgent).toHaveBeenCalledWith('agent-main'),
  );
  act(() => poll());
  await waitFor(() => expect(daemon.listAgents).toHaveBeenCalledTimes(2));
  await act(async () => {
    ownerRead.resolve({ agent: canonical });
    await ownerRead.promise;
  });
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Revoke lookup' })).toBeEnabled(),
  );
  await openSettings(user);
  expect(screen.getByDisplayValue('Nova Prime')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Model and skills' }));
  expect(await screen.findByRole('combobox', { name: 'Model' })).toHaveValue(
    'gpt-4.1-mini',
  );
  await openPermissions(user);
  expect(shownTools()).toEqual(
    ['read_file', 'unknown_custom', external.reviewedTools[0].alias].sort(),
  );
});

it('M43 reconciles deleted aliases while preserving actual native and unrelated dormant descriptors', async () => {
  const user = userEvent.setup();
  const external = mcpReviewFixture('agent-main');
  const dormant = `mcp_${'2'.repeat(32)}_${'b'.repeat(16)}`;
  const initial = snapshot('agent-main', 'Nova', 1, [
    'read_file',
    external.reviewedTools[0].alias,
    dormant,
    'unknown_custom',
  ]);
  const canonical = structuredClone(initial);
  canonical.state.config.tools = canonical.state.config.tools!.filter(
    (tool) => tool.name !== external.reviewedTools[0].alias,
  );
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [initial] });
  vi.spyOn(daemon, 'getAgent').mockResolvedValue({ agent: canonical });
  vi.mocked(mcpOwnerApi.list).mockResolvedValue([external]);
  vi.mocked(mcpOwnerApi.toolNames)
    .mockResolvedValueOnce(initial.state.config.tools!.map((tool) => tool.name))
    .mockResolvedValue(canonical.state.config.tools!.map((tool) => tool.name));
  vi.spyOn(mcpOwnerApi, 'remove').mockResolvedValue(undefined);
  mockProviders();
  window.history.replaceState(null, '', '/#/connections');
  render(<ViewHarness />);
  await user.click(
    await screen.findByRole('button', { name: 'Remove saved connection' }),
  );
  await user.click(screen.getByRole('button', { name: 'Confirm removal' }));
  await waitFor(() =>
    expect(daemon.getAgent).toHaveBeenCalledWith('agent-main'),
  );
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Save server' })).toBeDisabled(),
  ); // empty form stays disabled after settlement
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Refresh status' }),
    ).toBeEnabled(),
  );
  await openSettings(user);
  await openPermissions(user);
  expect(shownTools()).toEqual(['read_file', dormant, 'unknown_custom'].sort());
  expect(shownTools()).not.toEqual(
    initial.state.config.tools!.map((tool) => tool.name).sort(),
  );
});

it('M43 uncertainty survives Chat and Connectors navigation until explicit read-only refresh enables Settings save', async () => {
  const user = userEvent.setup();
  const external = mcpReviewFixture('agent-main');
  const initial = snapshot('agent-main', 'Nova', 1, [
    'read_file',
    'unknown_custom',
  ]);
  const canonical = snapshot('agent-main', 'Nova', 1, [
    'read_file',
    'unknown_custom',
    external.reviewedTools[0].alias,
  ]);
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [initial] });
  vi.spyOn(daemon, 'getAgent').mockImplementation(async () => {
    // A later background poll reads the same permissions as the explicit refresh.
    vi.mocked(daemon.listAgents).mockResolvedValue({ agents: [canonical] });
    return { agent: canonical };
  });
  vi.spyOn(daemon, 'updateAgent').mockResolvedValue({ agent: canonical });
  vi.mocked(mcpOwnerApi.list).mockResolvedValue([external]);
  vi.spyOn(mcpOwnerApi, 'setGrant').mockRejectedValue({ status: 503 });
  mockProviders();
  window.history.replaceState(null, '', '/#/connections');
  render(<ViewHarness />);
  await user.click(await screen.findByRole('button', { name: 'Grant lookup' }));
  await screen.findByText(
    'The result could not be confirmed. Refresh status before taking another action.',
  );
  await openSettings(user);
  const name = screen.getByDisplayValue('Nova');
  await user.clear(name);
  await user.type(name, 'Edited Nova');
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(daemon.updateAgent).not.toHaveBeenCalled();
  expect(
    screen.getByText(/External tool permissions need a fresh read/),
  ).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Close settings' }));
  vi.mocked(mcpOwnerApi.toolNames).mockResolvedValue(
    canonical.state.config.tools!.map((tool) => tool.name),
  );
  expect(
    screen.queryByRole('region', { name: 'Connections' }),
  ).not.toBeInTheDocument();
  await goToPage(user, 'Connections');
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Refresh status' }),
    ).toBeEnabled(),
  );
  expect(daemon.getAgent).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Refresh status' }));
  await waitFor(() =>
    expect(daemon.getAgent).toHaveBeenCalledWith('agent-main'),
  );
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Revoke lookup' })).toBeEnabled(),
  );
  expect(mcpOwnerApi.setGrant).toHaveBeenCalledTimes(1);
  await openSettings(user);
  await openPermissions(user);
  expect(shownTools()).toEqual(
    canonical.state.config.tools!.map((tool) => tool.name).sort(),
  );
  await user.click(screen.getByRole('button', { name: 'You and Nova' }));
  const nextName = await screen.findByDisplayValue('Nova');
  await user.clear(nextName);
  await user.type(nextName, 'Edited Nova');
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(daemon.updateAgent).toHaveBeenCalledWith('agent-main', {
    name: 'Edited Nova',
  });
});

it('M43 an acknowledged grant after navigation blocks optional Settings writes until canonical refresh preserves it', async () => {
  const user = userEvent.setup();
  const external = mcpReviewFixture('agent-main');
  const initial = snapshot('agent-main', 'Nova', 1, [
    'read_file',
    'unknown_custom',
  ]);
  const canonical = snapshot('agent-main', 'Nova', 1, [
    'read_file',
    'unknown_custom',
    external.reviewedTools[0].alias,
  ]);
  const pending = deferred<Awaited<ReturnType<typeof mcpOwnerApi.setGrant>>>();
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({ agents: [initial] });
  vi.spyOn(daemon, 'getAgent').mockResolvedValue({ agent: canonical });
  vi.spyOn(daemon, 'updateAgent').mockResolvedValue({ agent: canonical });
  vi.mocked(mcpOwnerApi.list).mockResolvedValue([external]);
  vi.spyOn(mcpOwnerApi, 'setGrant').mockReturnValue(pending.promise);
  mockProviders();
  window.history.replaceState(null, '', '/#/connections');
  render(<ViewHarness />);
  await user.click(await screen.findByRole('button', { name: 'Grant lookup' }));
  await user.click(screen.getByRole('button', { name: 'Close settings' }));
  expect(
    screen.queryByRole('region', { name: 'Connections' }),
  ).not.toBeInTheDocument();
  await act(async () => {
    pending.resolve({
      connection: { ...external, version: 4 },
      granted: true,
      toolNames: canonical.state.config.tools!.map((tool) => tool.name),
    });
    await pending.promise;
  });
  expect(daemon.getAgent).not.toHaveBeenCalled();
  await openSettings(user);
  await openPermissions(user);
  await user.click(
    await screen.findByRole('checkbox', { name: 'Allow removing saved facts' }),
  );
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(daemon.updateAgent).not.toHaveBeenCalled();
  expect(
    screen.getByText(/External tool permissions need a fresh read/),
  ).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Close settings' }));
  vi.mocked(mcpOwnerApi.list).mockResolvedValue([{ ...external, version: 4 }]);
  vi.mocked(mcpOwnerApi.toolNames).mockResolvedValue(
    canonical.state.config.tools!.map((tool) => tool.name),
  );
  await goToPage(user, 'Connections');
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Refresh status' }),
    ).toBeEnabled(),
  );
  await user.click(screen.getByRole('button', { name: 'Refresh status' }));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Revoke lookup' })).toBeEnabled(),
  );
  await openSettings(user);
  await openPermissions(user);
  await user.click(
    await screen.findByRole('checkbox', { name: 'Allow removing saved facts' }),
  );
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(daemon.updateAgent).toHaveBeenCalledWith('agent-main', {
    tools: [
      'read_file',
      'unknown_custom',
      external.reviewedTools[0].alias,
      'memory_remove',
    ],
  });
  expect(mcpOwnerApi.setGrant).toHaveBeenCalledTimes(1);
});

it('M43 never adds an old owner back when the canonical permission read settles after agent replacement', async () => {
  const user = userEvent.setup();
  const first = snapshot('agent-a', 'Alpha', 1);
  const next = snapshot('agent-b', 'Beta', 2);
  const replacement = deferred<{ agents: DaemonSnapshot[] }>();
  const ownerRead = deferred<{ agent: DaemonSnapshot }>();
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents')
    .mockResolvedValueOnce({ agents: [first] })
    .mockReturnValueOnce(replacement.promise);
  vi.spyOn(daemon, 'getAgent').mockReturnValue(ownerRead.promise);
  const external = mcpReviewFixture('agent-a');
  vi.mocked(mcpOwnerApi.list).mockResolvedValue([external]);
  vi.spyOn(mcpOwnerApi, 'setGrant').mockResolvedValue({
    connection: { ...external, version: 4 },
    granted: true,
    toolNames: [external.reviewedTools[0].alias],
  });
  mockProviders();
  const poll = capturePollTimer();
  window.history.replaceState(null, '', '/#/connections');
  render(<ViewHarness />);
  await user.click(await screen.findByRole('button', { name: 'Grant lookup' }));
  await waitFor(() => expect(daemon.getAgent).toHaveBeenCalledWith('agent-a'));
  act(() => poll());
  await act(async () => {
    replacement.resolve({ agents: [next] });
    await replacement.promise;
  });
  await screen.findByRole('heading', { name: 'Say something to Beta' });
  await act(async () => {
    ownerRead.resolve({ agent: first });
    await ownerRead.promise;
  });
  expect(
    screen.getByRole('heading', { name: 'Say something to Beta' }),
  ).toBeVisible();
  await openSettings(user);
  expect(screen.getByDisplayValue('Beta')).toBeVisible();
  expect(screen.queryByDisplayValue('Alpha')).not.toBeInTheDocument();
});

it.each([
  { roomId: 'discord:dc-1', thread: false },
  { roomId: 'discord:dc-1:22', thread: true },
])(
  'opens Discord conversation $roomId from Connectors and sends to its native session',
  async ({ roomId, thread }) => {
    const user = userEvent.setup();
    vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
    vi.spyOn(daemon, 'listAgents').mockResolvedValue({
      agents: [snapshot('agent-main', 'Nova', 1)],
    });
    mockProviders();
    vi.mocked(daemon.discordConnectors).mockResolvedValue([
      discordFixture({
        agentId: 'agent-main',
        enabled: true,
        status: 'ready',
        ...(thread
          ? {
              channel: null,
              botWide: true,
              conversations: [
                {
                  channelId: '22',
                  guildId: '33',
                  parentChannelId: '11',
                  name: 'topic',
                  roomId,
                },
              ],
            }
          : {}),
      }),
    ]);
    routes.sessions.push(
      sessionFixture(roomId, {
        kind: 'discord',
        origin: 'discord',
        title: 'Discord · private-chat',
        lastActivityAtMs: Date.now(),
      }),
    );
    window.history.replaceState(null, '', '/#/connectors');
    render(<ViewHarness />);
    await user.click(
      await screen.findByRole('button', {
        name: thread ? 'Open #topic' : 'Open conversation',
      }),
    );
    const input = await screen.findByPlaceholderText('Reply on Discord…');
    await waitFor(() => expect(input).toBeEnabled());
    await user.type(input, 'Hello Discord');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(daemon.startRun).toHaveBeenCalledWith(
      'agent-main',
      roomId,
      { text: 'Hello Discord', mode: 'queue', timeZone: expect.any(String) },
      expect.any(String),
    );
  },
);

/** A Telegram session with its ready connector, opened in the harness. */
async function openTelegramSession() {
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  vi.spyOn(daemon, 'listConnectors').mockResolvedValue({
    connectors: [
      {
        id: 'tg-1',
        agentId: 'agent-main',
        roomId: 'telegram:tg-1',
        type: 'telegram',
        bot: { id: '1', username: 'nova_bot', displayName: 'Nova' },
        approvedChat: {
          id: '42',
          kind: 'private',
          title: null,
          username: 'owner',
        },
        pendingPairing: null,
        status: 'ready',
        enabled: true,
        createdAtMs: 1,
        updatedAtMs: 1,
      },
    ],
  });
  routes.sessions.push(
    sessionFixture('telegram:tg-1', {
      kind: 'telegram',
      origin: 'telegram',
      title: 'Telegram · @nova_bot',
      lastActivityAtMs: Date.now(),
    }),
  );
  window.history.replaceState(null, '', '/#/s/telegram%3Atg-1');
  render(<ViewHarness />);
  const input = await screen.findByPlaceholderText('Reply on Telegram…');
  await waitFor(() => expect(input).toBeEnabled());
  return input;
}

/** The first Telegram reply's run (`run_1`) ends as `status`: its messages
 *  are committed when it ends, and the ledger then holds how it ended. */
function endTelegramRun(status: 'completed' | 'failed') {
  const startRun = vi.mocked(daemon.startRun);
  vi.mocked(daemon.sessionMessages).mockImplementation(async () => ({
    messages: startRun.mock.calls.length
      ? [
          {
            id: 'reply-1',
            role: 'assistant',
            text: 'Be right there',
            attachments: [],
            metadata: { runId: 'run_1' },
            createdAtMs: 2,
          },
        ]
      : [],
    nextBefore: null,
  }));
  vi.spyOn(daemon, 'sessionRuns').mockResolvedValue([
    runFixture('run_1', {
      sessionId: 'telegram:tg-1',
      source: 'telegram',
      status,
    }),
  ]);
}

it('reports a Telegram reply that is queued for delivery', async () => {
  const user = userEvent.setup();
  endTelegramRun('completed');
  const input = await openTelegramSession();
  await user.type(input, 'On my way');
  await user.click(screen.getByRole('button', { name: 'Send' }));

  expect(await screen.findByText('Queued for Telegram delivery')).toBeVisible();
});

it('does not report delivery for a Telegram reply whose run failed', async () => {
  const user = userEvent.setup();
  endTelegramRun('failed');
  const input = await openTelegramSession();
  await user.type(input, 'On my way');
  await user.click(screen.getByRole('button', { name: 'Send' }));

  expect(await screen.findByText('Be right there')).toBeVisible();
  await waitFor(() =>
    expect(daemon.sessionRuns).toHaveBeenCalledWith(
      'agent-main',
      'telegram:tg-1',
      { limit: 20, signal: expect.any(AbortSignal) },
    ),
  );
  await act(async () => {
    await Promise.all(
      vi.mocked(daemon.sessionRuns).mock.results.map((item) => item.value),
    );
  });
  expect(
    screen.queryByText('Queued for Telegram delivery'),
  ).not.toBeInTheDocument();
});

it('resends a restored message with its key and gives a new message a new key', async () => {
  const user = userEvent.setup();
  const startRun = vi.mocked(daemon.startRun);
  startRun.mockRejectedValueOnce(new Error('Telegram is reconnecting'));
  const input = await openTelegramSession();
  await user.type(input, 'On my way');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await user.click(
    await screen.findByRole('button', { name: 'Restore message' }),
  );
  expect(input).toHaveValue('On my way');
  await user.click(screen.getByRole('button', { name: 'Send' }));

  // The daemon joins a resend that reuses the key instead of sending twice.
  await waitFor(() => expect(startRun).toHaveBeenCalledTimes(2));
  const [, , , firstKey] = startRun.mock.calls[0];
  expect(startRun.mock.calls[1]).toEqual([
    'agent-main',
    'telegram:tg-1',
    { text: 'On my way', mode: 'queue', timeZone: expect.any(String) },
    firstKey,
  ]);

  await user.type(input, 'Running late');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(startRun).toHaveBeenCalledTimes(3));
  const [, , body, newKey] = startRun.mock.calls[2];
  expect(body.text).toBe('Running late');
  expect(newKey).not.toBe(firstKey);
});

it('returns to the durable main chat when a historical session is deleted from the sidebar', async () => {
  const user = userEvent.setup();
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  routes.sessions.push(
    sessionFixture('chat:old', {
      title: 'Old plan',
      lastActivityAtMs: Date.now(),
    }),
  );
  window.history.replaceState(null, '', '/#/s/chat%3Aold');
  render(<ViewHarness />);

  await openSessions(user);
  await user.click(
    await screen.findByRole('button', { name: 'Actions for Old plan' }),
  );
  await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
  await user.click(screen.getByRole('menuitem', { name: 'Delete chat' }));

  await waitFor(() =>
    expect(daemon.deleteSession).toHaveBeenCalledWith('agent-main', 'chat:old'),
  );
  expect(
    await screen.findByRole('heading', { name: 'Say something to Nova' }),
  ).toBeVisible();
  await waitFor(() => expect(window.location.hash).toBe('#/s/chat%3Anew-1'));
  expect(daemon.createSession).not.toHaveBeenCalled();
});

/** Past the harness's settle for live refreshes (150 ms). */
const LIVE_SETTLE_MS = 200;

/** Nova with its chat `room-7` open and a scripted event stream. */
async function openLiveSession(overrides: Partial<Session> = {}) {
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  routes.sessions.push(
    sessionFixture('room-7', {
      title: 'Weekend plans',
      origin: 'api',
      lastActivityAtMs: Date.now(),
      ...overrides,
    }),
  );
  window.history.replaceState(null, '', '/#/s/room-7');
  const events = scriptedAgentEvents();
  render(<ViewHarness />);
  // Loading the chat mounts its artifact layout and replaces the initial composer.
  await waitFor(() =>
    expect(screen.getByPlaceholderText('Message Nova…')).toBeEnabled(),
  );
  await waitFor(() => expect(events.streams).toHaveLength(1));
  const input = screen.getByPlaceholderText('Message Nova…');
  return { input, stream: events.streams[0], events };
}

function runningRun() {
  return runFixture('run_7', {
    sessionId: 'room-7',
    status: 'running',
    createdAtMs: Date.now(),
    startedAtMs: Date.now(),
    input: { text: 'Plan Saturday', attachmentIds: [], skill: null },
  });
}

it.each(['Plan Saturday again', ' /rename Task title ', '/btw quoted input'])(
  'opens a retry revision with draft %s and sends it only as a fresh literal message',
  async (prompt) => {
    const user = userEvent.setup();
    await openLiveSession();
    const revision = sessionFixture('chat:revision', {
      title: 'Weekend plans revision',
      parentSessionId: 'room-7',
    });
    vi.spyOn(daemon, 'reviseSession').mockImplementation(async () => {
      routes.sessions.push(revision);
      return {
        session: revision,
        retryPrompt: prompt,
        attachmentsOmitted: true,
        notice: 'The original chat is preserved.',
      };
    });
    await user.click(screen.getByRole('button', { name: 'Chat options' }));
    await user.click(screen.getByText('Branch, undo or retry'));
    await user.click(
      screen.getByRole('button', { name: 'Retry latest prompt' }),
    );
    await waitFor(() =>
      expect(screen.getByPlaceholderText('Message Nova…')).toHaveValue(prompt),
    );
    await user.click(screen.getByRole('button', { name: 'Chat options' }));
    expect(
      screen.getByRole('button', { name: 'Open original chat' }),
    ).toBeVisible();
    expect(screen.getByText(/Reattach the original files/)).toBeVisible();
    expect(daemon.startRun).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(daemon.startRun).toHaveBeenCalledWith(
        'agent-main',
        'chat:revision',
        { text: prompt, mode: 'queue', timeZone: expect.any(String) },
        expect.any(String),
      ),
    );
  },
);

it('streams a reply into the open session with its tool steps, then shows the committed reply', async () => {
  const { stream } = await openLiveSession();
  const run = runningRun();
  act(() =>
    stream.push(
      snapshotEvent([]),
      runEvent('run.started', run, 2),
      toolStartedEvent(
        run,
        'call_1',
        'web_search',
        3,
        '{"query":"weather saturday"}',
      ),
      deltaEvent(run, 'run_7:2', 0, 'Saturday looks sunny', 4),
    ),
  );

  expect(await screen.findByText('Saturday looks sunny')).toBeVisible();
  expect(screen.getByText('Plan Saturday')).toBeVisible();
  expect(screen.getByRole('button', { name: /Web search/ })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Stop' })).toBeVisible();

  vi.mocked(daemon.sessionMessages).mockResolvedValue({
    messages: [
      {
        id: 'u1',
        role: 'user',
        text: 'Plan Saturday',
        attachments: [],
        metadata: { runId: 'run_7' },
        createdAtMs: 2,
      },
      {
        id: 'a1',
        role: 'assistant',
        text: 'Saturday looks sunny, go hiking.',
        attachments: [],
        metadata: { runId: 'run_7', stepId: 'run_7:2' },
        createdAtMs: 3,
      },
    ],
    nextBefore: null,
  });
  act(() =>
    stream.push(
      messageCreatedEvent(run, 'u1', 'user', 5),
      messageCreatedEvent(run, 'a1', 'assistant', 6),
      runEvent(
        'run.completed',
        {
          ...run,
          status: 'completed',
          finishedAtMs: Date.now(),
          replyMessageId: 'a1',
        },
        7,
      ),
    ),
  );

  expect(
    await screen.findByText('Saturday looks sunny, go hiking.'),
  ).toBeVisible();
  await waitFor(() =>
    expect(screen.queryByText('Saturday looks sunny')).not.toBeInTheDocument(),
  );
  expect(screen.getByText('Nova replied.')).toHaveAttribute(
    'aria-live',
    'polite',
  );
  // The stream's state reaches the view once per frame; the history read
  // that opening the stream started can land first.
  await waitFor(() =>
    expect(
      screen.queryByRole('button', { name: 'Stop' }),
    ).not.toBeInTheDocument(),
  );
});

it('shows a pending approval inline and in the inbox, once, and decides it', async () => {
  const user = userEvent.setup();
  const { stream } = await openLiveSession();
  const run = { ...runningRun(), status: 'awaiting_approval' as const };
  const approval = approvalFixture('apr_7', {
    sessionId: 'room-7',
    runId: run.id,
  });
  const decide = vi
    .spyOn(daemon, 'decideApproval')
    .mockResolvedValue({ ...approval, status: 'allowed', revision: 2 });
  act(() =>
    stream.push(snapshotEvent([snapshotRun(run)], 1, 'agent-main', [approval])),
  );

  const card = await screen.findByRole('region', {
    name: 'Approval needed: bash',
  });
  // The box on screen asks, so the top bar does not count it a second time.
  expect(screen.queryByRole('button', { name: /^Inbox/ })).toBeNull();
  // A reconnect's snapshot shows it again, still once.
  act(() =>
    stream.push(snapshotEvent([snapshotRun(run)], 1, 'agent-main', [approval])),
  );
  expect(
    screen.getAllByRole('region', { name: 'Approval needed: bash' }),
  ).toHaveLength(1);

  await user.click(within(card).getByRole('button', { name: 'Run it' }));
  expect(decide).toHaveBeenCalledWith('apr_7', {
    decision: 'allow_once',
    revision: 1,
  });
  act(() =>
    stream.push(
      approvalEvent(
        'approval.resolved',
        { ...approval, status: 'allowed', revision: 2 },
        2,
      ),
      runEvent('run.started', { ...run, status: 'running' }, 3),
    ),
  );

  await waitFor(() =>
    expect(
      screen.queryByRole('region', { name: 'Approval needed: bash' }),
    ).not.toBeInTheDocument(),
  );
  expect(
    screen.queryByRole('button', { name: 'Inbox, nothing waiting' }),
  ).not.toBeInTheDocument();
});

it('streams a reply without rendering unchanged history again', async () => {
  const earlier = (
    id: string,
    role: SessionMessage['role'],
    text: string,
  ): SessionMessage => ({
    id,
    role,
    text,
    attachments: [],
    metadata: {},
    createdAtMs: 1,
  });
  vi.mocked(daemon.sessionMessages).mockResolvedValue({
    messages: [
      earlier('u0', 'user', 'Earlier question'),
      earlier('a0', 'assistant', 'Earlier reply'),
    ],
    // Older history, so the view offers to load it.
    nextBefore: 'cursor-1',
  });
  const { stream } = await openLiveSession();
  await screen.findByText('Earlier reply');
  const run = runningRun();
  act(() => stream.push(snapshotEvent([]), runEvent('run.started', run, 2)));
  await screen.findByText('Plan Saturday');
  // The reads the stream's snapshot asks for land first: a read replaces
  // the messages it returns.
  await act(async () => {
    await new Promise((resolve) =>
      window.setTimeout(resolve, LIVE_REFRESH_DELAY_MS * 2),
    );
  });
  const reads = vi.mocked(daemon.sessionMessages).mock.calls.length;
  const rendersOf = (text: string) =>
    markdownRenders.mock.calls.filter(([rendered]) => rendered === text).length;
  const before = [rendersOf('Earlier question'), rendersOf('Earlier reply')];

  let text = '';
  for (let index = 0; index < 20; index += 1) {
    const piece = `word${index} `;
    act(() =>
      stream.push(deltaEvent(run, 'run_7:1', text.length, piece, 3 + index)),
    );
    text += piece;
    // Each delta reaches the view in a frame of its own.
    expect(await screen.findByText(text.trim())).toBeVisible();
  }

  expect(rendersOf(text)).toBeGreaterThanOrEqual(1);
  // Nothing but the deltas changed while they streamed.
  expect(vi.mocked(daemon.sessionMessages).mock.calls.length).toBe(reads);
  expect([rendersOf('Earlier question'), rendersOf('Earlier reply')]).toEqual(
    before,
  );
});

it('stops the reply in progress from the composer', async () => {
  const user = userEvent.setup();
  const stopRun = vi
    .spyOn(daemon, 'stopRun')
    .mockImplementation(async (_agentId, runId) =>
      runFixture(runId, { sessionId: 'room-7', status: 'cancelled' }),
    );
  const { stream } = await openLiveSession();
  act(() =>
    stream.push(
      snapshotEvent([
        snapshotRun(runningRun(), {
          stepId: 'run_7:1',
          text: 'Thinking it over',
        }),
      ]),
    ),
  );

  await user.click(await screen.findByRole('button', { name: 'Stop' }));
  expect(stopRun).toHaveBeenCalledWith('agent-main', 'run_7');
});

it('restores a queued Plan after reload with its original request key', async () => {
  const user = userEvent.setup();
  sessionStorage.setItem(
    'animaos.pendingSends',
    JSON.stringify([
      {
        key: 'lost-plan',
        text: 'Update the report',
        plan: true,
        conversation: 'agent-main\u0000session:room-7',
        createdAtMs: 1,
      },
    ]),
  );
  const { input } = await openLiveSession();
  await user.click(
    await screen.findByRole('button', { name: 'Restore message' }),
  );
  expect(input).toHaveValue('Update the report');
  expect(daemon.startRun).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() =>
    expect(daemon.startRun).toHaveBeenCalledExactlyOnceWith(
      'agent-main',
      'room-7',
      {
        text: 'Update the report',
        plan: true,
        mode: 'queue',
        timeZone: expect.any(String),
      },
      'lost-plan',
    ),
  );
});

it('moves a queued message into the displayed reply without stopping or resending it', async () => {
  const user = userEvent.setup();
  const { stream, input } = await openLiveSession();
  const run = runningRun();
  const waiting = runFixture('run_q', {
    sessionId: run.sessionId,
    createdAtMs: Date.now(),
    input: { text: 'Also check Sunday', attachmentIds: [], skill: null },
  });
  const stop = vi.spyOn(daemon, 'stopRun');
  const move = vi.spyOn(daemon, 'steerQueuedRun').mockResolvedValue({
    ...waiting,
    status: 'cancelled',
    steeredInto: run.id,
  });
  act(() =>
    stream.push(snapshotEvent([snapshotRun(run), snapshotRun(waiting)])),
  );
  fireEvent.change(input, { target: { value: 'Half typed' } });
  await user.click(await screen.findByRole('button', { name: 'Steer' }));
  expect(move).toHaveBeenCalledExactlyOnceWith(
    'agent-main',
    'room-7',
    'run_q',
    'run_7',
  );
  expect(
    await screen.findByText('Moved this message into the reply in progress.'),
  ).toBeVisible();
  expect(stop).not.toHaveBeenCalled();
  expect(daemon.startRun).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
  expect(input).toHaveValue('Half typed');
});

it('offers one explicit resend when cancellation wins a queued Steer, preserving the next draft', async () => {
  const user = userEvent.setup();
  const { stream, input } = await openLiveSession();
  const run = runningRun();
  const waiting = runFixture('run_q', {
    sessionId: run.sessionId,
    createdAtMs: Date.now(),
    input: { text: 'Also check Sunday', attachmentIds: [], skill: null },
  });
  vi.spyOn(daemon, 'steerQueuedRun').mockResolvedValue({
    ...waiting,
    status: 'cancelled',
    input: { ...waiting.input, text: 'Check Sunday afternoon' },
  });
  act(() =>
    stream.push(snapshotEvent([snapshotRun(run), snapshotRun(waiting)])),
  );
  fireEvent.change(input, { target: { value: 'Keep my draft' } });
  await user.click(await screen.findByRole('button', { name: 'Steer' }));
  const retry = await screen.findByRole('button', { name: 'Send again' });
  expect(screen.getByText('Check Sunday afternoon')).toBeVisible();
  expect(daemon.startRun).not.toHaveBeenCalled();
  await user.dblClick(retry);
  await waitFor(() =>
    expect(daemon.startRun).toHaveBeenCalledExactlyOnceWith(
      'agent-main',
      'room-7',
      {
        text: 'Check Sunday afternoon',
        mode: 'queue',
        timeZone: expect.any(String),
      },
      expect.any(String),
    ),
  );
  expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
  expect(input).toHaveValue('Keep my draft');
});

it('steers a message into the running reply with Ctrl+Enter', async () => {
  const user = userEvent.setup();
  const { input, stream } = await openLiveSession();
  const run = runningRun();
  act(() => stream.push(snapshotEvent([snapshotRun(run)])));
  await screen.findByRole('button', { name: 'Stop' });
  vi.mocked(daemon.startRun).mockResolvedValueOnce({
    run,
    steer: { status: 'pending' },
  });

  await user.type(input, 'also check trains');
  await user.keyboard('{Control>}{Enter}{/Control}');

  expect(daemon.startRun).toHaveBeenCalledWith(
    'agent-main',
    'room-7',
    { text: 'also check trains', mode: 'steer', timeZone: expect.any(String) },
    expect.any(String),
  );
  expect(
    await screen.findByText('Joining the reply in progress…'),
  ).toBeVisible();
  act(() => stream.push(steeredEvent(run, 'm-steer', 'also check trains', 2)));
  await waitFor(() =>
    expect(
      screen.queryByText('Joining the reply in progress…'),
    ).not.toBeInTheDocument(),
  );
  expect(screen.getByText('also check trains')).toBeVisible();
});

it('cancels a queued message', async () => {
  const user = userEvent.setup();
  vi.spyOn(daemon, 'stopRun').mockImplementation(async (_agentId, runId) =>
    runFixture(runId, { sessionId: 'room-7', status: 'cancelled' }),
  );
  const { stream } = await openLiveSession();
  act(() =>
    stream.push(
      snapshotEvent([
        snapshotRun(
          runFixture('run_q', {
            sessionId: 'room-7',
            createdAtMs: Date.now(),
            input: { text: 'Later please', attachmentIds: [], skill: null },
          }),
        ),
      ]),
    ),
  );

  expect(await screen.findByText('Later please')).toBeVisible();
  expect(screen.getByText('Queued')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(daemon.stopRun).toHaveBeenCalledWith('agent-main', 'run_q');
});

it('offers to send an interrupted message again, warning when tools had started', async () => {
  const user = userEvent.setup();
  vi.mocked(daemon.sessionRuns).mockResolvedValue([
    runFixture('run_i', {
      sessionId: 'room-7',
      status: 'interrupted',
      createdAtMs: Date.now(),
      toolsStarted: ['bash'],
      error: { code: 'restart_during_run', message: 'The daemon restarted' },
      input: { text: 'Clean the logs', attachmentIds: [], skill: null },
    }),
  ]);
  await openLiveSession();

  expect(
    await screen.findByText(
      'The daemon restarted while this reply was running.',
    ),
  ).toBeVisible();
  expect(
    screen.getByText(
      'Tools were requested (bash). Check their effects before sending again.',
    ),
  ).toBeVisible();
  expect(screen.getByText('Clean the logs')).toBeVisible();
  const sendAgain = screen.getByRole('button', { name: 'Send again' });
  await user.click(sendAgain);
  expect(daemon.startRun).toHaveBeenCalledWith(
    'agent-main',
    'room-7',
    { text: 'Clean the logs', mode: 'queue', timeZone: expect.any(String) },
    expect.any(String),
  );
  // Used once, it cannot send the message a second time.
  await waitFor(() => expect(sendAgain).toBeDisabled());
  await user.click(sendAgain);
  expect(daemon.startRun).toHaveBeenCalledTimes(1);
});

it('runs slash commands instead of sending them', async () => {
  const user = userEvent.setup();
  const { input } = await openLiveSession();
  const compact = vi
    .spyOn(daemon, 'compactSession')
    .mockImplementation(async (_agentId, sessionId) =>
      routes.sessions.find((item) => item.id === sessionId)!,
    );

  await user.type(input, '/compact{Enter}');
  await waitFor(() =>
    expect(compact).toHaveBeenCalledWith('agent-main', 'room-7'),
  );
  expect(input).toHaveValue('');

  await user.type(input, '/rename{Enter}');
  expect(input).toHaveValue('/rename ');
  await user.type(input, 'Offsite{Enter}');
  await waitFor(() =>
    expect(daemon.updateSession).toHaveBeenCalledWith('agent-main', 'room-7', {
      title: 'Offsite',
    }),
  );

  await user.type(input, '/stop{Enter}');
  expect(await screen.findByText('/stop is not available here.')).toBeVisible();
  expect(input).toHaveValue('/stop');

  await user.clear(input);
  await user.type(input, '/new{Enter}');
  await waitFor(() => expect(window.location.hash).toBe('#/s/chat%3Anew-1'));
  expect(daemon.ensureMainSession).toHaveBeenCalledExactlyOnceWith(
    'agent-main',
  );
  expect(daemon.createSession).not.toHaveBeenCalled();
  expect(daemon.startRun).not.toHaveBeenCalled();
});

it('switches the bootstrap to agent summaries once the event stream opens', async () => {
  fakeClock();
  const summaries = vi.spyOn(daemon, 'listAgentSummaries').mockResolvedValue([
    {
      state: snapshot('agent-main', 'Nova', 1).state,
      messageCount: 0,
      eventCount: 0,
      lastTask: null,
    },
  ]);
  const { stream } = await openLiveSession();
  act(() => stream.push(snapshotEvent([])));
  await elapse(100);
  const fullReads = vi.mocked(daemon.listAgents).mock.calls.length;

  await elapse(BOOTSTRAP_POLL_MS * 2);
  expect(vi.mocked(daemon.listAgents).mock.calls.length).toBe(fullReads);
  await elapse(BOOTSTRAP_SUMMARY_POLL_MS);
  expect(summaries).toHaveBeenCalled();
});

it('keeps agent conversations out of the chat header and opens their exchange from the agent history', async () => {
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Mom', 1), snapshot('anima', 'Anima', 2)],
  });
  mockProviders();
  routes.sessions.push(
    sessionFixture('chat:regular', { mainChat: true }),
    sessionFixture('room:incoming', {
      kind: 'helper',
      origin: 'delegation',
      title: 'Ask about Julio',
      parentAgentId: 'anima',
      parentRunId: 'run:anima',
      capabilities: readOnly,
    }),
  );
  vi.mocked(daemon.sessionMessages).mockImplementation(
    async (_agentId, sessionId) => ({
      messages:
        sessionId === 'room:incoming'
          ? [
              {
                id: 'request',
                role: 'user',
                text: 'Task requested by agent Anima (anima). Return the result and any blockers. Do not pass it on.\n\nWhat do you know about Julio?',
                attachments: [],
                metadata: {},
                createdAtMs: 2,
              },
              {
                id: 'reply',
                role: 'assistant',
                text: 'I know Julio prefers a warm and direct tone.',
                attachments: [],
                metadata: {},
                createdAtMs: 3,
              },
            ]
          : [],
      nextBefore: null,
    }),
  );
  window.history.replaceState(null, '', '/#/s/chat%3Aregular');
  render(<ViewHarness />);
  const user = userEvent.setup();
  await screen.findByRole('textbox', { name: 'Message Mom' });
  expect(screen.queryByText('Agent conversations')).not.toBeInTheDocument();
  await openSessions(user);
  const history = screen.getByRole('dialog', { name: 'History' });
  await user.click(
    within(history).getByRole('button', { name: 'Agent conversations' }),
  );
  expect(within(history).getByText('Anima → Mom')).toBeVisible();
  await user.click(
    within(history).getByRole('button', {
      name: /Ask about Julio, Anima → Mom/,
    }),
  );
  expect(
    await screen.findByText('I know Julio prefers a warm and direct tone.'),
  ).toBeVisible();
  expect(screen.getByText('From Anima')).toBeVisible();
  expect(screen.getByText('What do you know about Julio?')).toBeVisible();
  expect(daemon.sessionMessages).toHaveBeenCalledWith(
    'agent-main',
    'room:incoming',
    expect.anything(),
  );
  expect(
    screen.queryByRole('textbox', { name: 'Message Mom' }),
  ).not.toBeInTheDocument();
});

it('opens a helper session by its agent and credits its task to the companion', async () => {
  const helper = snapshot('helper-7', 'Researcher', 2);
  helper.state.config.settings = { additional: { workspaceRole: 'helper' } };
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1), helper],
  });
  mockProviders();
  routes.sessions.push(
    sessionFixture('room-9', {
      agentId: 'helper-7',
      kind: 'helper',
      origin: 'delegation',
      title: 'Compare vendors',
      parentAgentId: 'agent-main',
      parentRunId: 'run_1',
      capabilities: readOnly,
      lastActivityAtMs: Date.now(),
    }),
  );
  vi.mocked(daemon.sessionMessages).mockImplementation(
    async (agentId, sessionId) => ({
      messages:
        agentId === 'helper-7' && sessionId === 'room-9'
          ? [
              {
                id: 't1',
                role: 'user',
                text: 'Task requested by agent Nova (agent-main). Return the result and any blockers. Do not pass it on.\n\nCompare vendors',
                attachments: [],
                metadata: {},
                createdAtMs: 2,
              },
              {
                id: 'r1',
                role: 'assistant',
                text: 'Vendor B is cheaper',
                attachments: [],
                metadata: {},
                createdAtMs: 3,
              },
            ]
          : [],
      nextBefore: null,
    }),
  );
  window.history.replaceState(null, '', '/#/s/helper-7/room-9');
  render(<ViewHarness />);

  const conversation = await screen.findByLabelText(
    'Conversation with Researcher',
  );
  expect(
    await within(conversation).findByText('Vendor B is cheaper'),
  ).toBeVisible();
  expect(within(conversation).getByText('From Nova')).toBeVisible();
  expect(within(conversation).getByText('Compare vendors')).toBeVisible();
  expect(screen.queryByText(/Task requested by agent/)).not.toBeInTheDocument();
  expect(screen.getByRole('note')).toHaveTextContent(
    'Helper sessions are read-only.',
  );
});

it('reads a new helper’s summary once to name its session', async () => {
  const helper = snapshot('helper-7', 'Researcher', 2);
  helper.state.config.settings = { additional: { workspaceRole: 'helper' } };
  const summaries = vi.spyOn(daemon, 'listAgentSummaries').mockResolvedValue(
    [snapshot('agent-main', 'Nova', 1), helper].map((item) => ({
      state: item.state,
      messageCount: 0,
      eventCount: 0,
      lastTask: null,
    })),
  );
  // The helper was spawned after the bootstrap's read.
  routes.sessions.push(
    sessionFixture('room-9', {
      agentId: 'helper-7',
      kind: 'helper',
      origin: 'delegation',
      title: 'Compare vendors',
      parentAgentId: 'agent-main',
      parentRunId: 'run_1',
      capabilities: readOnly,
      lastActivityAtMs: Date.now(),
    }),
  );
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  window.history.replaceState(null, '', '/#/s/helper-7/room-9');
  render(<ViewHarness />);

  expect(
    await screen.findByLabelText('Conversation with Researcher'),
  ).toBeVisible();
  expect(summaries).toHaveBeenCalledTimes(1);
});

it('refreshes the sidebar when the stream reports a session change', async () => {
  const user = userEvent.setup();
  const { stream } = await openLiveSession();
  routes.sessions.push(
    sessionFixture('chat:elsewhere', {
      title: 'Made on Telegram',
      lastActivityAtMs: Date.now(),
    }),
  );
  act(() => stream.push(sessionEvent('session.created', 'chat:elsewhere', 1)));

  await openSessions(user);
  expect(
    await screen.findByRole('button', { name: 'Made on Telegram' }),
  ).toBeVisible();
});

it('coalesces the reads a burst of accepted sends asks for', async () => {
  const user = userEvent.setup();
  const { input, stream } = await openLiveSession();
  act(() => stream.push(snapshotEvent([])));
  const settle = () =>
    act(async () => {
      await new Promise((resolve) =>
        window.setTimeout(resolve, LIVE_REFRESH_DELAY_MS * 2),
      );
    });
  await settle();
  const first = deferred<Awaited<ReturnType<typeof daemon.startRun>>>();
  const startRun = vi.mocked(daemon.startRun);
  startRun.mockReturnValueOnce(first.promise);
  for (let index = 1; index <= 8; index += 1)
    await user.type(input, `Message ${index}{Enter}`);
  const reads = () => [
    vi.mocked(daemon.listSessions).mock.calls.length,
    vi.mocked(daemon.sessionMessages).mock.calls.length,
    vi.mocked(daemon.sessionRuns).mock.calls.length,
  ];
  const before = reads();

  await act(async () =>
    first.resolve(acceptedRun('agent-main', 'room-7', 'Message 1')),
  );
  await waitFor(() => expect(startRun).toHaveBeenCalledTimes(8));
  await settle();
  // One read of each kind once the burst settles: 3, not 24.
  expect(reads().map((count, index) => count - before[index])).toEqual([
    1, 1, 1,
  ]);
});

it('reads an unlisted open session again when the stream reports it changed', async () => {
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockResolvedValue({
    agents: [snapshot('agent-main', 'Nova', 1)],
  });
  mockProviders();
  // An archived session is not listed, so its record is read on its own.
  const record = sessionFixture('room-9', {
    title: 'Earlier chat',
    archived: true,
  });
  vi.mocked(daemon.getSession).mockResolvedValue(record);
  window.history.replaceState(null, '', '/#/s/room-9');
  const events = scriptedAgentEvents();
  render(<ViewHarness />);
  await waitFor(() =>
    expect(screen.getByPlaceholderText('Message Nova…')).toBeEnabled(),
  );
  await waitFor(() => expect(events.streams).toHaveLength(1));
  const stream = events.streams[0];
  act(() => stream.push(snapshotEvent([])));

  vi.mocked(daemon.getSession).mockResolvedValue({
    ...record,
    title: 'Renamed on Telegram',
    compactionError: { message: 'The model timed out', atMs: 2 },
  });
  act(() => stream.push(sessionEvent('session.updated', 'room-9', 2)));

  expect(
    await screen.findByText(/could not be summarized: The model timed out/),
  ).toBeVisible();
  expect(screen.getAllByText('Renamed on Telegram').length).toBeGreaterThan(0);
});

it('says it is reconnecting when the stream drops', async () => {
  const { stream } = await openLiveSession();
  act(() => stream.push(snapshotEvent([])));
  act(() => stream.end());

  expect(await screen.findByText('Reconnecting…')).toBeVisible();
});

/** A steer the harness accepted into `run_7`, the reply in progress. */
async function steerIntoRunningReply(user = userEvent.setup()) {
  const live = await openLiveSession();
  const run = runningRun();
  act(() => live.stream.push(snapshotEvent([snapshotRun(run)])));
  await screen.findByRole('button', { name: 'Stop' });
  vi.mocked(daemon.startRun).mockResolvedValueOnce({
    run,
    steer: { status: 'pending' },
  });
  await user.type(live.input, 'also check trains');
  await user.keyboard('{Control>}{Enter}{/Control}');
  expect(
    await screen.findByText('Joining the reply in progress…'),
  ).toBeVisible();
  return {
    ...live,
    user,
    run,
    key: vi.mocked(daemon.startRun).mock.calls[0][3],
  };
}

function userMessage(
  id: string,
  text: string,
  metadata: Record<string, unknown>,
  createdAtMs = 2,
): SessionMessage {
  return { id, role: 'user', text, attachments: [], metadata, createdAtMs };
}

it('keeps a steer through a reconnect until its message is in history', async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0);
  const { stream, events, run, key } = await steerIntoRunningReply();

  // A dropped stream and its new snapshot say nothing about the steer.
  act(() => stream.end());
  expect(await screen.findByText('Reconnecting…')).toBeVisible();
  await waitFor(() => expect(events.streams).toHaveLength(2), {
    timeout: STREAM_RETRY_MIN_MS * 2,
  });
  act(() => events.streams[1].push(snapshotEvent([snapshotRun(run)])));
  await waitFor(() =>
    expect(screen.queryByText('Reconnecting…')).not.toBeInTheDocument(),
  );
  expect(screen.getByText('Joining the reply in progress…')).toBeVisible();

  // The reply took it: its message, keyed by the send, is in history.
  vi.mocked(daemon.sessionMessages).mockResolvedValue({
    messages: [
      userMessage('u1', 'Plan Saturday', { runId: 'run_7' }),
      userMessage(
        'm-steer',
        'also check trains',
        { runId: 'run_7', steer: true, clientRequestId: key },
        3,
      ),
    ],
    nextBefore: null,
  });
  act(() =>
    events.streams[1].push(
      messageCreatedEvent(run, 'm-steer', 'user', 2),
      runEvent(
        'run.completed',
        { ...run, status: 'completed', finishedAtMs: Date.now() },
        3,
      ),
    ),
  );
  await waitFor(() =>
    expect(
      screen.queryByText('Joining the reply in progress…'),
    ).not.toBeInTheDocument(),
  );
  expect(screen.getByText('also check trains')).toBeVisible();
});

it('shows a steer the reply did not take as a queued message of its own', async () => {
  const { stream, run, key } = await steerIntoRunningReply();

  // The reply ended before its next model call: the daemon queued the
  // steer, under the steer's own key.
  act(() =>
    stream.push(
      runEvent(
        'run.queued',
        runFixture('run_8', {
          sessionId: 'room-7',
          idempotencyKey: key,
          createdAtMs: Date.now(),
          input: { text: 'also check trains', attachmentIds: [], skill: null },
        }),
        2,
      ),
      runEvent(
        'run.completed',
        { ...run, status: 'completed', finishedAtMs: Date.now() },
        3,
      ),
    ),
  );

  await waitFor(() =>
    expect(
      screen.queryByText('Joining the reply in progress…'),
    ).not.toBeInTheDocument(),
  );
  expect(screen.getByText('also check trains')).toBeVisible();
  expect(screen.getByText('Queued')).toBeVisible();
});

it('moves a steer to the recovery panel when its reply fails without it', async () => {
  const { stream, run, user, input, key } = await steerIntoRunningReply();

  act(() =>
    stream.push(
      runEvent(
        'run.failed',
        {
          ...run,
          status: 'failed',
          finishedAtMs: Date.now(),
          error: { code: 'model_error', message: 'provider unavailable' },
        },
        2,
      ),
    ),
  );

  await user.click(
    await screen.findByRole('button', { name: 'Restore message' }),
  );
  expect(
    screen.queryByText('Joining the reply in progress…'),
  ).not.toBeInTheDocument();
  expect(input).toHaveValue('also check trains');
  // Sent again it is a new message: the steer's key still names the old run.
  await user.keyboard('{Enter}');
  await waitFor(() => expect(daemon.startRun).toHaveBeenCalledTimes(2));
  const [, , body, resendKey] = vi.mocked(daemon.startRun).mock.calls[1];
  expect(body).toEqual({
    text: 'also check trains',
    mode: 'queue',
    timeZone: expect.any(String),
  });
  expect(resendKey).not.toBe(key);
});

it('announces each finished reply in the open session once', async () => {
  const { stream } = await openLiveSession();
  const run = runningRun();
  const done = {
    ...run,
    status: 'completed' as const,
    finishedAtMs: Date.now(),
    replyMessageId: 'a1',
  };
  act(() =>
    stream.push(
      snapshotEvent([snapshotRun(run)]),
      runEvent('run.completed', done, 2),
    ),
  );
  const region = await screen.findByText('Nova replied.');
  expect(region.textContent).toBe('Nova replied.');

  // The same finish again and a new snapshot announce nothing new.
  await act(async () =>
    stream.push(runEvent('run.completed', done, 3), snapshotEvent([], 4)),
  );
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, 50));
  });
  expect(region.textContent).toBe('Nova replied.');

  // Another session's reply is not announced here; the next one here is,
  // with text that differs so screen readers read it again.
  await act(async () =>
    stream.push(
      runEvent(
        'run.completed',
        runFixture('run_x', {
          sessionId: 'chat:other',
          status: 'completed',
          finishedAtMs: Date.now(),
        }),
        5,
      ),
    ),
  );
  expect(region.textContent).toBe('Nova replied.');
  await act(async () =>
    stream.push(
      runEvent(
        'run.completed',
        runFixture('run_9', {
          sessionId: 'room-7',
          status: 'completed',
          finishedAtMs: Date.now(),
        }),
        6,
      ),
    ),
  );
  await waitFor(() => expect(region.textContent).toBe('Nova replied. '));
});

it('keeps polling as before when the daemon has no event stream', async () => {
  fakeClock();
  vi.spyOn(daemon, 'getAgent').mockResolvedValue({
    agent: snapshot('agent-main', 'Nova', 1),
  });
  // A daemon without the event stream (M2) has no runs route either.
  vi.mocked(daemon.startRun).mockRejectedValue(
    new DaemonHttpError(404, { error: 'Not found' }),
  );
  const summaries = vi.spyOn(daemon, 'listAgentSummaries');
  const { input, stream } = await openLiveSession();
  await act(async () => {
    stream.fail(new DaemonHttpError(404, { error: 'Not found' }));
    await vi.advanceTimersByTimeAsync(50);
  });
  expect(daemon.getAgent).toHaveBeenCalledWith('agent-main');
  const calls = () => ({
    agents: vi.mocked(daemon.listAgents).mock.calls.length,
    sessions: vi.mocked(daemon.listSessions).mock.calls.length,
    messages: vi.mocked(daemon.sessionMessages).mock.calls.length,
  });
  const before = calls();

  await elapse(BOOTSTRAP_POLL_MS);
  expect(calls().agents).toBeGreaterThan(before.agents);
  expect(calls().messages).toBeGreaterThan(before.messages);
  await elapse(SESSION_LIST_POLL_MS);
  expect(calls().sessions).toBeGreaterThan(before.sessions);
  expect(summaries).not.toHaveBeenCalled();
  expect(daemon.agentEvents).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Reconnecting…')).not.toBeInTheDocument();

  // It cannot take a message: the page says to update it instead.
  expect(screen.getByText('Update the daemon')).toBeVisible();
  expect(
    screen.getByText(/sends messages as live runs, which this anima-daemon/),
  ).toBeVisible();
  expect(input).toBeDisabled();
  fireEvent.change(input, { target: { value: 'Still here' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(daemon.startRun).not.toHaveBeenCalled();
  expect(
    screen.queryByRole('button', { name: 'Restore message' }),
  ).not.toBeInTheDocument();
});

it('asks for a daemon update when a session that exists has no runs route', async () => {
  const user = userEvent.setup();
  vi.mocked(daemon.startRun).mockRejectedValue(
    new DaemonHttpError(404, { error: 'Not found' }),
  );
  const { input } = await openLiveSession();
  const reads = vi.mocked(daemon.getSession).mock.calls.length;

  await user.type(input, 'Still here{Enter}');

  expect(await screen.findByText('Update the daemon')).toBeVisible();
  // The session was read to tell a missing route from a missing session.
  expect(vi.mocked(daemon.getSession).mock.calls.slice(reads)).toEqual([
    ['agent-main', 'room-7'],
  ]);
  await waitFor(() => expect(input).toBeDisabled());
  // Nothing goes to recovery: the message waits in the composer.
  expect(input).toHaveValue('Still here');
  expect(
    screen.queryByRole('button', { name: 'Restore message' }),
  ).not.toBeInTheDocument();
  expect(daemon.startRun).toHaveBeenCalledTimes(1);
});

it('recovers a message sent to a session that is gone, without asking for an update', async () => {
  const user = userEvent.setup();
  vi.mocked(daemon.startRun).mockRejectedValue(
    new DaemonHttpError(404, { error: 'Session not found' }),
  );
  const { input } = await openLiveSession();
  vi.mocked(daemon.getSession).mockRejectedValue(
    Object.assign(new Error('not found'), { status: 404 }),
  );

  await user.type(input, 'Still here{Enter}');

  expect(
    await screen.findByRole('button', { name: 'Restore message' }),
  ).toBeVisible();
  expect(screen.queryByText('Update the daemon')).not.toBeInTheDocument();
  expect(input).toBeEnabled();
});

it('shows an accepted message as its queued run until the reply begins', async () => {
  const user = userEvent.setup();
  const { input, stream } = await openLiveSession();
  act(() => stream.push(snapshotEvent([])));
  await user.type(input, 'Book the train{Enter}');
  await waitFor(() => expect(daemon.startRun).toHaveBeenCalledTimes(1));
  const { run } = await vi.mocked(daemon.startRun).mock.results[0].value;

  act(() => stream.push(runEvent('run.queued', run, 2)));
  expect(await screen.findByText('Queued')).toBeVisible();
  expect(screen.getByText('Book the train')).toBeVisible();
  act(() =>
    stream.push(
      runEvent(
        'run.started',
        { ...run, status: 'running', startedAtMs: Date.now() },
        3,
      ),
    ),
  );
  await waitFor(() =>
    expect(screen.queryByText('Queued')).not.toBeInTheDocument(),
  );
  expect(screen.getByText('Book the train')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Stop' })).toBeVisible();
});

it('shows a message once when its run arrives before the daemon’s answer', async () => {
  const user = userEvent.setup();
  const answer = deferred<Awaited<ReturnType<typeof daemon.startRun>>>();
  vi.mocked(daemon.startRun).mockReturnValue(answer.promise);
  const { input, stream } = await openLiveSession();
  act(() => stream.push(snapshotEvent([])));
  await user.type(input, 'Book the train{Enter}');
  expect(await screen.findByText('Sending…')).toBeVisible();
  const [[, , , key]] = vi.mocked(daemon.startRun).mock.calls;
  const run = runFixture('run_1', {
    sessionId: 'room-7',
    idempotencyKey: key,
    createdAtMs: Date.now(),
    input: { text: 'Book the train', attachmentIds: [], skill: null },
  });

  act(() => stream.push(runEvent('run.queued', run, 2)));
  expect(await screen.findByText('Queued')).toBeVisible();
  expect(screen.getAllByText('Book the train')).toHaveLength(1);
  expect(screen.queryByText('Sending…')).not.toBeInTheDocument();

  await act(async () => answer.resolve({ run }));
  expect(screen.getAllByText('Book the train')).toHaveLength(1);
});

it('shows an accepted message from the ledger without the event stream', async () => {
  const user = userEvent.setup();
  vi.mocked(daemon.sessionRuns).mockImplementation(async () =>
    vi.mocked(daemon.startRun).mock.calls.length > 0
      ? [
          runFixture('run_1', {
            sessionId: 'room-7',
            createdAtMs: Date.now(),
            input: { text: 'Book the train', attachmentIds: [], skill: null },
          }),
        ]
      : [],
  );
  const { input } = await openLiveSession();
  await user.type(input, 'Book the train{Enter}');

  expect(await screen.findByText('Queued')).toBeVisible();
  expect(screen.getByText('Book the train')).toBeVisible();
});

it('says why an accepted message failed and sends it again as a new message', async () => {
  const user = userEvent.setup();
  const { input, stream } = await openLiveSession();
  act(() => stream.push(snapshotEvent([])));
  await user.type(input, 'Book the train{Enter}');
  await waitFor(() => expect(daemon.startRun).toHaveBeenCalledTimes(1));
  const { run } = await vi.mocked(daemon.startRun).mock.results[0].value;

  act(() =>
    stream.push(
      runEvent(
        'run.failed',
        {
          ...run,
          status: 'failed',
          startedAtMs: Date.now(),
          finishedAtMs: Date.now(),
          error: { code: 'model_error', message: 'provider unavailable' },
        },
        2,
      ),
    ),
  );
  expect(
    await screen.findByText('This reply failed: provider unavailable'),
  ).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(daemon.startRun).toHaveBeenCalledTimes(2));
  const startRun = vi.mocked(daemon.startRun);
  expect(startRun.mock.calls[1][2]).toEqual({
    text: 'Book the train',
    mode: 'queue',
    timeZone: expect.any(String),
  });
  expect(startRun.mock.calls[1][3]).not.toBe(startRun.mock.calls[0][3]);
});

it('drops the thinking indicator and marks the reply read once its run ends', async () => {
  const { stream } = await openLiveSession({ activeRuns: 1 });
  expect(await screen.findByText('Nova is thinking')).toBeVisible();
  const run = runningRun();
  act(() => stream.push(snapshotEvent([snapshotRun(run)])));
  await waitFor(() =>
    expect(screen.queryByText('Nova is thinking')).not.toBeInTheDocument(),
  );
  await waitFor(() => expect(daemon.sessionRuns).toHaveBeenCalledTimes(2));

  // The run ends; the sidebar's next read is slow to answer.
  const listing = deferred<Awaited<ReturnType<typeof daemon.listSessions>>>();
  vi.mocked(daemon.listSessions).mockReturnValueOnce(listing.promise);
  setSessionFields('room-7', { activeRuns: 0, unread: true });
  vi.mocked(daemon.sessionMessages).mockResolvedValue({
    messages: [
      {
        id: 'a1',
        role: 'assistant',
        text: 'Saturday works',
        attachments: [],
        metadata: { runId: 'run_7' },
        createdAtMs: 5,
      },
    ],
    nextBefore: null,
  });
  act(() =>
    stream.push(
      messageCreatedEvent(run, 'a1', 'assistant', 2),
      runEvent(
        'run.completed',
        { ...run, status: 'completed', finishedAtMs: Date.now() },
        3,
      ),
    ),
  );
  expect(await screen.findByText('Saturday works')).toBeVisible();
  // The stream knows the run ended: the stale listing is not believed.
  expect(screen.queryByText('Nova is thinking')).not.toBeInTheDocument();

  await act(async () =>
    listing.resolve({ sessions: [...routes.sessions], nextCursor: null }),
  );
  await waitFor(() =>
    expect(daemon.updateSession).toHaveBeenCalledWith('agent-main', 'room-7', {
      lastReadAtMs: 5,
    }),
  );
});

it('reads a new message into the open session when the stream reports it', async () => {
  const { stream } = await openLiveSession();
  act(() => stream.push(snapshotEvent([])));
  await waitFor(() => expect(daemon.sessionRuns).toHaveBeenCalledTimes(2));
  vi.mocked(daemon.sessionMessages).mockResolvedValue({
    messages: [userMessage('in-1', 'Hello from the API', {}, 4)],
    nextBefore: null,
  });

  act(() =>
    stream.push({
      type: 'message.created',
      agentId: 'agent-main',
      sessionId: 'room-7',
      seq: 2,
      at: 1,
      messageId: 'in-1',
      role: 'user',
      stepId: null,
    }),
  );
  expect(await screen.findByText('Hello from the API')).toBeVisible();
});

it('reads the sidebar, the messages, and the ledger again after a resync', async () => {
  const { stream } = await openLiveSession();
  act(() => stream.push(snapshotEvent([])));
  await waitFor(() => expect(daemon.sessionRuns).toHaveBeenCalledTimes(2));
  const counts = {
    sessions: vi.mocked(daemon.listSessions).mock.calls.length,
    messages: vi.mocked(daemon.sessionMessages).mock.calls.length,
    runs: vi.mocked(daemon.sessionRuns).mock.calls.length,
  };

  act(() => stream.push(resyncEvent(12, 2)));
  await waitFor(() => {
    expect(vi.mocked(daemon.listSessions).mock.calls.length).toBeGreaterThan(
      counts.sessions,
    );
    expect(vi.mocked(daemon.sessionMessages).mock.calls.length).toBeGreaterThan(
      counts.messages,
    );
    expect(vi.mocked(daemon.sessionRuns).mock.calls.length).toBeGreaterThan(
      counts.runs,
    );
  });
});

it('reads a Telegram reply’s run once, even when the ledger does not have it', async () => {
  const user = fakeClock();
  endTelegramRun('completed');
  vi.mocked(daemon.sessionRuns).mockResolvedValue([]);
  const input = await openTelegramSession();
  await user.type(input, 'On my way');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  expect(await screen.findByText('Be right there')).toBeVisible();
  await elapse(100);
  const reads = vi.mocked(daemon.sessionRuns).mock.calls.length;
  const polls = vi.mocked(daemon.sessionMessages).mock.calls.length;

  await elapse(SESSION_MESSAGES_POLL_MS * 3);
  expect(vi.mocked(daemon.sessionMessages).mock.calls.length).toBeGreaterThan(
    polls,
  );
  expect(vi.mocked(daemon.sessionRuns).mock.calls.length).toBe(reads);
  expect(
    screen.queryByText('Queued for Telegram delivery'),
  ).not.toBeInTheDocument();
});

it('reports Telegram delivery when the stream says the reply’s run completed', async () => {
  const user = userEvent.setup();
  const events = scriptedAgentEvents();
  const input = await openTelegramSession();
  await waitFor(() => expect(events.streams).toHaveLength(1));
  await user.type(input, 'On my way');
  const ready = await vi.mocked(daemon.listConnectors).mock.results[0].value;
  const refresh = deferred<typeof ready>();
  vi.mocked(daemon.listConnectors).mockReturnValueOnce(refresh.promise);
  act(() => events.streams[0].push(snapshotEvent([])));
  await waitFor(() => expect(daemon.listConnectors).toHaveBeenCalledTimes(2));
  expect(input).not.toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'Send' }),
  ).not.toBeInTheDocument();
  await act(async () => {
    refresh.resolve(ready);
    await refresh.promise;
  });
  expect(await screen.findByPlaceholderText('Reply on Telegram…')).toHaveValue(
    'On my way',
  );
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled(),
  );
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(daemon.startRun).toHaveBeenCalledTimes(1));
  const { run } = await vi.mocked(daemon.startRun).mock.results[0].value;

  act(() =>
    events.streams[0].push(
      runEvent(
        'run.completed',
        { ...run, status: 'completed', finishedAtMs: Date.now() },
        2,
      ),
    ),
  );
  expect(await screen.findByText('Queued for Telegram delivery')).toBeVisible();
});

it('says it is reconnecting once while its retries keep failing', async () => {
  fakeClock();
  vi.spyOn(Math, 'random').mockReturnValue(0);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { stream, events } = await openLiveSession();
  act(() => stream.push(snapshotEvent([])));
  act(() => stream.end());
  const notice = await screen.findByText('Reconnecting…');

  await elapse(STREAM_RETRY_MIN_MS);
  await waitFor(() => expect(events.streams).toHaveLength(2));
  await act(async () =>
    events.streams[1].fail(
      new DaemonConnectionError('', new TypeError('Failed to fetch')),
    ),
  );
  await elapse(0);
  // The same notice stays: nothing new for a screen reader to read.
  expect(screen.getByText('Reconnecting…')).toBe(notice);

  await elapse(STREAM_RETRY_MIN_MS * 2);
  await waitFor(() => expect(events.streams).toHaveLength(3));
  act(() => events.streams[2].push(snapshotEvent([])));
  await waitFor(() =>
    expect(screen.queryByText('Reconnecting…')).not.toBeInTheDocument(),
  );
});

it('opens a helper’s session from its card', async () => {
  const user = userEvent.setup();
  const helper = snapshot('helper-7', 'Researcher', 2);
  helper.state.config.settings = { additional: { workspaceRole: 'helper' } };
  // The helper is new: opening its session reads the summaries for it.
  vi.spyOn(daemon, 'listAgentSummaries').mockResolvedValue(
    [snapshot('agent-main', 'Nova', 1), helper].map((item) => ({
      state: item.state,
      messageCount: 0,
      eventCount: 0,
      lastTask: null,
    })),
  );
  routes.sessions.push(
    sessionFixture('room-9', {
      agentId: 'helper-7',
      kind: 'helper',
      origin: 'delegation',
      title: 'Compare vendors',
      parentAgentId: 'agent-main',
      parentRunId: 'run_7',
      capabilities: readOnly,
      lastActivityAtMs: Date.now() - 1,
    }),
  );
  const { stream } = await openLiveSession();
  const run = runningRun();
  act(() =>
    stream.push(
      snapshotEvent([snapshotRun(run)]),
      toolStartedEvent(
        run,
        'call_h',
        'spawn_helper',
        2,
        '{"name":"Researcher","task":"Compare vendors"}',
      ),
      toolFinishedEvent(run, 'call_h', 'spawn_helper', 3, {
        resultPreview: '{"agentId":"helper-7"}',
      }),
    ),
  );

  await user.click(await screen.findByRole('button', { name: 'Open session' }));
  await waitFor(() => expect(window.location.hash).toBe('#/s/helper-7/room-9'));
  expect(
    await screen.findByRole('heading', { name: 'Compare vendors' }),
  ).toBeVisible();
  expect(
    await screen.findByLabelText('Conversation with Researcher'),
  ).toBeVisible();
  // The helper's session is read through the companion's one stream.
  expect(daemon.agentEvents).toHaveBeenCalledTimes(1);
});

it('reads the ledger again when the sidebar shows the open session’s runs changed', async () => {
  fakeClock();
  vi.mocked(daemon.sessionRuns).mockResolvedValue([runningRun()]);
  // The stream never opens: the harness polls.
  await openLiveSession({ activeRuns: 1 });
  expect(await screen.findByRole('button', { name: 'Stop' })).toBeVisible();

  vi.mocked(daemon.sessionRuns).mockResolvedValue([
    {
      ...runningRun(),
      status: 'failed',
      finishedAtMs: Date.now(),
      error: { code: 'model_error', message: 'provider unavailable' },
    },
  ]);
  setSessionFields('room-7', { activeRuns: 0 });
  await elapse(SESSION_LIST_POLL_MS);

  expect(
    await screen.findByText('This reply failed: provider unavailable'),
  ).toBeVisible();
  expect(
    screen.queryByRole('button', { name: 'Stop' }),
  ).not.toBeInTheDocument();
});

it('says the open session was deleted as soon as the stream reports it', async () => {
  const { stream } = await openLiveSession();
  act(() => stream.push(snapshotEvent([])));
  await waitFor(() => expect(daemon.sessionRuns).toHaveBeenCalledTimes(2));
  vi.mocked(daemon.sessionMessages).mockRejectedValue(
    Object.assign(new Error('not found'), { status: 404 }),
  );

  act(() => stream.push(sessionEvent('session.deleted', 'room-7', 2)));
  expect(await screen.findByText('This session was deleted.')).toBeVisible();
});

it('reads how a Telegram reply’s run ended once its messages arrive', async () => {
  const user = userEvent.setup();
  endTelegramRun('completed');
  const ended = vi.mocked(daemon.sessionRuns).getMockImplementation()!;
  const listMessages = vi
    .mocked(daemon.sessionMessages)
    .getMockImplementation()!;
  let replied = false;
  vi.mocked(daemon.sessionMessages).mockImplementation(async (...args) => {
    const page = await listMessages(...args);
    replied ||= page.messages.length > 0;
    return page;
  });
  // The ledger knows how the run ended only once its messages are committed.
  vi.mocked(daemon.sessionRuns).mockImplementation(async (...args) =>
    replied ? ended(...args) : [],
  );
  const input = await openTelegramSession();
  await user.type(input, 'On my way');
  await user.click(screen.getByRole('button', { name: 'Send' }));

  expect(await screen.findByText('Queued for Telegram delivery')).toBeVisible();
});

it('polls slowly while the stream is open and reads full records for Settings', async () => {
  const user = fakeClock();
  vi.spyOn(daemon, 'listAgentSummaries').mockResolvedValue([
    {
      state: snapshot('agent-main', 'Nova', 1).state,
      messageCount: 0,
      eventCount: 0,
      lastTask: null,
    },
  ]);
  const { stream } = await openLiveSession();
  act(() => stream.push(snapshotEvent([])));
  await elapse(LIVE_SETTLE_MS);
  const calls = () => ({
    sessions: vi.mocked(daemon.listSessions).mock.calls.length,
    messages: vi.mocked(daemon.sessionMessages).mock.calls.length,
  });
  const opened = calls();

  await elapse(SESSION_LIST_POLL_MS);
  expect(calls()).toEqual(opened);
  await elapse(SESSION_MESSAGES_LIVE_POLL_MS - SESSION_LIST_POLL_MS);
  expect(calls().messages).toBeGreaterThan(opened.messages);
  expect(calls().sessions).toBe(opened.sessions);
  await elapse(SESSION_LIST_LIVE_POLL_MS - SESSION_MESSAGES_LIVE_POLL_MS);
  expect(calls().sessions).toBeGreaterThan(opened.sessions);

  const fullReads = vi.mocked(daemon.listAgents).mock.calls.length;
  await openSettings(user);
  await waitFor(() =>
    expect(vi.mocked(daemon.listAgents).mock.calls.length).toBe(fullReads + 1),
  );
});

it('does not offer a failed reply’s steer twice when the ledger shows it as its own run', async () => {
  const { stream, run, key } = await steerIntoRunningReply();
  // The commit failed: the joined run fails first, and the steer's own
  // `failed_before_start` run is announced only after a second save, so
  // the ledger read after the failure is the first to show it.
  const ledger = deferred<Awaited<ReturnType<typeof daemon.sessionRuns>>>();
  vi.mocked(daemon.sessionRuns).mockReturnValue(ledger.promise);
  const failed = {
    ...run,
    status: 'failed' as const,
    finishedAtMs: Date.now(),
    error: { code: 'commit_failed', message: 'The reply could not be saved' },
  };
  const readMessages = vi.mocked(daemon.sessionMessages);
  const before = readMessages.mock.calls.length;
  act(() => stream.push(runEvent('run.failed', failed, 2)));
  // History, read again at once, lands first, without the steer.
  await waitFor(() =>
    expect(readMessages.mock.calls.length).toBeGreaterThan(before),
  );
  await act(async () => {
    await readMessages.mock.results[before].value;
  });
  expect(
    screen.queryByRole('button', { name: 'Restore message' }),
  ).not.toBeInTheDocument();
  expect(screen.getByText('Joining the reply in progress…')).toBeVisible();

  await act(async () =>
    ledger.resolve([
      runFixture('run_8', {
        sessionId: 'room-7',
        idempotencyKey: key,
        status: 'interrupted',
        createdAtMs: Date.now(),
        error: {
          code: 'failed_before_start',
          message:
            'The run this message joined failed before reading it; send it again.',
        },
        input: { text: 'also check trains', attachmentIds: [], skill: null },
      }),
      failed,
    ]),
  );
  expect(
    await screen.findByText(
      'The run this message joined failed before reading it; send it again.',
    ),
  ).toBeVisible();
  expect(screen.getByText('also check trains')).toBeVisible();
  expect(
    screen.queryByText('Joining the reply in progress…'),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'Restore message' }),
  ).not.toBeInTheDocument();
});

it('does not announce a session’s last reply again when it is reopened', async () => {
  const user = userEvent.setup();
  routes.sessions.push(
    sessionFixture('chat:other', {
      title: 'Other plans',
      lastActivityAtMs: Date.now() - 1,
    }),
  );
  const { stream } = await openLiveSession();
  const run = runningRun();
  act(() =>
    stream.push(
      snapshotEvent([snapshotRun(run)]),
      runEvent(
        'run.completed',
        { ...run, status: 'completed', finishedAtMs: Date.now() },
        2,
      ),
    ),
  );
  expect(await screen.findByText('Nova replied.')).toBeInTheDocument();
  const region = () => document.querySelector('p.sr-only[aria-live="polite"]');

  await openSessions(user);
  await user.click(screen.getByRole('button', { name: 'Other plans' }));
  await screen.findByRole('heading', { name: 'Other plans' });
  expect(region()?.textContent).toBe('');
  await openSessions(user);
  await user.click(screen.getByRole('button', { name: 'Weekend plans' }));
  await screen.findByRole('heading', { name: 'Weekend plans' });
  expect(region()?.textContent).toBe('');

  // A new reply there is announced.
  act(() =>
    stream.push(
      runEvent(
        'run.completed',
        runFixture('run_9', {
          sessionId: 'room-7',
          status: 'completed',
          finishedAtMs: Date.now(),
        }),
        3,
      ),
    ),
  );
  await waitFor(() => expect(region()?.textContent).toBe('Nova replied.'));
});

it('shows an accepted message as its queued run right after the daemon accepts it', async () => {
  const user = userEvent.setup();
  const { input } = await openLiveSession();
  // Without the stream, the ledger's next read is slow to answer.
  const ledger = deferred<Awaited<ReturnType<typeof daemon.sessionRuns>>>();
  vi.mocked(daemon.sessionRuns).mockReturnValue(ledger.promise);

  await user.type(input, 'Book the train{Enter}');
  await waitFor(() => expect(daemon.startRun).toHaveBeenCalledTimes(1));
  expect(await screen.findByText('Queued')).toBeVisible();
  expect(screen.getByText('Book the train')).toBeVisible();
  expect(screen.queryByText('Sending…')).not.toBeInTheDocument();
});

it('keeps a failed reply’s steer recovery to the poll’s pace while history cannot be read', async () => {
  const user = fakeClock();
  vi.spyOn(daemon, 'listAgentSummaries').mockResolvedValue([
    {
      state: snapshot('agent-main', 'Nova', 1).state,
      messageCount: 0,
      eventCount: 0,
      lastTask: null,
    },
  ]);
  const { stream, run } = await steerIntoRunningReply(user);
  await elapse(LIVE_SETTLE_MS);
  // The daemon stops answering history right after the reply fails.
  vi.mocked(daemon.sessionMessages).mockRejectedValue(
    new DaemonHttpError(503, { error: 'History is unavailable' }),
  );
  const reads = () => ({
    history: vi.mocked(daemon.sessionMessages).mock.calls.length,
    ledger: vi.mocked(daemon.sessionRuns).mock.calls.length,
  });
  const before = reads();
  act(() =>
    stream.push(
      runEvent(
        'run.failed',
        {
          ...run,
          status: 'failed',
          finishedAtMs: Date.now(),
          error: { code: 'model_error', message: 'provider unavailable' },
        },
        2,
      ),
    ),
  );

  const polls = 10;
  for (let poll = 0; poll < polls; poll += 1)
    await elapse(SESSION_MESSAGES_LIVE_POLL_MS);
  const during = reads();
  expect(during.history - before.history).toBeLessThanOrEqual(2 * polls);
  expect(during.ledger - before.ledger).toBeLessThanOrEqual(2 * polls);
  expect(
    screen.queryByRole('button', { name: 'Restore message' }),
  ).not.toBeInTheDocument();
  expect(screen.getByText('Joining the reply in progress…')).toBeVisible();

  // History answers again: the next poll's read, with the ledger's, moves
  // the steer to the recovery panel.
  vi.mocked(daemon.sessionMessages).mockResolvedValue({
    messages: [],
    nextBefore: null,
  });
  await elapse(SESSION_MESSAGES_LIVE_POLL_MS);
  expect(
    await screen.findByRole('button', { name: 'Restore message' }),
  ).toBeVisible();
  expect(
    screen.queryByText('Joining the reply in progress…'),
  ).not.toBeInTheDocument();
});

it('status 404 alone asks for an update without Health and preserves draft and attachments', async () => {
  const pending = deferred<Awaited<ReturnType<typeof daemon.status>>>();
  vi.mocked(daemon.status).mockReturnValue(pending.promise);
  const user = userEvent.setup();
  const { input } = await openLiveSession();
  await user.type(input, 'Keep this draft');
  const attachmentTransport = await import('./lib/attachments');
  vi.spyOn(
    attachmentTransport,
    'uploadAttachmentWithProgress',
  ).mockResolvedValue({
    id: 'att_1',
    name: 'brief.txt',
    mime: 'text/plain',
    size: 3,
    kind: 'text',
    path: 'attachments/brief.txt',
    createdAtMs: 1,
  });
  await user.upload(
    screen.getByLabelText('Choose attachments'),
    new File(['txt'], 'brief.txt'),
  );
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Remove brief.txt' }),
    ).toBeVisible(),
  );
  await act(async () => pending.reject(new StatusTooOldError()));
  expect(await screen.findByText('Update the daemon')).toBeVisible();
  expect(input).toHaveValue('Keep this draft');
  expect(
    screen.getByRole('button', { name: 'Remove brief.txt' }),
  ).toBeVisible();
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
});
