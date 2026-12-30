import type {
  ProviderCatalogClient,
  TaskResult,
  TokenUsage,
} from '@animaos/sdk';
import type { DaemonTaskResult } from '@animaos/sdk';
import {
  canonicalProvider,
  defaultModel,
  PROVIDER_HELP_TEXT,
} from '../provider-config.js';

export function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function displayTokenCount(
  { totalTokens, usageStatus }: TokenUsage,
  hasActivity = true,
): string {
  if (
    usageStatus === 'unknown' ||
    (totalTokens === 0 && usageStatus !== 'known' && hasActivity)
  ) {
    return 'unavailable';
  }
  return usageStatus === 'partial'
    ? `${totalTokens} reported`
    : String(totalTokens);
}

export function toRuntimeTaskResult<T>(
  result: DaemonTaskResult<T>,
): TaskResult<T> {
  return {
    status: result.status,
    ...(result.data == null ? {} : { data: result.data }),
    ...(result.error == null ? {} : { error: result.error }),
    durationMs: result.durationMs,
  };
}

export function extractResultText(result: TaskResult): string | null {
  if (
    result.data &&
    typeof result.data === 'object' &&
    'text' in result.data &&
    typeof result.data.text === 'string'
  ) {
    return result.data.text;
  }

  if (typeof result.data === 'string') {
    return result.data;
  }

  return null;
}

export const DAEMON_PROVIDER_HELP = PROVIDER_HELP_TEXT;

export const SINGLE_AGENT_DEFAULTS = {
  permissionMode: 'operate',
  system: 'You are a helpful task agent. Use tools when needed. Be concise.',
} as const;

export const DAEMON_APPROVAL_HINT =
  'If an action needs approval, review it in the web console.';

export async function resolveCommandModel(
  provider: string,
  requested: string | undefined,
  catalog?: Pick<ProviderCatalogClient, 'list'>,
): Promise<string> {
  if (requested?.trim()) return requested.trim();
  const fallback = defaultModel(provider);
  if (fallback) return fallback;
  const id = canonicalProvider(provider);
  if ((id === 'vllm' || id === 'ollama') && catalog) {
    const { providers } = await catalog.list();
    const local = providers.find((row) => row.id === id);
    if (
      local?.state === 'ready' &&
      !local.truncated &&
      local.models.length === 1
    ) {
      return local.models[0].id;
    }
  }
  throw new Error(
    `Choose a model with --model. Check available IDs with animaos models ${id} --refresh.`,
  );
}

export function requireDaemonCredentials(apiKey?: string): void {
  if (apiKey !== undefined) {
    throw new Error(
      'The daemon cannot use a one-off --api-key. Connect the provider in Settings → Model and skills or set its key in the daemon environment, then retry without the flag.',
    );
  }
}
