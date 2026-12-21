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
