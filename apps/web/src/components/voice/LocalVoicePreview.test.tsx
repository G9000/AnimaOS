import { createAgent } from '@ui-sdk/react/agent';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
  level: (_rms: number) => {},
}));

vi.mock('../../lib/daemon-api', () => ({ daemon: { voice: mocks } }));
vi.mock('../../lib/audio-capture', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/audio-capture')>()),
  createMicrophoneCapture: (
    observer: (event: CaptureState) => void,
    options: { onLevel(rms: number): void },
  ) => {
    mocks.publish = observer;
    mocks.level = options.onLevel;
    return mocks;
  },
}));

beforeEach(() => vi.resetAllMocks());
afterEach(() => vi.useRealTimers());

describe('local voice preview', () => {
  it('keeps the recording key on Stop while permission and audio arrive', async () => {
    const user = userEvent.setup();
    mocks.start.mockImplementation(() => mocks.publish({ status: 'requesting' }));
    render(<LocalVoicePreview />);
    const record = screen.getByRole('button', { name: 'Record sample' });
    record.focus();
    await user.keyboard(' ');
    expect(record).toHaveFocus();
    expect(record).toHaveAttribute('aria-disabled', 'true');
    await user.keyboard('{Enter}');
    expect(mocks.start).toHaveBeenCalledOnce();
    act(() => mocks.publish({ status: 'recording', startedAt: 0 }));
    expect(screen.getByRole('button', { name: 'Stop sample' })).toHaveFocus();
    await user.keyboard(' ');
    expect(mocks.stop).toHaveBeenCalledOnce();
  });

  it('exposes the local check separately from microphone capture', async () => {
    let allowMicrophone = false;
    const agent = createAgent({ allow: (step) => !step.confirm || allowMicrophone });
    mocks.checkLocal.mockResolvedValue(undefined);
    render(<LocalVoicePreview />);
    const names = agent.snapshot().map((entry) => entry.label);
    expect(names).toEqual(expect.arrayContaining(['Check local model', 'Record sample']));
    await act(async () => {
      const result = await agent.act({ steps: [{ ref: 'Check local model', action: 'press' }] });
      expect(result.ok, result.error?.message).toBe(true);
    });
    expect(mocks.checkLocal).toHaveBeenCalledOnce();
    expect(mocks.start).not.toHaveBeenCalled();
    const record = { steps: [{ ref: 'Record sample', action: 'press' }] };
    await act(async () => {
      expect((await agent.act(record)).ok).toBe(false);
      expect(mocks.start).not.toHaveBeenCalled();
      allowMicrophone = true;
      expect((await agent.act(record)).ok).toBe(true);
    });
    expect(mocks.start).toHaveBeenCalledOnce();
  });

  it('raises the dotted ribbon only with microphone levels and resets it for each recording', () => {
    const { container } = render(<LocalVoicePreview />);
    const artwork = () => container.querySelector('.voice-sample-wave img[alt=""]');
    expect(artwork()).toBeInTheDocument();
    const start = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record sample' }));
      expect(container.querySelector('.voice-level')).toBeNull();
      act(() => mocks.publish({ status: 'recording', startedAt: 0 }));
    };
    start();
    expect(artwork()).toBeNull();
    const meter = container.querySelector('.voice-level')!;
    expect(meter).toHaveAttribute('aria-hidden', 'true');
    expect(meter.querySelector('svg path')).toBeInTheDocument();
    const height = () =>
      parseFloat(container.querySelector<HTMLElement>('.voice-level > span')!.style.height);
    const flat = height();
    act(() => mocks.level(0));
    expect(height()).toBe(flat);
    act(() => mocks.level(0.04));
    const quiet = height();
    expect(quiet).toBeGreaterThan(flat);
    act(() => mocks.level(1));
    expect(height()).toBeGreaterThan(quiet);
    act(() => {
      for (let i = 0; i < 3; i++) mocks.level(0);
    });
    expect(height()).toBe(flat);
    act(() => mocks.level(1));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel preview' }));
    expect(meter).not.toBeInTheDocument();
    expect(artwork()).toBeInTheDocument();
    start();
    expect(height()).toBe(flat);
    expect(mocks.previewLocal).not.toHaveBeenCalled();
  });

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
