import { Command } from 'commander';
import type { CatalogState, ProviderCatalog } from '@animaos/sdk';
import { createCliDaemonClient, type CliDaemonClient } from '../client.js';
import { canonicalProvider } from '../provider-config.js';
import { getErrorMessage } from './utils.js';

const states: Record<CatalogState, string> = {
  configured: 'key configured, access unchecked',
  not_configured: 'no key configured',
  ready: 'connected',
  empty: 'no chat models listed',
  stale: 'refresh needed',
  auth: 'check key or listing permissions',
  limited: 'usage limited',
  resting: 'all keys paused',
  timeout: 'timed out',
  unreachable: 'unreachable',
  unavailable: 'catalog unavailable',
};

function describe(row: ProviderCatalog, details: boolean) {
  const plan = row.id === 'chatgpt';
  const state =
    plan && row.state === 'configured'
      ? 'signed in, access unchecked'
      : plan && row.state === 'not_configured'
        ? 'signed out'
        : states[row.state];
  const count =
    row.state === 'ready' ? ' · ' + row.models.length + ' listed' : '';
  console.log(row.id + ' · ' + state + count);
  for (const limit of row.limits) {
    const reset = limit.resetsAtMs
      ? ' · resets ' + new Date(limit.resetsAtMs).toISOString()
      : '';
    if (limit.usedPercent !== undefined) {
      const window = limit.windowMinutes
        ? limit.windowMinutes + ' min'
        : 'plan';
      console.log('  ' + window + ' · ' + limit.usedPercent + '% used' + reset);
    } else if (limit.remainingTokens !== undefined) {
      console.log(
        '  Last key rate limit · ' +
          limit.remainingTokens +
          ' tokens left' +
          reset,
      );
    }
  }
  if (!details) return;
  for (const model of row.models) {
    const window = model.contextWindowTokens
      ? ' · ' + model.contextWindowTokens + ' context tokens'
      : '';
    const stale = row.state === 'ready' ? '' : ' (unverified)';
    console.log('  ' + model.id + stale + window);
  }
  if (row.truncated)
    console.log('  Partial list. You can also supply a custom model ID.');
  if (row.state === 'configured' || row.state === 'stale') {
    console.log(
      '  Check current access with animaos models ' + row.id + ' --refresh',
    );
  }
}

export async function executeModelsCommand(
  provider: string | undefined,
  options: { refresh?: boolean },
  client: Pick<
    CliDaemonClient,
    'providerCatalog' | 'chatgpt'
  > = createCliDaemonClient(),
) {
  try {
    const id = provider === undefined ? undefined : canonicalProvider(provider);
    if (id !== undefined && !/^[a-z0-9_-]+$/.test(id)) {
      throw new Error(
        'Unknown model provider. Run animaos models to see connections.',
      );
    }
    if (options.refresh) {
      if (!id)
        throw new Error(
          'Choose one provider to refresh, e.g. animaos models vllm --refresh',
        );
      if (id !== 'chatgpt') {
        describe(await client.providerCatalog.refresh(id), true);
        return;
      }
      await client.chatgpt.refreshModels();
    }
    const { providers } = await client.providerCatalog.list();
    const rows = id ? providers.filter((row) => row.id === id) : providers;
    if (!rows.length)
      throw new Error('The daemon did not return a matching provider.');
    for (const row of rows) describe(row, !!id);
    if (!id) console.log('Run animaos models <provider> to see model IDs.');
    if (id === 'chatgpt') {
      const { credentialExpiresAtMs } = await client.chatgpt.status();
      if (credentialExpiresAtMs !== undefined) {
        console.log(
          '  Access token expiry · ' +
            new Date(credentialExpiresAtMs).toISOString(),
        );
      }
    }
  } catch (error) {
    console.error('Error:', getErrorMessage(error));
    process.exitCode = 1;
  }
}

export const modelsCommand = new Command('models')
  .description('Show provider connections and recently reported limits')
  .argument('[provider]', 'Show the model IDs listed for one provider')
  .option(
    '--refresh',
    'Check the named provider’s model list without generating a reply',
  )
  .action((provider: string | undefined, options: { refresh?: boolean }) =>
    executeModelsCommand(provider, options),
  );
