import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { executeLaunchCommand } from './launch.js';
import { LAUNCH_HISTORY_FILENAME } from './launch-history.js';

const DEFAULT_AGENCY_YAML = [
  'name: Launch Test Agency',
  'description: daemon launch fixture',
  'model: gpt-5.4',
  'provider: openai',
  'agents:',
  '  - name: manager',
  '    bio: Coordinate work',
  '    system: Orchestrate the workers',
  '  - name: worker-a',
  '    bio: Execute tasks',
  '    system: Complete the assigned work',
].join('\n');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mockSwarms(overrides: Record<string, any> = {}): any {
  return {
    create: vi.fn(),
    run: vi.fn(),
    get: vi.fn(),
    subscribe: vi.fn(),
    ...overrides,
  };
}

function createAgencyDir(agencyYaml = DEFAULT_AGENCY_YAML): string {
  const dir = mkdtempSync(join(tmpdir(), 'animaos-launch-'));
  writeFileSync(join(dir, 'anima.yaml'), agencyYaml);
  return dir;
}

function readHistory(dir: string) {
  return JSON.parse(
    readFileSync(join(dir, LAUNCH_HISTORY_FILENAME), 'utf-8'),
  ) as Array<{
    task: string;
    result: string;
    isError: boolean;
  }>;
}

describe('launch command', () => {
  let agencyDir: string;

  beforeEach(() => {
    agencyDir = createAgencyDir();
    process.exitCode = undefined;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(agencyDir, { recursive: true, force: true });
    process.exitCode = undefined;
  });

  it('keeps environment keys out of per-agent model settings', async () => {
    writeFileSync(
      join(agencyDir, 'anima.yaml'),
      JSON.stringify({
        name: 'Mixed team',
        provider: 'openai',
        model: 'default-model',
        agents: [
          {
            name: 'Manager',
            bio: 'Lead',
            system: 'Coordinate',
            provider: 'anthropic',
            model: 'lead-model',
          },
          { name: 'Legacy', bio: 'Work', system: 'Work' },
          {
            name: 'Override',
            bio: 'Work',
            system: 'Work',
            provider: 'google',
            model: 'worker-model',
          },
        ],
      }),
    );
    vi.stubEnv('OPENAI_API_KEY', 'openai-env');
    vi.stubEnv('ANTHROPIC_API_KEY', 'anthropic-env');
    vi.stubEnv('GOOGLE_API_KEY', 'google-env');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const client = {
      swarms: mockSwarms({
        create: vi.fn().mockResolvedValue({ id: 'mixed' }),
        run: vi
          .fn()
          .mockResolvedValue({ result: { status: 'success', durationMs: 1 } }),
      }),
    };
    await executeLaunchCommand('Work', { dir: agencyDir }, { client });
    expect(client.swarms.create).toHaveBeenCalledWith(
      expect.objectContaining({
        manager: expect.objectContaining({
          provider: 'anthropic',
          model: 'lead-model',
        }),
        workers: [
          expect.objectContaining({
            provider: 'openai',
            model: 'default-model',
          }),
          expect.objectContaining({
            provider: 'google',
            model: 'worker-model',
          }),
        ],
      }),
    );
    expect(JSON.stringify(client.swarms.create.mock.calls)).not.toMatch(
      /apiKey|anthropic-env|google-env|openai-env/,
    );
  });

  it('creates and runs a daemon swarm for single-shot plain-text launch', async () => {
    const client = {
      swarms: mockSwarms({
        create: vi.fn().mockResolvedValue({ id: 'swarm-1' }),
        run: vi.fn().mockResolvedValue({
          result: {
            status: 'success',
            data: { text: 'daemon launch result' },
            durationMs: 12,
          },
        }),
      }),
    };

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await executeLaunchCommand(
      'Ship the patch',
      {
        dir: agencyDir,
      },
      { client },
    );

    expect(client.swarms.create).toHaveBeenCalledWith(
      expect.objectContaining({
        strategy: 'supervisor',
        manager: expect.objectContaining({
          name: 'manager',
          model: 'gpt-5.4',
          plugins: [expect.objectContaining({ name: 'memory' })],
          provider: 'openai',
          system: 'Orchestrate the workers',
          tools: expect.arrayContaining([
            expect.objectContaining({ name: 'memory_search' }),
            expect.objectContaining({ name: 'recent_memories' }),
          ]),
        }),
        workers: expect.arrayContaining([
          expect.objectContaining({
            name: 'worker-a',
            model: 'gpt-5.4',
            provider: 'openai',
            system: 'Complete the assigned work',
          }),
        ]),
      }),
    );
    expect(client.swarms.run).toHaveBeenCalledWith('swarm-1', {
      text: 'Ship the patch',
    });
    expect(readHistory(agencyDir)).toEqual([
      expect.objectContaining({
        task: 'Ship the patch',
        result: 'daemon launch result',
        isError: false,
      }),
    ]);
    expect(logSpy).toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('prints daemon warning and recovery messages for single-shot plain-text launch', async () => {
    const client = {
      health: vi.fn().mockRejectedValue(new Error('daemon unavailable')),
      swarms: mockSwarms({
        create: vi.fn().mockResolvedValue({ id: 'swarm-1' }),
        run: vi.fn().mockResolvedValue({
          result: {
            status: 'success',
            data: { text: 'daemon launch result' },
            durationMs: 12,
          },
        }),
      }),
    };

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await executeLaunchCommand(
      'Ship the patch',
      {
        dir: agencyDir,
      },
      { client },
    );

    expect(errorSpy).toHaveBeenCalledWith(
      'Warning:',
      'daemon unavailable. Launch tasks will fail until the daemon is reachable.',
    );
    expect(logSpy).toHaveBeenCalledWith(
      'Daemon reachable again. Launch tasks can run.',
    );
  });

  it('maps supported launch tools into daemon tool descriptors', async () => {
    rmSync(agencyDir, { recursive: true, force: true });
    agencyDir = createAgencyDir(
      [
        'name: Launch Test Agency',
        'description: daemon launch fixture',
        'model: gpt-5.4',
        'provider: openai',
        'agents:',
        '  - name: manager',
        '    bio: Coordinate work',
        '    system: Orchestrate the workers',
        '    tools:',
        '      - memory_recent',
        '      - memory_add',
        '  - name: worker-a',
        '    bio: Execute tasks',
        '    system: Complete the assigned work',
      ].join('\n'),
    );

    const client = {
      swarms: mockSwarms({
        create: vi.fn().mockResolvedValue({ id: 'swarm-1' }),
        run: vi.fn().mockResolvedValue({
          result: {
            status: 'success',
            data: { text: 'daemon launch result' },
            durationMs: 12,
          },
        }),
      }),
    };

    await executeLaunchCommand(
      'Ship the patch',
      {
        dir: agencyDir,
      },
      { client },
    );

    expect(client.swarms.create).toHaveBeenCalledWith(
      expect.objectContaining({
        manager: expect.objectContaining({
          tools: expect.arrayContaining([
            expect.objectContaining({ name: 'memory_search' }),
            expect.objectContaining({ name: 'recent_memories' }),
            expect.objectContaining({ name: 'memory_add' }),
          ]),
        }),
      }),
    );

    const createdSwarm = client.swarms.create.mock.calls[0]?.[0];
    const managerTools = createdSwarm?.manager?.tools ?? [];
    const memorySearch = managerTools.find(
      (tool: { name: string }) => tool.name === 'memory_search',
    );
    const memoryAdd = managerTools.find(
      (tool: { name: string }) => tool.name === 'memory_add',
    );

    expect(memorySearch?.parameters).toEqual({
      type: 'object',
      properties: {
        query: { type: 'string' },
        limit: { type: 'number' },
      },
      required: ['query'],
    });
    expect(memoryAdd?.parameters).toEqual({
      type: 'object',
      properties: {
        content: { type: 'string' },
        type: { type: 'string' },
        importance: { type: 'number' },
      },
      required: ['content'],
    });
  });

  it('maps web_fetch into a daemon tool descriptor', async () => {
    rmSync(agencyDir, { recursive: true, force: true });
    agencyDir = createAgencyDir(
      [
        'name: Launch Test Agency',
        'description: daemon launch fixture',
        'model: gpt-5.4',
        'provider: openai',
        'agents:',
        '  - name: manager',
        '    bio: Coordinate work',
        '    system: Orchestrate the workers',
        '    tools:',
        '      - web_fetch',
        '  - name: worker-a',
        '    bio: Execute tasks',
        '    system: Complete the assigned work',
      ].join('\n'),
    );

    const client = {
      swarms: mockSwarms({
        create: vi.fn().mockResolvedValue({ id: 'swarm-1' }),
        run: vi.fn().mockResolvedValue({
          result: {
            status: 'success',
            data: { text: 'daemon launch result' },
            durationMs: 12,
          },
        }),
      }),
    };

    await executeLaunchCommand(
      'Inspect otter travel trends',
      {
        dir: agencyDir,
      },
      { client },
    );

    const createdSwarm = client.swarms.create.mock.calls[0]?.[0];
    const webFetch = createdSwarm?.manager?.tools?.find(
      (tool: { name: string }) => tool.name === 'web_fetch',
    );

    expect(webFetch).toEqual(
      expect.objectContaining({
        name: 'web_fetch',
        parameters: {
          type: 'object',
          properties: {
            url: { type: 'string' },
            max_length: { type: 'number' },
          },
          required: ['url'],
        },
      }),
    );
  });

  it('maps calculate and get_current_time into daemon tool descriptors', async () => {
    rmSync(agencyDir, { recursive: true, force: true });
    agencyDir = createAgencyDir(
      [
        'name: Launch Test Agency',
        'description: daemon launch fixture',
        'model: gpt-5.4',
        'provider: openai',
        'agents:',
        '  - name: manager',
        '    bio: Coordinate work',
        '    system: Orchestrate the workers',
        '    tools:',
        '      - calculate',
        '      - get_current_time',
        '  - name: worker-a',
        '    bio: Execute tasks',
        '    system: Complete the assigned work',
      ].join('\n'),
    );

    const client = {
      swarms: mockSwarms({
        create: vi.fn().mockResolvedValue({ id: 'swarm-1' }),
        run: vi.fn().mockResolvedValue({
          result: {
            status: 'success',
            data: { text: 'daemon launch result' },
            durationMs: 12,
          },
        }),
      }),
    };

    await executeLaunchCommand(
      'Sanity check utility tools',
      {
        dir: agencyDir,
      },
      { client },
    );

    const createdSwarm = client.swarms.create.mock.calls[0]?.[0];
    const calculate = createdSwarm?.manager?.tools?.find(
      (tool: { name: string }) => tool.name === 'calculate',
    );
    const currentTime = createdSwarm?.manager?.tools?.find(
      (tool: { name: string }) => tool.name === 'get_current_time',
    );

    expect(calculate).toEqual(
      expect.objectContaining({
        name: 'calculate',
        parameters: {
          type: 'object',
          properties: {
            expression: { type: 'string' },
          },
          required: ['expression'],
        },
      }),
    );

    expect(currentTime).toEqual(
      expect.objectContaining({
        name: 'get_current_time',
        parameters: {
          type: 'object',
          properties: {},
        },
      }),
    );
  });

  it('maps read_file and list_dir into daemon tool descriptors', async () => {
    rmSync(agencyDir, { recursive: true, force: true });
    agencyDir = createAgencyDir(
      [
        'name: Launch Test Agency',
        'description: daemon launch fixture',
        'model: gpt-5.4',
        'provider: openai',
        'agents:',
        '  - name: manager',
        '    bio: Coordinate work',
        '    system: Orchestrate the workers',
        '    tools:',
        '      - read_file',
        '      - list_dir',
        '  - name: worker-a',
        '    bio: Execute tasks',
        '    system: Complete the assigned work',
      ].join('\n'),
    );

    const client = {
      swarms: mockSwarms({
        create: vi.fn().mockResolvedValue({ id: 'swarm-1' }),
        run: vi.fn().mockResolvedValue({
          result: {
            status: 'success',
            data: { text: 'daemon launch result' },
            durationMs: 12,
          },
        }),
      }),
    };

    await executeLaunchCommand(
      'Inspect the repo',
      {
        dir: agencyDir,
      },
      { client },
    );

    const createdSwarm = client.swarms.create.mock.calls[0]?.[0];
    const readFile = createdSwarm?.manager?.tools?.find(
      (tool: { name: string }) => tool.name === 'read_file',
    );
    const listDir = createdSwarm?.manager?.tools?.find(
      (tool: { name: string }) => tool.name === 'list_dir',
    );

    expect(readFile).toEqual(
      expect.objectContaining({
        name: 'read_file',
        parameters: {
          type: 'object',
          properties: {
            file_path: { type: 'string' },
            offset: { type: 'number' },
            limit: { type: 'number' },
          },
          required: ['file_path'],
        },
      }),
    );

    expect(listDir).toEqual(
      expect.objectContaining({
        name: 'list_dir',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string' },
          },
          required: ['path'],
        },
      }),
    );
  });

  it('maps glob and grep into daemon tool descriptors', async () => {
    rmSync(agencyDir, { recursive: true, force: true });
    agencyDir = createAgencyDir(
      [
        'name: Launch Test Agency',
        'description: daemon launch fixture',
        'model: gpt-5.4',
        'provider: openai',
        'agents:',
        '  - name: manager',
        '    bio: Coordinate work',
        '    system: Orchestrate the workers',
        '    tools:',
        '      - glob',
        '      - grep',
        '  - name: worker-a',
        '    bio: Execute tasks',
        '    system: Complete the assigned work',
      ].join('\n'),
    );

    const client = {
      swarms: mockSwarms({
        create: vi.fn().mockResolvedValue({ id: 'swarm-1' }),
        run: vi.fn().mockResolvedValue({
          result: {
            status: 'success',
            data: { text: 'daemon launch result' },
            durationMs: 12,
          },
        }),
      }),
    };

    await executeLaunchCommand(
      'Search the repo',
      {
        dir: agencyDir,
      },
      { client },
    );

    const createdSwarm = client.swarms.create.mock.calls[0]?.[0];
    const glob = createdSwarm?.manager?.tools?.find(
      (tool: { name: string }) => tool.name === 'glob',
    );
    const grep = createdSwarm?.manager?.tools?.find(
      (tool: { name: string }) => tool.name === 'grep',
    );

    expect(glob).toEqual(
      expect.objectContaining({
        name: 'glob',
        parameters: {
          type: 'object',
          properties: {
            pattern: { type: 'string' },
            path: { type: 'string' },
          },
          required: ['pattern'],
        },
      }),
    );

    expect(grep).toEqual(
      expect.objectContaining({
        name: 'grep',
        parameters: {
          type: 'object',
          properties: {
            pattern: { type: 'string' },
            path: { type: 'string' },
            include: { type: 'string' },
          },
          required: ['pattern'],
        },
      }),
    );
  });

  it('maps write_file, edit_file, and multi_edit into daemon tool descriptors', async () => {
    rmSync(agencyDir, { recursive: true, force: true });
    agencyDir = createAgencyDir(
      [
        'name: Launch Test Agency',
        'description: daemon launch fixture',
        'model: gpt-5.4',
        'provider: openai',
        'agents:',
        '  - name: manager',
        '    bio: Coordinate work',
        '    system: Orchestrate the workers',
        '    tools:',
        '      - write_file',
        '      - edit_file',
        '      - multi_edit',
        '  - name: worker-a',
        '    bio: Execute tasks',
        '    system: Complete the assigned work',
      ].join('\n'),
    );

    const client = {
      swarms: mockSwarms({
        create: vi.fn().mockResolvedValue({ id: 'swarm-1' }),
        run: vi.fn().mockResolvedValue({
          result: {
            status: 'success',
            data: { text: 'daemon launch result' },
            durationMs: 12,
          },
        }),
      }),
    };

    await executeLaunchCommand(
      'Modify the repo',
      {
        dir: agencyDir,
      },
      { client },
    );

    const createdSwarm = client.swarms.create.mock.calls[0]?.[0];
    const writeFile = createdSwarm?.manager?.tools?.find(
      (tool: { name: string }) => tool.name === 'write_file',
    );
    const editFile = createdSwarm?.manager?.tools?.find(
      (tool: { name: string }) => tool.name === 'edit_file',
    );
    const multiEdit = createdSwarm?.manager?.tools?.find(
      (tool: { name: string }) => tool.name === 'multi_edit',
    );

    expect(writeFile).toEqual(
      expect.objectContaining({
        name: 'write_file',
        parameters: {
          type: 'object',
          properties: {
            file_path: { type: 'string' },
            content: { type: 'string' },
          },
          required: ['file_path', 'content'],
        },
      }),
    );

    expect(editFile).toEqual(
      expect.objectContaining({
        name: 'edit_file',
        parameters: {
          type: 'object',
          properties: {
            file_path: { type: 'string' },
            old_string: { type: 'string' },
            new_string: { type: 'string' },
          },
          required: ['file_path', 'old_string', 'new_string'],
        },
      }),
    );

    expect(multiEdit).toEqual(
      expect.objectContaining({
        name: 'multi_edit',
        parameters: {
          type: 'object',
          properties: {
            file_path: { type: 'string' },
            edits: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  old_string: { type: 'string' },
                  new_string: { type: 'string' },
                },
                required: ['old_string', 'new_string'],
              },
            },
          },
          required: ['file_path', 'edits'],
        },
      }),
    );
  });

  it('maps bash and background process tools into daemon tool descriptors', async () => {
    rmSync(agencyDir, { recursive: true, force: true });
    agencyDir = createAgencyDir(
      [
        'name: Launch Test Agency',
        'description: daemon launch fixture',
        'model: gpt-5.4',
        'provider: openai',
        'agents:',
        '  - name: manager',
        '    bio: Coordinate work',
        '    system: Orchestrate the workers',
        '    tools:',
        '      - bash',
        '      - bg_start',
        '      - bg_output',
        '      - bg_stop',
        '      - bg_list',
        '  - name: worker-a',
        '    bio: Execute tasks',
        '    system: Complete the assigned work',
      ].join('\n'),
    );

    const client = {
      swarms: mockSwarms({
        create: vi.fn().mockResolvedValue({ id: 'swarm-1' }),
        run: vi.fn().mockResolvedValue({
          result: {
            status: 'success',
            data: { text: 'daemon launch result' },
            durationMs: 12,
          },
        }),
      }),
    };

    await executeLaunchCommand(
      'Run and monitor commands',
      {
        dir: agencyDir,
      },
      { client },
    );

    const createdSwarm = client.swarms.create.mock.calls[0]?.[0];
    const bash = createdSwarm?.manager?.tools?.find(
      (tool: { name: string }) => tool.name === 'bash',
    );
    const bgStart = createdSwarm?.manager?.tools?.find(
      (tool: { name: string }) => tool.name === 'bg_start',
    );
    const bgOutput = createdSwarm?.manager?.tools?.find(
      (tool: { name: string }) => tool.name === 'bg_output',
    );
    const bgStop = createdSwarm?.manager?.tools?.find(
      (tool: { name: string }) => tool.name === 'bg_stop',
    );
    const bgList = createdSwarm?.manager?.tools?.find(
      (tool: { name: string }) => tool.name === 'bg_list',
    );

    expect(bash).toEqual(
      expect.objectContaining({
        name: 'bash',
        parameters: {
          type: 'object',
          properties: {
            command: { type: 'string' },
            timeout: { type: 'number' },
            cwd: { type: 'string' },
          },
          required: ['command'],
        },
      }),
    );

    expect(bgStart).toEqual(
      expect.objectContaining({
        name: 'bg_start',
        parameters: {
          type: 'object',
          properties: {
            command: { type: 'string' },
            cwd: { type: 'string' },
          },
          required: ['command'],
        },
      }),
    );

    expect(bgOutput).toEqual(
      expect.objectContaining({
        name: 'bg_output',
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            all: { type: 'boolean' },
          },
          required: ['id'],
        },
      }),
    );

    expect(bgStop).toEqual(
      expect.objectContaining({
        name: 'bg_stop',
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string' },
          },
          required: ['id'],
        },
      }),
    );

    expect(bgList).toEqual(
      expect.objectContaining({
        name: 'bg_list',
        parameters: {
          type: 'object',
          properties: {},
        },
      }),
    );
  });

  it('maps todo tools into daemon tool descriptors', async () => {
    rmSync(agencyDir, { recursive: true, force: true });
    agencyDir = createAgencyDir(
      [
        'name: Launch Test Agency',
        'description: daemon launch fixture',
        'model: gpt-5.4',
        'provider: openai',
        'agents:',
        '  - name: manager',
        '    bio: Coordinate work',
        '    system: Orchestrate the workers',
        '    tools:',
        '      - todo_write',
        '      - todo_read',
        '  - name: worker-a',
        '    bio: Execute tasks',
        '    system: Complete the assigned work',
      ].join('\n'),
    );

    const client = {
      swarms: mockSwarms({
        create: vi.fn().mockResolvedValue({ id: 'swarm-1' }),
        run: vi.fn().mockResolvedValue({
          result: {
            status: 'success',
            data: { text: 'daemon launch result' },
            durationMs: 12,
          },
        }),
      }),
    };

    await executeLaunchCommand(
      'Track progress',
      {
        dir: agencyDir,
      },
      { client },
    );

    const createdSwarm = client.swarms.create.mock.calls[0]?.[0];
    const todoWrite = createdSwarm?.manager?.tools?.find(
      (tool: { name: string }) => tool.name === 'todo_write',
    );
    const todoRead = createdSwarm?.manager?.tools?.find(
      (tool: { name: string }) => tool.name === 'todo_read',
    );

    expect(todoWrite).toEqual(
      expect.objectContaining({
        name: 'todo_write',
        parameters: {
          type: 'object',
          properties: {
            todos: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  content: { type: 'string' },
                  status: {
                    type: 'string',
                    enum: ['pending', 'in_progress', 'completed'],
                  },
                  activeForm: { type: 'string' },
                },
                required: ['content', 'status', 'activeForm'],
              },
            },
          },
          required: ['todos'],
        },
      }),
    );

    expect(todoRead).toEqual(
      expect.objectContaining({
        name: 'todo_read',
        parameters: {
          type: 'object',
          properties: {},
        },
      }),
    );
  });

  it('passes maxParallelDelegations through to the daemon swarm config', async () => {
    rmSync(agencyDir, { recursive: true, force: true });
    agencyDir = createAgencyDir(
      [
        'name: Launch Test Agency',
        'description: daemon launch fixture',
        'model: gpt-5.4',
        'provider: openai',
        'agents:',
        '  - name: manager',
        '    bio: Coordinate work',
        '    system: Orchestrate the workers',
        '  - name: worker-a',
        '    bio: Execute tasks',
        '    system: Complete the assigned work',
      ].join('\n'),
    );

    const client = {
      swarms: mockSwarms({
        create: vi.fn().mockResolvedValue({ id: 'swarm-1' }),
        run: vi.fn().mockResolvedValue({
          result: {
            status: 'success',
            data: { text: 'daemon launch result' },
            durationMs: 12,
          },
        }),
      }),
    };

    await executeLaunchCommand(
      'Ship the patch',
      {
        dir: agencyDir,
        strategy: 'supervisor',
        maxParallelDelegations: 2,
      },
      { client },
    );

    expect(client.swarms.create).toHaveBeenCalledWith(
      expect.objectContaining({
        strategy: 'supervisor',
        maxParallelDelegations: 2,
      }),
    );
  });

  it('warns and continues when launch sees unregistered tool slugs', async () => {
    rmSync(agencyDir, { recursive: true, force: true });
    agencyDir = createAgencyDir(
      [
        'name: Launch Test Agency',
        'description: daemon launch fixture',
        'model: gpt-5.4',
        'provider: openai',
        'agents:',
        '  - name: manager',
        '    bio: Coordinate work',
        '    system: Orchestrate the workers',
        '    tools:',
        '      - strategic_roadmap',
        '  - name: worker-a',
        '    bio: Execute tasks',
        '    system: Complete the assigned work',
      ].join('\n'),
    );

    const client = {
      swarms: mockSwarms({
        create: vi.fn().mockResolvedValue({ id: 'swarm-1' }),
        run: vi.fn().mockResolvedValue({
          result: {
            status: 'success',
            data: { text: 'daemon launch result' },
            durationMs: 12,
          },
        }),
      }),
    };

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await executeLaunchCommand(
      'Ship the patch',
      {
        dir: agencyDir,
      },
      { client },
    );

    expect(client.swarms.create).toHaveBeenCalledWith(
      expect.objectContaining({
        manager: expect.objectContaining({
          tools: expect.arrayContaining([
            expect.objectContaining({ name: 'memory_search' }),
            expect.objectContaining({ name: 'recent_memories' }),
          ]),
        }),
      }),
    );
    expect(errorSpy).toHaveBeenCalledWith(
      'Warning:',
      'Ignoring unregistered tool slug(s) for agent "manager": strategic_roadmap. Launch binds only daemon-registered tools; other anima.yaml tool entries remain declarative.',
    );
    expect(process.exitCode).toBeUndefined();
  });

  it('reuses one daemon swarm across plain-text interactive tasks', async () => {
    const client = {
      swarms: mockSwarms({
        create: vi.fn().mockResolvedValue({ id: 'swarm-1' }),
        run: vi.fn().mockResolvedValue({
          result: {
            status: 'success',
            data: { text: 'interactive daemon result' },
            durationMs: 8,
          },
        }),
      }),
    };
    const inputs = ['First task', 'exit'];
    const readline = {
      question: vi.fn((_: string, callback: (input: string) => void) => {
        callback(inputs.shift() ?? 'exit');
      }),
      close: vi.fn(),
    };

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await executeLaunchCommand(
      undefined,
      {
        dir: agencyDir,
      },
      {
        client,
        createReadline: () => readline as any,
      },
    );

    expect(client.swarms.create).toHaveBeenCalledOnce();
    expect(client.swarms.run).toHaveBeenCalledOnce();
    expect(client.swarms.run).toHaveBeenCalledWith('swarm-1', {
      text: 'First task',
    });
    expect(readline.question).toHaveBeenCalledTimes(2);
    expect(readline.close).toHaveBeenCalledOnce();
    expect(logSpy).toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('prints daemon warning and recovery messages across interactive plain-text tasks', async () => {
    const client = {
      health: vi.fn().mockRejectedValue(new Error('daemon unavailable')),
      swarms: mockSwarms({
        create: vi.fn().mockResolvedValue({ id: 'swarm-1' }),
        run: vi.fn().mockResolvedValue({
          result: {
            status: 'success',
            data: { text: 'interactive daemon result' },
            durationMs: 8,
          },
        }),
      }),
    };
    const inputs = ['First task', 'exit'];
    const readline = {
      question: vi.fn((_: string, callback: (input: string) => void) => {
        callback(inputs.shift() ?? 'exit');
      }),
      close: vi.fn(),
    };

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await executeLaunchCommand(
      undefined,
      {
        dir: agencyDir,
      },
      {
        client,
        createReadline: () => readline as any,
      },
    );

    expect(errorSpy).toHaveBeenCalledWith(
      'Warning:',
      'daemon unavailable. Launch tasks will fail until the daemon is reachable.',
    );
    expect(errorSpy.mock.calls).not.toContainEqual([
      'Error:',
      expect.any(String),
    ]);
    expect(logSpy).toHaveBeenCalledWith(
      'Daemon reachable again. Launch tasks can run.',
    );
  });

  it('reports daemon recovery on demand with /health in interactive plain-text launch', async () => {
    const client = {
      health: vi
        .fn()
        .mockRejectedValueOnce(new Error('daemon unavailable'))
        .mockResolvedValueOnce(undefined),
      swarms: mockSwarms(),
    };
    const inputs = ['/health', 'exit'];
    const readline = {
      question: vi.fn((_: string, callback: (input: string) => void) => {
        callback(inputs.shift() ?? 'exit');
      }),
      close: vi.fn(),
    };

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await executeLaunchCommand(
      undefined,
      {
        dir: agencyDir,
      },
      {
        client,
        createReadline: () => readline as any,
      },
    );

    expect(errorSpy).toHaveBeenCalledWith(
      'Warning:',
      'daemon unavailable. Launch tasks will fail until the daemon is reachable.',
    );
    expect(logSpy).toHaveBeenCalledWith(
      'Type "exit" to quit. Type "/health" to recheck daemon connectivity.\n',
    );
    expect(logSpy).toHaveBeenCalledWith(
      'Daemon reachable again. Launch tasks can run.',
    );
    expect(client.swarms.create).not.toHaveBeenCalled();
    expect(client.swarms.run).not.toHaveBeenCalled();
  });

  it('reports interactive plain-text commands on demand with /help when health is wired', async () => {
    const client = {
      health: vi.fn().mockResolvedValue(undefined),
      swarms: mockSwarms(),
    };
    const inputs = ['/help', 'exit'];
    const readline = {
      question: vi.fn((_: string, callback: (input: string) => void) => {
        callback(inputs.shift() ?? 'exit');
      }),
      close: vi.fn(),
    };

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await executeLaunchCommand(
      undefined,
      {
        dir: agencyDir,
      },
      {
        client,
        createReadline: () => readline as any,
      },
    );

    expect(errorSpy).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledWith(
      'Commands: /help show available commands · /health recheck daemon connectivity · exit quit',
    );
    expect(client.swarms.create).not.toHaveBeenCalled();
    expect(client.swarms.run).not.toHaveBeenCalled();
  });

  it('reports healthy daemon state on demand with /health in interactive plain-text launch', async () => {
    const client = {
      health: vi.fn().mockResolvedValue(undefined),
      swarms: mockSwarms(),
    };
    const inputs = ['/health', 'exit'];
    const readline = {
      question: vi.fn((_: string, callback: (input: string) => void) => {
        callback(inputs.shift() ?? 'exit');
      }),
      close: vi.fn(),
    };

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await executeLaunchCommand(
      undefined,
      {
        dir: agencyDir,
      },
      {
        client,
        createReadline: () => readline as any,
      },
    );

    expect(errorSpy).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledWith(
      'Type "exit" to quit. Type "/health" to recheck daemon connectivity.\n',
    );
    expect(logSpy).toHaveBeenCalledWith(
      'Daemon reachable. Launch tasks can run.',
    );
    expect(client.swarms.create).not.toHaveBeenCalled();
    expect(client.swarms.run).not.toHaveBeenCalled();
  });

  it('reports interactive plain-text commands on demand with /help when health is not wired', async () => {
    const client = {
      swarms: mockSwarms(),
    };
    const inputs = ['/help', 'exit'];
    const readline = {
      question: vi.fn((_: string, callback: (input: string) => void) => {
        callback(inputs.shift() ?? 'exit');
      }),
      close: vi.fn(),
    };

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await executeLaunchCommand(
      undefined,
      {
        dir: agencyDir,
      },
      {
        client,
        createReadline: () => readline as any,
      },
    );

    expect(errorSpy).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledWith(
      'Commands: /help show available commands · exit quit',
    );
    expect(client.swarms.create).not.toHaveBeenCalled();
    expect(client.swarms.run).not.toHaveBeenCalled();
  });

  it('reports unavailable /health checks in interactive plain-text launch when health is not wired', async () => {
    const client = {
      swarms: mockSwarms(),
    };
    const inputs = ['/health', 'exit'];
    const readline = {
      question: vi.fn((_: string, callback: (input: string) => void) => {
        callback(inputs.shift() ?? 'exit');
      }),
      close: vi.fn(),
    };

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await executeLaunchCommand(
      undefined,
      {
        dir: agencyDir,
      },
      {
        client,
        createReadline: () => readline as any,
      },
    );

    expect(errorSpy).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledWith('Type "exit" to quit.\n');
    expect(logSpy).toHaveBeenCalledWith(
      'Daemon health checks unavailable in this session.',
    );
    expect(client.swarms.create).not.toHaveBeenCalled();
    expect(client.swarms.run).not.toHaveBeenCalled();
  });

  it('refuses temporary keys before launching', async () => {
    const client = { swarms: mockSwarms({ create: vi.fn() }) };
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await executeLaunchCommand(
      'Check',
      { dir: agencyDir, apiKey: 'private-value' },
      { client },
    );
    expect(client.swarms.create).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(
      'Error:',
      expect.stringContaining('daemon'),
    );
    expect(JSON.stringify(error.mock.calls)).not.toContain('private-value');
    expect(process.exitCode).toBe(1);
  });
});
