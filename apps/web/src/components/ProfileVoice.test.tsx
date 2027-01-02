import { act, fireEvent, screen } from '@testing-library/react';
import { createAgent } from '@ui-sdk/react/agent';
import { render, renderClosed, row } from '../test/render-open';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readPreferredVoice } from '../lib/voice-preference';
import { daemon } from '../lib/daemon-api';
import * as liveAllowed from '../lib/live-allowed';
import { readVoiceSettings, saveVoiceSettings } from '../lib/voice-settings';
import { ProfileVoice } from './ProfileVoice';

const voices = [
  { voiceURI: 'ember', name: 'Ember', lang: 'en-US' },
  { voiceURI: 'lumen', name: 'Lumen', lang: 'en-GB' },
] as SpeechSynthesisVoice[];

const toggle = () => screen.getByRole('switch', { name: 'MiniCPM Live' });

function stubSpeech() {
  const speak = vi.fn();
  const cancel = vi.fn();
  vi.stubGlobal('speechSynthesis', {
    getVoices: () => voices,
    speak,
    cancel,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal(
    'SpeechSynthesisUtterance',
    class {
      voice: SpeechSynthesisVoice | null = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(public text: string) {}
    },
  );
  return { speak, cancel };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('ProfileVoice', () => {
  beforeEach(() => {
    vi.spyOn(liveAllowed, 'useLiveAllowed').mockReturnValue(true);
    saveVoiceSettings({ playbackEngine: 'browser' });
    vi.spyOn(daemon.voice, 'whisperStatus').mockResolvedValue({
      model: 'whisper-base',
      status: 'managed',
      downloadBytes: 0,
      downloadedBytes: 0,
    });
  });

  it('keeps MiniCPM Live off until the owner opts in and remembers the choice without opening a microphone', async () => {
    const user = userEvent.setup();
    const mic = vi.fn();
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia: mic, enumerateDevices: async () => [] },
    });
    const agent = createAgent({ allow: () => true });
    const before = readVoiceSettings();
    const view = renderClosed(<ProfileVoice agentName="Nova" />);
    expect(toggle()).not.toBeChecked();
    expect(screen.getByText(/full GPU acceleration/i)).toBeVisible();
    await act(async () => {
      const result = await agent.act({
        steps: [{ ref: 'MiniCPM Live', action: 'setChecked', args: [true] }],
      });
      expect(result.ok).toBe(false);
    });
    expect(toggle()).not.toBeChecked();
    toggle().focus();
    await user.keyboard(' ');
    expect(toggle()).toBeChecked();
    expect(readVoiceSettings()).toEqual({ ...before, miniCpmLive: true });
    view.unmount();
    renderClosed(<ProfileVoice agentName="Nova" />);
    expect(toggle()).toBeChecked();
    await user.click(toggle());
    expect(readVoiceSettings()).toEqual(before);
    expect(mic).not.toHaveBeenCalled();
  });

  it('shows nothing about Live unless this computer turned it on', () => {
    vi.mocked(liveAllowed.useLiveAllowed).mockReturnValue(false);
    saveVoiceSettings({ miniCpmLive: true });
    renderClosed(<ProfileVoice agentName="Nova" />);
    expect(
      screen.getByRole('region', { name: 'Read aloud' }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Live/)).toBeNull();
  });

  it('requires an explicit boolean opt-in for MiniCPM Live in saved voice settings', () => {
    localStorage.removeItem('anima.voiceSettings');
    expect(readVoiceSettings().miniCpmLive).toBe(false);
    for (const raw of [
      '{',
      'null',
      '{}',
      '{"miniCpmLive":"true"}',
      '{"miniCpmLive":1}',
    ]) {
      localStorage.setItem('anima.voiceSettings', raw);
      expect(readVoiceSettings().miniCpmLive).toBe(false);
    }
  });

  it('keeps input and playback separately reachable with advanced settings folded', async () => {
    stubSpeech();
    const agent = createAgent();
    renderClosed(<ProfileVoice agentName="Nova" />);
    expect(screen.getByRole('region', { name: 'Read aloud' })).toHaveAttribute(
      'id',
      'settings-voice',
    );
    expect(screen.getByRole('region', { name: 'Microphone' })).toHaveAttribute(
      'id',
      'settings-microphone',
    );
    expect(row('Voice engine').open).toBe(false);
    expect(row('Voice engine').querySelector('summary')).toHaveTextContent(
      'Browser',
    );
    expect(row('More voice options').open).toBe(false);
    expect(
      row('More voice options').querySelector('summary'),
    ).toHaveTextContent('Only this computer');
    expect(
      screen.getByRole('combobox', { name: 'Spoken language' }),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Preview' })).toBeEnabled();
    let update!: ReturnType<typeof agent.act>;
    await act(async () => {
      update = agent.act({
        steps: [{ ref: 'Push to talk', action: 'setChecked', args: [true] }],
      });
    });
    const result = await update;
    expect(result.ok, result.error?.message).toBe(true);
    expect(screen.getByRole('switch', { name: 'Push to talk' })).toBeChecked();
    expect(readVoiceSettings().pushToTalk).toBe(true);
  });

  it('turns off the chat mic while keeping playback and saved dictation preferences', async () => {
    stubSpeech();
    const user = userEvent.setup();
    render(<ProfileVoice agentName="Nova" />);
    const mic = screen.getByRole('combobox', { name: 'Input device' });
    await user.selectOptions(screen.getByLabelText('Spoken language'), 'ms');
    await user.selectOptions(mic, 'off');
    expect(readVoiceSettings()).toMatchObject({
      dictationEngine: 'off',
      language: 'ms',
    });
    expect(screen.queryByLabelText('Spoken language')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Record sample' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Preview' })).toBeEnabled();
    await user.selectOptions(mic, 'System default');
    expect(readVoiceSettings().dictationEngine).toBe('local');
    expect(screen.getByLabelText('Spoken language')).toHaveValue('ms');
  });

  it('uses local Whisper when no valid dictation choice is saved', () => {
    localStorage.removeItem('anima.voiceSettings');
    expect(readVoiceSettings().dictationEngine).toBe('local');
    for (const raw of ['{', 'null', '{"dictationEngine":"unknown"}']) {
      localStorage.setItem('anima.voiceSettings', raw);
      expect(readVoiceSettings().dictationEngine).toBe('local');
    }
    localStorage.setItem('anima.voiceSettings', '{"playbackEngine":"kokoro"}');
    expect(readVoiceSettings()).toMatchObject({
      dictationEngine: 'local',
      playbackEngine: 'kokoro',
    });
  });

  it('keeps language, terminology and input on this device without starting a recording', async () => {
    const user = userEvent.setup();
    const getUserMedia = vi.fn();
    vi.stubGlobal('navigator', {
      mediaDevices: {
        enumerateDevices: vi.fn().mockResolvedValue([
          { kind: 'audioinput', deviceId: 'desk', label: 'Desk microphone' },
          { kind: 'videoinput', deviceId: 'camera', label: 'Camera' },
        ]),
        getUserMedia,
      },
    });
    const { unmount } = render(<ProfileVoice agentName="Nova" />);
    expect(screen.getByLabelText('Turn speech into text')).toHaveValue('local');
    await user.selectOptions(
      screen.getByLabelText('Turn speech into text'),
      'auto',
    );
    await user.selectOptions(screen.getByLabelText('Spoken language'), 'ms');
    expect(
      await screen.findByRole('option', { name: 'Desk microphone' }),
    ).toBeVisible();
    expect(screen.queryByRole('option', { name: 'Camera' })).toBeNull();
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Input device' }),
      'desk',
    );
    await user.click(
      screen.getByRole('switch', { name: 'Tidy up what you say' }),
    );
    fireEvent.change(screen.getByLabelText('Words to spell your way'), {
      target: { value: 'tea three code = T3 Code' },
    });
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(readVoiceSettings()).toMatchObject({
      language: 'ms',
      microphoneId: 'desk',
      autoClean: true,
      dictionary: 'tea three code = T3 Code',
      dictationEngine: 'auto',
    });
    unmount();
    render(<ProfileVoice agentName="Nova" />);
    expect(
      await screen.findByRole('option', { name: 'Desk microphone' }),
    ).toBeVisible();
    expect(screen.getByLabelText('Spoken language')).toHaveValue('ms');
    expect(screen.getByLabelText('Turn speech into text')).toHaveValue('auto');
  });

  it('retains an explicitly chosen browser and skips invalid saved speech settings', () => {
    localStorage.setItem(
      'anima.voiceSettings',
      JSON.stringify({
        dictationEngine: 'browser',
        pushToTalk: true,
        language: 'bogus',
        dictionary: {},
        microphoneId: false,
        autoClean: 1,
      }),
    );
    expect(readVoiceSettings()).toMatchObject({
      dictationEngine: 'browser',
      pushToTalk: true,
      language: 'auto',
      dictionary: '',
      microphoneId: '',
      autoClean: false,
    });
  });

  it('keeps the chosen voice for reading replies aloud', async () => {
    stubSpeech();
    const user = userEvent.setup();
    render(<ProfileVoice agentName="Nova" />);
    expect(screen.getByRole('combobox', { name: 'Voice' })).toHaveValue('');
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Voice' }),
      'lumen',
    );
    expect(readPreferredVoice()).toBe('lumen');
    expect(screen.getByRole('combobox', { name: 'Voice' })).toHaveValue(
      'lumen',
    );
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Voice' }),
      '',
    );
    expect(readPreferredVoice()).toBeNull();
  });

  it('previews the chosen voice, and stops the preview', async () => {
    const { speak, cancel } = stubSpeech();
    const user = userEvent.setup();
    render(<ProfileVoice agentName="Nova" />);
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Voice' }),
      'ember',
    );
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    expect(speak).toHaveBeenCalledOnce();
    const utterance = speak.mock.calls[0][0];
    expect(utterance.text).toBe('Hi, this is how Nova sounds.');
    expect(utterance.voice).toBe(voices[0]);
    await user.click(screen.getByRole('button', { name: 'Stop' }));
    expect(cancel).toHaveBeenCalled();
  });

  it('says so and disables preview where the browser has no voices', async () => {
    vi.stubGlobal('speechSynthesis', undefined);
    render(<ProfileVoice agentName="Nova" />);
    expect(
      await screen.findByText('Speech playback is unavailable in this browser'),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: /Preview/ })).toBeDisabled();
  });
});
