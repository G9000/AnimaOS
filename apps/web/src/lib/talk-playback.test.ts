import { afterEach, expect, it, vi } from 'vitest';
import { createTalkPlayback } from './talk-playback';

class Source extends EventTarget {
  buffer!: { samples: Float32Array; duration: number; sampleRate: number };
  start = vi.fn();
  stop = vi.fn();
  connect = vi.fn();
  disconnect = vi.fn();
}

function create() {
  const sources: Source[] = [];
  const context = {
    currentTime: 1,
    state: 'running',
    destination: {},
    resume: vi.fn(async () => {}),
    suspend: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    createBuffer: (_channels: number, length: number, sampleRate: number) => {
      const samples = new Float32Array(length);
      return {
        duration: length / sampleRate,
        sampleRate,
        samples,
        getChannelData: () => samples,
      };
    },
    createBufferSource: () => {
      const source = new Source();
      sources.push(source);
      return source;
    },
  };
  vi.stubGlobal('AudioContext', function AudioContext() {
    return context;
  });
  const playing = vi.fn();
  const failure = vi.fn();
  const audio = createTalkPlayback(playing, failure);
  return { context, audio, sources, playing, failure };
}

afterEach(() => vi.unstubAllGlobals());

it('buffers the first packet 220 ms then schedules contiguous mono PCM at both native rates', async () => {
  const { audio, sources, playing } = create();
  await audio.start();
  for (const rate of [44_100, 24_000] as const) {
    sources.length = 0;
    const packet = new Uint8Array(rate / 5);
    packet.set([0, 128, 255, 127]);
    audio.enqueue(packet.subarray(0, 1), rate);
    audio.enqueue(packet.subarray(1), rate);
    audio.enqueue(packet, rate);
    expect(sources[0].buffer.sampleRate).toBe(rate);
    expect(sources[0].buffer.samples[0]).toBe(-1);
    expect(sources[0].buffer.samples[1]).toBeCloseTo(1);
    expect(sources[0].start.mock.calls[0][0]).toBeCloseTo(1.22);
    expect(sources[1].start.mock.calls[0][0]).toBeCloseTo(1.32);
    const done = vi.fn();
    const drained = audio.finish().then(done);
    sources[0].dispatchEvent(new Event('ended'));
    await Promise.resolve();
    expect(done).not.toHaveBeenCalled();
    expect(playing).toHaveBeenLastCalledWith(true);
    sources[1].dispatchEvent(new Event('ended'));
    await drained;
    expect(playing).toHaveBeenLastCalledWith(false);
  }
  audio.stop();
});

it('suspends in place for tentative speech, clears all future samples on confirmation and ignores stale ended events', async () => {
  const { audio, sources, context, playing } = create();
  await audio.start();
  const chunk = new Uint8Array(8820);
  audio.enqueue(chunk);
  audio.pause();
  expect(context.suspend).toHaveBeenCalledOnce();
  expect(sources[0].stop).not.toHaveBeenCalled();
  audio.resume();
  expect(context.resume).toHaveBeenCalledTimes(2);
  audio.enqueue(chunk);
  const previous = sources[1];
  const drained = audio.finish();
  audio.clear();
  await drained;
  for (const node of sources) {
    expect(node.stop).toHaveBeenCalledOnce();
    expect(node.disconnect).toHaveBeenCalledOnce();
  }
  audio.enqueue(chunk);
  previous.dispatchEvent(new Event('ended'));
  expect(playing).toHaveBeenLastCalledWith(true);
  audio.stop();
  audio.stop();
  expect(context.close).toHaveBeenCalledOnce();
  expect(sources[2].stop).toHaveBeenCalledOnce();
});

it('rejects partial samples, excessive duration and mid-reply format changes', async () => {
  const { audio, sources } = create();
  await audio.start();
  audio.enqueue(new Uint8Array([1]));
  await expect(audio.finish()).rejects.toThrow('Incomplete speech stream.');
  expect(sources).toHaveLength(0);
  audio.clear();
  expect(() => audio.enqueue(new Uint8Array(10_584_002))).toThrow(
    'Invalid speech stream.',
  );
  audio.clear();
  audio.enqueue(new Uint8Array(4000));
  expect(() => audio.enqueue(new Uint8Array(4000), 24_000)).toThrow(
    'Invalid speech stream.',
  );
  audio.stop();
});

it('does not retain an unstarted source when the output device rejects playback', async () => {
  const { audio, context, sources } = create();
  await audio.start();
  const makeSource = context.createBufferSource;
  context.createBufferSource = () => {
    const source = makeSource();
    source.start.mockImplementationOnce(() => {
      throw new Error('Device lost');
    });
    return source;
  };
  expect(() => audio.enqueue(new Uint8Array(4000))).toThrow('Device lost');
  await audio.finish();
  audio.stop();
  expect(sources[0].disconnect).toHaveBeenCalledOnce();
  expect(sources[0].stop).not.toHaveBeenCalled();
  expect(context.close).toHaveBeenCalledOnce();
});
