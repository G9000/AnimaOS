import { expect, it } from 'vitest';
import { createDaemonClient, DaemonHttpError, type QuoteComparison } from './index.js';

it('rechecks quote sources with an authenticated, uncached owner read', async () => {
  const report: QuoteComparison = {
    runId: 'run/one',
    messageId: 'reply',
    markdown: 'Check the revised delivery charge.',
    draft: null,
    sources: [
      { path: 'first.txt', status: 'current' },
      { path: 'second.txt', status: 'changed' },
    ],
  };
  const requests: RequestInit[] = [];
  const client = createDaemonClient({
    baseUrl: '',
    ownerToken: 'test-owner',
    fetch: async (url, init) => {
      expect(String(url)).toBe('/api/agents/agent%2Fa/runs/run%2Fone/quote-comparison');
      requests.push(init ?? {});
      return requests.length === 1
        ? Response.json(report)
        : Response.json({ error: 'Unavailable' }, { status: 404 });
    },
  });
  const signal = new AbortController().signal;
  expect(await client.quoteComparisons.get('agent/a', report.runId, { signal })).toEqual(report);
  expect(requests[0].method ?? 'GET').toBe('GET');
  expect(requests[0].body).toBeUndefined();
  expect(requests[0].signal).toBe(signal);
  expect(requests[0].cache).toBe('no-store');
  expect(new Headers(requests[0].headers).get('authorization')).toBe('Bearer test-owner');
  await expect(client.quoteComparisons.get('agent/a', report.runId)).rejects.toBeInstanceOf(
    DaemonHttpError,
  );
  expect(requests).toHaveLength(2);
});

it('saves a local review and never repeats a send when its acknowledgement is lost', async () => {
  const input = {
    messageId: 'reply',
    provider: 'gmail' as const,
    accountLabel: 'accounts@example.com',
    connectorId: 'mail/a',
    sourceVersions: ['a'.repeat(64), 'b'.repeat(64)],
    to: ['sales@example.com'],
    subject: 'Updated delivery charge',
    body: 'Can you confirm the total?',
  };
  const version = 'c'.repeat(64);
  const saved = {
    id: 'draft/one',
    state: 'pending',
    quoteReview: { version },
  };
  const requests: { url: string; body: unknown }[] = [];
  const client = createDaemonClient({
    baseUrl: '',
    ownerToken: 'local-owner',
    fetch: async (url, init) => {
      expect(init?.method).toBe('POST');
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer local-owner');
      requests.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      if (requests.length === 1) return Response.json({ draft: saved }, { status: 201 });
      throw new TypeError('Acknowledgement lost');
    },
  });
  const draft = await client.quoteComparisons.createDraft('agent/a', 'run/one', input);
  expect(draft).toEqual(saved);
  expect(requests).toEqual([{
    url: '/api/agents/agent%2Fa/runs/run%2Fone/quote-comparison/draft',
    body: input,
  }]);
  await expect(client.connectors.approveMailDraft(
    'agent/a', input.provider, input.connectorId, draft.id, draft.quoteReview!.version,
  )).rejects.toMatchObject({
    name: 'DaemonConnectionError', cause: { message: 'Acknowledgement lost' },
  });
  expect(requests).toHaveLength(2);
  expect(requests[1]).toEqual({
    url: '/api/agents/agent%2Fa/connectors/mail/gmail/mail%2Fa/drafts/draft%2Fone/approve',
    body: { reviewVersion: version },
  });
});
