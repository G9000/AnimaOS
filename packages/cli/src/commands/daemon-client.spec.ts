import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import {
  REMOTE_PROVIDER_IDS,
  providerKeyEnvNames,
} from '../provider-config.js';

const mockDaemonClient = {
  providerCatalog: { list: vi.fn() },
  agents: {
    create: vi.fn(),
    run: vi.fn(),
    list: vi.fn(),
    get: vi.fn(),
    recentMemories: vi.fn(),
  },
  swarms: {
    create: vi.fn(),
    run: vi.fn(),
    get: vi.fn(),
    subscribe: vi.fn(),
  },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
} as any;

vi.mock('../client.js', () => ({
  DaemonHttpError: class DaemonHttpError extends Error {
    constructor(
      public readonly status: number,
      public readonly body: unknown,
    ) {
      super(
        typeof body === 'object' &&
          body !== null &&
          'error' in body &&
          typeof body.error === 'string'
          ? body.error
          : `Daemon request failed with status ${status}`,
      );
    }
  },
  createCliDaemonClient: vi.fn(() => mockDaemonClient),
}));

vi.mock('./create.js', () => ({
  createCommand: new Command('create'),
}));

vi.mock('./launch.js', () => ({
  launchCommand: new Command('launch'),
}));

describe('CLI daemon-backed command cutover', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDaemonClient.providerCatalog.list.mockReset();
    mockDaemonClient.agents.create.mockReset();
    mockDaemonClient.agents.run.mockReset();
    mockDaemonClient.agents.list.mockReset();
    mockDaemonClient.swarms.create.mockReset();
    mockDaemonClient.swarms.run.mockReset();
    process.exitCode = undefined;
    // Developer shells and .env files often export real provider keys.
    for (const provider of REMOTE_PROVIDER_IDS) {
      for (const envName of providerKeyEnvNames(provider)) {
        vi.stubEnv(envName, '');
      }
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    process.exitCode = undefined;
  });

  it('run command delegates task execution to the daemon client', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'private-value');
    vi.stubEnv('OPENAI_BASE_URL', 'https://private.example/v1');
    mockDaemonClient.agents.create.mockResolvedValue({
      state: {
        id: 'agent-1',
        name: 'task-agent',
        status: 'idle',
        config: {
          name: 'task-agent',
          model: 'gpt-4o-mini',
        },
        tokenUsage: {
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
        },
        createdAt: Date.now(),
      },
      messageCount: 0,
      eventCount: 1,
      lastTask: null,
    });
    mockDaemonClient.agents.run.mockResolvedValue({
      agent: {
        state: {
          id: 'agent-1',
          name: 'task-agent',
          status: 'completed',
          config: {
            name: 'task-agent',
            model: 'gpt-4o-mini',
          },
          tokenUsage: {
            promptTokens: 20,
            completionTokens: 22,
            totalTokens: 42,
          },
          createdAt: Date.now(),
        },
        messageCount: 2,
        eventCount: 8,
        lastTask: null,
      },
      result: {
        status: 'success',
        data: { text: 'daemon handled task' },
        durationMs: 12,
      },
    });

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { executeRunCommand } = await import('./run.js');

    await executeRunCommand('Ship the daemon cutover', {
      model: 'gpt-4o-mini',
      provider: 'openai',
      name: 'task-agent',
      tui: false,
    });

    expect(mockDaemonClient.agents.create).toHaveBeenCalledWith({
      model: 'gpt-4o-mini',
      name: 'task-agent',
      permissionMode: 'operate',
      provider: 'openai',
      system:
        'You are a helpful task agent. Use tools when needed. Be concise.',
    });
    expect(mockDaemonClient.agents.run).toHaveBeenCalledWith('agent-1', {
      text: 'Ship the daemon cutover',
    });
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('web console'));
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('parses the real run CLI path without passing the commander instance as the daemon client', async () => {
    mockDaemonClient.agents.create.mockResolvedValue({
      state: {
        id: 'agent-parse-1',
        name: 'task-agent',
        status: 'idle',
        config: {
          name: 'task-agent',
          model: 'gpt-4o-mini',
        },
        tokenUsage: {
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
        },
        createdAt: Date.now(),
      },
      messageCount: 0,
      eventCount: 1,
      lastTask: null,
    });
    mockDaemonClient.agents.run.mockResolvedValue({
      agent: {
        state: {
          id: 'agent-parse-1',
          name: 'task-agent',
          status: 'completed',
          config: {
            name: 'task-agent',
            model: 'gpt-4o-mini',
          },
          tokenUsage: {
            promptTokens: 1,
            completionTokens: 1,
            totalTokens: 2,
          },
          createdAt: Date.now(),
        },
        messageCount: 2,
        eventCount: 8,
        lastTask: null,
      },
      result: {
        status: 'success',
        data: { text: 'parsed daemon path' },
        durationMs: 5,
      },
    });

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { buildProgram } = await import('../index.js');

    await buildProgram().parseAsync(['node', 'animaos', 'run', 'Parsed task'], {
      from: 'node',
    });

    expect(mockDaemonClient.agents.create).toHaveBeenCalledOnce();
    expect(mockDaemonClient.agents.run).toHaveBeenCalledWith('agent-parse-1', {
      text: 'Parsed task',
    });
    expect(logSpy).toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('runs the only served local model with its exact ID when no model was passed', async () => {
    mockDaemonClient.providerCatalog.list.mockResolvedValueOnce({
      providers: [
        { id: 'vllm', state: 'ready', models: [{ id: 'Org/Served-Chat' }] },
      ],
    });
    mockDaemonClient.agents.create.mockResolvedValueOnce({
      state: { id: 'local' },
    });
    mockDaemonClient.agents.run.mockResolvedValueOnce({
      agent: { state: { tokenUsage: { totalTokens: 4 } } },
      result: { status: 'success', data: { text: 'ok' }, durationMs: 1 },
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { buildProgram } = await import('../index.js');
    await buildProgram().parseAsync([
      'node',
      'animaos',
      'run',
      'Hi',
      '-p',
      'vllm',
      '--no-tui',
    ]);
    expect(mockDaemonClient.agents.create).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'Org/Served-Chat', provider: 'vllm' }),
    );
    expect(mockDaemonClient.agents.run).toHaveBeenCalledWith('local', {
      text: 'Hi',
    });
    expect(process.exitCode).toBeUndefined();
  });

  it('never guesses a plan model, a partial local result or one of several aliases', async () => {
    const { executeChatCommand } = await import('./chat.js');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const provider of ['chatgpt', 'anthropic']) {
      await executeChatCommand(
        { name: 'Chat', provider },
        { client: mockDaemonClient },
      );
    }
    expect(mockDaemonClient.providerCatalog.list).not.toHaveBeenCalled();
    for (const row of [
      { state: 'ready', models: [{ id: 'a' }, { id: 'b' }] },
      { state: 'ready', models: [{ id: 'a' }], truncated: true },
      { state: 'stale', models: [{ id: 'a' }] },
    ]) {
      mockDaemonClient.providerCatalog.list.mockResolvedValueOnce({
        providers: [{ id: 'ollama', ...row }],
      });
      await executeChatCommand(
        { name: 'Chat', provider: 'ollama' },
        { client: mockDaemonClient },
      );
    }
    expect(mockDaemonClient.agents.create).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(5);
    expect(error).toHaveBeenCalledWith(
      'Error:',
      expect.stringContaining('--model'),
    );
    expect(process.exitCode).toBe(1);
  });

  it('parses swarm-mode run requests through the daemon swarm client', async () => {
    mockDaemonClient.swarms.create.mockResolvedValue({
      id: 'swarm-1',
      strategy: 'round-robin',
      agents: [],
      tokenUsage: {
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
      },
      createdAt: Date.now(),
    });
    mockDaemonClient.swarms.run.mockResolvedValue({
      swarm: {
        id: 'swarm-1',
        strategy: 'round-robin',
        agents: [],
        tokenUsage: {
          promptTokens: 3,
          completionTokens: 4,
          totalTokens: 7,
        },
        createdAt: Date.now(),
      },
      result: {
        status: 'success',
        data: { text: 'swarm daemon path' },
        durationMs: 9,
      },
    });

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { buildProgram } = await import('../index.js');

    await buildProgram().parseAsync(
      [
        'node',
        'animaos',
        'run',
        'Coordinate this task',
        '--strategy',
        'round-robin',
      ],
      {
        from: 'node',
      },
    );

    expect(mockDaemonClient.swarms.create).toHaveBeenCalledWith({
      strategy: 'round-robin',
      manager: {
        name: 'manager',
        model: 'gpt-4o-mini',
        provider: 'openai',
        system:
          'You are a task manager. Break complex tasks into subtasks and delegate to workers. Synthesize results into a final answer.',
      },
      workers: [
        {
          name: 'worker',
          model: 'gpt-4o-mini',
          provider: 'openai',
          system:
            'You are a helpful worker agent. Complete the assigned task concisely and accurately.',
        },
      ],
    });
    expect(mockDaemonClient.swarms.run).toHaveBeenCalledWith('swarm-1', {
      text: 'Coordinate this task',
    });
    expect(logSpy).toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('reports daemon failures without throwing from the run command', async () => {
    mockDaemonClient.agents.create.mockResolvedValue({
      state: {
        id: 'agent-err-1',
        name: 'task-agent',
        status: 'idle',
        config: {
          name: 'task-agent',
          model: 'gpt-4o-mini',
        },
        tokenUsage: {
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
        },
        createdAt: Date.now(),
      },
      messageCount: 0,
      eventCount: 1,
      lastTask: null,
    });
    mockDaemonClient.agents.run.mockRejectedValue(
      new Error('daemon unavailable'),
    );

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { executeRunCommand } = await import('./run.js');

    await expect(
      executeRunCommand('Fail the daemon path', {
        model: 'gpt-4o-mini',
        provider: 'openai',
        name: 'task-agent',
        tui: false,
      }),
    ).resolves.toBeUndefined();

    expect(errorSpy).toHaveBeenCalledWith('Error:', 'daemon unavailable');
    expect(process.exitCode).toBe(1);
  });

  it('rejects a one-off provider key before creating an agent or swarm', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { executeRunCommand } = await import('./run.js');
    for (const strategy of [undefined, 'supervisor'] as const) {
      await executeRunCommand('Check my plan', {
        provider: 'openai',
        model: 'gpt-4o-mini',
        name: 'task-agent',
        apiKey: 'private-value',
        tui: false,
        strategy,
      });
    }
    expect(mockDaemonClient.agents.create).not.toHaveBeenCalled();
    expect(mockDaemonClient.swarms.create).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(
      'Error:',
      expect.stringContaining('daemon'),
    );
    expect(JSON.stringify(error.mock.calls)).not.toContain('private-value');
    expect(process.exitCode).toBe(1);
  });

  it('chat uses a single daemon-backed agent session without forcing a provider', async () => {
    mockDaemonClient.agents.create.mockResolvedValue({
      state: {
        id: 'agent-chat-1',
        name: 'task-agent',
        status: 'idle',
      },
    });
    mockDaemonClient.agents.run.mockResolvedValue({
      result: {
        status: 'success',
        data: { text: 'daemon reply' },
        durationMs: 8,
      },
    });

    const readline = {
      question: vi.fn(),
      close: vi.fn(),
    };
    const inputs = ['hello daemon', 'exit'];
    readline.question.mockImplementation(
      (_prompt: string, callback: (input: string) => void) => {
        callback(inputs.shift() ?? 'exit');
      },
    );

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { executeChatCommand } = await import('./chat.js');

    await executeChatCommand(
      {
        model: 'gpt-4o-mini',
        name: 'task-agent',
      },
      {
        client: mockDaemonClient,
        createReadline: () => readline,
      },
    );

    expect(mockDaemonClient.agents.create).toHaveBeenCalledWith({
      model: 'gpt-4o-mini',
      name: 'task-agent',
      permissionMode: 'operate',
      provider: 'openai',
      settings: undefined,
      system:
        'You are a helpful task agent. Use tools when needed. Be concise.',
    });
    expect(mockDaemonClient.agents.run).toHaveBeenCalledWith('agent-chat-1', {
      text: 'hello daemon',
    });
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('web console'));
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('rejects a one-off chat key before creating a session', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { executeChatCommand } = await import('./chat.js');
    await executeChatCommand(
      {
        model: 'served/model',
        name: 'task-agent',
        provider: 'vllm',
        apiKey: 'private-value',
      },
      { client: mockDaemonClient },
    );
    expect(mockDaemonClient.agents.create).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(
      'Error:',
      expect.stringContaining('daemon'),
    );
    expect(JSON.stringify(error.mock.calls)).not.toContain('private-value');
    expect(process.exitCode).toBe(1);
  });

  it('reports daemon setup failures without throwing from chat', async () => {
    mockDaemonClient.agents.create.mockRejectedValue(
      new Error('daemon unavailable'),
    );

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { executeChatCommand } = await import('./chat.js');

    await expect(
      executeChatCommand(
        {
          model: 'gpt-4o-mini',
          name: 'task-agent',
        },
        {
          client: mockDaemonClient,
        },
      ),
    ).resolves.toBeUndefined();

    expect(errorSpy).toHaveBeenCalledWith('Error:', 'daemon unavailable');
    expect(process.exitCode).toBe(1);
  });

  it('agents list reads daemon-backed agent snapshots', async () => {
    mockDaemonClient.agents.list.mockResolvedValue([
      {
        state: {
          id: 'agent-1',
          name: 'planner',
          status: 'idle',
          config: {
            name: 'planner',
            model: 'gpt-4o-mini',
          },
          tokenUsage: {
            promptTokens: 0,
            completionTokens: 0,
            totalTokens: 0,
          },
          createdAt: Date.now(),
        },
        messageCount: 0,
        eventCount: 1,
        lastTask: null,
      },
    ]);

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { executeAgentsListCommand } = await import('./agents.js');

    await executeAgentsListCommand();

    expect(mockDaemonClient.agents.list).toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalled();
  });

  it('reports daemon failures without throwing from the agents list command', async () => {
    mockDaemonClient.agents.list.mockRejectedValue(
      new Error('daemon unavailable'),
    );

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { buildProgram } = await import('../index.js');

    await expect(
      buildProgram().parseAsync(['node', 'animaos', 'agents', 'list'], {
        from: 'node',
      }),
    ).resolves.toBeInstanceOf(Command);

    expect(errorSpy).toHaveBeenCalledWith('Error:', 'daemon unavailable');
    expect(process.exitCode).toBe(1);
  });
});
