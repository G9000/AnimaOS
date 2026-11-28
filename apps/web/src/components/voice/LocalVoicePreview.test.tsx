import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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

describe('local voice preview', () => {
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
