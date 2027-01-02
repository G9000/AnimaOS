import { expect, it } from 'vitest';
import source from './talk-capture.worklet.js?raw';

interface Event {
  type: string;
  interrupted?: boolean;
  epoch: number;
  samples?: Int16Array;
}

function microphone() {
  const events: Event[] = [];
  class Port extends EventTarget {
    start() {}
    postMessage(data: Event) {
      if (data.type !== 'level') events.push(data);
    }
  }
  class Base {
    port = new Port();
  }
  type Worklet = Base & {
    process(input: Float32Array[][], output: Float32Array[][]): boolean;
  };
  let worklet!: Worklet;
  const evaluate = new Function(
    'AudioWorkletProcessor',
    'registerProcessor',
    source,
  );
  evaluate(Base, (name: string, Processor: new () => Worklet) => {
    expect(name).toBe('anima-talk-v1');
    worklet = new Processor();
  });
  function send(data: unknown) {
    worklet.port.dispatchEvent(new MessageEvent('message', { data }));
  }
  function feed(ms: number, level = 0) {
    const output = new Float32Array(128).fill(0.9);
    let remaining = 16 * ms;
    while (remaining > 0) {
      const input = new Float32Array(Math.min(128, remaining)).fill(level);
      worklet.process([[input]], [[output]]);
      remaining -= input.length;
    }
    expect(output.every((sample) => !sample)).toBe(true);
  }
  function waveform(samples: Float32Array) {
    const output = new Float32Array(128);
    for (let i = 0; i < samples.length; i += 128) {
      worklet.process([[samples.subarray(i, i + 128)]], [[output]]);
    }
  }
  send({ type: 'listen', enabled: true, epoch: 1 });
  return { events, feed, send, waveform };
}

it('keeps soft lead-ins, joins a hesitation, and splits subsequent utterances', () => {
  const { events, feed } = microphone();
  feed(500);
  feed(60, 0.003);
  feed(600, 0.12);
  feed(420);
  feed(500, -0.2);
  feed(600);
  expect(events.map((e) => e.type)).toEqual(['speech']);
  feed(500);
  expect(events.map((e) => e.type)).toEqual(['speech', 'turn']);
  const samples = events[1].samples!;
  expect(samples).toContain(98);
  expect(samples).toContain(3932);
  expect(samples).toContain(-6554);
  expect(samples.length).toBeLessThan(16_000 * 2.1);
  feed(350, 0.12);
  feed(1200);
  expect(events.map((e) => e.type)).toEqual([
    'speech',
    'turn',
    'speech',
    'turn',
  ]);
});

it('ignores short transients and quiet speaker leakage, resuming after false interruptions', () => {
  const { events, send, feed } = microphone();
  feed(40, 0.7);
  feed(1200);
  send({ type: 'speaking', active: true });
  feed(1200, 0.012);
  expect(events).toEqual([]);
  feed(160, 0.1);
  feed(600);
  expect(events.map((e) => e.type)).toEqual(['speech', 'false-start']);
  expect(events[0].interrupted).toBe(true);
  feed(520, 0.1);
  send({ type: 'speaking', active: false });
  feed(1200);
  expect(events.at(-1)).toMatchObject({ type: 'turn', interrupted: true });
});

it('learns a steady background above the initial gate and returns to listening after a turn', () => {
  const { events, feed } = microphone();
  for (let i = 0; i < 45; i++) feed(20, i % 2 ? 0.014 : 0.015);
  expect(events).toEqual([]);
  feed(340, 0.12);
  feed(1000, 0.015);
  expect(events.map((event) => event.type)).toEqual(['speech', 'turn']);
});

it('keeps a soft sentence intact when a vowel briefly holds the same volume', () => {
  const { events, feed } = microphone();
  feed(500);
  feed(420, 0.09);
  feed(120, 0.026);
  for (let i = 0; i < 20; i++) {
    feed(20, 0.019);
    feed(20, 0.028);
  }
  expect(events.map((event) => event.type)).toEqual(['speech']);
  feed(1000);
  expect(events.map((event) => event.type)).toEqual(['speech', 'turn']);
});

it('keeps the start of a short stop even when the first consonant has steady volume', () => {
  const { events, send, feed } = microphone();
  send({ type: 'speaking', active: true });
  feed(600);
  for (const level of [
    11, 38, 36, 40, 39, 30, 9, 45, 164, 155, 139, 114, 98, 90, 87, 83, 66, 64,
    15, 4, 6, 10, 26, 14, 7, 3, 1,
  ])
    feed(20, level / 1000);
  feed(1200);
  expect(events.map((event) => event.type)).toEqual(['speech', 'turn']);
  expect(events[1].interrupted).toBe(true);
  expect(events[1].samples?.includes(1245)).toBe(true);
});

it('rejects rising broadband noise and still hears the next soft utterance', () => {
  const { events, feed, waveform } = microphone();
  let seed = 1731153;
  const noise = Float32Array.from({ length: 32000 }, (_, index) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed / 2 ** 32 - 0.5) * Math.min(1, index / 9600) * 0.083;
  });
  feed(1200);
  waveform(noise);
  feed(1200);
  expect(events).toHaveLength(0);
  waveform(
    Float32Array.from(
      { length: 8000 },
      (_, index) =>
        0.012 *
        Math.sin((index * Math.PI) / 40) *
        (0.8 + 0.2 * Math.sin((index * Math.PI) / 480)),
    ),
  );
  feed(1200);
  expect(events.map((event) => event.type)).toEqual(['speech', 'turn']);
});

it('retains a soft short correction during playback', () => {
  const { events, feed, send } = microphone();
  send({ type: 'speaking', active: true });
  feed(700);
  for (const rms of [
    0.021, 0.019, 0.039, 0.042, 0.032, 0.033, 0.032, 0.02, 0.016, 0.014,
  ])
    feed(20, rms);
  feed(1000);
  expect(events.map((event) => event.type)).toEqual(['speech', 'turn']);
  expect(events.at(-1)?.interrupted).toBe(true);
});

it('discards a partial turn and pre-roll on mute and fences buffered messages by epoch', () => {
  const { events, send, feed } = microphone();
  feed(400, 0.1);
  send({ type: 'listen', enabled: false, epoch: 2 });
  feed(400, 0.6);
  feed(1300);
  send({ type: 'listen', enabled: true, epoch: 3 });
  feed(500, 0.2);
  feed(1000);
  expect(events.map((e) => [e.type, e.epoch])).toEqual([
    ['speech', 1],
    ['speech', 3],
    ['turn', 3],
  ]);
  expect(events[2].samples).not.toContain(3277);
  expect(events[2].samples).not.toContain(19660);
});

it('discards oversized or corrupt input and stops emitting audio after teardown', () => {
  for (const [duration, value] of [
    [120_020, 0.3],
    [100, Number.NaN],
  ]) {
    const { events, feed, send } = microphone();
    feed(duration, value);
    expect(events.at(-1)?.type).toBe('error');
    send({ type: 'cancel' });
    feed(500, 0.2);
    feed(1300);
    expect(events.some((e) => e.type === 'turn')).toBe(false);
  }
});

it('streams contiguous seconds across speech and quiet, discarding partial blocks on mute', () => {
  const { events, feed, send } = microphone();
  send({ type: 'listen', enabled: true, stream: true, epoch: 2 });
  feed(480, 0.25);
  feed(1520);
  expect(events.map((e) => e.type)).toEqual([
    'speech',
    'frame',
    'quiet',
    'frame',
  ]);
  const samples = events[1].samples!;
  expect(samples.length).toBe(16_000);
  expect(samples[7679]).toBe(8192);
  expect(samples[7680]).toBe(0);
  expect(events[3].samples?.some(Boolean)).toBe(false);
  feed(500, -0.3);
  send({ type: 'listen', enabled: false, epoch: 3 });
  feed(1000, 0.5);
  send({ type: 'listen', enabled: true, stream: true, epoch: 4 });
  feed(980);
  expect(events.filter((e) => e.type === 'frame')).toHaveLength(2);
  feed(20);
  expect(events.at(-1)).toMatchObject({ type: 'frame', epoch: 4 });
  expect(events.at(-1)?.samples?.some(Boolean)).toBe(false);
});

it('streams a long explanation past the recorded turn limit without making a recording', () => {
  const { events, feed, send } = microphone();
  send({ type: 'listen', enabled: true, stream: true, epoch: 2 });
  feed(121_000, 0.3);
  feed(1000);
  expect(events.filter((e) => e.type === 'frame')).toHaveLength(122);
  expect(events.filter((e) => e.type !== 'frame').map((e) => e.type)).toEqual([
    'speech',
    'quiet',
  ]);
});
