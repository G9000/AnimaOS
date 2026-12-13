import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DaemonHttpError } from '@animaos/sdk';
import type { CaptureState } from '../../lib/audio-capture';
import { LocalVoicePreview } from './LocalVoicePreview';

const mocks = vi.hoisted(() => ({
  checkLocal: vi.fn(),
  previewLocal: vi.fn(),
  cancelPreview: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  dispose: vi.fn(),
  takeRecording: vi.fn(),
  publish: (_event: CaptureState) => {},
}));

vi.mock('../../lib/daemon-api', () => ({ daemon: { voice: mocks } }));
vi.mock('../../lib/audio-capture', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/audio-capture')>()),
  createMicrophoneCapture: (observer: (event: CaptureState) => void) => {
    mocks.publish = observer;
    return mocks;
  },
}));

beforeEach(() => vi.resetAllMocks());
afterEach(() => vi.useRealTimers());

describe('local voice preview', () => {
  it('releases a stalled mic request and ignores late permission events', () => {
    vi.useFakeTimers();
    mocks.start.mockImplementation(() => mocks.publish({ status: 'requesting' }));
    render(<LocalVoicePreview />);
    fireEvent.click(screen.getByRole('button', { name: 'Record sample' }));
    const late = mocks.publish;
    act(() => { vi.advanceTimersByTime(30_000); });
    expect(mocks.dispose).toHaveBeenCalledOnce();
    expect(screen.getByRole('alert')).toHaveTextContent(/microphone access/i);
    expect(screen.getByRole('button', { name: 'Record sample' })).toBeEnabled();
    act(() => late({ status: 'recording', startedAt: 0, deviceLabel: 'Late mic' }));
    expect(screen.queryByText(/Late mic/)).toBeNull();
    expect(mocks.previewLocal).not.toHaveBeenCalled();
    expect(mocks.cancelPreview).not.toHaveBeenCalled();
  });

  it('cancels a stalled check and keeps its late reply out of the next check', async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    mocks.checkLocal.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }))
      .mockRejectedValueOnce(new DaemonHttpError(503, {}));
    mocks.cancelPreview.mockResolvedValue(undefined);
    render(<LocalVoicePreview />);
    const check = () => fireEvent.click(screen.getByRole('button', { name: 'Check local model' }));
    check();
    const [id, options] = mocks.checkLocal.mock.calls[0];
    act(() => { vi.advanceTimersByTime(50_000); });
    expect(options.signal.aborted).toBe(true);
    expect(mocks.cancelPreview).toHaveBeenCalledExactlyOnceWith(id);
    expect(screen.getByRole('alert')).toHaveTextContent(/timed out/i);
    await act(async () => { check(); });
    await act(async () => finish());
    expect(screen.getByRole('alert')).toHaveTextContent(/unavailable/);
    expect(screen.queryByText('Local Whisper is ready.')).toBeNull();
  });

  it('checks the model separately, then previews editable text from the default microphone', async () => {
    mocks.checkLocal.mockResolvedValue(undefined);
    mocks.previewLocal.mockResolvedValue('sample words');
    const wav = new File(['wav'], 'recording.wav', { type: 'audio/wav' });
    mocks.takeRecording.mockReturnValue(wav);
    render(<LocalVoicePreview />);
    expect(mocks.checkLocal).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Check local model' }));
    expect(await screen.findByText('Local Whisper is ready.')).toBeVisible();
    expect(mocks.start).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Record sample' }));
    act(() => mocks.publish({ status: 'recording', startedAt: 0, deviceLabel: 'USB microphone' }));
    expect(screen.getByText('Recording with USB microphone.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Stop sample' }));
    expect(mocks.stop).toHaveBeenCalledOnce();
    act(() => mocks.publish({ status: 'ready', fileName: 'recording.wav', sizeBytes: 3, durationMs: 100, limitReached: false }));
    const transcript = await screen.findByRole('textbox', { name: 'Sample transcript' });
    expect(transcript).toHaveValue('sample words');
    fireEvent.change(transcript, { target: { value: 'edited words' } });
    expect(transcript).toHaveValue('edited words');
    expect(mocks.previewLocal).toHaveBeenCalledExactlyOnceWith(expect.any(String), wav, { signal: expect.any(AbortSignal) });
  });

  it('keeps an unavailable model and unplugged microphone visible as separate errors', async () => {
    mocks.checkLocal.mockRejectedValue(new DaemonHttpError(503, {}));
    render(<LocalVoicePreview />);
    fireEvent.click(screen.getByRole('button', { name: 'Check local model' }));
    expect(await screen.findByText(/Local Whisper is unavailable/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Record sample' }));
    act(() => mocks.publish({ status: 'error', reason: 'device_lost' }));
    expect(screen.getByText('The microphone became unavailable.')).toBeVisible();
    expect(screen.getByText(/Local Whisper is unavailable/)).toBeVisible();
    expect(mocks.previewLocal).not.toHaveBeenCalled();
  });
});
