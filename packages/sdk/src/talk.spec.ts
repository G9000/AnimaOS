import { describe, expect, it, vi } from 'vitest';
import { createDaemonClient } from './client.js';
import type { TalkFrame, TalkVoice } from './speech.js';

const operationId = '123e4567-e89b-42d3-a456-426614174000';
const input = {
  operationId,
  messageId: 'reply-1',
  text: 'Hello',
  consent: true as const,
  voice: 'US_Emma' as TalkVoice,
};
const start = { type: 'start', sampleRate: 44100, text: 'Hello.' };
const audio = { type: 'audio', pcm: 'AID/fw==' };
const done = { type: 'done', bytes: 4 };

function events(...frames: unknown[]) {
  return frames
    .map((value) => 'data: ' + JSON.stringify(value) + '\r\n\r\n')
    .join('');
}

function stream(body: string, type = 'text/event-stream; charset=utf-8') {
  const data = new TextEncoder().encode(body);
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const offset of [0, 3, 51, 73]) {
          const end =
            offset === 0
              ? 3
              : offset === 3
                ? 51
                : offset === 51
                  ? 73
                  : data.length;
          if (offset < data.length) controller.enqueue(data.slice(offset, end));
        }
        controller.close();
      },
    }),
    { headers: { 'content-type': type } },
  );
}

function fixture() {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const speech = createDaemonClient({ baseUrl: '', fetch }).speech;
  return {
    speech,
    fetch,
    async read(voice: TalkVoice = 'US_Emma', text = input.text) {
      const frames: TalkFrame[] = [];
      for await (const frame of speech.talk('a', 'chat:test', {
        ...input,
        text,
        voice,
      }))
        frames.push(frame);
      return frames;
    },
  };
}

describe('Talk playback', () => {
  it('warms only on explicit request and fingerprints the full saved reply', async () => {
    const { fetch, speech, read } = fixture();
    fetch
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(stream(events(start, audio, done)));
    await speech.warmMing('a', 'chat:test', operationId);
    expect(fetch.mock.calls[0][0]).toBe(
      '/api/agents/a/sessions/chat%3Atest/voice/talk/warm',
    );
    expect(fetch.mock.calls[0][1]).toMatchObject({
      method: 'POST',
      redirect: 'error',
      body: JSON.stringify({ operationId }),
    });
    expect(await read()).toEqual([
      start,
      { type: 'audio', pcm: new Uint8Array([0, 128, 255, 127]) },
    ]);
    const [url, init] = fetch.mock.calls[1];
    expect(url).toBe('/api/agents/a/sessions/chat%3Atest/voice/talk');
    expect(init).toMatchObject({
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      operationId,
      consent: true,
      messageId: 'reply-1',
      voice: 'US_Emma',
      textSha256:
        '185f8db32271fe25f561a6fc938b2e264306ec304eda518007d1764826381969',
    });
  });

  it('handles long replies and UTF-8 across chunk boundaries without forwarding text', async () => {
    const { fetch, read } = fixture();
    const message = { ...start, text: '你好，今天好吗？', sampleRate: null };
    fetch.mockResolvedValueOnce(stream(events(message, { ...done, bytes: 0 })));
    expect(await read('browser', '你好'.repeat(10000))).toEqual([message]);
    expect(String(fetch.mock.calls[0][1]?.body).length).toBeLessThan(512);
    fetch.mockResolvedValueOnce(
      stream(events({ ...start, sampleRate: 24000 }, audio, done)),
    );
    expect((await read('bf_emma'))[0]).toEqual({ ...start, sampleRate: 24000 });
  });

  it('rejects incomplete, extra, malformed or out-of-order packets', async () => {
    const { fetch, read } = fixture();
    for (const body of [
      '',
      events(start),
      events(start, audio),
      events(audio, start, done),
      events(start, { type: 'error' }),
      events({ ...start, text: 'a'.repeat(321) }, audio, done),
      events({ ...start, sampleRate: 24000 }, audio, done),
      events(start, { ...audio, private: true }, done),
      events(start, audio, done, audio),
      events(start, { ...audio, pcm: 'AA==' }, { type: 'done', bytes: 1 }),
      events(start, { ...audio, pcm: '!!!!' }, done),
      events(start, audio, { type: 'done', bytes: 8 }),
      events(start, { type: 'done', bytes: 0 }),
      events(start, audio, done).trim(),
      'data: ' + ' '.repeat(102400),
      'data: ' + ' '.repeat(102400) + '\n\n',
    ]) {
      fetch.mockResolvedValueOnce(stream(body));
      await expect(read()).rejects.toThrow(
        /invalid|incomplete|truncated|too large/i,
      );
    }
    fetch.mockResolvedValueOnce(
      stream(events(start, audio, done), 'application/json'),
    );
    await expect(read()).rejects.toThrow('Invalid daemon event stream');
    fetch.mockResolvedValueOnce(
      stream(events({ ...start, sampleRate: null }, audio, done)),
    );
    await expect(read('browser')).rejects.toThrow(
      'Invalid or interrupted Talk stream',
    );
    fetch.mockResolvedValueOnce(
      new Response('private details', { status: 404 }),
    );
    await expect(read()).rejects.toMatchObject({
      status: 404,
      body: undefined,
    });
  });

  it('rejects unexpected voice selections and invalid consent before fetching', async () => {
    const { speech, fetch, read } = fixture();
    await expect(read('not-a-voice' as TalkVoice)).rejects.toThrow(
      'Invalid Talk operation',
    );
    await expect(
      speech.talk('a', 's', { ...input, consent: false as true }).next(),
    ).rejects.toThrow('Invalid Talk operation');
    await expect(speech.warmMing('a', 's', 'invalid')).rejects.toThrow(
      'Invalid speech operation',
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('cancels the reader when the listener leaves before generation finishes', async () => {
    const { speech, fetch } = fixture();
    const cancel = vi.fn();
    fetch.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(events(start)));
          },
          cancel,
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      ),
    );
    const reader = speech.talk('a', 's', input);
    expect((await reader.next()).value).toEqual(start);
    await reader.return(undefined);
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });
});

describe('Live voice', () => {
  const startLive = { operationId, consent: true as const };
  const ready = { type: 'ready' };
  const offer = {
    type: 'offer',
    key: crypto.randomUUID(),
    text: 'Check the build.',
  };
  const end = { type: 'error', reason: 'expired' };

  it('keeps consuming speech during a pending task and sends only the result reference', async () => {
    const { fetch, speech } = fixture();
    const path = '/api/agents/a/sessions/chat%3Atest/voice/live/' + operationId;
    const block = new Uint8Array(32_000);
    block.set([0, 128, 255, 127]);
    const resolve = {
      type: 'resolve',
      key: offer.key,
      outcome: 'completed',
    } as const;
    fetch
      .mockResolvedValueOnce(
        stream(
          ':\n\n' +
            events(
              ready,
              offer,
              { ...audio, unit: 7 },
              { type: 'boundary', unit: 7 },
              end,
            ),
        ),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const seen = [];
    for await (const frame of speech.openLive('a', 'chat:test', startLive)) {
      seen.push(frame);
      if (frame.type === 'offer')
        await speech.liveInput('a', 'chat:test', operationId, {
          type: 'audio',
          index: 0,
          pcm: block,
        });
      if (frame.type === 'audio')
        await speech.liveInput('a', 'chat:test', operationId, resolve);
    }
    expect(seen).toEqual([
      ready,
      offer,
      { type: 'audio', unit: 7, pcm: block.slice(0, 4) },
      { type: 'boundary', unit: 7 },
      end,
    ]);
    for (const [url, init] of fetch.mock.calls) {
      expect(url).toBe(path);
      expect(init).toMatchObject({ cache: 'no-store', redirect: 'error' });
    }
    expect(fetch.mock.calls[0][1]).toMatchObject({
      method: 'POST',
      body: '{"consent":true}',
    });
    expect(fetch.mock.calls[1][1]).toMatchObject({
      method: 'PUT',
      body: JSON.stringify({
        type: 'audio',
        index: 0,
        pcm: btoa(String.fromCharCode(...block)),
      }),
    });
    expect(fetch.mock.calls[2][1]).toMatchObject({
      method: 'PUT',
      body: JSON.stringify(resolve),
    });
  });

  it('pairs one bounded JPEG with a second of audio only on explicit screen requests', async () => {
    const { fetch, speech } = fixture();
    const jpeg = '/9j/4AAQ/9k=';
    const packet = {
      type: 'audio',
      index: 0,
      pcm: new Uint8Array(32_000),
      jpeg,
    } as const;
    for (const value of [
      '',
      'https://example.invalid',
      'AA==',
      '/9j/!AAA/9k=',
      '/9j/' + 'A'.repeat(350_000),
    ]) {
      await expect(
        speech.liveInput('a', 'b', operationId, { ...packet, jpeg: value }),
      ).rejects.toThrow('Invalid Live input');
    }
    await expect(
      speech
        .openLive('a', 'b', {
          ...startLive,
          screen: 'yes' as unknown as boolean,
        })
        .next(),
    ).rejects.toThrow('Live requires consent');
    expect(fetch).not.toHaveBeenCalled();
    fetch
      .mockResolvedValueOnce(stream(events(ready, end)))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    for await (const frame of speech.openLive('a', 'b', {
      ...startLive,
      screen: true,
    })) {
      if (frame.type === 'ready')
        await speech.liveInput('a', 'b', operationId, packet);
    }
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
      consent: true,
      screen: true,
    });
    expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toMatchObject({
      type: 'audio',
      index: 0,
      jpeg,
    });
  });

  it('lists the local voice models and opens Live with the chosen one', async () => {
    const { fetch, speech } = fixture();
    const model = {
      id: 'minicpm-o-4.5',
      name: 'MiniCPM-o 4.5',
      detail: 'Lighter.',
      memoryGib: 14,
      tasks: false,
      installed: true,
    };
    const list = { enabled: true, active: model.id, models: [model] };
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), {
        headers: { 'content-type': 'application/json' },
      });
    fetch.mockResolvedValueOnce(json(list));
    await expect(speech.liveModels()).resolves.toEqual(list);
    expect(fetch.mock.calls[0][0]).toBe('/api/voice/live/models');
    for (const body of [
      { ...list, active: 'gone' },
      { ...list, enabled: 'yes' },
      { ...list, models: [{ ...model, id: '../x' }] },
      { ...list, models: [{ ...model, file: 'private' }] },
      [],
    ]) {
      fetch.mockResolvedValueOnce(json(body));
      await expect(speech.liveModels()).rejects.toThrow('Invalid Live models');
    }
    fetch.mockClear();
    await expect(
      speech.openLive('a', 'b', { ...startLive, model: '../x' }).next(),
    ).rejects.toThrow('Live requires consent');
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockResolvedValueOnce(stream(events(ready, end)));
    await speech.openLive('a', 'b', { ...startLive, model: model.id }).next();
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
      consent: true,
      model: model.id,
    });
  });

  it('keeps farewell actions separate from chat proposals and accepts late playback', async () => {
    const { fetch, speech } = fixture();
    const listen = { type: 'listening', unit: 0 };
    const stop = { type: 'stopSharing', key: crypto.randomUUID(), unit: 2 };
    const closing = { type: 'endCall', key: crypto.randomUUID(), unit: 4 };
    const caption = { type: 'caption', text: '再见。' };
    const boundary = { type: 'boundary', unit: 5 };
    fetch.mockResolvedValueOnce(
      stream(
        events(
          ready,
          listen,
          stop,
          caption,
          closing,
          boundary,
          { ...audio, unit: 5 },
          end,
        ),
      ),
    );
    const seen = [];
    for await (const frame of speech.openLive('a', 'b', startLive))
      seen.push(frame);
    expect(seen).toEqual([
      ready,
      listen,
      stop,
      caption,
      closing,
      boundary,
      { type: 'audio', unit: 5, pcm: expect.any(Uint8Array) },
      end,
    ]);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('rejects noncanonical, out-of-sequence, injected or truncated events', async () => {
    const { fetch, speech } = fixture();
    for (const sequence of [
      [offer],
      [ready, ready],
      [ready, offer],
      [ready, { ...offer, key: 'other' }],
      [ready, { ...offer, tool: 'shell' }],
      [ready, { type: 'endCall', key: offer.key, unit: -1 }],
      [
        ready,
        { type: 'stopSharing', key: offer.key, unit: 1, target: 'other' },
      ],
      [ready, { type: 'endCall', key: 'fake', unit: 1 }],
      [
        ready,
        { type: 'endCall', key: offer.key, unit: 1, text: 'Send a task' },
      ],
      [ready, { ...audio, unit: 0, pcm: 'AA==' }],
      [ready, { ...audio, unit: -1 }],
      [ready, { type: 'think', text: 'hidden' }],
    ]) {
      fetch.mockResolvedValueOnce(stream(events(...sequence)));
      const consume = async () => {
        for await (const frame of speech.openLive('a', 'b', startLive))
          expect(frame).toBeDefined();
      };
      await expect(consume()).rejects.toThrow(
        /Invalid Live|Interrupted Live|Invalid speech operation/,
      );
    }
  });

  it('requires consent and bounded audio and rejects any user-supplied result content before I/O', async () => {
    const { fetch, speech } = fixture();
    await expect(
      speech.openLive('a', 'b', { operationId, consent: false as true }).next(),
    ).rejects.toThrow('Live requires consent');
    const spoof = {
      type: 'resolve',
      key: offer.key,
      outcome: 'completed',
      answer: 'Injected',
    } as const;
    await expect(
      speech.liveInput('a', 'b', operationId, spoof),
    ).rejects.toThrow('Invalid Live input');
    for (const index of [0, 1.5, -1]) {
      await expect(
        speech.liveInput('a', 'b', operationId, {
          type: 'audio',
          index,
          pcm: new Uint8Array(index === 0 ? 31999 : 32000),
        }),
      ).rejects.toThrow('Invalid Live input');
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});
