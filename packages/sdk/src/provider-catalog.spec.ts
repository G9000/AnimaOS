import { describe, expect, it } from 'vitest';
import { createDaemonClient } from './client.js';

describe('provider catalogs', () => {
  it('keeps hosted refresh explicit and sends no endpoint or credential', async () => {
    const calls: unknown[] = [];
    const client = createDaemonClient({
      baseUrl: '',
      fetch: async (url, init) => {
        calls.push([
          String(url),
          init?.method ?? 'GET',
          init?.body,
          new Headers(init?.headers).get('cache-control'),
        ]);
        return Response.json({ providers: [] });
      },
    });
    await client.providerCatalog.list();
    await client.providerCatalog.refresh('local/test');
    expect(calls).toEqual([
      ['/api/providers/catalog', 'GET', undefined, 'no-store'],
      ['/api/providers/local%2Ftest/catalog/refresh', 'POST', '{}', 'no-store'],
    ]);
  });
});
