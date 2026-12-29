import { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DaemonHttpError } from '@animaos/sdk';
import { Composer } from '../ChatScreen';
import * as audio from '../../lib/audio-capture';
import { daemon } from '../../lib/daemon-api';
import {
  notifyWhisperReady,
  saveVoiceSettings,
} from '../../lib/voice-settings';
import { ProfileVoice } from '../ProfileVoice';

class Recognition {
  static last: Recognition;
  lang = '';
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onresult: ((event: unknown) => void) | null = null;
  start() {
    Recognition.last = this;
    this.onstart?.();
  }
  stop = vi.fn();
  abort = vi.fn();
  hear(...words: [string, boolean][]) {
    this.onresult?.({
      resultIndex: 0,
      results: words.map(([transcript, isFinal]) => ({
        0: { transcript },
        isFinal,
      })),
    });
  }
}

const send = vi.fn();
const scope = { agentId: 'owner', sessionId: 'chat', ensureSession: vi.fn() };
function Chat({
  initial = '',
  chat = 'one',
  newChat = false,
}: {
  initial?: string;
  chat?: string;
  newChat?: boolean;
}) {
  const [draft, setDraft] = useState(initial);
  return (
    <Composer
      agentName="Nova"
      conversationKey={chat}
      draft={draft}
      setDraft={setDraft}
      nativeVoice={newChat ? { ...scope, sessionId: undefined } : scope}
      disabled={false}
      sending={false}
      error={null}
      onSend={send}
      onDismissError={() => {}}
    />
  );
}
function localMicrophone() {
  const wav = new File(['wav'], 'recording.wav', { type: 'audio/wav' });
  const start = vi.fn();
  vi.spyOn(daemon.voice, 'capabilities').mockResolvedValue({
    version: 1,
    provider: 'local',
    model: 'whisper-base',
    available: true,
    reason: 'available',
  });
  vi.spyOn(audio, 'isMicrophoneCaptureSupported').mockReturnValue(true);
  vi.spyOn(audio, 'createMicrophoneCapture').mockImplementation((observe) => ({
    start: () => {
      start();
      observe({
        status: 'recording',
        startedAt: Date.now(),
        deviceLabel: 'Desk mic',
      });
    },
    stop: () =>
      observe({
        status: 'ready',
        fileName: 'recording.wav',
        durationMs: 1200,
        limitReached: false,
        sizeBytes: 3,
      }),
    takeRecording: () => wav,
    cancel: vi.fn(),
    dispose: vi.fn(),
  }));
  const dictate = vi.spyOn(daemon.voice, 'dictate');
  const cancel = vi.spyOn(daemon.voice, 'cancel').mockResolvedValue();
  return { start, dictate, wav, cancel };
}
const MIC = /^Dictate(?: message)?$/;
const mic = () => screen.getByRole('button', { name: MIC });
const stop = () => screen.getByRole('button', { name: 'Done' });
const input = () =>
  screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Nova' });

beforeEach(() => {
  vi.stubGlobal('SpeechRecognition', Recognition);
  saveVoiceSettings({ dictationEngine: 'browser' });
});
afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it('inserts live speech at the original selection and limits cleanup and undo to those words', async () => {
  const user = userEvent.setup();
  render(<Chat initial="Before old text after um." />);
  const field = input();
  act(() => field.focus());
  field.setSelectionRange(7, 15);
  await user.click(mic());
  act(() => Recognition.last.hear(['um, can', false]));
  expect(field).toHaveValue('Before um, can after um.');
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(send).not.toHaveBeenCalled();
  act(() => {
    Recognition.last.hear(['um, can', true]);
    Recognition.last.hear(['um, can', true], ['we try', true]);
    Recognition.last.onend?.();
  });
  expect(field).toHaveValue('Before um, can we try after um.');
  expect(field.selectionStart).toBe('Before um, can we try'.length);
  await user.click(screen.getByRole('button', { name: 'Clean up dictation' }));
  expect(field).toHaveValue('Before can we try after um.');
  await user.click(screen.getByRole('button', { name: 'Undo cleanup' }));
  expect(field).toHaveValue('Before um, can we try after um.');
});

it.each([
  ['Meet on Monday morning', 8, 15, 'Friday', 'Meet on Friday morning'],
  ['Meet on Monday morning', 7, 14, 'Friday', 'Meet on Friday morning'],
  ['Meet on Monday.', 8, 14, 'Friday.', 'Meet on Friday.'],
  ['Fix call()', 9, 9, 'arg', 'Fix call(arg)'],
  ['你好。', 3, 3, '明天见。', '你好。明天见。'],
] as const)(
  'keeps word and punctuation boundaries in “%s” at %i',
  (initial, start, end, words, expected) => {
    render(<Chat initial={initial} />);
    act(() => input().focus());
    input().setSelectionRange(start, end);
    fireEvent.click(mic());
    act(() => Recognition.last.hear([words, false]));
    expect(input()).toHaveValue(expected);
    act(() => {
      Recognition.last.hear([words, true]);
      Recognition.last.onend?.();
    });
    expect(input()).toHaveValue(expected);
    expect(input().selectionStart).toBe(expected.indexOf(words) + words.length);
  },
);

it('keeps the first words when recognition returns a result during startup', async () => {
  vi.spyOn(Recognition.prototype, 'start').mockImplementationOnce(function (
    this: Recognition,
  ) {
    Recognition.last = this;
    this.onstart?.();
    this.hear(['check', true], ['the report', false]);
  });
  render(<Chat initial="Please" />);
  await userEvent.click(mic());
  expect(input()).toHaveValue('Please check the report');
  act(() => Recognition.last.onend?.());
  expect(input()).toHaveValue('Please check the report');
  expect(input()).not.toHaveAttribute('readonly');
  expect(screen.getByRole('alert')).toHaveTextContent(/did not confirm/);
});

it('keeps the draft editable when recognition fails immediately', () => {
  vi.spyOn(Recognition.prototype, 'start').mockImplementationOnce(() => {
    throw new Error('denied');
  });
  render(<Chat initial="Please" />);
  fireEvent.click(mic());
  expect(screen.getByRole('alert')).toHaveTextContent(/could not start/);
  expect(input()).toHaveValue('Please');
  expect(input()).not.toHaveAttribute('readonly');
});

it('starts from the composer shortcut and Escape restores the selection even after a final result', () => {
  render(<Chat initial="Please save this" />);
  const field = input();
  act(() => field.focus());
  field.setSelectionRange(7, 11);
  fireEvent.keyDown(field, {
    key: 'D',
    code: 'KeyD',
    ctrlKey: true,
    shiftKey: true,
  });
  expect(stop()).toBeVisible();
  const late = Recognition.last.onresult;
  act(() => Recognition.last.hear(['replace', true]));
  fireEvent.keyDown(field, { key: 'Escape' });
  act(() =>
    late?.({
      resultIndex: 0,
      results: [{ isFinal: true, 0: { transcript: 'late' } }],
    }),
  );
  expect(field).toHaveValue('Please save this');
  expect(field.selectionStart).toBe(7);
  expect(field.selectionEnd).toBe(11);
  expect(Recognition.last.abort).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
});

it('picks an available local model before recording without requesting the browser speech service', async () => {
  localStorage.clear();
  vi.stubGlobal('SpeechRecognition', undefined);
  const { start, dictate, wav } = localMicrophone();
  dictate.mockResolvedValue('the report');
  const probe = vi.spyOn(daemon.voice, 'capabilities').mockResolvedValue({
    version: 1,
    provider: 'local',
    model: 'faster-whisper',
    available: true,
    reason: 'available',
  });
  render(<Chat initial="Send" />);
  const button = await screen.findByRole('button', { name: MIC });
  expect(probe).toHaveBeenCalledTimes(1);
  expect(start).not.toHaveBeenCalled();
  await userEvent.click(button);
  expect(start).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  await userEvent.click(stop());
  expect(input()).toHaveValue('Send the report');
  expect(dictate).toHaveBeenCalledWith(
    'owner',
    'chat',
    expect.any(String),
    wav,
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
  expect(send).not.toHaveBeenCalled();
});

it('offers installation before capture in local-only mode and never offers the browser', async () => {
  saveVoiceSettings({ dictationEngine: 'local' });
  const { start } = localMicrophone();
  const browser = vi.spyOn(Recognition.prototype, 'start');
  vi.spyOn(daemon.voice, 'capabilities')
    .mockResolvedValueOnce({
      version: 1,
      provider: 'local',
      model: 'whisper-base',
      available: false,
      reason: 'disabled',
    })
    .mockResolvedValue({
      version: 1,
      provider: 'local',
      model: 'whisper-base',
      available: true,
      reason: 'available',
    });
  render(<Chat initial="my words" />);
  const link = await screen.findByRole('link', { name: /download whisper/i });
  expect(link).toHaveAttribute('href', '#/you/microphone');
  expect(screen.queryByText('Use browser in this tab')).toBeNull();
  expect(start).not.toHaveBeenCalled();
  act(() => notifyWhisperReady());
  await userEvent.click(await screen.findByRole('button', { name: MIC }));
  expect(start).toHaveBeenCalledOnce();
  expect(browser).not.toHaveBeenCalled();
  await userEvent.keyboard('{Escape}');
  expect(input()).toHaveValue('my words');
});

it('keeps local-only input closed when only a cloud provider is available', async () => {
  saveVoiceSettings({ dictationEngine: 'local' });
  const { start } = localMicrophone();
  const browser = vi.spyOn(Recognition.prototype, 'start');
  vi.mocked(daemon.voice.capabilities).mockResolvedValue({
    version: 1,
    provider: 'openai',
    model: 'whisper-1',
    available: true,
    reason: 'available',
  });
  render(<Chat initial="private" />);
  await userEvent.click(
    await screen.findByRole('button', { name: 'Retry dictation check' }),
  );
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Local Whisper is unavailable',
  );
  expect(screen.queryByText('Use browser in this tab')).toBeNull();
  expect(start).not.toHaveBeenCalled();
  expect(browser).not.toHaveBeenCalled();
});

it('can retry the same recording after contention with a fresh operation and no new capture', async () => {
  saveVoiceSettings({ dictationEngine: 'local', language: 'ms' });
  const { start, dictate, wav } = localMicrophone();
  dictate
    .mockRejectedValueOnce(new DaemonHttpError(429, {}))
    .mockResolvedValueOnce('selamat pagi');
  render(<Chat />);
  await userEvent.click(await screen.findByRole('button', { name: MIC }));
  await userEvent.click(stop());
  expect(await screen.findByRole('alert')).toHaveTextContent(/busy/i);
  await userEvent.click(
    screen.getByRole('button', { name: 'Retry transcription' }),
  );
  expect(input()).toHaveValue('selamat pagi');
  expect(start).toHaveBeenCalledOnce();
  expect(dictate).toHaveBeenCalledTimes(2);
  const [first, second] = dictate.mock.calls;
  expect(first[2]).not.toBe(second[2]);
  expect(first[3]).toBe(wav);
  expect(second[3]).toBe(wav);
  expect(second[4]).toMatchObject({ language: 'ms' });
  expect(send).not.toHaveBeenCalled();
});

it('cancels local processing from the keyboard and fences the late result', async () => {
  saveVoiceSettings({ dictationEngine: 'local' });
  const { dictate, cancel } = localMicrophone();
  let finish!: (text: string) => void;
  dictate.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(<Chat initial="keep me" />);
  await userEvent.click(await screen.findByRole('button', { name: MIC }));
  await userEvent.click(stop());
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  await userEvent.keyboard('{Escape}');
  expect(cancel).toHaveBeenCalledWith(
    'owner',
    'chat',
    dictate.mock.calls[0][2],
  );
  expect(dictate.mock.calls[0][4]?.signal?.aborted).toBe(true);
  await act(async () => finish('stale'));
  expect(input()).toHaveValue('keep me');
  expect(mic()).toBeEnabled();
});

it('treats a silent clip as an input issue without offering a pointless retry', async () => {
  saveVoiceSettings({ dictationEngine: 'local' });
  const { dictate } = localMicrophone();
  dictate.mockRejectedValue(new DaemonHttpError(422, { code: 'no_speech' }));
  render(<Chat initial="my original" />);
  await userEvent.click(await screen.findByRole('button', { name: MIC }));
  await userEvent.click(stop());
  expect(await screen.findByRole('alert')).toHaveTextContent(/no speech/i);
  expect(
    screen.queryByRole('button', { name: 'Retry transcription' }),
  ).toBeNull();
  expect(input()).toHaveValue('my original');
});

it('checks local support and dictates in a new draft without creating a chat or uploading a file', async () => {
  saveVoiceSettings({
    dictationEngine: 'auto',
    language: 'ms',
    microphoneId: 'desk',
  });
  const { dictate, wav } = localMicrophone();
  vi.spyOn(daemon.voice, 'previewCapabilities').mockResolvedValue({
    version: 1,
    provider: 'local',
    model: 'faster-whisper',
    available: true,
    reason: 'available',
  });
  const preview = vi
    .spyOn(daemon.voice, 'previewLocal')
    .mockResolvedValue('selamat pagi');
  render(<Chat newChat />);
  await userEvent.click(await screen.findByRole('button', { name: MIC }));
  expect(audio.createMicrophoneCapture).toHaveBeenCalledWith(
    expect.any(Function),
    expect.objectContaining({ deviceId: 'desk' }),
  );
  await userEvent.click(stop());
  expect(preview).toHaveBeenCalledWith(
    expect.any(String),
    wav,
    expect.objectContaining({ language: 'ms' }),
  );
  expect(input()).toHaveValue('selamat pagi');
  expect(scope.ensureSession).not.toHaveBeenCalled();
  expect(dictate).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it('rechecks failed discovery without recording and never switches a local failure to browser speech', async () => {
  saveVoiceSettings({ dictationEngine: 'auto' });
  const browserStart = vi.spyOn(Recognition.prototype, 'start');
  const { start, dictate } = localMicrophone();
  const probe = vi
    .spyOn(daemon.voice, 'capabilities')
    .mockRejectedValueOnce(new Error('private error'))
    .mockResolvedValueOnce({
      version: 1,
      provider: 'local',
      model: 'faster-whisper',
      available: false,
      reason: 'unavailable',
    })
    .mockResolvedValueOnce({
      version: 1,
      provider: 'local',
      model: 'faster-whisper',
      available: true,
      reason: 'available',
    });
  dictate.mockRejectedValue(new DaemonHttpError(503, {}));
  render(<Chat />);
  await userEvent.click(
    await screen.findByRole('button', { name: 'Retry dictation check' }),
  );
  expect(await screen.findByRole('alert')).toHaveTextContent(
    /Local Whisper is unavailable/,
  );
  expect(screen.getByRole('link', { name: 'Voice settings' })).toHaveAttribute(
    'href',
    '#/you/microphone',
  );
  await userEvent.click(
    await screen.findByRole('button', { name: 'Retry dictation check' }),
  );
  expect(probe).toHaveBeenCalledTimes(3);
  expect(start).not.toHaveBeenCalled();
  await userEvent.click(await screen.findByRole('button', { name: MIC }));
  await userEvent.click(stop());
  expect(await screen.findByRole('alert')).toHaveTextContent(/unavailable/);
  await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(browserStart).not.toHaveBeenCalled();
  expect(input()).toHaveValue('');
});

it('uses the chosen browser locale, corrects personal terms and leaves push-to-talk in the draft', async () => {
  saveVoiceSettings({
    pushToTalk: true,
    language: 'en',
    autoClean: true,
    dictionary: 'tea three code = T3 Code',
  });
  const user = userEvent.setup();
  render(<Chat initial="Read" />);
  const button = screen.getByRole('button', { name: 'Hold to talk' });
  act(() => button.focus());
  await user.keyboard('[Space>]');
  expect(Recognition.last.lang).toBe('en-US');
  act(() => Recognition.last.hear(['um, the tea three code report', true]));
  await user.keyboard('[/Space]');
  expect(Recognition.last.stop).toHaveBeenCalledOnce();
  act(() => Recognition.last.onend?.());
  expect(input()).toHaveValue('Read the T3 Code report');
  expect(send).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Undo cleanup' }));
  expect(input()).toHaveValue('Read um, the T3 Code report');
  await user.type(input(), ' first.');
  expect(
    screen.queryByRole('button', { name: 'Clean up dictation' }),
  ).toBeNull();
});

it.each([
  ['faster-whisper', 'disabled'],
  ['whisper-base', 'unavailable'],
] as const)(
  'keeps %s failures out of browser speech when %s',
  async (model, reason) => {
    saveVoiceSettings({ dictationEngine: 'auto' });
    const { start } = localMicrophone();
    const browser = vi.spyOn(Recognition.prototype, 'start');
    vi.spyOn(daemon.voice, 'capabilities').mockResolvedValue({
      version: 1,
      provider: 'local',
      model,
      available: false,
      reason,
    });
    render(<Chat />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Retry dictation check' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Local Whisper is unavailable/,
    );
    expect(
      screen.getByRole('link', { name: 'Voice settings' }),
    ).toHaveAttribute('href', '#/you/microphone');
    expect(start).not.toHaveBeenCalled();
    expect(browser).not.toHaveBeenCalled();
    expect(
      screen.queryByRole('button', { name: 'Use browser in this tab' }),
    ).toBeNull();
  },
);

it('links to the Whisper download and switches an open chat to offline dictation after install', async () => {
  saveVoiceSettings({ dictationEngine: 'auto', playbackEngine: 'browser' });
  const { start, dictate } = localMicrophone();
  const browser = vi.spyOn(Recognition.prototype, 'start');
  const pack = { model: 'whisper-base' as const, downloadBytes: 100 };
  vi.spyOn(daemon.voice, 'whisperStatus').mockResolvedValue({
    ...pack,
    status: 'not_installed',
    downloadedBytes: 0,
  });
  vi.spyOn(daemon.voice, 'installWhisper').mockResolvedValue({
    ...pack,
    status: 'ready',
    downloadedBytes: 100,
  });
  const probe = vi
    .spyOn(daemon.voice, 'capabilities')
    .mockResolvedValueOnce({
      version: 1,
      provider: 'local',
      model: 'whisper-base',
      available: false,
      reason: 'disabled',
    })
    .mockResolvedValueOnce({
      version: 1,
      provider: 'local',
      model: 'whisper-base',
      available: true,
      reason: 'available',
    });
  dictate.mockResolvedValue('local words');
  render(
    <>
      <Chat initial="Draft" />
      <ProfileVoice agentName="Nova" />
    </>,
  );
  await userEvent.click(await screen.findByRole('button', { name: MIC }));
  expect(screen.getByRole('alert')).toHaveTextContent(
    /Download Whisper.*online speech service/,
  );
  expect(screen.getByRole('link', { name: 'Voice settings' })).toHaveAttribute(
    'href',
    '#/you/microphone',
  );
  expect(
    screen.getByRole('button', { name: 'Use browser in this tab' }),
  ).toBeEnabled();
  await userEvent.click(
    screen.getByRole('button', { name: /Download Whisper/ }),
  );
  const localMic = await screen.findByTitle(/Dictate message · Local Whisper/);
  expect(probe).toHaveBeenCalledTimes(2);
  expect(
    screen.queryByRole('button', { name: 'Use browser in this tab' }),
  ).toBeNull();
  expect(start).not.toHaveBeenCalled();
  expect(input()).toHaveValue('Draft');
  await userEvent.click(localMic);
  await userEvent.click(stop());
  expect(input()).toHaveValue('Draft local words');
  expect(browser).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it('waits for browser dictation to finish before applying an installation update', async () => {
  saveVoiceSettings({ dictationEngine: 'auto' });
  localMicrophone();
  const probe = vi
    .spyOn(daemon.voice, 'capabilities')
    .mockResolvedValueOnce({
      version: 1,
      provider: 'local',
      model: 'whisper-base',
      available: false,
      reason: 'disabled',
    })
    .mockResolvedValueOnce({
      version: 1,
      provider: 'local',
      model: 'whisper-base',
      available: true,
      reason: 'available',
    });
  render(<Chat />);
  await userEvent.click(await screen.findByRole('button', { name: MIC }));
  await userEvent.click(
    screen.getByRole('button', { name: 'Use browser in this tab' }),
  );
  act(() => {
    Recognition.last.hear(['first words', false]);
    notifyWhisperReady();
  });
  expect(probe).toHaveBeenCalledOnce();
  expect(Recognition.last.abort).not.toHaveBeenCalled();
  expect(input()).toHaveValue('first words');
  act(() => {
    Recognition.last.hear(['final words', true]);
    Recognition.last.onend?.();
  });
  expect(
    await screen.findByTitle(/Dictate message · Local Whisper/),
  ).toBeEnabled();
  expect(input()).toHaveValue('final words');
  expect(send).not.toHaveBeenCalled();
});

it('asks before using browser speech in automatic mode, even when cloud transcription is configured', async () => {
  saveVoiceSettings({ dictationEngine: 'auto', language: 'zh' });
  const { start, dictate } = localMicrophone();
  const browserStart = vi.spyOn(Recognition.prototype, 'start');
  const cloud = vi.spyOn(daemon.voice, 'transcribe');
  vi.spyOn(daemon.voice, 'capabilities').mockResolvedValue({
    version: 1,
    provider: 'openai',
    model: 'whisper-1',
    available: true,
    reason: 'available',
  });
  const view = render(<Chat initial="你好" />);
  await userEvent.click(await screen.findByRole('button', { name: MIC }));
  const allow = () =>
    screen.getByRole('button', { name: 'Use browser in this tab' });
  expect(screen.getByRole('alert')).toHaveTextContent(/online speech service/);
  expect(browserStart).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
  await userEvent.keyboard('{Escape}');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(input()).toHaveValue('你好');
  await userEvent.click(mic());
  await userEvent.click(allow());
  expect(browserStart).toHaveBeenCalledOnce();
  expect(Recognition.last.lang).toBe('zh-CN');
  act(() => {
    Recognition.last.hear(['世界', true]);
    Recognition.last.onend?.();
  });
  expect(input()).toHaveValue('你好世界');
  view.rerender(<Chat chat="another" />);
  await userEvent.click(await screen.findByRole('button', { name: MIC }));
  expect(browserStart).toHaveBeenCalledTimes(2);
  await userEvent.keyboard('{Escape}');
  act(() => saveVoiceSettings({ dictationEngine: 'off' }));
  act(() => saveVoiceSettings({ dictationEngine: 'auto' }));
  await userEvent.click(await screen.findByRole('button', { name: MIC }));
  expect(allow()).toBeVisible();
  expect(browserStart).toHaveBeenCalledTimes(2);
  expect(start).not.toHaveBeenCalled();
  expect(dictate).not.toHaveBeenCalled();
  expect(cloud).not.toHaveBeenCalled();
});

it('turning off dictation discards a live preview and disables its shortcut', async () => {
  const start = vi.spyOn(Recognition.prototype, 'start');
  render(<Chat initial="unchanged" />);
  await userEvent.click(mic());
  const current = Recognition.last;
  act(() => current.hear(['preview', false]));
  expect(input()).toHaveValue('unchanged preview');
  act(() => saveVoiceSettings({ dictationEngine: 'off' }));
  expect(current.abort).toHaveBeenCalledOnce();
  expect(
    screen.queryByRole('button', { name: /dictation|dictate/i }),
  ).toBeNull();
  expect(input()).toHaveValue('unchanged');
  expect(input()).not.toHaveAttribute('readonly');
  fireEvent.keyDown(input(), {
    code: 'KeyD',
    key: 'D',
    shiftKey: true,
    ctrlKey: true,
  });
  expect(start).toHaveBeenCalledOnce();
});

it('releases a stalled local microphone request and leaves the original draft editable', async () => {
  vi.useFakeTimers();
  saveVoiceSettings({ dictationEngine: 'local' });
  const { dictate } = localMicrophone();
  const dispose = vi.fn();
  vi.mocked(audio.createMicrophoneCapture).mockImplementationOnce(
    (observe) => ({
      start: () => observe({ status: 'requesting' }),
      stop: vi.fn(),
      takeRecording: () => null,
      cancel: vi.fn(),
      dispose,
    }),
  );
  await act(async () => {
    render(<Chat initial="still mine" />);
  });
  fireEvent.click(mic());
  expect(input()).toHaveAttribute('readonly');
  act(() => {
    vi.advanceTimersByTime(30_000);
  });
  expect(dispose).toHaveBeenCalledOnce();
  expect(dictate).not.toHaveBeenCalled();
  expect(input()).not.toHaveAttribute('readonly');
  expect(input()).toHaveValue('still mine');
  expect(screen.getByRole('alert')).toHaveTextContent(/microphone access/i);
});

it('times out a lost local response, cancels that operation and lets the owner retry the same file', async () => {
  vi.useFakeTimers();
  saveVoiceSettings({ dictationEngine: 'local' });
  const { start, dictate, cancel, wav } = localMicrophone();
  let late!: (text: string) => void;
  dictate
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          late = resolve;
        }),
    )
    .mockResolvedValueOnce('recovered');
  await act(async () => {
    render(<Chat initial="draft" />);
  });
  fireEvent.click(mic());
  fireEvent.click(stop());
  act(() => {
    vi.advanceTimersByTime(50_000);
  });
  expect(cancel).toHaveBeenCalledExactlyOnceWith(
    'owner',
    'chat',
    dictate.mock.calls[0][2],
  );
  expect(dictate.mock.calls[0][4]?.signal?.aborted).toBe(true);
  expect(screen.getByRole('alert')).toHaveTextContent(/timed out/i);
  expect(input()).toHaveValue('draft');
  await act(async () => {
    fireEvent.click(
      screen.getByRole('button', { name: 'Retry transcription' }),
    );
  });
  await act(async () => late('stale result'));
  expect(input()).toHaveValue('draft recovered');
  expect(start).toHaveBeenCalledOnce();
  expect(dictate.mock.calls[1][3]).toBe(wav);
});
