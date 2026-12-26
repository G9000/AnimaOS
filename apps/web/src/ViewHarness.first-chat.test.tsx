import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  DaemonConnectionError,
  DaemonHttpError,
  DaemonTooOldError,
  type AgentWelcome,
  type Run,
  type Session,
  type SessionMessage,
} from '@animaos/sdk';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { CompanionSetupProps } from './components/onboarding/CompanionSetup';
import { BOOTSTRAP_POLL_MS } from './hooks/useDaemonBootstrap';
import {
  chatCapabilitiesApi,
  communityBundlesOwnerApi,
  daemon,
  mcpOwnerApi,
  systemApi,
  type DaemonSnapshot,
} from './lib/daemon-api';
import {
  idleAgentEvents,
  runEvent,
  runFixture,
  scriptedAgentEvents,
  snapshotEvent,
} from './test/live';
import { sessionFixture } from './test/sessions';
import { statusFixture } from './test/system';
import { deferred, snapshot } from './test/view-harness';
import { ViewHarness } from './ViewHarness';

/** Setup itself has its own tests; here it only hands over an agent. */
const setup = vi.hoisted(() => ({
  finish: null as null | ((snapshot: unknown) => void),
}));
vi.mock('./components/onboarding/CompanionSetup', () => ({
  CompanionSetup: ({ onCreated }: CompanionSetupProps) => {
    setup.finish = onCreated as (snapshot: unknown) => void;
    return <p>Setup</p>;
  },
}));

const HELLO = 'Hi, I’m Nova. What should I call you?';

let agents: DaemonSnapshot[];
let messages: SessionMessage[];
let runs: Run[];
let session: Session;
let welcome: ReturnType<typeof vi.spyOn<typeof daemon, 'welcomeAgent'>>;

/** What setup's own create answers: the owner's permission choice is saved. */
function created(id = 'agent-main', name = 'Nova'): DaemonSnapshot {
  const made = snapshot(id, name, Date.now());
  made.state.config.permissionMode = 'balanced';
  return made;
}

const greetingRun = (overrides: Partial<Run> = {}) =>
  runFixture('run_hello', {
    sessionId: 'chat:main',
    sourceRef: 'welcome',
    input: { text: '', attachmentIds: [], skill: null },
    status: 'running',
    startedAtMs: 1,
    ...overrides,
  });

function message(
  id: string,
  role: SessionMessage['role'],
  text: string,
  runId: string,
): SessionMessage {
  return {
    id,
    role,
    text,
    attachments: [],
    metadata: { runId },
    createdAtMs: Date.now(),
  };
}

const greeting = () => message('hello', 'assistant', HELLO, 'run_hello');

function finishGreeting() {
  runs = [
    greetingRun({
      status: 'completed',
      finishedAtMs: 2,
      replyMessageId: 'hello',
    }),
  ];
  messages = [greeting()];
}

const firstChats = () =>
  JSON.parse(localStorage.getItem('anima.firstChat') ?? 'null') as {
    chats: Record<string, unknown>;
  } | null;

beforeEach(() => {
  agents = [];
  messages = [];
  runs = [];
  session = sessionFixture('chat:main', {
    title: 'Main chat',
    mainChat: true,
  });
  vi.spyOn(daemon, 'health').mockResolvedValue({ status: 'ok' });
  vi.spyOn(daemon, 'listAgents').mockImplementation(async () => ({ agents }));
  vi.spyOn(daemon, 'listAgentSummaries').mockImplementation(
    async () => agents as never,
  );
  vi.spyOn(daemon, 'listProviders').mockResolvedValue({ providers: [] });
  vi.spyOn(daemon, 'getWorkspace').mockResolvedValue({
    configured: true,
    workspace: null,
    defaultRoot: '/w',
  } as never);
  vi.spyOn(daemon, 'status').mockResolvedValue(statusFixture());
  vi.spyOn(daemon, 'ensureMainSession').mockImplementation(async (agentId) => ({
    ...session,
    agentId,
  }));
  vi.spyOn(daemon, 'getSession').mockImplementation(async (agentId) => ({
    ...session,
    agentId,
  }));
  vi.spyOn(daemon, 'listSessions').mockImplementation(async (agentId) => ({
    sessions: [{ ...session, agentId }],
    nextCursor: null,
  }));
  vi.spyOn(daemon, 'updateSession').mockImplementation(async () => session);
  vi.spyOn(daemon, 'sessionMessages').mockImplementation(async () => ({
    messages,
    nextBefore: null,
  }));
  vi.spyOn(daemon, 'sessionRuns').mockImplementation(async () => runs);
  welcome = vi
    .spyOn(daemon, 'welcomeAgent')
    .mockImplementation(async (): Promise<AgentWelcome> => {
      runs = [greetingRun()];
      return { status: 'started', sessionId: 'chat:main', runId: 'run_hello' };
    });
  vi.spyOn(systemApi, 'status').mockResolvedValue({
    supervised: false,
    version: '1',
  });
  vi.spyOn(daemon, 'listConnectors').mockResolvedValue({ connectors: [] });
  vi.spyOn(chatCapabilitiesApi, 'get').mockImplementation(
    () => new Promise(() => {}),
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
  vi.spyOn(daemon, 'listFacts').mockResolvedValue([]);
  vi.spyOn(daemon, 'listLearningReviews').mockResolvedValue([]);
  vi.spyOn(daemon.interactions, 'list').mockResolvedValue([]);
  vi.spyOn(daemon.chatResults, 'list').mockResolvedValue({
    clearGeneration: 0,
    results: [],
  });
  vi.spyOn(daemon.images, 'list').mockImplementation(
    () => new Promise(() => {}),
  );
  idleAgentEvents();
});

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
  vi.restoreAllMocks();
});

async function finishSetup(agent: DaemonSnapshot = created()) {
  render(<ViewHarness />);
  await screen.findByText('Setup');
  agents = [agent];
  act(() => setup.finish!(agent));
}

/** The same address and saved choices in a new page. */
async function reload() {
  cleanup();
  render(<ViewHarness />);
  await screen.findByRole('button', { name: /, menu$/ });
}

const ordinaryChat = async () => {
  await screen.findByRole('group', { name: 'Conversation starters' });
  expect(screen.getByText(/^Good (morning|afternoon|evening)/)).toBeVisible();
  expect(screen.queryByRole('alert')).toBeNull();
};

const nothingOffered = () => {
  expect(
    screen.queryByRole('group', { name: 'Conversation starters' }),
  ).toBeNull();
  expect(screen.queryByText(/^Good (morning|afternoon|evening)/)).toBeNull();
};

const noOwnerBubble = () =>
  expect(document.querySelectorAll('.chat-turn.is-user')).toHaveLength(0);

it('asks a new agent once, shows it working, then the greeting with offers', async () => {
  const events = scriptedAgentEvents();
  window.history.replaceState(null, '', '/#/models');
  await finishSetup();
  // Nothing of the empty chat flashes before the greeting is known.
  nothingOffered();
  await waitFor(() => expect(window.location.hash).toBe('#/s/chat%3Amain'));
  await screen.findByRole('region', { name: 'Nova is replying' });
  nothingOffered();
  noOwnerBubble();
  expect(screen.getByRole('textbox', { name: /message/i })).toBeEnabled();
  expect(
    screen.queryByRole('list', { name: 'Optional next steps' }),
  ).toBeNull();

  finishGreeting();
  await waitFor(() => expect(events.streams).toHaveLength(1));
  events.streams[0].push(
    snapshotEvent([], 1),
    runEvent('run.completed', runs[0], 2),
  );
  expect(await screen.findByText(HELLO)).toBeVisible();
  expect(screen.getByText('Nova replied.')).toBeInTheDocument();
  const offers = await screen.findByRole('list', {
    name: 'Optional next steps',
  });
  expect(offers).toHaveTextContent('Reach me on Telegram');
  expect(offers).toHaveTextContent('Make it yours');
  nothingOffered();
  noOwnerBubble();
  expect(welcome).toHaveBeenCalledTimes(1);
  expect(welcome).toHaveBeenCalledWith('agent-main');
});

it('greets when a poll lists the new agent before setup hands it over', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  render(<ViewHarness />);
  await screen.findByText('Setup');
  agents = [created()];
  await act(async () => vi.advanceTimersByTimeAsync(BOOTSTRAP_POLL_MS));
  await waitFor(() => expect(welcome).toHaveBeenCalledTimes(1));
});

it('does not greet an agent brought back with a saved workspace', async () => {
  // The daemon rebuilds it from anima.yaml: no messages and a new creation
  // time, but no permission choice.
  await finishSetup(snapshot('agent-main', 'Nova', Date.now()));
  await ordinaryChat();
  expect(welcome).not.toHaveBeenCalled();
  expect(firstChats()).toBeNull();
});

it('shows an existing owner nothing new', async () => {
  agents = [created()];
  messages = [
    message('old-1', 'assistant', 'Welcome back.', 'run_old'),
    message('old-2', 'user', 'Thanks', 'run_old2'),
  ];
  render(<ViewHarness />);
  expect(await screen.findByText('Welcome back.')).toBeVisible();
  await act(async () => {});
  expect(
    screen.queryByRole('list', { name: 'Optional next steps' }),
  ).toBeNull();
  expect(welcome).not.toHaveBeenCalled();
});

it('does not take an agent for new when the first connection failed', async () => {
  vi.mocked(daemon.listAgents).mockRejectedValueOnce(new Error('offline'));
  agents = [created()];
  render(<ViewHarness />);
  await userEvent
    .setup()
    .click(await screen.findByRole('button', { name: 'Retry connection' }));
  await ordinaryChat();
  expect(welcome).not.toHaveBeenCalled();
});

it.each([
  ['an older daemon', new DaemonTooOldError('agent-main', 'welcome')],
  ['a refusal', new DaemonHttpError(500, { error: 'No model' })],
])('falls back to the ordinary empty chat with %s', async (_with, error) => {
  welcome.mockRejectedValue(error);
  await finishSetup();
  await ordinaryChat();
  await reload();
  await ordinaryChat();
  expect(welcome).toHaveBeenCalledTimes(1);
});

it.each(['failed', 'cancelled', 'interrupted'] as const)(
  'falls back quietly when the greeting %s',
  async (status) => {
    const events = scriptedAgentEvents();
    await finishSetup();
    await screen.findByRole('region', { name: 'Nova is replying' });
    runs = [
      greetingRun({
        status,
        finishedAtMs: 2,
        error: status === 'failed' ? { code: 'model', message: 'boom' } : null,
      } as Partial<Run>),
    ];
    await waitFor(() => expect(events.streams).toHaveLength(1));
    events.streams[0].push(
      snapshotEvent([], 1),
      runEvent(`run.${status}` as 'run.failed', runs[0], 2),
    );
    await ordinaryChat();
    expect(screen.queryByText(/boom|Retry/)).toBeNull();
    noOwnerBubble();
    expect(welcome).toHaveBeenCalledTimes(1);
    expect(firstChats()).toBeNull();
  },
);

it('falls back when the daemon no longer knows the greeting', async () => {
  localStorage.setItem(
    'anima.firstChat',
    JSON.stringify({
      closed: [],
      chats: { 'agent-main': { stage: 'writing', runId: 'run_gone' } },
    }),
  );
  agents = [created()];
  render(<ViewHarness />);
  await ordinaryChat();
  expect(welcome).not.toHaveBeenCalled();
});

it('keeps one greeting through a reload while it is written', async () => {
  await finishSetup();
  await screen.findByRole('region', { name: 'Nova is replying' });
  await reload();
  await screen.findByRole('region', { name: 'Nova is replying' });
  nothingOffered();
  finishGreeting();
  await reload();
  expect(await screen.findByText(HELLO)).toBeVisible();
  await screen.findByRole('list', { name: 'Optional next steps' });
  expect(welcome).toHaveBeenCalledTimes(1);
});

it('asks again after a reload that cut the request off', async () => {
  const request = deferred<AgentWelcome>();
  welcome.mockReturnValueOnce(request.promise);
  await finishSetup();
  await waitFor(() => expect(welcome).toHaveBeenCalledTimes(1));
  // A page being left sees its requests fail.
  await act(async () =>
    request.reject(new DaemonConnectionError('', new TypeError('aborted'))),
  );
  await ordinaryChat();
  expect(welcome).toHaveBeenCalledTimes(1);

  await reload();
  await screen.findByRole('region', { name: 'Nova is replying' });
  expect(welcome).toHaveBeenCalledTimes(2);
});

it('keeps a dismissed offer away and ends the offers with the third message', async () => {
  await finishSetup();
  finishGreeting();
  await reload();
  const user = userEvent.setup();
  await screen.findByRole('list', { name: 'Optional next steps' });
  await user.click(
    screen.getByRole('button', { name: 'Dismiss Reach me on Telegram' }),
  );
  messages = [
    greeting(),
    message('u1', 'user', 'Call me Sam', 'run_1'),
    message('u2', 'user', 'Plan my week', 'run_2'),
  ];
  await reload();
  const offers = await screen.findByRole('list', {
    name: 'Optional next steps',
  });
  expect(offers).not.toHaveTextContent('Telegram');
  expect(offers).toHaveTextContent('Make it yours');

  messages = [...messages, message('u3', 'user', 'Thanks', 'run_3')];
  await reload();
  await screen.findByText('Thanks');
  await waitFor(() =>
    expect(
      screen.queryByRole('list', { name: 'Optional next steps' }),
    ).toBeNull(),
  );
  // It is over for good, even if the chat gets short again.
  messages = [greeting()];
  await reload();
  await screen.findByText(HELLO);
  expect(
    screen.queryByRole('list', { name: 'Optional next steps' }),
  ).toBeNull();
});

it('opens Telegram settings from its offer, and the profile page once', async () => {
  await finishSetup();
  finishGreeting();
  await reload();
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole('button', { name: 'Set up Telegram' }),
  );
  expect(window.location.hash).toBe('#/connections/telegram');
  await user.click(screen.getByRole('button', { name: 'Close settings' }));
  await user.click(
    await screen.findByRole('button', { name: 'Open profile settings' }),
  );
  expect(window.location.hash).toBe('#/you');
  await user.click(screen.getByRole('button', { name: 'Close settings' }));
  await screen.findByRole('button', { name: 'Set up Telegram' });
  expect(
    screen.queryByRole('button', { name: 'Open profile settings' }),
  ).toBeNull();
});

it('queues what the owner sends while the agent greets', async () => {
  await finishSetup();
  await screen.findByRole('region', { name: 'Nova is replying' });
  const start = vi
    .spyOn(daemon, 'startRun')
    .mockImplementation(async (agentId, sessionId, input) => ({
      run: runFixture('run_1', {
        agentId,
        sessionId,
        createdAtMs: Date.now(),
        input: { text: input.text, attachmentIds: [], skill: null },
      }),
    }));
  const user = userEvent.setup();
  const box = screen.getByRole('textbox', { name: /message/i });
  await user.type(box, 'Hello there');
  expect(screen.queryByRole('button', { name: /steer/i })).toBeNull();
  await user.keyboard('{Enter}');
  await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
  expect(start.mock.calls[0][2]).toMatchObject({ text: 'Hello there' });
  expect(start.mock.calls[0][2].mode ?? 'queue').toBe('queue');
  expect(await screen.findByText('Hello there')).toBeVisible();
  expect(document.querySelectorAll('.chat-turn.is-user')).toHaveLength(1);
});

it('greets an agent added later in its own main chat, and not the first one', async () => {
  agents = [created()];
  messages = [message('old-1', 'assistant', 'Welcome back.', 'run_old')];
  window.history.replaceState(null, '', '/#/agents');
  render(<ViewHarness />);
  await userEvent
    .setup()
    .click(await screen.findByRole('button', { name: /new agent/i }));
  await screen.findByText('Setup');
  expect(welcome).not.toHaveBeenCalled();

  const second = created('agent-two', 'Echo');
  agents = [...agents, second];
  messages = [];
  act(() => setup.finish!(second));
  await screen.findByRole('textbox', { name: 'Message Echo' });
  await waitFor(() => expect(welcome).toHaveBeenCalledTimes(1));
  expect(welcome).toHaveBeenCalledWith('agent-two');
  nothingOffered();
  await waitFor(() =>
    expect(firstChats()?.chats).toEqual({
      'agent-two': { stage: 'writing', runId: 'run_hello' },
    }),
  );
});
