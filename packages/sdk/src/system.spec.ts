import { describe, expect, it } from 'vitest';
import {
  createDaemonClient,
  type SystemStatus,
  type SystemUpdate,
} from './index.js';

describe('system client', () => {
  it('reads the app status from GET /api/system', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const unsupervised: SystemStatus = { supervised: false, version: '1.2.3' };
    const client = createDaemonClient({
      baseUrl: '',
      fetch: async (url, init) => {
        calls.push({ url: String(url), init });
        return Response.json(unsupervised);
      },
    });

    expect(await client.system.status()).toEqual(unsupervised);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/api/system');
    expect(calls[0].init?.method ?? 'GET').toBe('GET');
  });

  it('requests a graceful update bound to the displayed installer version', async () => {
    const update = {
      channel: 'preview',
      stage: null,
      available: '0.4.0-preview.12',
      lastError: null,
    } satisfies SystemUpdate;
    const calls: { url: string; init?: RequestInit }[] = [];
    const client = createDaemonClient({
      baseUrl: '',
      fetch: async (url, init) => {
        calls.push({ url: String(url), init });
        return Response.json({ update });
      },
    });

    expect(await client.system.status()).toEqual({ update });
    await client.system.action('update', { expectedVersion: update.available });
    expect(calls[1].url).toBe('/api/system/actions/update');
    expect(calls[1].init?.method).toBe('POST');
    expect(calls[1].init?.body).toBe(
      JSON.stringify({ expectedVersion: update.available }),
    );

    await client.system.action('update');
    expect(calls[2].init?.body).toBeUndefined();
  });

  it('posts an action with its force flag', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const client = createDaemonClient({
      baseUrl: '',
      fetch: async (url, init) => {
        calls.push({ url: String(url), init });
        return Response.json({ supervised: false, version: '1.2.3' });
      },
    });

    await client.system.action('stop', { force: true });
    await client.system.action('check-update');

    expect(calls[0].url).toBe('/api/system/actions/stop');
    expect(calls[0].init?.method).toBe('POST');
    expect(calls[0].init?.body).toBe('{"force":true}');
    expect(calls[1].url).toBe('/api/system/actions/check-update');
    expect(calls[1].init?.method).toBe('POST');
  });

  it('puts start at login and answers the new status', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const client = createDaemonClient({
      baseUrl: '',
      fetch: async (url, init) => {
        calls.push({ url: String(url), init });
        const { enabled } = JSON.parse(String(init?.body));
        return Response.json({ version: '1.2.3', autostart: enabled });
      },
    });

    expect(await client.system.setAutostart(true)).toMatchObject({
      autostart: true,
    });
    expect(await client.system.setAutostart(false)).toMatchObject({
      autostart: false,
    });

    expect(calls[0].url).toBe('/api/system/autostart');
    expect(calls[0].init?.method).toBe('PUT');
    expect(calls[0].init?.body).toBe('{"enabled":true}');
    expect(calls[1].init?.body).toBe('{"enabled":false}');
  });

  it('rejects with the reason when start at login cannot change', async () => {
    const error = 'Start at login needs the Anima app';
    const client = createDaemonClient({
      baseUrl: '',
      fetch: async () => Response.json({ error }, { status: 409 }),
    });

    await expect(client.system.setAutostart(true)).rejects.toThrow(error);
  });
});
