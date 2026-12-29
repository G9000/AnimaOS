import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createAgent } from '@ui-sdk/react/agent';
import type { KokoroStatus, MingStatus } from '@animaos/sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { daemon } from '../../lib/daemon-api';
import {
  markSpokenInput,
  readVoiceSettings,
  saveVoiceSettings,
} from '../../lib/voice-settings';
import type { ChatMessage } from '../../lib/types';
import { useReadAloud } from '../../hooks/useReadAloud';
import { MessageList } from '../ChatScreen';
import { ProfileVoice } from '../ProfileVoice';
import { NativeSpeech } from './NativeSpeech';
import { ReadAloud } from './ReadAloud';

const missing: KokoroStatus = {
  model: 'Kokoro-82M-v1.0',
  status: 'not_installed',
  downloadBytes: 94_453_573,
  downloadedBytes: 0,
};
const ready: KokoroStatus = {
  ...missing,
  status: 'ready',
  downloadedBytes: missing.downloadBytes,
};
const mingMissing: MingStatus = {
  model: 'Ming-3.0-TTS-0.5B',
  status: 'not_installed',
  downloadBytes: 1_801_691_983,
  downloadedBytes: 0,
};
const mingReady: MingStatus = {
  ...mingMissing,
  status: 'ready',
  downloadedBytes: mingMissing.downloadBytes,
};
const reply = {
  id: 'saved-1',
  role: 'Assistant' as const,
  content: { text: 'Hello world.' },
  created_at_ms: 1,
};
const session = {
  agentId: 'agent-1',
  sessionId: 'chat:main',
  messages: [reply],
};

function pending<T>() {
  let finish!: (result: T) => void;
  const promise = new Promise<T>((resolve) => {
    finish = resolve;
  });
  return { promise, finish };
}

function audio() {
  const play = vi.fn(async () => undefined);
  const pause = vi.fn();
  const revoke = vi.fn();
  vi.stubGlobal(
    'Audio',
    class {
      play = play;
      pause = pause;
      removeAttribute = vi.fn();
      load = vi.fn();
    },
  );
  vi.stubGlobal(
    'URL',
    class extends URL {
      static override createObjectURL = vi.fn(() => 'blob:kokoro');
      static override revokeObjectURL = revoke;
    },
  );
  return { play, pause, revoke };
}

async function chooseEngine(label: string) {
  const title = screen.getByText('Voice engine');
  if (!title.closest('details')?.open) await userEvent.click(title);
  await userEvent.click(await screen.findByRole('radio', { name: label }));
}

function Reply({ keyName = 'first', changed = false, disabled = false } = {}) {
  const controller = useReadAloud(keyName, disabled, {
    ...session,
    messages: changed ? [] : [reply],
  });
  return (
    <>
      <ReadAloud
        messageId={reply.id}
        text={reply.content.text}
        controller={controller}
      />
      {controller.error && <p role="alert">{controller.error}</p>}
    </>
  );
}

function Conversation({ messages }: { messages: ChatMessage[] }) {
  const readAloud = useReadAloud('local-conversation', false, {
    ...session,
    messages,
  });
  return (
    <MessageList
      conversationKey="local-conversation"
      readAloud={readAloud}
      sending={false}
      scrollerRef={{ current: null }}
      agent={{
        id: session.agentId,
        name: 'Anima',
        provider: 'openai',
        model: 'test',
        status: 'Idle',
        created_at_ms: 1,
        toolNames: [],
        messages,
        token_usage: {
          prompt_tokens: 0,
          completion_tokens: 0,
          total_tokens: 0,
        },
      }}
    />
  );
}

beforeEach(() => {
  vi.spyOn(daemon.voice, 'whisperStatus').mockResolvedValue({
    model: 'whisper-base',
    status: 'managed',
    downloadBytes: 0,
    downloadedBytes: 0,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('Kokoro settings', () => {
  it('requires an explicit download and distinguishes a model check from an installation', async () => {
    const check = vi
      .spyOn(daemon.speech, 'kokoroStatus')
      .mockResolvedValue(missing);
    const install = vi
      .spyOn(daemon.speech, 'installKokoro')
      .mockResolvedValue(ready);
    const sample = vi.spyOn(daemon.speech, 'previewKokoro');
    saveVoiceSettings({ playbackEngine: 'browser' });
    const agent = createAgent({ allow: (step) => !step.confirm });
    render(<ProfileVoice agentName="Nova" />);
    expect(check).not.toHaveBeenCalled();
    await chooseEngine('Kokoro · Local');
    const button = await screen.findByRole('button', {
      name: 'Download 95 MB',
    });
    expect(install).not.toHaveBeenCalled();
    await act(async () => {
      const step = { ref: 'Download 95 MB', action: 'press' };
      expect((await agent.act({ steps: [step] })).ok).toBe(false);
    });
    expect(install).not.toHaveBeenCalled();
    button.focus();
    await userEvent.keyboard('{Enter}');
    expect(install).toHaveBeenCalledExactlyOnceWith(true, {
      signal: expect.any(AbortSignal),
    });
    expect(await screen.findByText(/Installed/)).toBeVisible();
    expect(sample).not.toHaveBeenCalled();
    expect(readVoiceSettings().playbackEngine).toBe('kokoro');
    expect(
      agent
        .snapshot()
        .find((item) => item.label === 'Kokoro voice')
        ?.items?.map((item) => item.label),
    ).toEqual(['Heart', 'Michael', 'Emma', 'George']);
  });

  it('cancels a download, checks again, and ignores stale completion', async () => {
    const result = pending<KokoroStatus>();
    vi.spyOn(daemon.speech, 'kokoroStatus').mockResolvedValue(missing);
    const download = vi
      .spyOn(daemon.speech, 'installKokoro')
      .mockReturnValue(result.promise);
    saveVoiceSettings({ playbackEngine: 'kokoro' });
    render(<ProfileVoice agentName="Nova" />);
    await userEvent.click(await screen.findByText('Download 95 MB'));
    expect(
      screen.getByRole('progressbar', { name: 'Voice model download' }),
    ).toBeVisible();
    await userEvent.click(screen.getByText('Cancel'));
    expect(download.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    await act(async () => result.finish(ready));
    expect(await screen.findByText('Download 95 MB')).toBeVisible();
  });

  it('shows progress from another tab without claiming its download', async () => {
    vi.spyOn(daemon.speech, 'kokoroStatus')
      .mockResolvedValueOnce({
        ...missing,
        status: 'installing',
        downloadedBytes: 47_226_787,
      })
      .mockResolvedValue(ready);
    const install = vi.spyOn(daemon.speech, 'installKokoro');
    saveVoiceSettings({ playbackEngine: 'kokoro' });
    render(<ProfileVoice agentName="Nova" />);
    expect(await screen.findByText(/Downloading voices.*50%/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(
      await screen.findByText(/Installed/, {}, { timeout: 3000 }),
    ).toBeVisible();
    expect(install).not.toHaveBeenCalled();
  });

  it('checks for verified files after a failed download and requires a new click to retry', async () => {
    vi.spyOn(daemon.speech, 'kokoroStatus').mockResolvedValue(missing);
    const install = vi
      .spyOn(daemon.speech, 'installKokoro')
      .mockRejectedValueOnce(new Error('connection closed'))
      .mockResolvedValue(ready);
    saveVoiceSettings({ playbackEngine: 'kokoro' });
    render(<ProfileVoice agentName="Nova" />);
    await userEvent.click(await screen.findByText('Download 95 MB'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'download did not finish',
    );
    await userEvent.click(screen.getByText('Check again'));
    const retry = await screen.findByText('Download 95 MB');
    expect(install).toHaveBeenCalledOnce();
    await userEvent.click(retry);
    expect(await screen.findByText(/Installed/)).toBeVisible();
    expect(install).toHaveBeenCalledTimes(2);
  });

  it('previews the selected dialect without browser speech and stops on a voice change', async () => {
    const player = audio();
    vi.stubGlobal('speechSynthesis', undefined);
    vi.spyOn(daemon.speech, 'kokoroStatus').mockResolvedValue(ready);
    const sample = vi
      .spyOn(daemon.speech, 'previewKokoro')
      .mockResolvedValue(new Blob(['sample']));
    saveVoiceSettings({ playbackEngine: 'kokoro' });
    render(<ProfileVoice agentName="Nova" />);
    await userEvent.click(await screen.findByText('Emma'));
    expect(readVoiceSettings().kokoroVoice).toBe('bf_emma');
    expect(screen.getByText('Emma · British English')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await waitFor(() => expect(player.play).toHaveBeenCalledOnce());
    expect(sample).toHaveBeenCalledWith(expect.any(String), 'bf_emma', {
      signal: expect.any(AbortSignal),
    });
    await userEvent.click(screen.getByText('Michael'));
    expect(player.pause).toHaveBeenCalledOnce();
    expect(player.revoke).toHaveBeenCalledWith('blob:kokoro');
    await chooseEngine('Browser');
    expect(readVoiceSettings()).toMatchObject({
      playbackEngine: 'browser',
      kokoroVoice: 'am_michael',
    });
  });

  it('stops pending previews on unmount and never plays a late result', async () => {
    const player = audio();
    const result = pending<Blob>();
    vi.spyOn(daemon.speech, 'kokoroStatus').mockResolvedValue(ready);
    const sample = vi
      .spyOn(daemon.speech, 'previewKokoro')
      .mockReturnValue(result.promise);
    const cancel = vi
      .spyOn(daemon.speech, 'cancelKokoroPreview')
      .mockResolvedValue();
    saveVoiceSettings({ playbackEngine: 'kokoro' });
    const view = render(<ProfileVoice agentName="Nova" />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Preview' }),
    );
    view.unmount();
    expect(cancel).toHaveBeenCalledWith(sample.mock.calls[0][0], {
      signal: expect.any(AbortSignal),
    });
    await act(async () => result.finish(new Blob(['late'])));
    expect(player.play).not.toHaveBeenCalled();
  });

  it('retains local processing when stored voice data is invalid', () => {
    localStorage.setItem(
      'anima.voiceSettings',
      JSON.stringify({ playbackEngine: 'kokoro', kokoroVoice: '../unknown' }),
    );
    expect(readVoiceSettings()).toMatchObject({
      playbackEngine: 'kokoro',
      kokoroVoice: 'af_heart',
    });
  });
});

describe('Ming and Kokoro selection', () => {
  it('selects Ming by default and asks before downloading its voice pack', async () => {
    const agent = createAgent({ allow: (step) => !step.confirm });
    const check = vi
      .spyOn(daemon.speech, 'mingStatus')
      .mockResolvedValue(mingMissing);
    const install = vi
      .spyOn(daemon.speech, 'installMing')
      .mockResolvedValue(mingReady);
    const kokoro = vi.spyOn(daemon.speech, 'kokoroStatus');
    const preview = vi.spyOn(daemon.speech, 'previewMing');
    render(<ProfileVoice agentName="Nova" />);
    expect(readVoiceSettings()).toMatchObject({
      playbackEngine: 'ming',
      mingVoice: 'US_Emma',
      readRepliesAfterSpeech: false,
    });
    const download = await screen.findByRole('button', {
      name: 'Download 1.81 GB',
    });
    expect(check).toHaveBeenCalledOnce();
    await act(async () => {
      const step = { ref: 'Download 1.81 GB', action: 'press' };
      expect((await agent.act({ steps: [step] })).ok).toBe(false);
    });
    expect(install).not.toHaveBeenCalled();
    download.focus();
    await userEvent.keyboard('{Enter}');
    expect(install).toHaveBeenCalledExactlyOnceWith(true, {
      signal: expect.any(AbortSignal),
    });
    expect(await screen.findByText('Emma · American English')).toBeVisible();
    expect(
      agent
        .snapshot()
        .find((item) => item.label === 'Ming voice')
        ?.items?.map((item) => item.label),
    ).toEqual(['Emma', 'James', 'George', 'Charlotte']);
    expect(kokoro).not.toHaveBeenCalled();
    expect(preview).not.toHaveBeenCalled();
  });

  it('does not let a late installation change the selected pack', async () => {
    const result = pending<MingStatus>();
    vi.spyOn(daemon.speech, 'mingStatus').mockResolvedValue(mingMissing);
    const install = vi
      .spyOn(daemon.speech, 'installMing')
      .mockReturnValue(result.promise);
    vi.spyOn(daemon.speech, 'kokoroStatus').mockResolvedValue(missing);
    saveVoiceSettings({ playbackEngine: 'ming' });
    render(<ProfileVoice agentName="Nova" />);
    await userEvent.click(await screen.findByText('Download 1.81 GB'));
    await chooseEngine('Kokoro · Local');
    expect(install.mock.calls[0][1]?.signal?.aborted).toBe(true);
    await act(async () => result.finish(mingReady));
    expect(await screen.findByText('Download 95 MB')).toBeVisible();
    expect(screen.queryByText('Preview')).toBeNull();
  });

  it('remembers both voices and cancels a pending preview on its original engine', async () => {
    const player = audio();
    const result = pending<Blob>();
    vi.spyOn(daemon.speech, 'mingStatus').mockResolvedValue(mingReady);
    vi.spyOn(daemon.speech, 'kokoroStatus').mockResolvedValue(ready);
    const preview = vi
      .spyOn(daemon.speech, 'previewMing')
      .mockReturnValue(result.promise);
    const cancel = vi
      .spyOn(daemon.speech, 'cancelMingPreview')
      .mockResolvedValue();
    const wrongCancel = vi.spyOn(daemon.speech, 'cancelKokoroPreview');
    saveVoiceSettings({ playbackEngine: 'kokoro', kokoroVoice: 'bf_emma' });
    render(<ProfileVoice agentName="Nova" />);
    expect(await screen.findByText('Emma · British English')).toBeVisible();
    await chooseEngine('Ming · Local');
    await userEvent.click(await screen.findByText('Charlotte'));
    expect(screen.getByText('Charlotte · British English')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(preview).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      'UK_Charlotte',
      { signal: expect.any(AbortSignal) },
    );
    await chooseEngine('Kokoro · Local');
    expect(preview.mock.calls[0][2]?.signal?.aborted).toBe(true);
    expect(cancel).toHaveBeenCalledExactlyOnceWith(preview.mock.calls[0][0], {
      signal: expect.any(AbortSignal),
    });
    expect(wrongCancel).not.toHaveBeenCalled();
    await act(async () => result.finish(new Blob(['late'])));
    expect(player.play).not.toHaveBeenCalled();
    expect(await screen.findByText('Emma · British English')).toBeVisible();
    await chooseEngine('Ming · Local');
    expect(
      await screen.findByText('Charlotte · British English'),
    ).toBeVisible();
    expect(readVoiceSettings()).toMatchObject({
      playbackEngine: 'ming',
      mingVoice: 'UK_Charlotte',
      kokoroVoice: 'bf_emma',
    });
  });

  it('defaults to Ming for old dictation settings and invalid playback data', () => {
    localStorage.setItem(
      'anima.voiceSettings',
      JSON.stringify({ dictationEngine: 'browser', language: 'ms' }),
    );
    expect(readVoiceSettings()).toMatchObject({
      playbackEngine: 'ming',
      dictationEngine: 'browser',
      language: 'ms',
    });
    for (const raw of ['{', 'null', '{"playbackEngine":"unknown"}']) {
      localStorage.setItem('anima.voiceSettings', raw);
      expect(readVoiceSettings().playbackEngine).toBe('ming');
    }
  });

  it('preserves an older browser voice until an engine is explicitly selected', () => {
    localStorage.setItem('anima.readAloudVoice', 'lumen');
    expect(readVoiceSettings().playbackEngine).toBe('browser');
    saveVoiceSettings({ playbackEngine: 'ming' });
    expect(readVoiceSettings().playbackEngine).toBe('ming');
    saveVoiceSettings({ playbackEngine: 'kokoro' });
    expect(readVoiceSettings().playbackEngine).toBe('kokoro');
  });

  it('uses local defaults for stale settings without switching providers', () => {
    localStorage.setItem(
      'anima.voiceSettings',
      JSON.stringify({
        playbackEngine: 'ming',
        mingVoice: 'bf_emma',
        kokoroVoice: 'UK_George',
      }),
    );
    expect(readVoiceSettings()).toMatchObject({
      playbackEngine: 'ming',
      mingVoice: 'US_Emma',
      kokoroVoice: 'af_heart',
    });
  });
});

describe('local reply playback', () => {
  it('reads with Ming and Emma before any settings have been saved', async () => {
    const player = audio();
    const generate = vi
      .spyOn(daemon.speech, 'generateMing')
      .mockResolvedValue(new Blob(['wav']));
    const download = vi.spyOn(daemon.speech, 'installMing');
    render(<Reply />);
    expect(generate).not.toHaveBeenCalled();
    await userEvent.click(screen.getByText('Read aloud'));
    await waitFor(() => expect(player.play).toHaveBeenCalledOnce());
    expect(generate.mock.calls[0][2]).toMatchObject({
      messageId: reply.id,
      voice: 'US_Emma',
    });
    expect(download).not.toHaveBeenCalled();
    await userEvent.click(screen.getByText('Stop reading'));
  });

  it('cancels a pending saved reply with its session id before using the other model', async () => {
    const player = audio();
    const result = pending<Blob>();
    const generate = vi
      .spyOn(daemon.speech, 'generateMing')
      .mockReturnValue(result.promise);
    const cancel = vi.spyOn(daemon.speech, 'cancel').mockResolvedValue();
    const kokoro = vi
      .spyOn(daemon.speech, 'generateKokoro')
      .mockResolvedValue(new Blob(['fresh']));
    saveVoiceSettings({ playbackEngine: 'ming', mingVoice: 'US_James' });
    render(<Reply />);
    await userEvent.click(screen.getByText('Read aloud'));
    expect(generate.mock.calls[0][2]).toMatchObject({
      voice: 'US_James',
      messageId: reply.id,
      text: reply.content.text,
      consent: true,
    });
    act(() => saveVoiceSettings({ playbackEngine: 'kokoro' }));
    expect(generate.mock.calls[0][3]?.signal?.aborted).toBe(true);
    expect(cancel).toHaveBeenCalledExactlyOnceWith(
      session.agentId,
      session.sessionId,
      generate.mock.calls[0][2].operationId,
      { signal: expect.any(AbortSignal) },
    );
    await act(async () => result.finish(new Blob(['late'])));
    expect(player.play).not.toHaveBeenCalled();
    await userEvent.click(screen.getByText('Read aloud'));
    expect(kokoro.mock.calls[0][2].voice).toBe('af_heart');
    await waitFor(() => expect(player.play).toHaveBeenCalledOnce());
    await userEvent.click(screen.getByText('Stop reading'));
  });

  it('reads a saved reply with the chosen voice and releases audio on stop', async () => {
    const player = audio();
    const generate = vi
      .spyOn(daemon.speech, 'generateKokoro')
      .mockResolvedValue(new Blob(['wav']));
    saveVoiceSettings({ playbackEngine: 'kokoro', kokoroVoice: 'bm_george' });
    render(<Reply />);
    expect(generate).not.toHaveBeenCalled();
    await userEvent.click(screen.getByText('Read aloud'));
    expect(generate).toHaveBeenCalledWith(
      session.agentId,
      session.sessionId,
      {
        operationId: expect.any(String),
        messageId: reply.id,
        text: reply.content.text,
        consent: true,
        voice: 'bm_george',
      },
      { signal: expect.any(AbortSignal) },
    );
    await waitFor(() => expect(player.play).toHaveBeenCalledOnce());
    await userEvent.click(screen.getByText('Stop reading'));
    expect(player.pause).toHaveBeenCalledOnce();
    expect(player.revoke).toHaveBeenCalledOnce();
  });

  it.each(['cancel', 'session', 'reply', 'disable'] as const)(
    'discards late speech after %s',
    async (cause) => {
      const result = pending<Blob>();
      const player = audio();
      const generate = vi
        .spyOn(daemon.speech, 'generateKokoro')
        .mockReturnValue(result.promise);
      const cancel = vi.spyOn(daemon.speech, 'cancel').mockResolvedValue();
      saveVoiceSettings({ playbackEngine: 'kokoro' });
      const view = render(<Reply />);
      fireEvent.click(screen.getByText('Read aloud'));
      expect(screen.getByText('Cancel speech')).toBeEnabled();
      if (cause === 'cancel')
        fireEvent.click(screen.getByText('Cancel speech'));
      else
        view.rerender(
          <Reply
            keyName={cause === 'session' ? 'next' : 'first'}
            changed={cause === 'reply'}
            disabled={cause === 'disable'}
          />,
        );
      expect(generate.mock.calls[0][3]?.signal?.aborted).toBe(true);
      expect(cancel).toHaveBeenCalledWith(
        session.agentId,
        session.sessionId,
        generate.mock.calls[0][2].operationId,
        { signal: expect.any(AbortSignal) },
      );
      await act(async () => result.finish(new Blob(['late'])));
      expect(player.play).not.toHaveBeenCalled();
    },
  );

  it.each([
    { engine: 'kokoro', method: 'generateKokoro', name: 'Kokoro' },
    { engine: 'ming', method: 'generateMing', name: 'Ming' },
  ] as const)(
    'never falls back to browser or paid speech if $name is missing',
    async ({ engine, method, name }) => {
      const speak = vi.fn();
      vi.stubGlobal('speechSynthesis', { speak, cancel: vi.fn() });
      vi.stubGlobal('SpeechSynthesisUtterance', vi.fn());
      const cloud = vi.spyOn(daemon.speech, 'generate');
      vi.spyOn(daemon.speech, method).mockRejectedValue({
        status: 503,
      });
      saveVoiceSettings({ playbackEngine: engine });
      render(<Reply />);
      await userEvent.click(screen.getByText('Read aloud'));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        `Check the ${name} download`,
      );
      expect(speak).not.toHaveBeenCalled();
      expect(cloud).not.toHaveBeenCalled();
    },
  );

  it.each([
    { engine: 'kokoro', method: 'generateKokoro', voice: 'af_heart' },
    { engine: 'ming', method: 'generateMing', voice: 'US_Emma' },
  ] as const)(
    'auto-reads only the first saved spoken-turn reply with $engine',
    async ({ engine, method, voice }) => {
      const player = audio();
      const generate = vi
        .spyOn(daemon.speech, method)
        .mockResolvedValue(new Blob(['wav']));
      saveVoiceSettings({
        playbackEngine: engine,
        readRepliesAfterSpeech: true,
      });
      const next = {
        ...reply,
        id: 'next',
        content: { text: 'How can I help?' },
        created_at_ms: 2,
      };
      const more = { ...reply, id: 'more', created_at_ms: 3 };
      const view = render(<Conversation messages={[reply]} />);
      expect(generate).not.toHaveBeenCalled();
      markSpokenInput('local-conversation');
      view.rerender(<Conversation messages={[reply, next]} />);
      await waitFor(() => expect(player.play).toHaveBeenCalledOnce());
      expect(generate.mock.calls[0][2]).toMatchObject({
        messageId: next.id,
        text: next.content.text,
        voice,
      });
      await userEvent.click(screen.getByText('Stop reading'));
      view.rerender(<Conversation messages={[reply, next, more]} />);
      expect(generate).toHaveBeenCalledOnce();
    },
  );

  it.each([
    {
      engine: 'kokoro',
      name: 'Kokoro',
      method: 'generateKokoro',
      voice: 'bf_emma',
    },
    {
      engine: 'ming',
      name: 'Ming',
      method: 'generateMing',
      voice: 'UK_George',
    },
  ] as const)(
    'keeps $name generation separate from Play in the saved-reply panel',
    async ({ engine, name, method, voice }) => {
      const player = audio();
      const cloud = vi.spyOn(daemon.speech, 'capabilities');
      const generate = vi
        .spyOn(daemon.speech, method)
        .mockResolvedValue(new Blob(['wav']));
      saveVoiceSettings({
        playbackEngine: engine,
        kokoroVoice: 'bf_emma',
        mingVoice: 'UK_George',
      });
      render(
        <NativeSpeech {...session} conversationKey="first" disabled={false} />,
      );
      await userEvent.selectOptions(screen.getByRole('combobox'), reply.id);
      expect(screen.queryByText(/charges may apply/)).toBeNull();
      await userEvent.click(screen.getByText(`Generate speech with ${name}`));
      expect(generate.mock.calls[0][2].voice).toBe(voice);
      expect(cloud).not.toHaveBeenCalled();
      expect(player.play).not.toHaveBeenCalled();
      await userEvent.click(await screen.findByText(/Play speech/));
      expect(player.play).toHaveBeenCalledOnce();
      await userEvent.click(screen.getByText(/Discard speech/));
      expect(player.revoke).toHaveBeenCalledOnce();
    },
  );

  it('links to voice setup when the default pack is missing from the replay panel', async () => {
    vi.spyOn(daemon.speech, 'generateMing').mockRejectedValue({ status: 503 });
    const install = vi.spyOn(daemon.speech, 'installMing');
    render(
      <NativeSpeech {...session} conversationKey="first" disabled={false} />,
    );
    await userEvent.selectOptions(screen.getByRole('combobox'), reply.id);
    await userEvent.click(screen.getByText('Generate speech with Ming'));
    expect(
      await screen.findByRole('link', { name: 'Voice settings' }),
    ).toHaveAttribute('href', '#/you/voice');
    expect(install).not.toHaveBeenCalled();
  });

  it('allows one player per page without reporting a cleanup failure during normal playback', async () => {
    const player = audio();
    const generate = vi
      .spyOn(daemon.speech, 'generateKokoro')
      .mockResolvedValue(new Blob(['wav']));
    saveVoiceSettings({ playbackEngine: 'kokoro' });
    render(
      <>
        <Reply />
        <NativeSpeech {...session} conversationKey="first" disabled={false} />
      </>,
    );
    await userEvent.click(screen.getByText('Read aloud'));
    expect(
      await screen.findByText('Finish the other speech first.'),
    ).toBeVisible();
    expect(screen.getByRole('combobox')).toBeDisabled();
    expect(screen.queryByText(/cleanup pending/)).toBeNull();
    await userEvent.click(screen.getByText('Stop reading'));
    expect(player.pause).toHaveBeenCalledOnce();
    expect(screen.getByRole('combobox')).toBeEnabled();
    expect(generate).toHaveBeenCalledOnce();
  });
});
