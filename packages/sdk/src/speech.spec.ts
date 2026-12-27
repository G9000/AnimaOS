import { describe, expect, it, vi } from 'vitest';
import { createDaemonClient, DaemonHttpError } from './client.js';
import {
  isKokoroVoice,
  isMingVoice,
  KOKORO_VOICES,
  MING_VOICES,
  type KokoroVoice,
  type MingVoice,
} from './speech.js';

const OPERATION = '123e4567-e89b-42d3-a456-426614174000';
const capability = {
  version: 1,
  provider: 'openai',
  model: 'gpt-4o-mini-tts',
  voice: 'alloy',
  format: 'wav',
  available: true,
  reason: 'available',
  maxInputChars: 2048,
  maxInputBytes: 8192,
  maxAudioBytes: 5760044,
  maxDurationMs: 120000,
};
function wav(sampleRate = 24_000, frames = sampleRate / 4) {
  const data = new Uint8Array(44 + frames * 2);
  const view = new DataView(data.buffer);
  const ascii = (offset: number, text: string) =>
    [...text].forEach((c, i) => (data[offset + i] = c.charCodeAt(0)));
  ascii(0, 'RIFF');
  view.setUint32(4, data.length - 8, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, data.length - 44, true);
  return data;
}
const input = {
  operationId: OPERATION,
  messageId: 'reply-1',
  text: 'Hello',
  consent: true as const,
};

function mockSpeech() {
  const fetch = vi.fn<typeof globalThis.fetch>();
  return { fetch, speech: createDaemonClient({ baseUrl: '', fetch }).speech };
}

describe('Kokoro speech', () => {
  const status = {
    model: 'Kokoro-82M-v1.0',
    status: 'installing',
    downloadBytes: 100,
    downloadedBytes: 35,
  };
  const local = { ...input, voice: 'af_heart' as const };

  it('reads progress separately from the explicitly consented model download', async () => {
    const { fetch, speech } = mockSpeech();
    const ready = { ...status, status: 'ready', downloadedBytes: 100 };
    fetch.mockResolvedValueOnce(Response.json(status));
    fetch.mockResolvedValueOnce(Response.json(ready));
    const signal = new AbortController().signal;
    expect(await speech.kokoroStatus({ signal })).toEqual(status);
    expect(fetch.mock.calls[0]?.[0]).toBe('/api/voice/kokoro');
    expect(fetch.mock.calls[0]?.[1]?.method ?? 'GET').toBe('GET');
    expect(fetch.mock.calls[0]?.[1]?.signal).toBe(signal);
    expect(fetch.mock.calls[0]?.[1]?.body).toBeUndefined();
    expect(await speech.installKokoro(true, { signal })).toEqual(ready);
    expect(fetch.mock.calls[1]?.[0]).toBe('/api/voice/kokoro');
    expect(fetch.mock.calls[1]?.[1]).toMatchObject({
      method: 'POST',
      signal,
      redirect: 'error',
      body: JSON.stringify({ consent: true }),
    });
  });

  it.each([
    { model: 'other' },
    { status: 'active' },
    { downloadedBytes: -1 },
    { downloadedBytes: 101 },
    { downloadBytes: 100.1 },
    { downloadBytes: '100' },
    { file: '../private' },
  ])('rejects malformed download status %o', async (patch) => {
    const { fetch, speech } = mockSpeech();
    fetch.mockResolvedValueOnce(Response.json({ ...status, ...patch }));
    await expect(speech.kokoroStatus()).rejects.toThrow(
      'Invalid speech response',
    );
  });

  it('keeps sample, reply and stop requests on the assigned routes', async () => {
    const { fetch, speech } = mockSpeech();
    const audio = () =>
      new Response(wav(), { headers: { 'content-type': 'audio/wav' } });
    fetch
      .mockResolvedValueOnce(audio())
      .mockResolvedValueOnce(audio())
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const signal = new AbortController().signal;
    const preview = await speech.previewKokoro(OPERATION, 'bm_george', {
      signal,
    });
    expect(preview.size).toBe(wav().length);
    const reply = await speech.generateKokoro('a', 'chat:one', local, {
      signal,
    });
    expect(reply.size).toBe(wav().length);
    await speech.cancelKokoroPreview(OPERATION, { signal });
    expect(fetch.mock.calls.map(([path]) => path)).toEqual([
      '/api/voice/kokoro/preview',
      '/api/agents/a/sessions/chat%3Aone/voice/kokoro',
      `/api/voice/kokoro/preview/${OPERATION}`,
    ]);
    expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual([
      'POST',
      'POST',
      'DELETE',
    ]);
    for (const [, init] of fetch.mock.calls) {
      expect(init?.signal).toBe(signal);
      expect(init?.redirect).toBe('error');
    }
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({
      operationId: OPERATION,
      voice: 'bm_george',
    });
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toEqual(local);
  });

  it('bounds model responses and requires a 204 for preview cancellation', async () => {
    const { fetch, speech } = mockSpeech();
    fetch.mockResolvedValueOnce(
      Response.json({ ...status, padding: 'x'.repeat(4096) }),
    );
    await expect(speech.installKokoro(true)).rejects.toThrow(
      'Bounded response too large',
    );
    fetch.mockResolvedValueOnce(new Response('private', { status: 200 }));
    await expect(speech.cancelKokoroPreview(OPERATION)).rejects.toMatchObject({
      status: 200,
      body: null,
    });
  });

  it('rejects unknown voices, extra fields and invalid operations before talking to the daemon', async () => {
    const { fetch, speech } = mockSpeech();
    expect(KOKORO_VOICES.every(isKokoroVoice)).toBe(true);
    const voice = '../private' as KokoroVoice;
    expect(isKokoroVoice(voice)).toBe(false);
    expect(isKokoroVoice(['af_heart'])).toBe(false);
    const extra = { ...local, provider: 'openai' };
    const invalid = 'Invalid speech operation';
    await expect(speech.installKokoro(false as true)).rejects.toThrow(invalid);
    await expect(speech.previewKokoro('bad', 'am_michael')).rejects.toThrow(
      invalid,
    );
    await expect(speech.previewKokoro(OPERATION, voice)).rejects.toThrow(
      invalid,
    );
    await expect(speech.cancelKokoroPreview('bad')).rejects.toThrow(invalid);
    await expect(speech.generateKokoro('a', 's', extra)).rejects.toThrow(
      invalid,
    );
    await expect(
      speech.generateKokoro('a', 's', { ...local, voice }),
    ).rejects.toThrow(invalid);
    await expect(
      speech.generateKokoro('a', 's', { ...local, text: ' ' }),
    ).rejects.toThrow(invalid);
    await expect(speech.generate('a', 's', local)).rejects.toThrow(invalid);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects bad WAVs and reports local failures without retrying or exposing server details', async () => {
    const { fetch, speech } = mockSpeech();
    fetch.mockResolvedValueOnce(
      new Response('bad', { headers: { 'content-type': 'audio/wav' } }),
    );
    await expect(speech.previewKokoro(OPERATION, 'bf_emma')).rejects.toThrow(
      'Invalid speech audio',
    );
    fetch.mockResolvedValueOnce(new Response('private', { status: 503 }));
    await expect(speech.generateKokoro('a', 's', local)).rejects.toMatchObject({
      status: 503,
      body: null,
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1]?.[0]).toBe(
      '/api/agents/a/sessions/s/voice/kokoro',
    );
  });
});

describe('Ming speech', () => {
  const progress = {
    model: 'Ming-3.0-TTS-0.5B',
    status: 'installing',
    downloadBytes: 1_500_000_000,
    downloadedBytes: 500_000_000,
  };
  const local = { ...input, voice: 'UK_Charlotte' as const };

  it('separates status, installation, preview, cancellation and saved replies', async () => {
    const { fetch, speech } = mockSpeech();
    const ready = {
      ...progress,
      status: 'ready',
      downloadedBytes: progress.downloadBytes,
    };
    const audio = () =>
      new Response(wav(44_100), { headers: { 'content-type': 'audio/wav' } });
    fetch
      .mockResolvedValueOnce(Response.json(progress))
      .mockResolvedValueOnce(Response.json(ready))
      .mockResolvedValueOnce(audio())
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(audio());
    const options = { signal: new AbortController().signal };
    expect(await speech.mingStatus(options)).toEqual(progress);
    expect(await speech.installMing(true, options)).toEqual(ready);
    expect(
      (await speech.previewMing(OPERATION, 'US_James', options)).size,
    ).toBe(wav(44_100).length);
    await speech.cancelMingPreview(OPERATION, options);
    expect(
      (await speech.generateMing('a', 'chat:one', local, options)).size,
    ).toBe(wav(44_100).length);
    expect(
      fetch.mock.calls.map(([path, init]) => [
        init?.method ?? 'GET',
        path,
        init?.body && JSON.parse(String(init.body)),
      ]),
    ).toEqual([
      ['GET', '/api/voice/ming', undefined],
      ['POST', '/api/voice/ming', { consent: true }],
      [
        'POST',
        '/api/voice/ming/preview',
        { operationId: OPERATION, voice: 'US_James' },
      ],
      ['DELETE', `/api/voice/ming/preview/${OPERATION}`, undefined],
      ['POST', '/api/agents/a/sessions/chat%3Aone/voice/ming', local],
    ]);
    for (const [, init] of fetch.mock.calls) {
      expect(init?.signal).toBe(options.signal);
      expect(init?.redirect).toBe('error');
    }
  });

  it('refuses cross-model voices and unapproved requests before sending anything', async () => {
    const { fetch, speech } = mockSpeech();
    expect(MING_VOICES).toEqual([
      'US_Emma',
      'US_James',
      'UK_George',
      'UK_Charlotte',
    ]);
    expect(MING_VOICES.every(isMingVoice)).toBe(true);
    expect(MING_VOICES.some(isKokoroVoice)).toBe(false);
    expect(KOKORO_VOICES.some(isMingVoice)).toBe(false);
    expect(isMingVoice(['US_Emma'])).toBe(false);
    const invalid = 'Invalid speech operation';
    await expect(speech.installMing(false as true)).rejects.toThrow(invalid);
    await expect(speech.previewMing('bad', 'US_Emma')).rejects.toThrow(invalid);
    await expect(speech.cancelMingPreview('bad')).rejects.toThrow(invalid);
    for (const voice of ['bf_emma', 'us_emma', '../private']) {
      await expect(
        speech.previewMing(OPERATION, voice as MingVoice),
      ).rejects.toThrow(invalid);
      await expect(
        speech.generateMing('a', 's', { ...local, voice: voice as MingVoice }),
      ).rejects.toThrow(invalid);
    }
    const extra = { ...local, provider: 'openai' };
    await expect(speech.generateMing('a', 's', extra)).rejects.toThrow(invalid);
    await expect(
      speech.generateMing('a', 's', { ...local, consent: false as true }),
    ).rejects.toThrow(invalid);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('requires 44.1 kHz PCM16 mono only on Ming routes', async () => {
    const { fetch, speech } = mockSpeech();
    const headers = { 'content-type': 'audio/wav' };
    const badRate = wav(44_100);
    new DataView(badRate.buffer).setUint32(28, 48_000, true);
    fetch
      .mockResolvedValueOnce(new Response(wav(), { headers }))
      .mockResolvedValueOnce(new Response(wav(), { headers }))
      .mockResolvedValueOnce(new Response(badRate, { headers }))
      .mockResolvedValueOnce(new Response(wav(44_100), { headers }))
      .mockResolvedValueOnce(new Response(wav(44_100), { headers }));
    const invalid = 'Invalid speech audio';
    await expect(speech.previewMing(OPERATION, 'US_James')).rejects.toThrow(
      invalid,
    );
    await expect(speech.generateMing('a', 's', local)).rejects.toThrow(invalid);
    await expect(speech.generateMing('a', 's', local)).rejects.toThrow(invalid);
    await expect(speech.previewKokoro(OPERATION, 'af_heart')).rejects.toThrow(
      invalid,
    );
    await expect(speech.generate('a', 's', input)).rejects.toThrow(invalid);
  });

  it('bounds Ming and Kokoro to 120 seconds at the selected sample rate', async () => {
    const { fetch, speech } = mockSpeech();
    const headers = { 'content-type': 'audio/wav' };
    fetch.mockResolvedValueOnce(
      new Response(wav(44_100, 44_100 * 120), { headers }),
    );
    const full = await speech.generateMing('a', 's', local);
    expect(full.size).toBe(10_584_044);
    const oversize = (size: number) =>
      new Response(null, {
        headers: { ...headers, 'content-length': String(size) },
      });
    fetch.mockResolvedValueOnce(oversize(10_584_045));
    await expect(speech.previewMing(OPERATION, 'UK_Charlotte')).rejects.toThrow(
      'Invalid bounded response length',
    );
    fetch.mockResolvedValueOnce(oversize(5_760_045));
    await expect(speech.previewKokoro(OPERATION, 'bm_george')).rejects.toThrow(
      'Invalid bounded response length',
    );
  });

  it('accepts only Ming status and validated speech audio', async () => {
    const { fetch, speech } = mockSpeech();
    fetch.mockResolvedValueOnce(
      Response.json({ ...progress, model: 'Kokoro-82M-v1.0' }),
    );
    await expect(speech.mingStatus()).rejects.toThrow(
      'Invalid speech response',
    );
    fetch.mockResolvedValueOnce(Response.json(progress));
    await expect(speech.kokoroStatus()).rejects.toThrow(
      'Invalid speech response',
    );
    fetch.mockResolvedValueOnce(
      new Response('wrong', { headers: { 'content-type': 'audio/wav' } }),
    );
    await expect(speech.generateMing('a', 's', local)).rejects.toThrow(
      'Invalid speech audio',
    );
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});

describe('SpeechClient', () => {
  it('checks the exact capability contract and fixed route', async () => {
    const fetch = vi.fn(
      async (
        _input: Parameters<typeof globalThis.fetch>[0],
        _init?: RequestInit,
      ) => Response.json(capability),
    );
    const speech = createDaemonClient({
      baseUrl: '',
      fetch: fetch as typeof globalThis.fetch,
    }).speech;
    expect(await speech.capabilities('a', 's')).toEqual(capability);
    expect(fetch.mock.calls[0]?.[0]).toBe(
      '/api/agents/a/sessions/s/voice/speech',
    );
    fetch.mockImplementationOnce(async () =>
      Response.json({ ...capability, voice: 'custom' }),
    );
    await expect(speech.capabilities('a', 's')).rejects.toThrow(
      'Invalid speech response',
    );
  });

  it('refuses invalid input locally and accepts one canonical WAV', async () => {
    const bytes = wav();
    const fetch = vi.fn(
      async (
        _input: Parameters<typeof globalThis.fetch>[0],
        _init?: RequestInit,
      ) =>
        new Response(bytes, {
          headers: {
            'content-type': 'audio/wav',
            'content-length': String(bytes.length),
          },
        }),
    );
    const speech = createDaemonClient({
      baseUrl: '',
      fetch: fetch as typeof globalThis.fetch,
    }).speech;
    await expect(
      speech.generate('a', 's', { ...input, text: 'x'.repeat(2049) }),
    ).rejects.toThrow('Invalid speech operation');
    await expect(
      speech.generate('a', 's', { ...input, text: '😀'.repeat(2049) }),
    ).rejects.toThrow('Invalid speech operation');
    await expect(
      speech.generate('a', 's', { ...input, text: '\ud800' }),
    ).rejects.toThrow('Invalid speech operation');
    await expect(
      speech.generate('a', 's', { ...input, messageId: '../bad' }),
    ).rejects.toThrow('Invalid speech operation');
    expect(fetch).not.toHaveBeenCalled();
    const blob = await speech.generate('a', 's', input);
    expect(blob.size).toBe(12044);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toBe(
      '/api/agents/a/sessions/s/voice/speech',
    );
  });

  it('rejects malformed WAV and oversized streams, and discards HTTP error bodies', async () => {
    const malformed = wav();
    malformed[22] = 2;
    let response: Response = new Response(malformed, {
      headers: { 'content-type': 'audio/wav' },
    });
    const fetch = vi.fn(
      async (
        _input: Parameters<typeof globalThis.fetch>[0],
        _init?: RequestInit,
      ) => response,
    );
    const client = createDaemonClient({
      baseUrl: '',
      fetch: fetch as typeof globalThis.fetch,
    });
    await expect(client.speech.generate('a', 's', input)).rejects.toThrow(
      'Invalid speech audio',
    );
    response = new Response(new Uint8Array(5760045), {
      headers: { 'content-type': 'audio/wav' },
    });
    await expect(client.speech.generate('a', 's', input)).rejects.toThrow(
      'Bounded response too large',
    );
    response = new Response('private provider details', { status: 503 });
    await expect(client.speech.generate('a', 's', input)).rejects.toMatchObject(
      { status: 503, body: null } satisfies Partial<DaemonHttpError>,
    );
  });

  it('caps streamed bytes and cancels the reader without parsing its body', async () => {
    const cancelled = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(5760045));
      },
      cancel: cancelled,
    });
    const fetch = vi.fn(
      async (
        _input: Parameters<typeof globalThis.fetch>[0],
        _init?: RequestInit,
      ) => new Response(body, { headers: { 'content-type': 'audio/wav' } }),
    );
    const client = createDaemonClient({
      baseUrl: '',
      fetch: fetch as typeof globalThis.fetch,
    });
    await expect(client.speech.generate('a', 's', input)).rejects.toThrow(
      'Bounded response too large',
    );
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it('uses status-only cancellation with its own signal', async () => {
    const fetch = vi.fn(
      async (
        _input: Parameters<typeof globalThis.fetch>[0],
        _init?: RequestInit,
      ) => new Response(null, { status: 204 }),
    );
    const client = createDaemonClient({
      baseUrl: '',
      fetch: fetch as typeof globalThis.fetch,
    });
    const signal = new AbortController().signal;
    await client.speech.cancel('a', 's', OPERATION, { signal });
    expect(fetch.mock.calls[0]?.[0]).toBe(
      `/api/agents/a/sessions/s/voice/speech/${OPERATION}`,
    );
    expect(fetch.mock.calls[0]?.[1]?.signal).toBe(signal);
  });

  it('rejects a declared length that differs from the streamed WAV bytes', async () => {
    const bytes = wav();
    const fetch = vi.fn(
      async (
        _input: Parameters<typeof globalThis.fetch>[0],
        _init?: RequestInit,
      ) =>
        new Response(bytes, {
          headers: {
            'content-type': 'audio/wav',
            'content-length': String(bytes.length + 1),
          },
        }),
    );
    const speech = createDaemonClient({
      baseUrl: '',
      fetch: fetch as typeof globalThis.fetch,
    }).speech;
    await expect(speech.generate('a', 's', input)).rejects.toThrow(
      'Invalid bounded response length',
    );
  });

  it('waits for an oversized stream cancellation to settle before rejecting', async () => {
    let settleCancel!: () => void;
    const cancellation = new Promise<void>((resolve) => {
      settleCancel = resolve;
    });
    const cancelled = vi.fn(() => cancellation);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(5760045));
      },
      cancel: cancelled,
    });
    const fetch = vi.fn(
      async (
        _input: Parameters<typeof globalThis.fetch>[0],
        _init?: RequestInit,
      ) => new Response(stream, { headers: { 'content-type': 'audio/wav' } }),
    );
    const speech = createDaemonClient({
      baseUrl: '',
      fetch: fetch as typeof globalThis.fetch,
    }).speech;
    let settled = false;
    const result = speech.generate('a', 's', input).finally(() => {
      settled = true;
    });
    try {
      await vi.waitFor(() => expect(cancelled).toHaveBeenCalledOnce());
      expect(settled).toBe(false);
    } finally {
      settleCancel();
    }
    await expect(result).rejects.toThrow('Bounded response too large');
    expect(settled).toBe(true);
  });

  it.each([
    { available: true, reason: 'disabled' },
    { available: false, reason: 'available' },
    { maxAudioBytes: 5760045 },
    { unexpected: 'provider details' },
  ])('rejects mismatched or extended capability replies', async (patch) => {
    const fetch = vi.fn(
      async (
        _input: Parameters<typeof globalThis.fetch>[0],
        _init?: RequestInit,
      ) => Response.json({ ...capability, ...patch }),
    );
    const speech = createDaemonClient({
      baseUrl: '',
      fetch: fetch as typeof globalThis.fetch,
    }).speech;
    await expect(speech.capabilities('a', 's')).rejects.toThrow(
      'Invalid speech response',
    );
  });
});
