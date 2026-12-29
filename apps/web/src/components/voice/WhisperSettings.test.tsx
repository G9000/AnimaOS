import { DaemonHttpError, type WhisperStatus } from '@animaos/sdk';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createAgent } from '@ui-sdk/react/agent';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { daemon } from '../../lib/daemon-api';
import {
  notifyWhisperReady,
  readVoiceSettings,
  saveVoiceSettings,
} from '../../lib/voice-settings';
import { ProfileVoice } from '../ProfileVoice';

const missing: WhisperStatus = {
  model: 'whisper-base',
  status: 'not_installed',
  downloadBytes: 82_653_683,
  downloadedBytes: 0,
};
const ready: WhisperStatus = {
  ...missing,
  status: 'ready',
  downloadedBytes: missing.downloadBytes,
};
const label = 'Download Whisper · 83 MB';
const download = () => screen.findByRole('button', { name: label });
const microphone = () =>
  within(screen.getByRole('region', { name: 'Microphone' }));
const openOptions = () =>
  userEvent.click(screen.getByText('More voice options'));

beforeEach(() => {
  saveVoiceSettings({ playbackEngine: 'browser', language: 'ms' });
  vi.spyOn(daemon.voice, 'whisperStatus').mockResolvedValue(missing);
  vi.spyOn(daemon.voice, 'installWhisper').mockResolvedValue(ready);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  localStorage.clear();
});

it('makes Whisper discoverable without opening advanced settings or starting a download', async () => {
  let approve = false;
  const agent = createAgent({ allow: (step) => !step.confirm || approve });
  const check = vi.spyOn(daemon.voice, 'checkLocal').mockResolvedValue();
  const preview = vi.spyOn(daemon.voice, 'previewLocal');
  const settings = readVoiceSettings();
  render(<ProfileVoice agentName="Nova" />);
  const button = await download();
  expect(button).toBeVisible();
  expect(button).not.toHaveAttribute('aria-disabled');
  expect(microphone().getByText('Whisper Base')).toBeVisible();
  expect(microphone().getByText(/Hugging Face/)).toBeVisible();
  expect(
    screen.getByText('More voice options').closest('details'),
  ).not.toHaveAttribute('open');
  expect(daemon.voice.installWhisper).not.toHaveBeenCalled();
  expect(check).not.toHaveBeenCalled();
  const controls = agent
    .snapshot()
    .filter(
      (item) =>
        !item.offPage &&
        item.component !== 'more' &&
        item.component !== 'closed',
    );
  for (const item of controls) expect(item.label).toBeTruthy();
  expect(controls.map((item) => item.label)).toContain(label);
  const step = { steps: [{ ref: label, action: 'press' }] };
  await act(async () => {
    expect((await agent.act(step)).ok).toBe(false);
  });
  expect(daemon.voice.installWhisper).not.toHaveBeenCalled();
  approve = true;
  await act(async () => {
    const granted = await agent.act(step);
    expect(granted.ok, granted.error?.message).toBe(true);
  });
  expect(daemon.voice.installWhisper).toHaveBeenCalledExactlyOnceWith(true, {
    signal: expect.any(AbortSignal),
  });
  expect(await microphone().findByText(/works offline/i)).toBeVisible();
  expect(readVoiceSettings()).toEqual(settings);
  expect(check).not.toHaveBeenCalled();
  await openOptions();
  await userEvent.click(
    screen.getByRole('button', { name: 'Check local model' }),
  );
  expect(await screen.findByText('Local Whisper is ready.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Record sample' })).toBeEnabled();
  expect(preview).not.toHaveBeenCalled();
});

it('cancels its own download, rechecks and ignores a late successful result', async () => {
  let finish!: (result: WhisperStatus) => void;
  const install = vi.mocked(daemon.voice.installWhisper);
  install.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  render(<ProfileVoice agentName="Nova" />);
  await userEvent.click(await download());
  expect(
    microphone().getByRole('progressbar', { name: 'Whisper download' }),
  ).toBeVisible();
  await userEvent.click(
    microphone().getByRole('button', { name: 'Cancel Whisper download' }),
  );
  expect(install.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await act(async () => finish(ready));
  expect(await download()).toBeEnabled();
  expect(install).toHaveBeenCalledOnce();
  expect(daemon.voice.whisperStatus).toHaveBeenCalledTimes(2);
});

it('shows a download in a different window without claiming or cancelling it', async () => {
  vi.useFakeTimers();
  vi.mocked(daemon.voice.whisperStatus)
    .mockResolvedValueOnce({
      ...missing,
      status: 'installing',
      downloadedBytes: 56_000_000,
    })
    .mockResolvedValueOnce(ready);
  await act(async () => {
    render(<ProfileVoice agentName="Nova" />);
  });
  expect(microphone().getByText(/Downloading Whisper.*67%/)).toBeVisible();
  expect(microphone().queryByRole('button', { name: /Cancel/ })).toBeNull();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1100);
  });
  expect(microphone().getByText(/works offline/i)).toBeVisible();
  expect(daemon.voice.installWhisper).not.toHaveBeenCalled();
});

it('keeps failed downloads private, rechecks installed files and waits for an explicit retry', async () => {
  const install = vi.mocked(daemon.voice.installWhisper);
  install.mockRejectedValueOnce(new Error('private path'));
  render(<ProfileVoice agentName="Nova" />);
  await userEvent.click(await download());
  expect(await microphone().findByRole('alert')).not.toHaveTextContent(
    'private path',
  );
  await userEvent.click(
    microphone().getByRole('button', { name: 'Check Whisper again' }),
  );
  const retry = await download();
  expect(install).toHaveBeenCalledOnce();
  retry.focus();
  await userEvent.keyboard('{Enter}');
  expect(await microphone().findByText(/works offline/i)).toBeVisible();
  expect(install).toHaveBeenCalledTimes(2);
});

it('refreshes an open installer after installation in another tab', async () => {
  vi.mocked(daemon.voice.whisperStatus)
    .mockResolvedValueOnce(missing)
    .mockResolvedValue(ready);
  render(<ProfileVoice agentName="Nova" />);
  expect(await download()).toBeEnabled();
  act(() =>
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'anima:whisper-ready' }),
    ),
  );
  expect(await microphone().findByText(/works offline/i)).toBeVisible();
  act(() => notifyWhisperReady());
  expect(daemon.voice.whisperStatus).toHaveBeenCalledTimes(2);
  expect(daemon.voice.installWhisper).not.toHaveBeenCalled();
});

it('follows an installation already started by a different tab when a request races', async () => {
  vi.mocked(daemon.voice.installWhisper).mockRejectedValueOnce(
    new DaemonHttpError(429, {}),
  );
  vi.mocked(daemon.voice.whisperStatus)
    .mockResolvedValueOnce(missing)
    .mockResolvedValue({
      ...missing,
      status: 'installing',
      downloadedBytes: 56_000_000,
    });
  render(<ProfileVoice agentName="Nova" />);
  await userEvent.click(await download());
  expect(
    await microphone().findByText(/Downloading Whisper.*67%/),
  ).toBeVisible();
  expect(microphone().queryByRole('button', { name: /Cancel/ })).toBeNull();
  expect(daemon.voice.installWhisper).toHaveBeenCalledOnce();
});

it('stops an unfinished download on leaving Voice settings', async () => {
  const install = vi.mocked(daemon.voice.installWhisper);
  install.mockReturnValueOnce(new Promise(() => {}));
  const { unmount } = render(<ProfileVoice agentName="Nova" />);
  await userEvent.click(await download());
  unmount();
  expect(install.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(daemon.voice.whisperStatus).toHaveBeenCalledOnce();
});

it('installs Whisper for audio files without enabling a disabled microphone', async () => {
  saveVoiceSettings({ dictationEngine: 'off' });
  render(<ProfileVoice agentName="Nova" />);
  await userEvent.click(await download());
  expect(await microphone().findByText(/Dictation is off/)).toBeVisible();
  expect(screen.getByLabelText('Input device')).toHaveValue('off');
  expect(readVoiceSettings().dictationEngine).toBe('off');
  expect(screen.queryByRole('button', { name: 'Use Whisper' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Record sample' })).toBeNull();
});

it('keeps an external transcription setup in control and leaves its checks available', async () => {
  vi.mocked(daemon.voice.whisperStatus).mockResolvedValue({
    ...missing,
    status: 'managed',
    downloadBytes: 0,
  });
  render(<ProfileVoice agentName="Nova" />);
  expect(await microphone().findByText(/configured outside/i)).toBeVisible();
  expect(microphone().queryByRole('button', { name: /Download/ })).toBeNull();
  await openOptions();
  expect(
    screen.getByRole('button', { name: 'Check local model' }),
  ).toBeEnabled();
  expect(daemon.voice.installWhisper).not.toHaveBeenCalled();
});

it('does not override browser or disabled dictation when Whisper is installed', async () => {
  saveVoiceSettings({ dictationEngine: 'browser' });
  render(<ProfileVoice agentName="Nova" />);
  await userEvent.click(await download());
  expect(
    await microphone().findByText(/still uses your browser/i),
  ).toBeVisible();
  expect(readVoiceSettings().dictationEngine).toBe('browser');
  await openOptions();
  expect(screen.queryByRole('button', { name: 'Record sample' })).toBeNull();
  await userEvent.click(
    microphone().getByRole('button', { name: 'Use Whisper' }),
  );
  expect(readVoiceSettings().dictationEngine).toBe('local');
  expect(
    screen.getByRole('button', { name: 'Check local model' }),
  ).toBeEnabled();
  fireEvent.change(screen.getByLabelText('Input device'), {
    target: { value: 'off' },
  });
  expect(readVoiceSettings().dictationEngine).toBe('off');
  expect(microphone().getByText('Whisper Base')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Record sample' })).toBeNull();
});
