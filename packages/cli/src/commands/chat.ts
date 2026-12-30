import { Command } from 'commander';
import { createInterface, type Interface } from 'node:readline';
import { createCliDaemonClient, type CliDaemonClient } from '../client.js';
import {
  DAEMON_APPROVAL_HINT,
  DAEMON_PROVIDER_HELP,
  SINGLE_AGENT_DEFAULTS,
  getErrorMessage,
  requireDaemonCredentials,
  resolveCommandModel,
} from './utils.js';

export interface ChatOptions {
  provider?: string;
  model?: string;
  name: string;
  apiKey?: string;
}

type ChatClient = Pick<CliDaemonClient, 'agents'> &
  Partial<Pick<CliDaemonClient, 'providerCatalog'>>;

interface ChatDeps {
  client?: ChatClient;
  createReadline?: () => Pick<Interface, 'question' | 'close'>;
}

export async function executeChatCommand(
  opts: ChatOptions,
  deps: ChatDeps = {},
): Promise<void> {
  const provider = opts.provider?.trim() || 'openai';

  let client: ChatClient;
  let model: string;
  let agent: Awaited<
    ReturnType<Pick<CliDaemonClient, 'agents'>['agents']['create']>
  >;

  try {
    requireDaemonCredentials(opts.apiKey);
    client = deps.client ?? createCliDaemonClient();
    model = await resolveCommandModel(
      provider,
      opts.model,
      client.providerCatalog,
    );
    agent = await client.agents.create({
      name: opts.name,
      model,
      provider,
      ...SINGLE_AGENT_DEFAULTS,
    });
  } catch (error) {
    console.error('Error:', getErrorMessage(error));
    process.exitCode = 1;
    return;
  }

  console.log(`AnimaOS Kit - ${opts.name} (${model})`);
  console.log(DAEMON_APPROVAL_HINT);
  console.log('Type "exit" to quit.\n');

  const rl =
    deps.createReadline?.() ??
    createInterface({
      input: process.stdin,
      output: process.stdout,
    });

  await new Promise<void>((resolve) => {
    const prompt = () => {
      rl.question('you > ', async (input) => {
        const trimmed = input.trim();
        if (!trimmed || trimmed === 'exit') {
          console.log('Bye.');
          rl.close();
          resolve();
          return;
        }

        try {
          const result = await client.agents.run(agent.state.id, {
            text: trimmed,
          });

          if (result.result.status === 'success') {
            const text =
              typeof result.result.data === 'object' &&
              result.result.data !== null &&
              'text' in result.result.data
                ? result.result.data.text
                : JSON.stringify(result.result.data);
            console.log(`\nagent > ${text}\n`);
          } else {
            console.log(`\n[error] ${result.result.error}\n`);
          }
        } catch (error) {
          console.log(`\n[error] ${getErrorMessage(error)}\n`);
        }

        prompt();
      });
    };

    prompt();
  });
}

export const chatCommand = new Command('chat')
  .description('Interactive chat with an agent')
  .option('-p, --provider <provider>', DAEMON_PROVIDER_HELP, 'openai')
  .option(
    '-m, --model <model>',
    'Exact model ID from animaos models <provider>',
  )
  .option('-n, --name <name>', 'Agent name', 'task-agent')
  .option(
    '--api-key <key>',
    'Unsupported for daemon runs. Connect the provider in Settings.',
  )
  .action((opts: ChatOptions) => executeChatCommand(opts));
