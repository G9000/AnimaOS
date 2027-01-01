import { Command, Option } from 'commander';
import type { Interface } from 'node:readline';
import {
  DAEMON_HEALTH_UNAVAILABLE_MESSAGE,
  DAEMON_RECOVERED_MESSAGE,
  describeDaemonWarningTransition,
  formatDaemonUnreachableWarning,
  type AgentConfig,
  type SwarmConfig,
  type TaskResult,
} from '@animaos/sdk';
import {
  formAgency,
  loadWorkspace,
  workspaceExists,
} from '../agency/loader.js';
import {
  loadSeedMemories,
  resolveAgentIds,
  seedDaemonMemories,
  type AgentSeedMemories,
} from '../agency/seed-memory.js';
import { createCliDaemonClient, type CliDaemonClient } from '../client.js';
import type { AgencyConfig, AgentDefinition } from '../agency/types.js';
import { appendLaunchHistory, type LaunchRecord } from './launch-history.js';
import {
  extractResultText,
  getErrorMessage,
  requireDaemonCredentials,
  toRuntimeTaskResult,
} from './utils.js';

export interface LaunchOptions {
  dir: string;
  apiKey?: string;
  /** The agent that coordinates this launch only; default the first agent. */
  lead?: string;
  strategy?: string;
  /** Supervisor only: how many members the lead may run at once. */
  maxParallelDelegations?: number;
}

type LaunchDaemonClient = Pick<CliDaemonClient, 'swarms'> &
  Partial<Pick<CliDaemonClient, 'health'>> & {
    agents?: Pick<CliDaemonClient['agents'], 'get' | 'listSummaries'>;
    memories?: Pick<CliDaemonClient['memories'], 'create'>;
  };

interface LaunchDeps {
  client?: LaunchDaemonClient;
  createReadline?: () => Pick<Interface, 'question' | 'close'>;
}

interface DaemonToolDescriptor {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

interface DaemonPluginDescriptor {
  name: string;
  description: string;
}

interface ResolvedDaemonTools {
  descriptors: DaemonToolDescriptor[];
  unsupportedToolNames: string[];
}

type DaemonAgentConfig = Omit<AgentConfig, 'tools' | 'plugins'> & {
  tools?: DaemonToolDescriptor[];
  plugins?: DaemonPluginDescriptor[];
};

interface DaemonSwarmConfig extends Omit<SwarmConfig, 'manager' | 'workers'> {
  manager: DaemonAgentConfig;
  workers: DaemonAgentConfig[];
}

type DaemonSwarmSnapshot = Awaited<
  ReturnType<CliDaemonClient['swarms']['create']>
>;

const DEFAULT_DAEMON_TOOL_NAMES = ['memory_search', 'recent_memories'] as const;

const DAEMON_MEMORY_PLUGIN: DaemonPluginDescriptor = {
  name: 'memory',
  description: 'Built-in daemon memory context and reflection support.',
};

const DAEMON_TOOL_ALIASES = new Map<string, string>([
  ['memory_recent', 'recent_memories'],
]);

function plainTextLaunchHelp(hasHealth: boolean): string {
  return hasHealth
    ? 'Commands: /help show available commands · /health recheck daemon connectivity · exit quit'
    : 'Commands: /help show available commands · exit quit';
}

function daemonObjectToolParameters(
  properties: Record<string, unknown>,
  required: string[] = [],
): Record<string, unknown> {
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
  };
}

const DAEMON_TOOL_DESCRIPTOR_MAP = new Map<string, DaemonToolDescriptor>([
  [
    'memory_search',
    {
      name: 'memory_search',
      description: 'Search agent memory for relevant facts and prior work.',
      parameters: daemonObjectToolParameters(
        {
          query: { type: 'string' },
          limit: { type: 'number' },
        },
        ['query'],
      ),
    },
  ],
  [
    'memory_add',
    {
      name: 'memory_add',
      description: 'Store a new memory entry for the current agent.',
      parameters: daemonObjectToolParameters(
        {
          content: { type: 'string' },
          type: { type: 'string' },
          importance: { type: 'number' },
        },
        ['content'],
      ),
    },
  ],
  [
    'recent_memories',
    {
      name: 'recent_memories',
      description: "List the current agent's recent memories.",
      parameters: daemonObjectToolParameters({
        limit: { type: 'number' },
      }),
    },
  ],
  [
    'web_fetch',
    {
      name: 'web_fetch',
      description:
        'Fetch the content of a URL and return text or JSON with HTML stripped for readability.',
      parameters: daemonObjectToolParameters(
        {
          url: { type: 'string' },
          max_length: { type: 'number' },
        },
        ['url'],
      ),
    },
  ],
  [
    'get_current_time',
    {
      name: 'get_current_time',
      description: 'Get the current UTC date and time.',
      parameters: daemonObjectToolParameters({}),
    },
  ],
  [
    'calculate',
    {
      name: 'calculate',
      description: 'Evaluate a math expression and return the numeric result.',
      parameters: daemonObjectToolParameters(
        {
          expression: { type: 'string' },
        },
        ['expression'],
      ),
    },
  ],
  [
    'read_file',
    {
      name: 'read_file',
      description: 'Read a file from the workspace and return numbered lines.',
      parameters: daemonObjectToolParameters(
        {
          file_path: { type: 'string' },
          offset: { type: 'number' },
          limit: { type: 'number' },
        },
        ['file_path'],
      ),
    },
  ],
  [
    'list_dir',
    {
      name: 'list_dir',
      description: 'List the files and directories inside a workspace path.',
      parameters: daemonObjectToolParameters(
        {
          path: { type: 'string' },
        },
        ['path'],
      ),
    },
  ],
  [
    'glob',
    {
      name: 'glob',
      description: 'Find workspace files matching a glob pattern.',
      parameters: daemonObjectToolParameters(
        {
          pattern: { type: 'string' },
          path: { type: 'string' },
        },
        ['pattern'],
      ),
    },
  ],
  [
    'grep',
    {
      name: 'grep',
      description: 'Search workspace files for a regex pattern.',
      parameters: daemonObjectToolParameters(
        {
          pattern: { type: 'string' },
          path: { type: 'string' },
          include: { type: 'string' },
        },
        ['pattern'],
      ),
    },
  ],
  [
    'write_file',
    {
      name: 'write_file',
      description:
        'Write content to a workspace file, creating directories as needed.',
      parameters: daemonObjectToolParameters(
        {
          file_path: { type: 'string' },
          content: { type: 'string' },
        },
        ['file_path', 'content'],
      ),
    },
  ],
  [
    'edit_file',
    {
      name: 'edit_file',
      description: 'Edit a workspace file by replacing an exact string match.',
      parameters: daemonObjectToolParameters(
        {
          file_path: { type: 'string' },
          old_string: { type: 'string' },
          new_string: { type: 'string' },
        },
        ['file_path', 'old_string', 'new_string'],
      ),
    },
  ],
  [
    'multi_edit',
    {
      name: 'multi_edit',
      description:
        'Apply multiple exact string edits to a workspace file atomically.',
      parameters: daemonObjectToolParameters(
        {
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
        ['file_path', 'edits'],
      ),
    },
  ],
  [
    'todo_write',
    {
      name: 'todo_write',
      description:
        'Create or update a structured task list for tracking multi-step work.',
      parameters: daemonObjectToolParameters(
        {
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
        ['todos'],
      ),
    },
  ],
  [
    'todo_read',
    {
      name: 'todo_read',
      description: 'Read the current todo list to check progress.',
      parameters: daemonObjectToolParameters({}),
    },
  ],
  [
    'bash',
    {
      name: 'bash',
      description:
        'Execute a shell command inside the workspace and return its output.',
      parameters: daemonObjectToolParameters(
        {
          command: { type: 'string' },
          timeout: { type: 'number' },
          cwd: { type: 'string' },
        },
        ['command'],
      ),
    },
  ],
  [
    'bg_start',
    {
      name: 'bg_start',
      description: 'Start a long-running shell command in the background.',
      parameters: daemonObjectToolParameters(
        {
          command: { type: 'string' },
          cwd: { type: 'string' },
        },
        ['command'],
      ),
    },
  ],
  [
    'bg_output',
    {
      name: 'bg_output',
      description: 'Read incremental or full output from a background process.',
      parameters: daemonObjectToolParameters(
        {
          id: { type: 'string' },
          all: { type: 'boolean' },
        },
        ['id'],
      ),
    },
  ],
  [
    'bg_stop',
    {
      name: 'bg_stop',
      description:
        'Stop a background process and remove it from the process list.',
      parameters: daemonObjectToolParameters(
        {
          id: { type: 'string' },
        },
        ['id'],
      ),
    },
  ],
  [
    'bg_list',
    {
      name: 'bg_list',
      description: 'List the known background processes and their status.',
      parameters: daemonObjectToolParameters({}),
    },
  ],
]);

function daemonToolName(toolName: string): string {
  return DAEMON_TOOL_ALIASES.get(toolName) ?? toolName;
}

function formatUnsupportedDaemonToolWarning(
  agentName: string,
  unsupportedToolNames: string[],
): string {
  return (
    `Ignoring unregistered tool slug(s) for agent "${agentName}": ` +
    `${unsupportedToolNames.join(', ')}. ` +
    'Launch binds only daemon-registered tools; other anima.yaml tool entries remain declarative.'
  );
}

function daemonToolsForAgent(agent: AgentDefinition): ResolvedDaemonTools {
  const supportedToolNames = new Set<string>(DEFAULT_DAEMON_TOOL_NAMES);
  const unsupportedTools: string[] = [];

  for (const rawToolName of agent.tools ?? []) {
    const toolName = rawToolName.trim();
    if (!toolName) {
      continue;
    }

    const normalizedToolName = daemonToolName(toolName);
    if (DAEMON_TOOL_DESCRIPTOR_MAP.has(normalizedToolName)) {
      supportedToolNames.add(normalizedToolName);
      continue;
    }

    unsupportedTools.push(toolName);
  }

  const builtinDescriptors = Array.from(supportedToolNames, (toolName) => {
    const descriptor = DAEMON_TOOL_DESCRIPTOR_MAP.get(toolName);
    if (!descriptor) {
      throw new Error(`missing daemon tool descriptor for ${toolName}`);
    }

    return {
      name: descriptor.name,
      description: descriptor.description,
      parameters: descriptor.parameters,
    };
  });

  return {
    descriptors: builtinDescriptors,
    unsupportedToolNames: unsupportedTools,
  };
}

function createDaemonSwarmSession(
  client: LaunchDaemonClient,
  agency: AgencyConfig,
  onAfterCreate?: (swarm: DaemonSwarmSnapshot) => Promise<void>,
): {
  getSwarm: () => Promise<DaemonSwarmSnapshot>;
  invalidate: () => void;
} {
  let { swarmConfig, warnings } = buildDaemonSwarmConfig(agency);
  reportDaemonToolWarnings(warnings);
  let swarmPromise: Promise<DaemonSwarmSnapshot> | undefined;

  return {
    getSwarm() {
      if (!swarmPromise) {
        swarmPromise = client.swarms
          .create(swarmConfig as unknown as SwarmConfig)
          .then(async (swarm) => {
            if (onAfterCreate) {
              await onAfterCreate(swarm);
            }
            return swarm;
          })
          .catch((error: unknown) => {
            swarmPromise = undefined;
            throw error;
          });
      }

      return swarmPromise;
    },
    invalidate() {
      ({ swarmConfig, warnings } = buildDaemonSwarmConfig(agency));
      reportDaemonToolWarnings(warnings);
      swarmPromise = undefined;
    },
  };
}

async function applySeedMemories(
  client: LaunchDaemonClient,
  swarm: DaemonSwarmSnapshot,
  seeds: AgentSeedMemories[],
): Promise<{ created: number; errors: string[] } | undefined> {
  if (seeds.length === 0) return undefined;
  if (!client.agents || !client.memories) return undefined;

  const agentIds = swarm.agentIds ?? [];
  const idsByName = await resolveAgentIds(agentIds, (id) =>
    client.agents!.get(id),
  );

  return seedDaemonMemories(seeds, idsByName, (body) =>
    client.memories!.create(body),
  );
}

function reportSeedResult(
  result: { created: number; errors: string[] } | undefined,
): void {
  if (!result) return;
  if (result.created > 0) {
    console.log(
      `Seeded ${result.created} memories from agents/<slug>/memory/seed.json`,
    );
  }
  for (const err of result.errors) {
    console.error('Warning:', err);
  }
}

function reportDaemonToolWarnings(warnings: string[]): void {
  for (const warning of warnings) {
    console.error('Warning:', warning);
  }
}

async function getDaemonPreflightWarning(
  client: Partial<Pick<CliDaemonClient, 'health'>>,
): Promise<string | undefined> {
  if (!client.health) {
    return undefined;
  }

  try {
    await client.health();
    return undefined;
  } catch (error) {
    return formatDaemonUnreachableWarning(getErrorMessage(error));
  }
}

function printPlainTextDaemonWarning(warning: string) {
  console.error('Warning:', warning);
}

function printPlainTextDaemonRecovery() {
  console.log(DAEMON_RECOVERED_MESSAGE);
}

function printPlainTextDaemonHealthy() {
  const transition = describeDaemonWarningTransition(null, null, 'manual');
  if (transition.message) {
    console.log(transition.message);
  }
}

function printPlainTextDaemonHealthUnavailable() {
  console.log(DAEMON_HEALTH_UNAVAILABLE_MESSAGE);
}

function printPlainTextLaunchHelp(hasHealth: boolean) {
  console.log(plainTextLaunchHelp(hasHealth));
}

function agentDefToDaemonConfig(
  agent: AgentDefinition,
  defaultModel: string,
  provider: string,
): { config: DaemonAgentConfig; warnings: string[] } {
  const { descriptors, unsupportedToolNames } = daemonToolsForAgent(agent);

  return {
    config: {
      name: agent.name,
      bio: agent.bio,
      lore: agent.lore,
      adjectives: agent.adjectives,
      topics: agent.topics,
      knowledge: agent.knowledge,
      style: agent.style,
      model: agent.model ?? defaultModel,
      provider,
      system: agent.system,
      tools: descriptors,
      plugins: [DAEMON_MEMORY_PLUGIN],
    },
    warnings:
      unsupportedToolNames.length > 0
        ? [formatUnsupportedDaemonToolWarning(agent.name, unsupportedToolNames)]
        : [],
  };
}

function buildDaemonSwarmConfig(agency: AgencyConfig): {
  swarmConfig: DaemonSwarmConfig;
  warnings: string[];
} {
  const configureAgent = (agent: AgentDefinition) => {
    const provider = agent.provider?.trim() || agency.provider;
    return agentDefToDaemonConfig(agent, agency.model, provider);
  };
  const manager = configureAgent(agency.lead);
  const workers = agency.members.map(configureAgent);

  return {
    swarmConfig: {
      strategy: agency.strategy,
      ...(agency.maxParallelDelegations
        ? { maxParallelDelegations: agency.maxParallelDelegations }
        : {}),
      manager: manager.config,
      workers: workers.map((worker) => worker.config),
    },
    warnings: [
      ...manager.warnings,
      ...workers.flatMap((worker) => worker.warnings),
    ],
  };
}

function resultText(result: TaskResult): string {
  if (result.status !== 'success') {
    return `Error: ${result.error}`;
  }

  return extractResultText(result) ?? JSON.stringify(result.data);
}

function historyEntry(task: string, result: TaskResult): LaunchRecord {
  return {
    id: `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    timestamp: Date.now(),
    task,
    result: resultText(result),
    isError: result.status !== 'success',
  };
}

function printLaunchResult(result: TaskResult, setExitCodeOnError = false) {
  console.log('\n--- Result ---');
  if (result.status === 'success') {
    console.log(resultText(result));
  } else {
    console.error('Error:', result.error);
    if (setExitCodeOnError) {
      process.exitCode = 1;
    }
  }
  console.log(`\nDuration: ${result.durationMs}ms`);
}

async function executeDaemonLaunchCommand(
  task: string | undefined,
  opts: LaunchOptions,
  agency: AgencyConfig,
  deps: LaunchDeps,
): Promise<void> {
  try {
    const client = deps.client ?? createCliDaemonClient();
    const seeds = loadSeedMemories(opts.dir, [agency.lead, ...agency.members]);
    const swarmSession = createDaemonSwarmSession(
      client,
      agency,
      async (swarm) => {
        const result = await applySeedMemories(client, swarm, seeds);
        reportSeedResult(result);
      },
    );
    let daemonWarning = await getDaemonPreflightWarning(client);

    if (!task) {
      const { createInterface } = await import('node:readline');
      const rl =
        deps.createReadline?.() ??
        createInterface({
          input: process.stdin,
          output: process.stdout,
        });

      console.log(
        `${agency.name} — temporary agency led by ${agency.lead.name} — ${agency.strategy} strategy — ${agency.model}`,
      );
      if (daemonWarning) {
        printPlainTextDaemonWarning(daemonWarning);
      }
      console.log(
        client.health
          ? 'Type "exit" to quit. Type "/health" to recheck daemon connectivity.\n'
          : 'Type "exit" to quit.\n',
      );

      await new Promise<void>((resolve) => {
        const prompt = () => {
          rl.question('task > ', async (input) => {
            const trimmed = input.trim();
            if (!trimmed || trimmed === 'exit') {
              console.log('Bye.');
              rl.close();
              resolve();
              return;
            }

            if (trimmed === '/health') {
              if (!client.health) {
                printPlainTextDaemonHealthUnavailable();
              } else {
                const nextWarning = await getDaemonPreflightWarning(client);
                const transition = describeDaemonWarningTransition(
                  daemonWarning,
                  nextWarning,
                  'manual',
                );
                if (transition.message) {
                  if (nextWarning) {
                    printPlainTextDaemonWarning(nextWarning);
                  } else if (transition.recovered) {
                    printPlainTextDaemonRecovery();
                  } else {
                    printPlainTextDaemonHealthy();
                  }
                }
                daemonWarning = nextWarning;
              }

              console.log();
              prompt();
              return;
            }

            if (trimmed === '/help') {
              printPlainTextLaunchHelp(Boolean(client.health));
              console.log();
              prompt();
              return;
            }

            try {
              const swarm = await swarmSession.getSwarm();
              const execution = await client.swarms
                .run(swarm.id, {
                  text: trimmed,
                })
                .then((response) => ({
                  ...response,
                  result: toRuntimeTaskResult(response.result),
                }));
              if (daemonWarning) {
                printPlainTextDaemonRecovery();
                daemonWarning = undefined;
              }
              appendLaunchHistory(
                opts.dir,
                historyEntry(trimmed, execution.result),
              );
              printLaunchResult(execution.result);
            } catch (error) {
              swarmSession.invalidate();
              console.error('Error:', getErrorMessage(error));
              const nextWarning = await getDaemonPreflightWarning(client);
              if (nextWarning && nextWarning !== daemonWarning) {
                printPlainTextDaemonWarning(nextWarning);
              }
              daemonWarning = nextWarning;
            }

            console.log();
            prompt();
          });
        };

        prompt();
      });
      return;
    }

    if (daemonWarning) {
      printPlainTextDaemonWarning(daemonWarning);
    }
    const swarm = await swarmSession.getSwarm();
    console.log(
      `Forming a temporary agency in "${agency.name}", led by ${agency.lead.name} for this task (strategy "${agency.strategy}", model ${agency.model})...\n`,
    );
    const execution = await client.swarms
      .run(swarm.id, { text: task })
      .then((response) => ({
        ...response,
        result: toRuntimeTaskResult(response.result),
      }));
    if (daemonWarning) {
      printPlainTextDaemonRecovery();
      daemonWarning = undefined;
    }
    appendLaunchHistory(opts.dir, historyEntry(task, execution.result));
    printLaunchResult(execution.result, true);
  } catch (error) {
    console.error('Error:', getErrorMessage(error));
    process.exitCode = 1;
  }
}

export async function executeLaunchCommand(
  task: string | undefined,
  opts: LaunchOptions,
  deps: LaunchDeps = {},
): Promise<void> {
  if (!workspaceExists(opts.dir)) {
    console.error(
      `Error: No anima.yaml found in "${opts.dir}". Run "animaos create" first.`,
    );
    process.exitCode = 1;
    return;
  }

  let agency: AgencyConfig;
  try {
    requireDaemonCredentials(opts.apiKey);
    agency = formAgency(loadWorkspace(opts.dir), {
      lead: opts.lead,
      strategy: opts.strategy,
      maxParallelDelegations: opts.maxParallelDelegations,
    });
  } catch (error) {
    console.error('Error:', getErrorMessage(error));
    process.exitCode = 1;
    return;
  }

  await executeDaemonLaunchCommand(task, opts, agency, deps);
}

export const launchCommand = new Command('launch')
  .description(
    'Form a temporary agency from the agents in anima.yaml for one task; it dissolves when the launch ends',
  )
  .argument('[task]', 'The task to execute (omit to type tasks one by one)')
  .option('-d, --dir <dir>', 'Directory containing anima.yaml', '.')
  .option(
    '--api-key <key>',
    'Unsupported for daemon runs. Connect the provider in Settings.',
  )
  .addOption(
    new Option('--no-tui', 'No effect; older scripts still pass it').hideHelp(),
  )
  .option(
    '--lead <name>',
    'Agent that coordinates this launch only (default: the first agent)',
  )
  .option(
    '-s, --strategy <strategy>',
    'How the team works: supervisor, dynamic or round-robin',
    'supervisor',
  )
  .option(
    '--max-parallel <n>',
    'Supervisor only: members the lead may run at once',
    (value: string) => Number.parseInt(value, 10),
  )
  .action(
    (
      task: string | undefined,
      opts: LaunchOptions & { maxParallel?: number },
    ) =>
      executeLaunchCommand(task, {
        ...opts,
        maxParallelDelegations: opts.maxParallel,
      }),
  );
