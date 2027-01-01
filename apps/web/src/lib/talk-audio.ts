import {
  captureErrorMessages,
  createMicrophoneCapture,
  isMicrophoneCaptureSupported,
} from './audio-capture';
import { MIC_START_TIMEOUT_MESSAGE, MIC_START_TIMEOUT_MS } from './local-voice';
import moduleUrl from './talk-capture.worklet.js?url&no-inline';
import { createTalkPlayback } from './talk-playback';

export interface TalkAudioOptions {
  deviceId?: string;
  onSpeechStart: (interruption: boolean) => void;
  onTurn: (file: File, interruption: boolean) => void;
  stream?: never;
  onFalseStart: () => void;
  onError: (message: string) => void;
  onLevel?: (level: number) => void;
  onPlaying?: (playing: boolean) => void;
}

export interface LiveAudioOptions extends Omit<
  TalkAudioOptions,
  'onTurn' | 'stream'
> {
  onTurn?: never;
  stream: {
    frame: (pcm: Uint8Array) => void;
    quiet: () => void;
  };
}

export interface TalkAudio {
  start(): Promise<void>;
  setMuted(muted: boolean): void;
  setSpeaking(speaking: boolean): void;
  enqueue(pcm: Uint8Array, sampleRate?: 44100 | 24000): void;
  finish(): Promise<void>;
  pause(): void;
  resume(): void;
  clear(): void;
  stop(): void;
}

export const isTalkAudioSupported = isMicrophoneCaptureSupported;

function recording(samples: Int16Array) {
  const buffer = new ArrayBuffer(44 + samples.byteLength);
  const view = new DataView(buffer);
  view.setUint32(0, 0x52494646); // RIFF
  view.setUint32(4, buffer.byteLength - 8, true);
  view.setUint32(8, 0x57415645); // WAVE
  view.setUint32(12, 0x666d7420); // fmt
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16_000, true);
  view.setUint32(28, 32_000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  view.setUint32(36, 0x64617461); // data
  view.setUint32(40, samples.byteLength, true);
  for (let i = 0; i < samples.length; i++)
    view.setInt16(44 + i * 2, samples[i], true);
  return new File([buffer], 'recording.wav', { type: 'audio/wav' });
}

export function createTalkAudio(
  options: TalkAudioOptions | LiveAudioOptions,
): TalkAudio {
  const lifetime = new AbortController();
  let player: ReturnType<typeof createTalkPlayback> | undefined;
  let track: MediaStreamTrack | undefined;
  let port: MessagePort | undefined;
  let pending:
    { resolve: () => void; reject: (error: Error) => void } | undefined;
  let startup: ReturnType<typeof setTimeout> | undefined;
  let blocked: ReturnType<typeof setTimeout> | undefined;
  let outputReady = false;
  let stopped = false;
  let muted = false;
  let playing = false;
  let speaking = false;
  let epoch = 0;
  let tentative: boolean | undefined;

  function close(error: Error) {
    if (stopped) return;
    stopped = true;
    clearTimeout(startup);
    clearTimeout(blocked);
    pending?.reject(error);
    pending = undefined;
    lifetime.abort();
    track = port = undefined;
    capture.dispose();
    player?.stop();
    player = undefined;
  }

  function fail(message: string) {
    if (stopped) return;
    const active = !pending;
    close(new Error(message));
    if (active) options.onError(message);
  }

  function checkBlocked() {
    clearTimeout(blocked);
    if (track?.muted && !muted) {
      blocked = setTimeout(() => {
        if (track?.muted && !muted) fail(captureErrorMessages.device_lost);
      }, 1500);
    }
  }

  function falseStart() {
    tentative = undefined;
    player?.resume();
    if (!stopped) options.onFalseStart();
  }

  function updateInput() {
    if (!track) return;
    try {
      track.enabled = !muted;
      if (track.enabled !== !muted)
        return fail(captureErrorMessages.device_lost);
      checkBlocked();
      if (!port || !outputReady) return;
      port.postMessage({
        type: 'listen',
        enabled: !muted,
        epoch: ++epoch,
        ...(options.stream && { stream: true }),
      });
      if (tentative !== undefined) falseStart();
    } catch {
      fail(captureErrorMessages.capture_failed);
    }
  }

  function updateOutput() {
    if (stopped) return;
    try {
      port?.postMessage({ type: 'speaking', active: speaking || playing });
    } catch {
      fail(captureErrorMessages.capture_failed);
    }
  }

  function receive(value: unknown) {
    if (stopped || muted || pending) return;
    if (!value || typeof value !== 'object')
      return fail(captureErrorMessages.invalid_audio);
    const data = value as Record<string, unknown>;
    if (data.epoch !== epoch) return;
    if (
      options.stream &&
      data.type === 'frame' &&
      data.samples instanceof Int16Array &&
      data.samples.length === 16_000
    ) {
      options.stream.frame(
        new Uint8Array(
          data.samples.buffer,
          data.samples.byteOffset,
          data.samples.byteLength,
        ),
      );
      return;
    }
    if (options.stream && data.type === 'quiet' && tentative !== undefined) {
      tentative = undefined;
      options.stream.quiet();
      return;
    }
    if (data.type === 'level') {
      if (typeof data.rms === 'number' && data.rms >= 0 && data.rms <= 1)
        options.onLevel?.(data.rms);
      return;
    }
    if (
      data.type === 'speech' &&
      tentative === undefined &&
      typeof data.interrupted === 'boolean'
    ) {
      tentative = data.interrupted || playing || speaking;
      if (!options.stream) player?.pause();
      if (!stopped && tentative !== undefined) options.onSpeechStart(tentative);
    } else if (data.type === 'false-start' && tentative !== undefined) {
      falseStart();
    } else if (
      options.onTurn &&
      data.type === 'turn' &&
      tentative !== undefined &&
      data.samples instanceof Int16Array &&
      data.samples.length > 0 &&
      data.samples.length <= 16_000 * 120
    ) {
      const interrupted = tentative;
      tentative = undefined;
      options.onTurn(recording(data.samples), interrupted);
    } else if (data.type === 'error' && data.reason === 'too_long') {
      fail(
        'Talk stopped after two minutes of continuous speech. Try a shorter message.',
      );
    } else {
      fail(captureErrorMessages.invalid_audio);
    }
  }

  function ready() {
    if (!pending || !outputReady || !port) return;
    clearTimeout(startup);
    updateInput();
    updateOutput();
    if (stopped) return;
    pending.resolve();
    pending = undefined;
  }

  const capture = createMicrophoneCapture(
    (state) => {
      if (state.status === 'error') fail(captureErrorMessages[state.reason]);
      else if (state.status === 'recording') ready();
    },
    {
      deviceId: options.deviceId,
      continuous: {
        moduleUrl,
        processorName: 'anima-talk-v1',
        acquired(input) {
          track = input;
          track.addEventListener('mute', checkBlocked, {
            signal: lifetime.signal,
          });
          updateInput();
        },
        connected(messages) {
          port = messages;
        },
        receive,
      },
    },
  );

  return {
    start() {
      if (pending || stopped || player || !isTalkAudioSupported())
        return Promise.reject(new Error(captureErrorMessages.unsupported));
      return new Promise<void>((resolve, reject) => {
        pending = { resolve, reject };
        startup = setTimeout(
          () => fail(MIC_START_TIMEOUT_MESSAGE),
          MIC_START_TIMEOUT_MS,
        );
        try {
          player = createTalkPlayback(
            (active) => {
              if (stopped) return;
              playing = active;
              updateOutput();
              if (!stopped) options.onPlaying?.(active);
            },
            fail,
            !!options.stream,
          );
          void player.start().then(
            () => {
              outputReady = true;
              ready();
            },
            () => fail('Audio playback could not start.'),
          );
          capture.start();
        } catch {
          fail(captureErrorMessages.capture_failed);
        }
      });
    },
    setMuted(value) {
      if (muted === value) return;
      muted = value;
      updateInput();
    },
    setSpeaking(value) {
      speaking = value;
      updateOutput();
    },
    enqueue: (pcm, rate) => player?.enqueue(pcm, rate),
    finish: () => player?.finish() ?? Promise.resolve(),
    pause: () => player?.pause(),
    resume: () => player?.resume(),
    clear: () => player?.clear(),
    stop: () => close(new DOMException('Talk ended.', 'AbortError')),
  };
}
