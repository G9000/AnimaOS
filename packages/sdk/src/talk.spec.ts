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
