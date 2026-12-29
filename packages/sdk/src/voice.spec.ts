import { describe, expect, it, vi } from 'vitest';
import { createDaemonClient, VoiceClient } from './index.js';

const operationId = '12345678-1234-4234-9234-123456789abc';
const input = {
  operationId,
  attachmentId: 'att-a',
  provider: 'openai' as const,
  consent: true as const,
};
const capabilities = {
  version: 1,
  provider: 'openai',
  model: 'whisper-1',
  available: true,
  reason: 'available',
};
const transcript = {
  version: 1,
  operationId,
  attachmentId: 'att-a',
  provider: 'openai',
  model: 'whisper-1',
  text: 'Hello world',
};

describe('local Whisper installation', () => {
  const missing = {
    model: 'whisper-base',
    status: 'not_installed',
    downloadBytes: 100,
    downloadedBytes: 0,
  };
  const ready = {
    ...missing,
    status: 'ready',
    downloadedBytes: missing.downloadBytes,
  };

  it('checks without installing and sends only explicit consent to install', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(missing))
      .mockResolvedValueOnce(Response.json(ready));
    const { voice } = createDaemonClient({ baseUrl: '', fetch });
    const check = new AbortController();
    const install = new AbortController();
    await expect(voice.installWhisper(false as true)).rejects.toThrow(
      'Invalid voice operation',
    );
    expect(fetch).not.toHaveBeenCalled();
    await expect(
      voice.whisperStatus({ signal: check.signal }),
    ).resolves.toEqual(missing);
    await expect(
      voice.installWhisper(true, { signal: install.signal }),
    ).resolves.toEqual(ready);
    expect(fetch).toHaveBeenCalledTimes(2);
    const [[checkPath, checkInit], [installPath, installInit]] =
      fetch.mock.calls;
    expect(checkPath).toBe('/api/voice/whisper');
    expect(checkInit.method ?? 'GET').toBe('GET');
    expect(checkInit.body).toBeUndefined();
    expect(checkInit.signal).toBe(check.signal);
    expect(checkInit.redirect).toBe('error');
    expect(installPath).toBe(checkPath);
    expect(installInit.method).toBe('POST');
    expect(installInit.signal).toBe(install.signal);
    expect(installInit.redirect).toBe('error');
    expect(JSON.parse(installInit.body)).toEqual({ consent: true });
  });

  it.each([
    { status: 'managed', downloadBytes: 0 },
    { status: 'unavailable', downloadBytes: 0 },
    { status: 'installing', downloadedBytes: 13 },
    ready,
  ])('recognizes %o without sending any audio', async (patch) => {
    const pack = { ...missing, ...patch };
    const { voice } = createDaemonClient({
      fetch: async () => Response.json(pack),
    });
    await expect(voice.whisperStatus()).resolves.toEqual(pack);
  });

  it.each([
    { model: 'faster-whisper' },
    { status: 'downloaded' },
    { status: 'ready', downloadedBytes: 1 },
    { status: 'installing', downloadedBytes: -1 },
    { status: 'installing', downloadedBytes: missing.downloadBytes + 1 },
    { status: 'installing', downloadedBytes: 1.5 },
    { downloadedBytes: 1 },
    { downloadBytes: 0 },
    { downloadBytes: '1' },
    { downloadBytes: Number.MAX_SAFE_INTEGER + 1 },
    { directory: '../private' },
  ])('rejects malformed Whisper status %o', async (patch) => {
    const { voice } = createDaemonClient({
      fetch: async () => Response.json({ ...missing, ...patch }),
    });
    await expect(voice.whisperStatus()).rejects.toThrow(
      'Invalid voice response',
    );
  });

  it('rejects incomplete installs, oversized responses and failures without retrying', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(missing))
      .mockResolvedValueOnce(
        Response.json({ ...missing, detail: 'x'.repeat(4096) }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 429 }));
    const { voice } = createDaemonClient({ fetch });
    await expect(voice.installWhisper(true)).rejects.toThrow(
      'Invalid voice response',
    );
    await expect(voice.whisperStatus()).rejects.toThrow(/bounded response/i);
    await expect(voice.installWhisper(true)).rejects.toMatchObject({
      status: 429,
    });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('keeps the verified local model identity through checks and attachment transcripts', async () => {
    const provider = { provider: 'local' as const, model: 'whisper-base' };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ ...capabilities, ...provider }))
      .mockResolvedValueOnce(Response.json({ ...transcript, ...provider }))
      .mockResolvedValueOnce(
        Response.json({ ...capabilities, model: provider.model }),
      );
    const { voice } = createDaemonClient({ fetch });
    await expect(voice.previewCapabilities()).resolves.toMatchObject(provider);
    await expect(
      voice.transcribe('a', 's', { ...input, provider: 'local' }),
    ).resolves.toMatchObject(provider);
    await expect(voice.capabilities('a', 's')).rejects.toThrow(
      'Invalid voice response',
    );
  });
});

describe('explicit native voice client', () => {
  it('uses encoded owner routes, exact consent fields and independent abort signals without retries', async () => {
    const fetch = vi.fn(async (_url: unknown, init?: RequestInit) =>
      init?.method === 'DELETE'
        ? new Response(null, { status: 204 })
        : Response.json(init?.method === 'POST' ? transcript : capabilities),
    );
    const client = createDaemonClient({ baseUrl: '', fetch });
    expect(client.voice).toBeInstanceOf(VoiceClient);
    expect(fetch).not.toHaveBeenCalled();
    const signal = new AbortController().signal;
    expect(
      await client.voice.capabilities('agent/a', 'session/b', { signal }),
    ).toEqual(capabilities);
    expect(
      await client.voice.transcribe(
        'agent/a',
        'session/b',
        { ...input, secret: 'not sent' } as typeof input,
        { signal },
      ),
    ).toEqual(transcript);
    await client.voice.cancel('agent/a', 'session/b', operationId);
    expect(fetch).toHaveBeenCalledTimes(3);
    const calls = fetch.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(calls.map(([url]) => url)).toEqual([
      '/api/agents/agent%2Fa/sessions/session%2Fb/voice',
      '/api/agents/agent%2Fa/sessions/session%2Fb/voice/transcriptions',
      `/api/agents/agent%2Fa/sessions/session%2Fb/voice/transcriptions/${operationId}`,
    ]);
    expect(calls[0][1].signal).toBe(signal);
    expect(calls[1][1].signal).toBe(signal);
    expect(JSON.parse(calls[1][1].body as string)).toEqual(input);
    expect(calls[2][1].method).toBe('DELETE');
    expect(calls[2][1].signal).toBeUndefined();
  });

  it('checks the configured provider before a chat exists without sending audio or loading a model', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json(capabilities));
    const client = createDaemonClient({ baseUrl: '', fetch });
    const signal = new AbortController().signal;
    expect(await client.voice.previewCapabilities({ signal })).toEqual(
      capabilities,
    );
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('/api/voice/local/capabilities');
    expect(init.method ?? 'GET').toBe('GET');
    expect(init.body).toBeUndefined();
    expect(init.signal).toBe(signal);
  });

  it('posts microphone audio to the local draft endpoint without creating an attachment', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json(' draft text '));
    const client = createDaemonClient({ fetch });
    const wav = new Blob(['test'], { type: 'audio/wav' });
    expect(await client.voice.dictate('a/b', 'chat:x', operationId, wav)).toBe(
      'draft text',
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toContain(
      '/a%2Fb/sessions/chat%3Ax/voice/dictation/' + operationId,
    );
    expect(fetch.mock.calls[0][1].body).toBe(wav);
  });

  it('scopes a language hint to local microphone audio and rejects unsupported codes', async () => {
    const fetch = vi.fn(async () => Response.json('hello'));
    const client = createDaemonClient({ baseUrl: '', fetch });
    const wav = new Blob(['test'], { type: 'audio/wav' });
    await client.voice.dictate('a', 's', operationId, wav, { language: 'ms' });
    await client.voice.previewLocal(operationId, wav, { language: 'zh' });
    expect(fetch).toHaveBeenNthCalledWith(
      1,
      `/api/agents/a/sessions/s/voice/dictation/${operationId}?language=ms`,
      expect.objectContaining({ body: wav }),
    );
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      `/api/voice/local/preview/${operationId}?language=zh`,
      expect.objectContaining({ body: wav }),
    );
    await expect(
      client.voice.previewLocal(operationId, wav, { language: 'xx' as 'en' }),
    ).rejects.toThrow(/language/);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('checks, previews, and cancels Local Whisper without using a chat route', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json('hello'))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const client = createDaemonClient({ baseUrl: '', fetch });
    const signal = new AbortController().signal;
    const wav = new Blob(['test'], { type: 'audio/wav' });
    await client.voice.checkLocal(operationId, { signal });
    await expect(
      client.voice.previewLocal(operationId, wav, { signal }),
    ).resolves.toBe('hello');
    await client.voice.cancelPreview(operationId);
    const path = `/api/voice/local/preview/${operationId}`;
    expect(
      fetch.mock.calls.map(([url, init]) => [url, init.method, init.body]),
    ).toEqual([
      [`${path}/check`, 'POST', undefined],
      [path, 'POST', wav],
      [path, 'DELETE', undefined],
    ]);
    expect(fetch.mock.calls[0][1].signal).toBe(signal);
  });

  it('binds local consent and rejects a cloud response to a local operation', async () => {
    const local = { ...input, provider: 'local' as const };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          ...transcript,
          provider: 'local',
          model: 'faster-whisper',
        }),
      )
      .mockResolvedValueOnce(Response.json(transcript));
    const client = createDaemonClient({ fetch });
    expect((await client.voice.transcribe('a', 's', local)).provider).toBe(
      'local',
    );
    expect(JSON.parse(fetch.mock.calls[0][1].body).provider).toBe('local');
    await expect(client.voice.transcribe('a', 's', local)).rejects.toThrow(
      'Invalid voice response',
    );
  });

  it.each([
    { operationId: '12345678-1234-1234-9234-123456789abc' },
    { provider: 'other' },
    { consent: false },
    { attachmentId: '' },
  ])('rejects invalid consent operation %j before a request', async (patch) => {
    const fetch = vi.fn();
    const client = createDaemonClient({ fetch });
    await expect(
      client.voice.transcribe('a', 's', { ...input, ...patch } as typeof input),
    ).rejects.toThrow('Invalid voice operation');
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    { version: 2 },
    { operationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
    { attachmentId: 'different' },
    { provider: 'other' },
    { model: 'other' },
    { text: '' },
    { text: '   ' },
    { text: 'bad\0text' },
    { text: 'é'.repeat(8193) },
    { privateBody: 'must not escape' },
  ])(
    'rejects invalid or mismatched transcription response %j',
    async (patch) => {
      const fetch = vi.fn(async () =>
        Response.json({ ...transcript, ...patch }),
      );
      const client = createDaemonClient({ fetch });
      await expect(client.voice.transcribe('a', 's', input)).rejects.toThrow(
        'Invalid voice response',
      );
      expect(fetch).toHaveBeenCalledOnce();
    },
  );

  it.each([
    { reason: 'unknown' },
    { available: false },
    { provider: 'other' },
    { model: 'other' },
    { extra: true },
  ])('fails closed on malformed capabilities %j', async (patch) => {
    const client = createDaemonClient({
      fetch: async () => Response.json({ ...capabilities, ...patch }),
    });
    await expect(client.voice.capabilities('a', 's')).rejects.toThrow(
      'Invalid voice response',
    );
  });

  it('does not retry HTTP failures or aborts', async () => {
    const fetch = vi.fn(async () =>
      Response.json({ error: 'Unavailable' }, { status: 503 }),
    );
    const client = createDaemonClient({ fetch });
    await expect(
      client.voice.transcribe('a', 's', input),
    ).rejects.toMatchObject({ status: 503 });
    expect(fetch).toHaveBeenCalledOnce();
    const abort = new DOMException('Aborted', 'AbortError');
    fetch.mockImplementationOnce(async () => {
      throw abort;
    });
    await expect(client.voice.transcribe('a', 's', input)).rejects.toBe(abort);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
