import type { CatalogState, ProviderCatalog } from '@animaos/sdk';
import {
  isMockProvider,
  MODEL_SUGGESTIONS,
  type DaemonProvider,
} from './daemon-api';

export function providerName(id: string, label?: string): string {
  switch (id) {
    case 'chatgpt':
      return 'ChatGPT plan';
    case 'anthropic':
      return 'Anthropic (Claude)';
    case 'vllm':
      return 'vLLM';
    case 'ollama':
      return 'Ollama';
    case 'openai':
      return 'OpenAI';
    default:
      return label ?? id;
  }
}

export function isLocalProvider(id: string): boolean {
  return id === 'ollama' || id === 'vllm';
}

export function connectionLabel(
  id: string,
  state?: CatalogState | null,
  configured?: boolean,
): string {
  if (isMockProvider(id)) return 'Test model';
  const local = isLocalProvider(id);
  switch (state) {
    case 'ready':
      return local ? 'Running' : 'Connected';
    case 'empty':
      return 'No chat models';
    case 'auth':
      return 'Check API key';
    case 'unreachable':
      return 'Unreachable';
    case 'timeout':
      return 'Timed out';
    case 'unavailable':
      return 'Catalog unavailable';
    case 'limited':
      return 'Usage limited';
    case 'resting':
      return 'Keys resting';
    case 'stale':
      return 'Refresh needed';
    case 'not_configured':
      return id === 'chatgpt' ? 'Signed out' : 'No key';
    case 'configured':
      return id === 'chatgpt' ? 'Signed in' : local ? 'Unchecked' : 'Key saved';
    default:
      return local || configured === undefined
        ? 'Unchecked'
        : connectionLabel(id, configured ? 'configured' : 'not_configured');
  }
}

export function catalogNote(row: ProviderCatalog | undefined): string {
  if (!row) return 'Availability has not been checked.';
  const local = isLocalProvider(row.id);
  switch (row.state) {
    case 'ready':
      return `${row.models.length} ${row.models.length === 1 ? 'model' : 'models'} listed`;
    case 'empty':
      return 'The server answered without any chat models.';
    case 'configured':
      return row.suggestions.length
        ? 'Refresh models to check what this key can access.'
        : 'Enter a model ID or refresh to see what this key can access.';
    case 'not_configured':
      return 'Add an API key to connect.';
    case 'auth':
      return 'The server requires a valid key or permission to list models.';
    case 'unreachable':
      return local
        ? 'Start the model server and refresh.'
        : 'Could not reach the provider.';
    case 'timeout':
      return 'The provider took too long to answer.';
    case 'limited':
      return 'The provider returned a usage or billing limit.';
    case 'resting':
      return row.retryAtMs
        ? `Keys paused until ${new Date(row.retryAtMs).toLocaleString()}. Check API keys for details.`
        : 'Check the resting keys under API keys.';
    case 'stale':
      return 'Refresh to check the current model list.';
    case 'unavailable':
      return 'The server did not return a model list. A custom ID may still work.';
  }
}

export function modelIds(
  providers: readonly DaemonProvider[] | null,
  id: string,
): string[] {
  const row = providers?.find((provider) => provider.id === id)?.catalog;
  if (row?.state === 'ready') return row.models.map((entry) => entry.id);
  if (isLocalProvider(id) || id === 'chatgpt') return [];
  if (row?.suggestions.length) return row.suggestions.map((entry) => entry.id);
  if (row && row.state !== 'not_configured') return [];
  return MODEL_SUGGESTIONS[id] ?? [];
}

export function initialModelId(
  providers: readonly DaemonProvider[] | null,
  id: string,
): string {
  if (id === 'chatgpt') return '';
  const options = modelIds(providers, id);
  if (!options.length) return '__custom__';
  const preferred = MODEL_SUGGESTIONS[id]?.find((model) =>
    options.includes(model),
  );
  return preferred ?? (options.length === 1 ? options[0] : '');
}

function rank(p: DaemonProvider) {
  if (p.catalog?.state === 'ready') return 0;
  if (isMockProvider(p.id)) return 4;
  if (isLocalProvider(p.id)) return 2;
  return p.configured ? 1 : 3;
}

export function prioritizeProviders(
  providers: readonly DaemonProvider[],
): DaemonProvider[] {
  return [...providers].sort((a, b) => rank(a) - rank(b));
}
