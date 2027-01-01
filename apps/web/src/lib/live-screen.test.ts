import { afterEach, expect, it, vi } from 'vitest';
import { chooseLiveScreen, openLiveCamera } from './live-screen';

function fixture() {
  const track = Object.assign(new EventTarget(), {
    enabled: true,
    readyState: 'live',
    muted: false,
    stop: vi.fn(),
    getSettings: () => ({ displaySurface: 'window' }),
  });
  const stream = {
    getVideoTracks: () => [track],
    getTracks: () => [track],
  };
  const select = vi.fn().mockResolvedValue(stream);
  vi.stubGlobal('navigator', {
    mediaDevices: { getDisplayMedia: select, getUserMedia: select },
  });
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage,
  } as unknown as CanvasRenderingContext2D);
  const encode = vi
    .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
    .mockReturnValue('data:image/jpeg;base64,/9j/4AAQ/9k=');
  const abort = new AbortController();
  const ended = vi.fn();
  return { select, track, play, drawImage, encode, abort, ended, stream };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('requests no system audio and releases permission even if the chooser outlives the call', async () => {
  const { abort, ended, track, select, play } = fixture();
  const choice = chooseLiveScreen(abort.signal, ended);
  abort.abort();
  await expect(choice).rejects.toThrow('View unavailable');
  expect(select).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ audio: false }),
  );
  expect(track.stop).toHaveBeenCalledOnce();
  expect(play).not.toHaveBeenCalled();
});

it('opens the chosen camera without its microphone, or the outward camera by default', async () => {
  const { abort, ended, select, track } = fixture();
  Object.assign(track, {
    label: 'Desk camera',
    getSettings: () => ({ deviceId: 'desk' }),
  });
  const camera = await openLiveCamera(abort.signal, ended, 'desk');
  expect(camera).toMatchObject({
    kind: 'camera',
    surface: 'Desk camera',
    deviceId: 'desk',
  });
  expect(select).toHaveBeenLastCalledWith({
    audio: false,
    video: expect.objectContaining({ deviceId: { ideal: 'desk' } }),
  });
  await openLiveCamera(abort.signal, ended);
  expect(select).toHaveBeenLastCalledWith({
    audio: false,
    video: expect.objectContaining({ facingMode: { ideal: 'environment' } }),
  });
  abort.abort();
  expect(track.stop).toHaveBeenCalled();
});

it('bounds large views, retries noisy frames at lower quality, and never samples a paused or ended source', async () => {
  const { abort, ended, track, drawImage, encode } = fixture();
  const screen = await chooseLiveScreen(abort.signal, ended);
  Object.defineProperties(screen.video, {
    videoWidth: { value: 3840 },
    videoHeight: { value: 2160 },
    readyState: { value: 4 },
  });
  expect(screen.surface).toBe('Window');
  expect(screen.video.muted).toBe(true);
  encode.mockReturnValueOnce('data:image/jpeg;base64,' + 'a'.repeat(350_000));
  expect(screen.frame()).toBe('/9j/4AAQ/9k=');
  expect(drawImage).toHaveBeenCalledExactlyOnceWith(
    screen.video,
    0,
    0,
    896,
    504,
  );
  expect(encode).toHaveBeenCalledTimes(2);
  screen.pause(true);
  expect(track.enabled).toBe(false);
  expect(screen.frame()).toBeUndefined();
  screen.pause(false);
  track.muted = true;
  expect(screen.frame()).toBeUndefined();
  track.dispatchEvent(new Event('ended'));
  expect(ended).toHaveBeenCalledOnce();
  screen.stop();
  abort.abort();
  expect(track.stop).toHaveBeenCalledOnce();
  expect(screen.video.srcObject).toBeNull();
  expect(screen.frame()).toBeUndefined();
  expect(drawImage).toHaveBeenCalledOnce();
});

it('releases a display that closes before the preview plays', async () => {
  const { abort, ended, track, play } = fixture();
  play.mockReturnValueOnce(new Promise<void>(() => {}));
  const choice = chooseLiveScreen(abort.signal, ended);
  await Promise.resolve();
  expect(play).toHaveBeenCalledOnce();
  track.dispatchEvent(new Event('ended'));
  await expect(choice).rejects.toThrow('View unavailable');
  expect(track.stop).toHaveBeenCalledOnce();
  expect(ended).not.toHaveBeenCalled();
});

it('releases every selected track if a browser unexpectedly supplies audio', async () => {
  const { abort, ended, track, stream } = fixture();
  const unexpected = { ...track, stop: vi.fn() };
  stream.getTracks = () => [
    track,
    Object.assign(new EventTarget(), unexpected),
  ];
  await expect(chooseLiveScreen(abort.signal, ended)).rejects.toThrow(
    'View unavailable',
  );
  expect(track.stop).toHaveBeenCalledOnce();
  expect(unexpected.stop).toHaveBeenCalledOnce();
});
