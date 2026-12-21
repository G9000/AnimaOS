import type { DaemonClient } from './client.js';
import type { CreateMailDraftInput, MailDraft, MailProvider } from './connectors.js';

export interface CreateQuoteDraftInput extends CreateMailDraftInput {
  messageId: string;
  sourceVersions: string[];
  provider: MailProvider;
  connectorId: string;
  accountLabel: string;
}

export interface QuoteMailReview {
  runId: string;
  messageId: string;
  provider: MailProvider;
  accountLabel: string;
  sources: { path: string; version: string }[];
  version: string;
}

export interface QuoteComparison {
  runId: string;
  messageId: string;
  markdown: string;
  draft: string | null;
  mailDraft?: MailDraft | null;
  sources: {
    path: string;
    version?: string | null;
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
      comparisonPath(agentId, runId),
      { signal: options.signal, cache: 'no-store' },
    );
  }

  /** Save an immutable local review. Sending requires a separate owner decision. */
  async createDraft(
    agentId: string,
    runId: string,
    input: CreateQuoteDraftInput,
  ): Promise<MailDraft> {
    const { draft } = await this.client.requestJson<{ draft: MailDraft }>(
      `${comparisonPath(agentId, runId)}/draft`,
      { method: 'POST', body: input },
    );
    return draft;
  }
}

function comparisonPath(agentId: string, runId: string): string {
  return `/api/agents/${encodeURIComponent(agentId)}/runs/${encodeURIComponent(runId)}/quote-comparison`;
}
