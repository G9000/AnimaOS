import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DictationControl } from './DictationControl';
import * as audio from '../../lib/audio-capture';
import { daemon } from '../../lib/daemon-api';
import { saveVoiceSettings } from '../../lib/voice-settings';

class Recognition {
  static instance: Recognition;
  continuous = false;
  interimResults = false;
  lang = '';
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onresult:
    | ((event: {
        resultIndex: number;
        results: Array<{ isFinal: boolean; 0: { transcript: string } }>;
      }) => void)
    | null = null;
  start = vi.fn();
  stop = vi.fn();
  abort = vi.fn();
  constructor() {
    Recognition.instance = this;
  }
}
beforeEach(() => {
  vi.stubGlobal('SpeechRecognition', Recognition);
  vi.stubGlobal('webkitSpeechRecognition', undefined);
  saveVoiceSettings({ dictationEngine: 'browser' });
});
afterEach(() => {
  localStorage.removeItem('anima.voiceSettings');
  vi.unstubAllGlobals();
});

it('hides unsupported dictation and does not create a microphone request', () => {
  vi.stubGlobal('SpeechRecognition', undefined);
  render(<DictationControl onTranscript={vi.fn()} conversationKey="session" />);
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});

it('shows interim separately, commits only final words, and shows permission errors inline', async () => {
  const transcript = vi.fn();
  render(
    <DictationControl onTranscript={transcript} conversationKey="session" />,
  );
  await userEvent.click(
    screen.getByRole('button', { name: 'Dictate message' }),
  );
  const recognition = Recognition.instance;
  act(() => recognition.onstart?.());
  expect(
    screen.getByRole('button', { name: 'Stop dictation' }),
  ).toHaveAttribute('aria-pressed', 'true');
  act(() =>
    recognition.onresult?.({
      resultIndex: 0,
      results: [{ isFinal: false, 0: { transcript: 'preview' } }],
    }),
  );
  expect(screen.getByRole('status')).toHaveTextContent('preview');
  expect(transcript).not.toHaveBeenCalled();
  act(() =>
    recognition.onresult?.({
      resultIndex: 0,
      results: [{ isFinal: true, 0: { transcript: 'confirmed' } }],
    }),
  );
  expect(transcript).toHaveBeenCalledWith('confirmed');
  act(() => recognition.onerror?.({ error: 'not-allowed' }));
  expect(screen.getByRole('alert')).toHaveTextContent('microphone access');
});

it('cancels a pending request and clears interim on disabled boundary', async () => {
  const transcript = vi.fn();
  const { rerender } = render(
    <DictationControl onTranscript={transcript} conversationKey="session" />,
  );
  await userEvent.click(
    screen.getByRole('button', { name: 'Dictate message' }),
  );
  await userEvent.click(
    screen.getByRole('button', { name: 'Cancel dictation' }),
  );
  expect(Recognition.instance.abort).toHaveBeenCalledOnce();
  await userEvent.click(
    screen.getByRole('button', { name: 'Dictate message' }),
  );
  act(() => Recognition.instance.onstart?.());
  rerender(
    <DictationControl
      onTranscript={transcript}
      conversationKey="session"
      disabled
    />,
  );
  expect(Recognition.instance.abort).toHaveBeenCalledOnce();
  expect(
    screen.getByRole('button', { name: 'Dictate message' }),
  ).toBeDisabled();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

it('hands the words being heard to the input, with no status panel and nothing on the orb', async () => {
  const { getPresenceSnapshotForTest } = await import('../../lib/presence');
  const onInterim = vi.fn();
  const view = render(
    <DictationControl
      compact
      onTranscript={vi.fn()}
      onInterim={onInterim}
      conversationKey="session"
    />,
  );
  await userEvent.click(
    screen.getByRole('button', { name: 'Dictate message' }),
  );
  const recognition = Recognition.instance;
  act(() => recognition.onstart?.());
  act(() =>
    recognition.onresult?.({
      resultIndex: 0,
      results: [{ isFinal: false, 0: { transcript: 'what should I' } }],
    }),
  );
  expect(onInterim).toHaveBeenLastCalledWith('what should I');
  // No status panel and no blur: the words are in the input.
  expect(getPresenceSnapshotForTest()).toEqual({ speaking: false });
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  view.unmount();
});

function renderPushToTalk() {
  saveVoiceSettings({ pushToTalk: true });
  const onTranscript = vi.fn();
  const send = vi.fn();
  render(
    <>
      <textarea data-workspace-composer aria-label="Message" />
      <DictationControl
        compact
        onTranscript={onTranscript}
        onPushToTalkStop={send}
      />
    </>,
  );
  const mic = screen.getByRole('button', { name: 'Hold to talk' });
  Object.defineProperty(mic, 'setPointerCapture', { value: vi.fn() });
  return { mic, send, onTranscript };
}

function finalWords(text: string) {
  act(() =>
    Recognition.instance.onresult?.({
      resultIndex: 0,
      results: [{ isFinal: true, 0: { transcript: text } }],
    }),
  );
}

it.each(['pointerCancel', 'lostPointerCapture'] as const)(
  'keeps finalized words in the draft after %s and allows a new hold',
  (event) => {
    const { mic, send, onTranscript } = renderPushToTalk();
    const pointer = { pointerId: 1, button: 0 };
    fireEvent.pointerDown(mic, pointer);
    const first = Recognition.instance;
    act(() => first.onstart?.());
    finalWords('unfinished thought');
    const lateEnd = first.onend;
    fireEvent[event](mic, pointer);
    fireEvent.pointerUp(mic, pointer);
    act(() => lateEnd?.());
    expect(onTranscript).toHaveBeenCalledWith('unfinished thought');
    expect(first.abort).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
    fireEvent.pointerDown(mic, pointer);
    expect(Recognition.instance).not.toBe(first);
  },
);

it('leaves spaces in typed text and sends final speech once on focused Space release', async () => {
  const user = userEvent.setup();
  const { mic, send, onTranscript } = renderPushToTalk();
  const input = screen.getByRole('textbox');
  await user.type(input, 'two words');
  expect(input).toHaveValue('two words');
  expect(mic).toHaveAttribute('aria-pressed', 'false');
  mic.focus();
  await user.keyboard('[Space>]');
  act(() => Recognition.instance.onstart?.());
  await user.keyboard('[/Space]');
  expect(Recognition.instance.stop).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
  finalWords('last words');
  const end = Recognition.instance.onend;
  act(() => {
    end?.();
    end?.();
  });
  expect(onTranscript).toHaveBeenCalledWith('last words');
  expect(send).toHaveBeenCalledOnce();
});

it('keeps the draft when recognition fails while finishing a deliberate release', () => {
  const { mic, send, onTranscript } = renderPushToTalk();
  const pointer = { pointerId: 1, button: 0 };
  fireEvent.pointerDown(mic, pointer);
  act(() => Recognition.instance.onstart?.());
  finalWords('keep my draft');
  fireEvent.pointerUp(mic, pointer);
  const lateEnd = Recognition.instance.onend;
  act(() => Recognition.instance.onerror?.({ error: 'network' }));
  act(() => lateEnd?.());
  expect(onTranscript).toHaveBeenCalledWith('keep my draft');
  expect(send).not.toHaveBeenCalled();
});

it('retries after a quick tap and ignores normal capture loss following a release', () => {
  const { mic, send } = renderPushToTalk();
  const pointer = { pointerId: 1, button: 0 };
  fireEvent.pointerDown(mic, pointer);
  const first = Recognition.instance;
  fireEvent.pointerUp(mic, pointer);
  expect(first.abort).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
  fireEvent.pointerDown(mic, pointer);
  expect(Recognition.instance).not.toBe(first);
  act(() => Recognition.instance.onstart?.());
  finalWords('send this');
  fireEvent.pointerUp(mic, pointer);
  fireEvent.lostPointerCapture(mic, pointer);
  act(() => Recognition.instance.onend?.());
  expect(send).toHaveBeenCalledOnce();
});

it('holds Space for local Whisper and only appends a draft in the originating chat', async () => {
  saveVoiceSettings({ dictationEngine: 'local', pushToTalk: true });
  const probe = vi.spyOn(daemon.voice, 'capabilities').mockResolvedValue({
    version: 1,
    provider: 'local',
    model: 'whisper-base',
    available: true,
    reason: 'available',
  });
  const file = new File(['wav'], 'recording.wav', { type: 'audio/wav' });
  const supported = vi
    .spyOn(audio, 'isMicrophoneCaptureSupported')
    .mockReturnValue(true);
  const capture = vi
    .spyOn(audio, 'createMicrophoneCapture')
    .mockImplementation((observe) => ({
      start: () => observe({ status: 'recording', startedAt: Date.now() }),
      stop: () =>
        observe({
          status: 'ready',
          sizeBytes: 3,
          fileName: 'recording.wav',
          durationMs: 1,
          limitReached: false,
        }),
      takeRecording: () => file,
      cancel: vi.fn(),
      dispose: vi.fn(),
    }));
  const dictate = vi
    .spyOn(daemon.voice, 'dictate')
    .mockResolvedValueOnce('hello');
  const cancel = vi.spyOn(daemon.voice, 'cancel').mockResolvedValue();
  try {
    const onTranscript = vi.fn();
    const onSend = vi.fn();
    const scope = { agentId: 'a', sessionId: 's', ensureSession: vi.fn() };
    const props = { scope, onTranscript, onPushToTalkStop: onSend };
    const view = render(
      <DictationControl {...props} conversationKey="first" />,
    );
    const hold = async () => {
      const mic = await screen.findByRole('button', { name: 'Hold to talk' });
      fireEvent.keyDown(mic, { key: ' ', code: 'Space' });
      await act(async () => {
        fireEvent.keyUp(mic, { key: ' ', code: 'Space' });
      });
    };
    await hold();
    expect(onTranscript).toHaveBeenCalledWith('hello');
    expect(onSend).not.toHaveBeenCalled();
    let finish!: (words: string) => void;
    dictate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await hold();
    view.rerender(<DictationControl {...props} conversationKey="second" />);
    await act(async () => finish('late'));
    expect(cancel).toHaveBeenCalledOnce();
    expect(onTranscript).toHaveBeenCalledTimes(1);
  } finally {
    probe.mockRestore();
    dictate.mockRestore();
    cancel.mockRestore();
    supported.mockRestore();
    capture.mockRestore();
  }
});
