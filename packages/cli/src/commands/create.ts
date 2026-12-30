import { Command } from 'commander';
import * as clack from '@clack/prompts';
import pc from 'picocolors';
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { dump } from 'js-yaml';
import type { AgentDefinition, WorkspaceFile } from '../agency/types.js';
import {
  agentSlug,
  renderWorkspaceBrief,
  renderAgentProfile,
} from '../agency/diagram.js';
import {
  DETERMINISTIC_PROVIDER,
  PROVIDER_HELP_TEXT,
  defaultModel,
  REMOTE_PROVIDER_IDS,
  hasProviderApiKey,
  normalizeProvider,
  providerKeyEnvNames,
  providerRequiresApiKey,
} from '../provider-config.js';

export type CreateKind = 'agent';

export interface CreateOptions {
  kind?: string;
  provider?: string;
  model?: string;
  description?: string;
  apiKey?: string;
  system?: string;
}

interface CreateTarget {
  kind?: CreateKind;
  nameArg?: string;
  error?: string;
}

interface WrittenWorkspace {
  dirName: string;
  agentCount: number;
}


function cancelAndExit(): never {
  clack.cancel('Cancelled.');
  process.exit(0);
}

export function resolveCreateTarget(
  kindOrName: string | undefined,
  nameArg: string | undefined,
  kindOption: string | undefined
): CreateTarget {
  const kind = (kindOption ?? kindOrName)?.trim().toLowerCase();

  if (kind === 'agency') {
    return {
      error:
        'Agency generation was removed. Create a single agent with "animaos create agent <name>", or write anima.yaml by hand.',
    };
  }

  if (kindOption && kind !== 'agent') {
    return { error: `Unknown create kind "${kindOption}". Use "agent".` };
  }

  if (kind === 'agent') {
    // `--kind agent my-name` puts the name in the first positional slot.
    return { kind: 'agent', nameArg: kindOption ? nameArg ?? kindOrName : nameArg };
  }

  if (kindOrName) {
    return {
      error: `Unknown create kind "${kindOrName}". Use "animaos create agent <name>".`,
    };
  }

  return { kind: 'agent' };
}

export function resolveCreateProvider(
  provider: string | undefined,
  apiKey?: string
): string {
  const explicitProvider = normalizeProvider(provider);
  if (explicitProvider) return explicitProvider;

  const configuredProvider = REMOTE_PROVIDER_IDS.find(
    (candidate) => providerRequiresApiKey(candidate) && hasProviderApiKey(candidate, apiKey)
  );

  return configuredProvider ?? DETERMINISTIC_PROVIDER;
}

export function getCreateProviderIssue(provider: string | undefined): string | undefined {
  const normalizedProvider = normalizeProvider(provider);
  if (
    !normalizedProvider ||
    normalizedProvider === DETERMINISTIC_PROVIDER ||
    REMOTE_PROVIDER_IDS.includes(normalizedProvider)
  ) {
    return undefined;
  }

  return `Unknown provider "${provider}". ${PROVIDER_HELP_TEXT}`;
}

function workspaceSlug(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');

  return slug || 'anima-workspace';
}

function inferAgentTopics(description: string): string[] {
  const topics = description
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 3)
    .filter(
      (word) => !['agent', 'build', 'create', 'that', 'this', 'with'].includes(word)
    );

  return [...new Set(topics)].slice(0, 5);
}

export function buildSingleAgentConfig(input: {
  name: string;
  description: string;
  provider: string;
  model: string;
  system?: string;
}): WorkspaceFile {
  const description = input.description.trim();
  const system =
    input.system?.trim() ||
    `You are ${input.name}. ${description}. Be direct, preserve useful context, and challenge assumptions when a better path is visible.`;

  return {
    name: input.name,
    description,
    mission: description,
    values: [
      'Keep context useful',
      'Prefer concrete next steps',
      'Challenge weak assumptions',
    ],
    model: input.model,
    provider: input.provider,
    agents: [
      {
      name: input.name,
      bio: description,
      lore: 'Created as a single-agent workspace with animaos create agent.',
      adjectives: ['focused', 'curious', 'direct'],
      topics: inferAgentTopics(description),
      knowledge: [`Primary mandate: ${description}`],
      style: 'Clear, practical, and concise. Calls out uncertainty instead of hiding it.',
      system,
      model: input.model,
      tools: [],
      },
    ],
  };
}

function writeWorkspace(
  config: WorkspaceFile,
  allAgentDefs: AgentDefinition[]
): WrittenWorkspace {
  const dirName = workspaceSlug(config.name);
  const dirPath = join(process.cwd(), dirName);

  if (!existsSync(dirPath)) {
    mkdirSync(dirPath, { recursive: true });
  }

  writeFileSync(
    join(dirPath, 'anima.yaml'),
    dump(config, { lineWidth: 120, noRefs: true })
  );

  writeFileSync(join(dirPath, 'README.md'), renderWorkspaceBrief(config));

  const agentsRoot = join(dirPath, 'agents');
  mkdirSync(agentsRoot, { recursive: true });

  for (const agent of allAgentDefs) {
    const slug = agentSlug(agent.name);
    const agentDir = join(agentsRoot, slug);
    mkdirSync(join(agentDir, 'assets'), { recursive: true });
    mkdirSync(join(agentDir, 'memory'), { recursive: true });
    writeFileSync(join(agentDir, 'profile.md'), renderAgentProfile(agent, config.name));
    writeFileSync(join(agentDir, 'assets', '.gitkeep'), '');
    writeFileSync(join(agentDir, 'memory', '.gitkeep'), '');
  }

  return {
    dirName,
    agentCount: allAgentDefs.length,
  };
}

function logWorkspaceResult(workspace: WrittenWorkspace) {
  clack.log.success(`Agent saved to ${pc.green(workspace.dirName + '/')}`);
  clack.log.message(
    `  ${pc.dim('•')} ${pc.green('anima.yaml')}     ${pc.dim('- runtime config')}\n` +
      `  ${pc.dim('•')} ${pc.green('README.md')}      ${pc.dim(
        '- mission, values, agents'
      )}\n` +
      `  ${pc.dim('•')} ${pc.green('agents/')}        ${pc.dim(
        '- personnel folders (' + workspace.agentCount + ')'
      )}`
  );
  clack.outro(
    `Launch with: ${pc.cyan(`cd ${workspace.dirName} && animaos launch "your task"`)}`
  );
}

async function promptRequiredText(input: {
  message: string;
  placeholder: string;
  initialValue?: string;
}): Promise<string> {
  const value = await clack.text({
    message: input.message,
    placeholder: input.placeholder,
    initialValue: input.initialValue,
    validate: (candidate) => {
      if (!candidate?.trim()) return 'Required';
      return undefined;
    },
  });

  if (clack.isCancel(value)) cancelAndExit();
  return String(value).trim();
}

function logResolvedProvider(provider: string, explicitProvider: string | undefined) {
  if (explicitProvider) return;

  if (provider === DETERMINISTIC_PROVIDER) {
    clack.log.info(
      `No API key detected in this shell. Creating an offline ${DETERMINISTIC_PROVIDER} workspace.`
    );
    return;
  }

  clack.log.info(`Detected "${provider}" in this shell. Check the daemon connection with animaos models.`);
}

async function runCreateAgent(nameArg: string | undefined, opts: CreateOptions) {
  const name =
    nameArg ??
    (await promptRequiredText({
      message: 'Agent name:',
      placeholder: 'research-agent',
    }));
  const description =
    opts.description && opts.description.trim()
      ? opts.description.trim()
      : await promptRequiredText({
          message: 'What should this agent do?',
          placeholder: 'Research medical literature and summarize risks clearly',
        });
  const provider = resolveCreateProvider(opts.provider, opts.apiKey);
  logResolvedProvider(provider, opts.provider);

  if (
    normalizeProvider(opts.provider) &&
    providerRequiresApiKey(provider) &&
    !hasProviderApiKey(provider, opts.apiKey)
  ) {
    clack.log.warn(
      `Before launching, check the "${provider}" connection with animaos models. Connect in Settings or configure ${
        providerKeyEnvNames(provider).join(', ') || 'provider credentials'
      } in the daemon environment.`
    );
  }

  const selectedModel = opts.model?.trim() || defaultModel(provider);
  if (!selectedModel && !process.stdin.isTTY) {
    clack.log.error(`Choose a model with --model for ${provider}. Check the available IDs with animaos models ${provider}.`);
    process.exitCode = 1;
    return;
  }
  const model = selectedModel || await promptRequiredText({
    message: `Which model should ${provider} use?`,
    placeholder: 'Exact model ID from animaos models ' + provider,
  });
  const config = buildSingleAgentConfig({
    name,
    description,
    provider,
    model,
    system: opts.system,
  });
  const workspace = writeWorkspace(config, config.agents);
  logWorkspaceResult(workspace);
}

export async function executeCreateCommand(
  kindOrName: string | undefined,
  nameArg: string | undefined,
  opts: CreateOptions
): Promise<void> {
  clack.intro(pc.bgCyan(pc.black(' animaos ')));

  const target = resolveCreateTarget(kindOrName, nameArg, opts.kind);
  if (target.error) {
    clack.log.error(target.error);
    process.exit(1);
  }

  const providerIssue = getCreateProviderIssue(opts.provider);
  if (providerIssue) {
    clack.log.error(providerIssue);
    process.exit(1);
  }

  await runCreateAgent(target.nameArg, opts);
}

export const createCommand = new Command('create')
  .description('Create a new single-agent workspace')
  .argument('[kind]', 'What to create (agent)')
  .argument('[name]', 'Agent name')
  .option('--kind <kind>', 'What to create: agent')
  .option('-p, --provider <provider>', PROVIDER_HELP_TEXT)
  .option('-m, --model <model>', 'Model ID to record in the workspace')
  .option('-d, --description <description>', 'Agent description')
  .option('--api-key <key>', 'Detection only. Does not connect the daemon.')
  .option('--system <prompt>', 'System prompt')
  .action(
    (kindOrName: string | undefined, nameArg: string | undefined, opts: CreateOptions) =>
      executeCreateCommand(kindOrName, nameArg, opts)
  );
