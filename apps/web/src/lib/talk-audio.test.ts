import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createMicrophoneCapture } from './audio-capture';
import { createTalkAudio, isTalkAudioSupported } from './talk-audio';

class Track extends EventTarget {
  kind = 'audio';
  enabled = true;
  muted = false;
  readyState = 'live';
  stop = vi.fn(() => {
    this.readyState = 'ended';
  });
}

class Context {
  state = 'suspended';
  sampleRate: number;
  currentTime = 0;
  destination = {};
  audioWorklet = { addModule: vi.fn(async () => {}) };
  resume = vi.fn(async () => {
    this.state = 'running';
  });
  suspend = vi.fn(async () => {
    this.state = 'suspended';
  });
  close = vi.fn(async () => {
    this.state = 'closed';
  });
  createBuffer = (_channels: number, length: number, rate: number) => ({
    getChannelData: () => new Float32Array(length),
    duration: length / rate,
  });
  createBufferSource = () =>
    Object.assign(new EventTarget(), {
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    });
  createMediaStreamSource = () => ({ connect: vi.fn(), disconnect: vi.fn() });
  constructor(options: AudioContextOptions) {
    this.sampleRate = options.sampleRate ?? 48_000;
    contexts.push(this);
  }
}

class Worklet {
  port = {
    onmessage: null as ((event: { data: unknown }) => void) | null,
    postMessage: vi.fn(),
    close: vi.fn(),
  };
  connect = vi.fn();
  disconnect = vi.fn();
  constructor(readonly name: string) {}
  message(type: string, data: Record<string, unknown> = {}, epoch = 1) {
    this.port.onmessage?.({ data: { type, epoch, ...data } });
  }
}

let track: Track;
let contexts: Context[];
let input: Worklet;
let permission: ReturnType<typeof vi.fn>;
const stream = () => ({ getTracks: () => [track] });

function session() {
  const callbacks = {
    onPlaying: vi.fn(),
    onSpeechStart: vi.fn(),
    onFalseStart: vi.fn(),
    onTurn: vi.fn(),
    onError: vi.fn(),
    onLevel: vi.fn(),
  };
  const audio = createTalkAudio({ deviceId: 'test-mic', ...callbacks });
  return { audio, ...callbacks };
}

beforeEach(() => {
  vi.useFakeTimers();
  track = new Track();
  contexts = [];
  permission = vi.fn(async () => stream());
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: permission } });
  vi.stubGlobal('AudioContext', Context);
  vi.stubGlobal(
    'AudioWorkletNode',
    function AudioWorkletNode(_context: Context, name: string) {
      input = new Worklet(name);
      return input;
    },
  );
});

afterEach(async () => {
  await vi.advanceTimersByTimeAsync(0);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('acquires only after an explicit start, pauses output only, and produces a single valid WAV per turn', async () => {
  const { audio, onSpeechStart, onFalseStart, onTurn, onError } = session();
  expect(isTalkAudioSupported()).toBe(true);
  expect(permission).not.toHaveBeenCalled();
  expect(contexts).toHaveLength(0);
  const starting = audio.start();
  expect(permission).toHaveBeenCalledWith({
    audio: expect.objectContaining({
      echoCancellation: { ideal: true },
      noiseSuppression: { ideal: true },
      deviceId: { exact: 'test-mic' },
    }),
    video: false,
  });
  await starting;
  const [speaker, mic] = contexts;
  expect(input.name).toBe('anima-talk-v1');
  expect(mic.sampleRate).toBe(16_000);
  expect(input.port.postMessage).toHaveBeenCalledWith({
    type: 'listen',
    enabled: true,
    epoch: 1,
  });
  audio.setSpeaking(true);
  expect(input.port.postMessage).toHaveBeenLastCalledWith({
    type: 'speaking',
    active: true,
  });
  input.message('speech', { interrupted: true });
  expect(onSpeechStart).toHaveBeenCalledWith(true);
  expect(speaker.suspend).toHaveBeenCalledOnce();
  expect(mic.suspend).not.toHaveBeenCalled();
  input.message('false-start');
  expect(onFalseStart).toHaveBeenCalledOnce();
  expect(speaker.resume).toHaveBeenCalledTimes(2);
  audio.setSpeaking(false);
  input.message('speech', { interrupted: false });
  const samples = new Int16Array(3200);
  samples.set([-32768, -16384, 0, 16384, 32767]);
  input.message('turn', { samples });
  expect(onTurn).toHaveBeenCalledOnce();
  const [file, interrupted] = onTurn.mock.calls[0] as [File, boolean];
  expect(interrupted).toBe(false);
  expect(file).toMatchObject({
    size: 6444,
    type: 'audio/wav',
    name: 'recording.wav',
  });
  const bytes = Buffer.from(await file.arrayBuffer());
  expect(bytes.toString('ascii', 0, 4)).toBe('RIFF');
  expect(bytes.toString('ascii', 8, 16)).toBe('WAVEfmt ');
  expect(bytes.readUInt32LE(24)).toBe(16_000);
  expect(bytes.readUInt32LE(40)).toBe(6400);
  expect(bytes.readInt16LE(44)).toBe(-32768);
  expect(bytes.readInt16LE(52)).toBe(32767);
  audio.clear();
  await vi.advanceTimersByTimeAsync(121_000);
  expect(track.stop).not.toHaveBeenCalled();
  expect(onError).not.toHaveBeenCalled();
  audio.stop();
  audio.stop();
  expect(track.stop).toHaveBeenCalledOnce();
  expect(input.port.close).toHaveBeenCalledOnce();
  for (const context of contexts) expect(context.close).toHaveBeenCalledOnce();
});

it('disables the real track on mute and discards stale turns after mute or exit', async () => {
  const { audio, onTurn, onError, onSpeechStart } = session();
  await audio.start();
  const stale = input.port.onmessage!;
  audio.setMuted(true);
  expect(track.enabled).toBe(false);
  input.message('speech', { interrupted: false }, 2);
  audio.setMuted(false);
  expect(track.enabled).toBe(true);
  input.message('speech', { interrupted: false }, 1);
  audio.setMuted(true);
  input.message('speech', { interrupted: false }, 4);
  audio.setMuted(false);
  input.message('turn', { samples: new Int16Array(3100) }, 3);
  audio.stop();
  stale({ data: { type: 'speech', epoch: 5, interrupted: false } });
  expect(onSpeechStart).not.toHaveBeenCalled();
  expect(onTurn).not.toHaveBeenCalled();
  expect(onError).not.toHaveBeenCalled();
});

it.each(['ended', 'mute', 'unexpected packet'])(
  'stops both graphs on %s',
  async (cause) => {
    const { audio, onError, onTurn } = session();
    await audio.start();
    if (cause === 'unexpected packet')
      input.message('turn', { samples: new Int16Array(100) });
    else {
      if (cause === 'mute') track.muted = true;
      track.dispatchEvent(new Event(cause));
      await vi.advanceTimersByTimeAsync(2000);
    }
    expect(onError).toHaveBeenCalledOnce();
    expect(onTurn).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalledOnce();
    for (const context of contexts)
      expect(context.close).toHaveBeenCalledOnce();
  },
);

it('reserves the ordinary recorder until cancellation and late permission have settled', async () => {
  let grant!: () => void;
  permission.mockImplementation(
    () =>
      new Promise((resolve) => {
        grant = () => resolve(stream());
      }),
  );
  const { audio, onError } = session();
  const starting = audio.start();
  audio.stop();
  await expect(starting).rejects.toMatchObject({ name: 'AbortError' });
  const changes = vi.fn();
  const other = createMicrophoneCapture(changes);
  other.start();
  expect(changes).toHaveBeenLastCalledWith({ status: 'error', reason: 'busy' });
  expect(permission).toHaveBeenCalledOnce();
  grant();
  await vi.advanceTimersByTimeAsync(0);
  expect(track.stop).toHaveBeenCalledOnce();
  expect(onError).not.toHaveBeenCalled();
  other.dispose();
});

it('surfaces denied permission once without exposing device details', async () => {
  permission.mockRejectedValue({
    name: 'NotAllowedError',
    message: 'private trace',
  });
  const { audio, onError } = session();
  await expect(audio.start()).rejects.toThrow('Microphone access was denied.');
  expect(onError).not.toHaveBeenCalled();
  for (const context of contexts) expect(context.close).toHaveBeenCalledOnce();
});

it('rejects startup when a blocked device refuses the requested mute', async () => {
  const { audio, onError } = session();
  Object.defineProperty(track, 'enabled', { get: () => true, set: () => {} });
  audio.setMuted(true);
  await expect(audio.start()).rejects.toThrow(
    'The microphone became unavailable.',
  );
  expect(onError).not.toHaveBeenCalled();
  expect(track.stop).toHaveBeenCalledOnce();
  for (const context of contexts) expect(context.close).toHaveBeenCalledOnce();
});

it('mutes the granted track immediately while the capture module is still loading', async () => {
  let allow!: () => void;
  const moduleReady = new Promise<void>((resolve) => {
    allow = resolve;
  });
  vi.stubGlobal(
    'AudioContext',
    class extends Context {
      override audioWorklet = { addModule: vi.fn(() => moduleReady) };
    },
  );
  const { audio } = session();
  audio.setMuted(true);
  const starting = audio.start();
  await vi.advanceTimersByTimeAsync(0);
  const enabledBeforeModule = track.enabled;
  allow();
  await starting;
  audio.stop();
  expect(enabledBeforeModule).toBe(false);
  expect(track.stop).toHaveBeenCalledOnce();
});

it('does not emit speech after a playback change synchronously ends the session', async () => {
  const { audio, onPlaying, onSpeechStart } = session();
  await audio.start();
  audio.enqueue(new Uint8Array(4000));
  onPlaying.mockImplementationOnce(() => audio.stop());
  input.message('speech', { interrupted: true });
  expect(onSpeechStart).not.toHaveBeenCalled();
  expect(track.stop).toHaveBeenCalledOnce();
});
