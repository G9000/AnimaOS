import type { DaemonClient } from './client.js';

export interface QuoteComparison {
  runId: string;
  messageId: string;
  markdown: string;
  draft: string | null;
  sources: {
    path: string;
    status: 'current' | 'changed' | 'unavailable' | 'expired';
  }[];
}

export class QuoteComparisonsClient {
  constructor(private readonly client: DaemonClient) {}

  get(
    agentId: string,
    runId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<QuoteComparison> {
    return this.client.requestJson(
      `/api/agents/${encodeURIComponent(agentId)}/runs/${encodeURIComponent(runId)}/quote-comparison`,
      { signal: options.signal, cache: 'no-store' },
    );
  }
}
