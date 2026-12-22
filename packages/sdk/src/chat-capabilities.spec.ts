import { describe, it, expect, vi } from 'vitest';
import { createDaemonClient } from './client.js';

describe('chat capabilities', () => {
  it('encodes chat scope and forwards cancellation', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(new Response('{}', { status: 200 }));
    const client = createDaemonClient({ baseUrl: '', fetch });
    const signal = new AbortController().signal;
    await client.chatCapabilities.get('a/b', 'chat:one/two', { signal });
    expect(fetch).toHaveBeenCalledWith(
      '/api/agents/a%2Fb/sessions/chat%3Aone%2Ftwo/capabilities',
      expect.objectContaining({ signal, cache: 'no-store' }),
    );
  });

  it('reads live readiness without caching an earlier grant or assuming older hosts verified it', async () => {
    const chat = { agentId: 'a', sessionId: 's', tools: [] };
    const tool = {
      name: 'connected_search',
      origin: 'native',
      installed: true,
      configured: true,
      permitted: true,
      verified: true,
      stale: false,
      available: true,
      approval: 'allow',
      check: 'Owner-selected search sources',
      reason: null,
      repair: null,
    };
    const revoked = {
      ...tool,
      permitted: false,
      verified: false,
      stale: true,
      available: false,
      reason: 'Grant removed',
      repair: 'permissions',
    };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          ...chat,
          readiness: { checkedAtMs: 42, tools: [tool] },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          ...chat,
          readiness: { checkedAtMs: 43, tools: [revoked] },
        }),
      )
      .mockResolvedValueOnce(Response.json(chat));
    const api = createDaemonClient({ baseUrl: '', fetch }).chatCapabilities;
    expect((await api.get('a', 's')).readiness?.tools).toEqual([tool]);
    expect((await api.get('a', 's')).readiness).toEqual({
      checkedAtMs: 43,
      tools: [revoked],
    });
    expect((await api.get('a', 's')).readiness).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});
