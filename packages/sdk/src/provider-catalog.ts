import type { DaemonClient } from './client.js';
import type { ChatReasoningEffort } from './chat-models.js';

/** A configured key or sign-in is separate from a successful metadata request. */
export type CatalogState =
  | 'not_configured'
  | 'configured'
  | 'ready'
  | 'empty'
  | 'stale'
  | 'resting'
  | 'auth'
  | 'limited'
  | 'timeout'
  | 'unreachable'
  | 'unavailable';

export interface CatalogModel {
  id: string;
  contextWindowTokens: number | null;
  reasoningEfforts: ChatReasoningEffort[];
}

/** Time-limited observations from replies, never an inferred credit balance. */
export interface ProviderUsageLimit {
  observedAtMs: number;
  resetsAtMs?: number;
  usedPercent?: number;
  windowMinutes?: number;
  remainingTokens?: number;
  limitTokens?: number;
}

export interface ProviderCatalog {
  id: string;
  state: CatalogState;
  models: CatalogModel[];
  suggestions: CatalogModel[];
  /** A bounded response or an upstream page may omit additional model IDs. */
  truncated?: boolean;
  checkedAtMs: number | null;
  expiresAtMs: number | null;
  retryAtMs: number | null;
  limits: ProviderUsageLimit[];
}

export interface ModelCatalog {
  providers: ProviderCatalog[];
}

export class ProviderCatalogClient {
  constructor(private readonly client: DaemonClient) {}

  /** Discovers local servers. Hosted metadata comes from the daemon cache. */
  list(options: { signal?: AbortSignal } = {}): Promise<ModelCatalog> {
    return this.client.requestJson('/api/providers/catalog', {
      headers: { 'cache-control': 'no-store' },
      signal: options.signal,
    });
  }

  /** One local or API-key metadata request. For ChatGPT use chatgpt.refreshModels(). */
  refresh(
    provider: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ProviderCatalog> {
    return this.client.requestJson(
      `/api/providers/${encodeURIComponent(provider)}/catalog/refresh`,
      {
        method: 'POST',
        body: {},
        headers: { 'cache-control': 'no-store' },
        signal: options.signal,
      },
    );
  }
}
