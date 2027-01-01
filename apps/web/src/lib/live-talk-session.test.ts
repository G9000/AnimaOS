import { DaemonHttpError, type LiveVoiceFrame } from '@animaos/sdk';
import * as display from './live-screen';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runFixture } from '../test/live';
import { daemon } from './daemon-api';
import { LiveTalkSession } from './live-talk-session';
import { emptyLiveRun } from './session-events';
import { createTalkAudio, type LiveAudioOptions } from './talk-audio';
import type { TalkStatus } from './talk-session';
import { recordTalkReceipt, type TalkHistory } from './talk-turn';

vi.mock('./talk-audio', () => ({ createTalkAudio: vi.fn() }));

const initial: TalkHistory = {
  agentId: 'agent-main',
  sessionId: 'chat:1',
  receipts: [],
  runs: [],
  messages: [],
};
const key = crypto.randomUUID();
const offer = { type: 'offer', key, text: 'Find the failing tests.' } as const;
const speech = { type: 'audio', unit: 5, pcm: new Uint8Array([1, 2]) } as const;
const approval = {
  ...initial,
  runs: [emptyLiveRun(runFixture('id', { status: 'awaiting_approval' }))],
};
const completed: TalkHistory = {
  ...initial,
  runs: [
    emptyLiveRun(
      runFixture('id', {
        idempotencyKey: key,
        status: 'completed',
        replyMessageId: 'reply',
        input: { text: offer.text, attachmentIds: [], skill: null },
      }),
    ),
  ],
  messages: [
    {
      role: 'Assistant',
      id: 'reply',
      created_at_ms: 15,
      content: { text: 'Three tests failed.' },
    },
  ],
};

const flush = () => vi.advanceTimersByTimeAsync(0);

async function setup(automatic = true) {
  const audio = {
    start: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn(),
    setMuted: vi.fn(),
    setSpeaking: vi.fn(),
    clear: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    enqueue: vi.fn(),
    finish: vi.fn().mockResolvedValue(undefined),
  };
  let mic!: LiveAudioOptions;
  vi.mocked(createTalkAudio).mockImplementation((options) => {
    if (!options.stream) throw new Error('Expected Live audio');
    mic = options;
    return audio;
  });
  const send = vi.fn((_key: string, _text: string) => true);
  const status = vi.fn<(status: TalkStatus) => void>();
  let push!: (frame: LiveVoiceFrame | null) => void;
  const stream = vi
    .spyOn(daemon.speech, 'openLive')
    .mockImplementation(async function* (_agent, _session, _input, options) {
      while (!options?.signal?.aborted) {
        const next = await new Promise<LiveVoiceFrame | null>((resolve) => {
          push = resolve;
        });
        if (!next) return;
        yield next;
      }
    });
  const input = vi.spyOn(daemon.speech, 'liveInput').mockResolvedValue();
  const cancel = vi.spyOn(daemon.speech, 'cancel').mockResolvedValue();
  const session = new LiveTalkSession(initial, 'mic', automatic, send, status);
  await session.start();
  const emit = async (frame: LiveVoiceFrame | null) => {
    push(frame);
    await flush();
  };
  const talk = () => {
    mic.onSpeechStart(false);
    mic.stream.quiet();
  };
  const latest = () => status.mock.calls.at(-1)![0];
  const sent = () => input.mock.calls.map((c) => c[3]);
  expect(audio.setMuted).toHaveBeenLastCalledWith(true);
  await emit({ type: 'ready' });
  expect(audio.setMuted).toHaveBeenLastCalledWith(false);
  return {
    audio,
    mic,
    send,
    stream,
    status,
    session,
    input,
    cancel,
    emit,
    talk,
    latest,
    sent,
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('keeps hearing and replying while the selected agent works, then returns only a saved result reference once', async () => {
  const {
    session,
    mic,
    emit,
    talk,
    latest,
    send,
    sent,
    audio,
    stream,
    cancel,
  } = await setup();
  talk();
  await emit(offer);
  expect(latest().live).toMatchObject({
    seconds: 4,
    offer: { key, text: offer.text },
  });
  await vi.advanceTimersByTimeAsync(3999);
  expect(send).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(send).toHaveBeenCalledExactlyOnceWith(key, offer.text);
  expect(latest().live?.progress).toBe('sending');
  session.observe({
    ...initial,
    runs: [
      emptyLiveRun(
        runFixture('id', {
          idempotencyKey: key,
          input: { text: offer.text, attachmentIds: [], skill: null },
        }),
      ),
    ],
  });
  expect(latest().live?.progress).toBe('queued');
  mic.stream.frame(new Uint8Array(32_000));
  talk();
  await emit({ type: 'caption', text: 'Forty-two.' });
  await emit(speech);
  expect(latest().live?.caption).toBe('Forty-two.');
  expect(audio.enqueue).toHaveBeenCalledWith(speech.pcm, 24000);
  expect(sent()).toMatchObject([{ type: 'audio', index: 0 }]);
  expect(send).toHaveBeenCalledTimes(1);
  session.observe({ ...completed, messages: [] });
  await flush();
  expect(sent()).toHaveLength(1);
  mic.onSpeechStart(false);
  session.observe(completed);
  await flush();
  expect(sent()).toHaveLength(1);
  mic.stream.quiet();
  session.observe(completed);
  await flush();
  expect(sent().slice(1)).toEqual([
    { type: 'resolve', key, outcome: 'completed' },
  ]);
  expect(latest().live?.progress).toBeUndefined();
  expect(audio.stop).not.toHaveBeenCalled();
  session.end();
  session.end();
  const operation = stream.mock.calls[0][2];
  expect(operation.consent).toBe(true);
  expect(stream.mock.calls[0][3]?.signal?.aborted).toBe(true);
  expect(cancel).toHaveBeenCalledExactlyOnceWith(
    initial.agentId,
    initial.sessionId,
    operation.operationId,
  );
  expect(audio.stop).toHaveBeenCalledOnce();
});

it.each(['correction', 'mute', 'approval', 'navigate', 'end', 'decline'])(
  'withdraws automatic sending on %s',
  async (reason) => {
    const { talk, emit, session, mic, send, audio, sent } = await setup();
    talk();
    await emit(offer);
    await vi.advanceTimersByTimeAsync(3500);
    if (reason === 'correction') mic.onSpeechStart(false);
    if (reason === 'mute') session.toggleMute();
    if (reason === 'approval') session.observe(approval);
    if (reason === 'navigate')
      session.observe({ ...initial, sessionId: 'another' });
    if (reason === 'end') session.end();
    if (reason === 'decline') session.decline();
    await vi.advanceTimersByTimeAsync(10000);
    session.accept();
    expect(send).not.toHaveBeenCalled();
    const ended = reason === 'navigate' || reason === 'end';
    expect(audio.stop).toHaveBeenCalledTimes(ended ? 1 : 0);
    expect(sent()).toEqual(
      ended ? [] : [{ type: 'resolve', key, outcome: 'declined' }],
    );
    expect(audio.setMuted).toHaveBeenLastCalledWith(
      reason === 'mute' || reason === 'approval',
    );
    session.end();
  },
);

it('requires speech and confirmation in review mode, refuses duplicate work and preserves manual mute after approval', async () => {
  const { talk, emit, session, mic, send, audio, sent, latest } =
    await setup(false);
  await emit({ ...offer, key: 'unsolicited' });
  expect(latest().live?.offer).toBeUndefined();
  talk();
  await emit(offer);
  await vi.advanceTimersByTimeAsync(6000);
  expect(send).not.toHaveBeenCalled();
  session.accept();
  session.accept();
  talk();
  await emit({ ...offer, key: 'second' });
  session.toggleMute();
  session.observe(approval);
  session.observe(completed);
  mic.stream.frame(new Uint8Array(32_000));
  await emit(speech);
  expect(audio.setMuted).toHaveBeenLastCalledWith(true);
  expect(audio.enqueue).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledOnce();
  expect(sent()).toEqual([
    { type: 'resolve', key: 'unsolicited', outcome: 'declined' },
    { type: 'resolve', key: 'second', outcome: 'busy' },
  ]);
  session.toggleMute();
  await flush();
  expect(sent().at(-1)).toEqual({ type: 'resolve', key, outcome: 'completed' });
  session.end();
});

function syntheticScreen() {
  const view = {
    kind: 'screen' as const,
    deviceId: undefined,
    surface: 'Window',
    video: document.createElement('video'),
    frame: vi.fn<() => string | undefined>().mockReturnValue('jpeg'),
    pause: vi.fn(),
    stop: vi.fn(),
  };
  const chooser = vi.spyOn(display, 'chooseLiveScreen').mockResolvedValue(view);
  return { view, chooser };
}

it('switches from voice to a shared view and back without replaying pending audio or auto-sending screen content', async () => {
  const { view, chooser } = syntheticScreen();
  const { session, stream, emit, mic, sent, audio, talk, send, latest } =
    await setup();
  const pcm = new Uint8Array(32_000);
  mic.stream.frame(pcm);
  await session.share('screen');
  expect(chooser).toHaveBeenCalledOnce();
  expect(stream.mock.calls[0][2]).not.toHaveProperty('screen');
  expect(stream.mock.calls[0][3]?.signal?.aborted).toBe(true);
  expect(stream.mock.calls[1][2]).toMatchObject({
    consent: true,
    screen: true,
  });
  await emit({ type: 'ready' });
  expect(latest().live?.view?.surface).toBe('Window');
  mic.stream.frame(pcm);
  await flush();
  expect(sent()).toEqual([{ type: 'audio', index: 0, pcm, jpeg: 'jpeg' }]);
  session.toggleMute();
  expect(view.pause).toHaveBeenLastCalledWith(true);
  mic.stream.frame(pcm);
  session.toggleMute();
  session.observe(approval);
  expect(view.pause).toHaveBeenLastCalledWith(true);
  mic.stream.frame(pcm);
  session.observe(initial);
  expect(view.pause).toHaveBeenLastCalledWith(false);
  talk();
  await emit(offer);
  expect(latest().live?.seconds).toBeUndefined();
  await vi.advanceTimersByTimeAsync(5000);
  expect(send).not.toHaveBeenCalled();
  expect(latest().live?.offer?.text).toBe(offer.text);
  mic.stream.frame(pcm);
  session.stopSharing();
  expect(view.stop).toHaveBeenCalledOnce();
  expect(stream.mock.calls[1][3]?.signal?.aborted).toBe(true);
  expect(stream.mock.calls[2][2]).not.toHaveProperty('screen');
  await emit({ type: 'ready' });
  expect(latest().live?.view).toBeUndefined();
  expect(latest().live?.offer).toBeUndefined();
  mic.stream.frame(pcm);
  await flush();
  expect(view.frame).toHaveBeenCalledOnce();
  expect(sent()).toHaveLength(2);
  expect(sent()[1]).toEqual({ type: 'audio', index: 0, pcm });
  expect(audio.start).toHaveBeenCalledOnce();
  expect(audio.stop).not.toHaveBeenCalled();
  talk();
  await emit(offer);
  await vi.advanceTimersByTimeAsync(4000);
  expect(send).toHaveBeenCalledOnce();
  session.end();
});

it('keeps the mic paused through a slow screen switch and resumes on a fresh operation', async () => {
  const { view } = syntheticScreen();
  const { session, mic, emit, stream, sent, latest, audio } = await setup();
  await session.share('screen');
  for (const delay of [250, 500, 1000, 1500]) {
    await emit({ type: 'error', reason: 'busy' });
    mic.stream.frame(new Uint8Array(32_000));
    await vi.advanceTimersByTimeAsync(delay);
    expect(audio.setMuted).toHaveBeenLastCalledWith(true);
    expect(latest().active).toBe(true);
  }
  expect(sent()).toHaveLength(0);
  expect(view.frame).not.toHaveBeenCalled();
  const attempts = stream.mock.calls.slice(1).map((call) => call[2]);
  expect(attempts).toHaveLength(5);
  expect(attempts.every((a) => a.screen)).toBe(true);
  expect(new Set(attempts.map((a) => a.operationId)).size).toBe(5);
  await emit({ type: 'ready' });
  expect(audio.setMuted).toHaveBeenLastCalledWith(false);
  expect(latest().label).toBe('Listening');
  session.end();
});

it('cancels the pending screen reconnect immediately when the call ends', async () => {
  const { view } = syntheticScreen();
  const { session, emit, stream, audio } = await setup();
  await session.share('screen');
  await emit({ type: 'error', reason: 'busy' });
  session.end();
  await vi.advanceTimersByTimeAsync(15_000);
  expect(stream).toHaveBeenCalledTimes(2);
  expect(view.stop).toHaveBeenCalledOnce();
  expect(audio.stop).toHaveBeenCalledOnce();
});

it('withdraws queued handoffs and keeps the same voice connection when selection is cancelled', async () => {
  const { chooser } = syntheticScreen();
  chooser.mockRejectedValueOnce(new DOMException('cancel', 'NotAllowedError'));
  const { session, talk, emit, latest, send, stream, audio } = await setup();
  talk();
  await emit(offer);
  await session.share('screen');
  await vi.advanceTimersByTimeAsync(5000);
  expect(send).not.toHaveBeenCalled();
  expect(stream).toHaveBeenCalledOnce();
  expect(latest().live?.notice).toMatch(/no screen/i);
  expect(audio.setMuted).toHaveBeenLastCalledWith(false);
  session.end();
});

it('ends capture immediately if selection finishes after End Talk', async () => {
  const { view, chooser } = syntheticScreen();
  let complete!: (v: typeof view) => void;
  chooser.mockReturnValueOnce(
    new Promise((resolve) => {
      complete = resolve;
    }),
  );
  const { session, stream } = await setup();
  const selecting = session.share('screen');
  session.end();
  complete(view);
  await selecting;
  expect(view.stop).toHaveBeenCalledOnce();
  expect(stream).toHaveBeenCalledOnce();
});

it('does not send a completed task reference into a replacement model session', async () => {
  const { view, chooser } = syntheticScreen();
  const { session, stream, talk, emit, sent, latest } = await setup();
  talk();
  await emit(offer);
  session.accept();
  await session.share('screen');
  await emit({ type: 'ready' });
  session.observe(completed);
  await flush();
  expect(latest().live?.notice).toBe('Answer in chat.');
  expect(sent()).toEqual([]);
  chooser.mock.calls[0][1]();
  expect(view.stop).toHaveBeenCalledOnce();
  expect(stream).toHaveBeenCalledTimes(3);
  session.end();
});

it('drops buffered audio on mute without breaking input sequence numbers', async () => {
  const { mic, session, sent } = await setup();
  mic.stream.frame(new Uint8Array(32_000));
  session.toggleMute();
  session.toggleMute();
  mic.stream.frame(new Uint8Array(32_000));
  await flush();
  expect(sent()).toMatchObject([{ type: 'audio', index: 0 }]);
  session.end();
});

it('stops queued speech on interruption and resumes on the next turn', async () => {
  const { session, emit, mic, audio } = await setup();
  await emit({ type: 'caption', text: 'First' });
  await emit(speech);
  mic.onPlaying?.(true);
  mic.onSpeechStart(true);
  await emit(speech);
  expect(audio.clear).toHaveBeenCalled();
  expect(audio.enqueue).toHaveBeenCalledTimes(1);
  mic.stream.quiet();
  await emit({ type: 'boundary', unit: 6 });
  await emit(speech);
  expect(audio.enqueue).toHaveBeenCalledTimes(1);
  await emit({ ...speech, unit: 7 });
  expect(audio.enqueue).toHaveBeenCalledTimes(2);
  session.end();
});

it('never forwards an unrelated reply, and releases capture on disconnect', async () => {
  const { session, emit, talk, audio, sent, latest } = await setup(false);
  talk();
  await emit(offer);
  session.accept();
  session.observe({
    ...completed,
    runs: [
      emptyLiveRun(
        runFixture('else', { status: 'completed', replyMessageId: 'reply' }),
      ),
    ],
  });
  await flush();
  expect(sent()).toEqual([]);
  session.observe({ ...initial, receipts: [{ key, runId: null }] });
  await flush();
  expect(sent()).toEqual([{ type: 'resolve', key, outcome: 'failed' }]);
  await emit(null);
  expect(audio.stop).toHaveBeenCalledOnce();
  expect(latest().error).toContain('disconnected');
});

it('matches separate tasks by key even when results arrive in reverse order', async () => {
  const { session, talk, emit, mic, latest, sent, send } = await setup(false);
  const second = {
    ...offer,
    key: crypto.randomUUID(),
    text: 'Find the release notes.',
  };
  for (const proposal of [offer, second]) {
    talk();
    await emit(proposal);
    session.accept();
  }
  expect(send.mock.calls).toEqual([
    [key, offer.text],
    [second.key, second.text],
  ]);
  expect(latest().live?.additional).toBe(1);
  const note = {
    ...completed.messages[0],
    id: 'notes',
    content: { text: 'Version two is ready.' },
  };
  const notesRun = emptyLiveRun(
    runFixture('notes-run', {
      idempotencyKey: second.key,
      status: 'completed',
      replyMessageId: note.id,
      input: { text: second.text, attachmentIds: [], skill: null },
    }),
  );
  mic.onPlaying?.(true);
  session.observe({ ...initial, runs: [notesRun], messages: [note] });
  await flush();
  expect(sent()).toEqual([]);
  mic.onPlaying?.(false);
  await flush();
  expect(sent()).toEqual([
    { type: 'resolve', key: second.key, outcome: 'completed' },
  ]);
  expect(latest().live?.additional).toBeUndefined();
  session.observe({
    ...completed,
    runs: [notesRun, ...completed.runs],
    messages: [note, ...completed.messages],
  });
  await flush();
  expect(sent()).toEqual([
    { type: 'resolve', key: second.key, outcome: 'completed' },
    { type: 'resolve', key, outcome: 'completed' },
  ]);
  session.end();
});

it('bounds requests that have no answer yet and declines stale offers', async () => {
  const { session, talk, emit, latest, sent, send } = await setup(false);
  for (let i = 0; i < 4; i++) {
    talk();
    await emit({
      ...offer,
      key: 'proposal-' + i,
      text: 'Look up release ' + i,
    });
    session.accept();
  }
  expect(send).toHaveBeenCalledTimes(3);
  expect(latest().live?.additional).toBe(2);
  expect(sent()).toEqual([
    { type: 'resolve', key: 'proposal-3', outcome: 'busy' },
  ]);
  session.end();
});

it('keeps an earlier failed send when a later task is accepted while muted', async () => {
  const { session, talk, emit, sent, latest } = await setup(false);
  const second = {
    ...offer,
    key: crypto.randomUUID(),
    text: 'Check the build log.',
  };
  for (const proposal of [offer, second]) {
    talk();
    await emit(proposal);
    session.accept();
  }
  session.toggleMute();
  const failed = recordTalkReceipt([], { key, runId: null });
  const receipts = recordTalkReceipt(failed, {
    key: second.key,
    runId: 'next',
  });
  session.observe({ ...initial, receipts });
  await flush();
  expect(sent()).toEqual([]);
  session.toggleMute();
  await flush();
  expect(sent()).toEqual([{ type: 'resolve', key, outcome: 'failed' }]);
  expect(latest().live?.additional).toBeUndefined();
  session.observe({
    ...initial,
    receipts: recordTalkReceipt(receipts, { key: second.key, runId: null }),
  });
  await flush();
  expect(sent().at(-1)).toEqual({
    type: 'resolve',
    key: second.key,
    outcome: 'failed',
  });
  expect(latest().live?.progress).toBeUndefined();
  session.end();
});

it('counts ongoing speech as activity and releases the mic after three idle minutes', async () => {
  const { session, mic, audio, latest } = await setup(false);
  mic.onSpeechStart(false);
  await vi.advanceTimersByTimeAsync(175_000);
  mic.stream.frame(new Uint8Array(32_000));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(latest().active).toBe(true);
  mic.stream.quiet();
  await vi.advanceTimersByTimeAsync(180_000);
  expect(latest().error).toContain('inactivity');
  expect(latest().live?.retryAutomatic).toBe(false);
  expect(audio.stop).toHaveBeenCalledOnce();
  session.end();
});

const goodbye = { type: 'endCall', key: crypto.randomUUID(), unit: 4 } as const;

it('keeps the final syllables when a short goodbye triggers the tool during a listening slot', async () => {
  const { talk, emit, audio, latest } = await setup();
  talk();
  await emit({ type: 'listening', unit: 0 });
  await emit({ ...goodbye, unit: 0 });
  await emit({ type: 'caption', text: 'Goodbye! Have a great day.' });
  await emit({ type: 'boundary', unit: 2 });
  await emit({ ...speech, unit: 1 });
  await emit({ type: 'listening', unit: 3 });
  await vi.advanceTimersByTimeAsync(1200);
  expect(audio.finish).not.toHaveBeenCalled();
  expect(latest().active).toBe(true);
  await emit({ ...speech, unit: 2 });
  expect(audio.enqueue).toHaveBeenCalledTimes(2);
  expect(audio.finish).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(400);
  expect(audio.stop).toHaveBeenCalledOnce();
});

it('drains the last farewell after the model boundary, then releases both inputs without sending a task', async () => {
  const { view } = syntheticScreen();
  const { session, emit, talk, mic, latest, audio, send, sent, cancel } =
    await setup();
  await session.share('screen');
  await emit({ type: 'ready' });
  let drained!: () => void;
  audio.finish.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        drained = resolve;
      }),
  );
  talk();
  await emit({ type: 'caption', text: 'Sampai jumpa!' });
  await emit(goodbye);
  expect(latest().live).toMatchObject({
    ending: true,
    caption: 'Sampai jumpa!',
  });
  expect(sent()).toEqual([]);
  await emit(offer);
  await emit({ ...speech, unit: 4 });
  await emit({ type: 'boundary', unit: 5 });
  await emit({ type: 'boundary', unit: 6 });
  await vi.advanceTimersByTimeAsync(9_500);
  expect(audio.finish).not.toHaveBeenCalled();
  await emit(speech);
  expect(audio.finish).toHaveBeenCalledOnce();
  mic.stream.frame(new Uint8Array(32_000));
  await vi.advanceTimersByTimeAsync(1600);
  expect(view.frame).not.toHaveBeenCalled();
  expect(latest().active).toBe(true);
  expect(audio.stop).not.toHaveBeenCalled();
  await emit({ ...speech, unit: 6 });
  expect(audio.enqueue).toHaveBeenCalledTimes(2);
  drained();
  await vi.advanceTimersByTimeAsync(400);
  expect(latest().active).toBe(false);
  expect(latest().error).toBeUndefined();
  expect(view.stop).toHaveBeenCalledOnce();
  expect(audio.stop).toHaveBeenCalledOnce();
  expect(cancel).toHaveBeenCalledTimes(2);
  expect(send).not.toHaveBeenCalled();
  expect(sent()).toEqual([
    { type: 'resolve', key: offer.key, outcome: 'declined' },
    { type: 'resolve', key: goodbye.key, outcome: 'completed' },
  ]);
});

it('requires a recent spoken turn, ignores translated captions and rejects stale, muted or unsolicited actions', async () => {
  const { session, mic, emit, latest, sent, audio, talk } = await setup();
  await emit({ type: 'caption', text: 'Goodbye! Adiós. 再见。' });
  await emit({ type: 'boundary', unit: 0 });
  await emit(goodbye);
  talk();
  await vi.advanceTimersByTimeAsync(11_000);
  await emit(goodbye);
  session.toggleMute();
  await emit(goodbye);
  session.toggleMute();
  mic.stream.frame(new Uint8Array(32_000));
  await flush();
  talk();
  await emit({ ...goodbye, unit: 0 });
  await vi.advanceTimersByTimeAsync(11_000);
  expect(sent().filter((event) => event.type === 'resolve')).toEqual(
    Array.from({ length: 4 }, () => ({
      type: 'resolve',
      key: goodbye.key,
      outcome: 'declined',
    })),
  );
  expect(latest().active).toBe(true);
  expect(audio.stop).not.toHaveBeenCalled();
  session.end();
});

it('allows the user to finish a sentence and rejects a premature hang-up when speech continues', async () => {
  const { session, mic, emit, latest, sent } = await setup();
  mic.onSpeechStart(false);
  await emit(goodbye);
  expect(sent()).toEqual([]);
  await vi.advanceTimersByTimeAsync(1600);
  mic.stream.quiet();
  expect(sent()).toEqual([
    { type: 'resolve', key: goodbye.key, outcome: 'declined' },
  ]);
  expect(latest().live?.ending).toBe(false);
  mic.onSpeechStart(false);
  await emit(goodbye);
  await vi.advanceTimersByTimeAsync(500);
  mic.stream.quiet();
  await flush();
  expect(latest().live?.ending).toBe(true);
  await vi.advanceTimersByTimeAsync(1_500);
  expect(sent().at(-1)).toMatchObject({ outcome: 'completed' });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(latest().active).toBe(false);
  session.end();
});

it.each(['new speech', 'stay', 'mute', 'approval', 'change view'])(
  'cancels a pending goodbye on %s, even when playback finishes later',
  async (reason) => {
    syntheticScreen();
    const { session, mic, emit, talk, latest, audio, send } = await setup();
    let drained!: () => void;
    audio.finish.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          drained = resolve;
        }),
    );
    talk();
    await emit(goodbye);
    await emit(speech);
    mic.onPlaying?.(true);
    await emit({ type: 'boundary', unit: 5 });
    expect(audio.finish).toHaveBeenCalledOnce();
    if (reason === 'new speech') mic.onSpeechStart(true);
    if (reason === 'stay') session.stay();
    if (reason === 'mute') session.toggleMute();
    if (reason === 'approval') session.observe(approval);
    if (reason === 'change view') await session.share('screen');
    drained();
    await vi.advanceTimersByTimeAsync(12_000);
    expect(latest().active).toBe(true);
    expect(latest().live?.ending).toBe(false);
    expect(audio.stop).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    session.end();
  },
);

it('reports Stay on call to MiniCPM before accepting a later spoken sign-off', async () => {
  const { session, talk, emit, sent, latest } = await setup();
  talk();
  await emit(goodbye);
  await emit(speech);
  await vi.advanceTimersByTimeAsync(1_800);
  expect(sent()).toEqual([]);
  session.stay();
  await emit({ type: 'boundary', unit: 5 });
  await vi.advanceTimersByTimeAsync(12_000);
  expect(latest().active).toBe(true);
  expect(sent()).toEqual([
    { type: 'resolve', key: goodbye.key, outcome: 'declined' },
  ]);
  talk();
  const next = { ...goodbye, key: crypto.randomUUID(), unit: 8 };
  await emit(next);
  await emit({ ...speech, unit: 8 });
  await emit({ type: 'boundary', unit: 8 });
  await vi.advanceTimersByTimeAsync(500);
  expect(latest().active).toBe(false);
  expect(sent()).toEqual([
    { type: 'resolve', key: goodbye.key, outcome: 'declined' },
    { type: 'resolve', key: next.key, outcome: 'completed' },
  ]);
});

it('prompts a silent model just once even if speech arrives later', async () => {
  const { talk, emit, sent, latest } = await setup();
  talk();
  await emit(goodbye);
  await vi.advanceTimersByTimeAsync(1_600);
  expect(sent()).toEqual([
    { type: 'resolve', key: goodbye.key, outcome: 'completed' },
  ]);
  await emit({ type: 'boundary', unit: 5 });
  await emit(speech);
  await vi.advanceTimersByTimeAsync(400);
  expect(latest().active).toBe(false);
  expect(sent()).toHaveLength(1);
});

it('starts the call clock only once even when switching between voice and screen', async () => {
  syntheticScreen();
  const { session, emit, latest, status } = await setup();
  expect(status.mock.calls[0][0].live?.connectedAt).toBeUndefined();
  const connectedAt = latest().live?.connectedAt;
  expect(connectedAt).toBe(Date.now());
  await vi.advanceTimersByTimeAsync(5_000);
  await session.share('screen');
  await emit({ type: 'ready' });
  expect(latest().live?.connectedAt).toBe(connectedAt);
  session.stopSharing();
  await emit({ type: 'ready' });
  expect(latest().live?.connectedAt).toBe(connectedAt);
  session.end();
});

it('keeps talking in a hidden tab and holds its task for confirmation on return', async () => {
  const { session, mic, talk, emit, sent, send, audio, latest } = await setup();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  talk();
  await emit(offer);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(latest().live?.seconds).toBe(2);
  hidden.mockReturnValue(true);
  session.pageVisibilityChanged();
  expect(latest().live?.seconds).toBeUndefined();
  mic.onSpeechStart(false);
  mic.onFalseStart();
  talk();
  await emit({ ...offer, key: 'second', text: 'Another task.' });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(send).not.toHaveBeenCalled();
  expect(latest()).toMatchObject({ active: true, live: { offer: { key } } });
  expect(latest().live?.notice).toContain('waiting for you');
  expect(sent()).toEqual([{ type: 'resolve', key: 'second', outcome: 'busy' }]);
  hidden.mockReturnValue(false);
  session.pageVisibilityChanged();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(latest().live?.seconds).toBeUndefined();
  expect(send).not.toHaveBeenCalled();
  session.accept();
  expect(send).toHaveBeenCalledExactlyOnceWith(key, offer.text);
  expect(audio.stop).not.toHaveBeenCalled();
  session.end();
});

it('still hangs up on a spoken goodbye while a hidden tab holds a task', async () => {
  const { session, talk, emit, send, latest } = await setup();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  talk();
  await emit(offer);
  talk();
  await emit(goodbye);
  expect(latest().live?.ending).toBe(true);
  expect(send).not.toHaveBeenCalled();
  session.end();
});

function syntheticCamera(deviceId = 'desk') {
  return {
    ...syntheticScreen().view,
    kind: 'camera' as const,
    surface: 'Desk camera',
    deviceId,
    frame: vi.fn<() => string | undefined>().mockReturnValue('camera-jpeg'),
    stop: vi.fn(),
  };
}

it('swaps between screen and camera in one model session and keeps both going in a hidden tab', async () => {
  const camera = syntheticCamera();
  const { view, chooser } = syntheticScreen();
  const open = vi.spyOn(display, 'openLiveCamera').mockResolvedValue(camera);
  const { session, emit, mic, sent, stream, audio, latest } = await setup();
  await session.share('camera', 'desk');
  expect(open.mock.calls[0][2]).toBe('desk');
  expect(stream.mock.calls.map((call) => !!call[2].screen)).toEqual([
    false,
    true,
  ]);
  await emit({ type: 'ready' });
  expect(latest().live?.view).toMatchObject({ kind: 'camera' });
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  session.pageVisibilityChanged();
  const pcm = new Uint8Array(32_000);
  mic.stream.frame(pcm);
  await flush();
  expect(camera.pause).toHaveBeenLastCalledWith(false);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  await session.share('screen');
  expect(chooser).toHaveBeenCalledOnce();
  expect(camera.stop).toHaveBeenCalledOnce();
  mic.stream.frame(pcm);
  await flush();
  expect(sent()).toEqual([
    { type: 'audio', index: 0, pcm, jpeg: 'camera-jpeg' },
    { type: 'audio', index: 1, pcm, jpeg: 'jpeg' },
  ]);
  expect(stream).toHaveBeenCalledTimes(2);
  expect(audio.start).toHaveBeenCalledOnce();
  session.end();
  expect(view.stop).toHaveBeenCalledOnce();
});

it('keeps the shared screen when the camera is refused and explains why', async () => {
  const { view } = syntheticScreen();
  vi.spyOn(display, 'openLiveCamera').mockRejectedValue(
    new DOMException('No', 'NotAllowedError'),
  );
  const { session, emit, stream, latest } = await setup();
  await session.share('screen');
  await emit({ type: 'ready' });
  await session.share('camera');
  expect(latest().live?.notice).toContain('Camera access is blocked');
  expect(latest().live?.view?.kind).toBe('screen');
  expect(latest().label).toBe('Listening');
  expect(view.stop).not.toHaveBeenCalled();
  expect(stream).toHaveBeenCalledTimes(2);
  session.end();
});

it('releases one camera before opening the next and falls back to voice if that fails', async () => {
  const front = syntheticCamera('front');
  const open = vi.spyOn(display, 'openLiveCamera').mockResolvedValue(front);
  const { session, emit, stream, latest, audio } = await setup();
  await session.share('camera');
  await emit({ type: 'ready' });
  open.mockImplementation(async () => {
    expect(front.stop).toHaveBeenCalled();
    throw new DOMException('Busy', 'NotReadableError');
  });
  await session.share('camera', 'back');
  expect(latest().live?.view).toBeUndefined();
  expect(latest().live?.notice).toContain('other apps using the camera');
  expect(stream.mock.calls.at(-1)![2]).not.toHaveProperty('screen');
  expect(audio.stop).not.toHaveBeenCalled();
  session.end();
});

it('drops to voice when the camera is unplugged', async () => {
  const camera = syntheticCamera();
  const open = vi.spyOn(display, 'openLiveCamera').mockResolvedValue(camera);
  const { session, emit, latest } = await setup();
  await session.share('camera');
  await emit({ type: 'ready' });
  open.mock.calls[0][1]();
  expect(latest()).toMatchObject({
    active: true,
    live: { notice: 'The camera disconnected. Voice only.' },
  });
  expect(latest().live?.view).toBeUndefined();
  expect(camera.stop).toHaveBeenCalledOnce();
  session.end();
});

it('stops only the shared display on a spoken screen request and cannot start one by voice', async () => {
  const { chooser, view } = syntheticScreen();
  const { session, mic, emit, talk, stream, audio, send, latest } =
    await setup();
  const stop = { ...goodbye, type: 'stopSharing' } as const;
  talk();
  await emit(stop);
  expect(chooser).not.toHaveBeenCalled();
  await session.share('screen');
  await emit({ type: 'ready' });
  await emit(stop);
  expect(view.stop).not.toHaveBeenCalled();
  mic.onSpeechStart(false);
  await emit(stop);
  expect(view.stop).not.toHaveBeenCalled();
  mic.stream.quiet();
  await emit({ type: 'ready' });
  expect(stream.mock.calls.map((args) => !!args[2].screen)).toEqual([
    false,
    true,
    false,
  ]);
  expect(view.stop).toHaveBeenCalledOnce();
  expect(audio.start).toHaveBeenCalledOnce();
  expect(latest().live?.view).toBeUndefined();
  expect(latest().active).toBe(true);
  expect(audio.stop).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  session.end();
});

it('cancels the proposal countdown and leaves accepted work in chat during a sign-off', async () => {
  const { session, mic, talk, emit, sent, send, latest } = await setup();
  talk();
  await emit(offer);
  session.accept();
  talk();
  await emit({ ...offer, key: 'pending', text: 'Another task.' });
  mic.onSpeechStart(false);
  mic.stream.quiet();
  await emit(goodbye);
  session.observe(completed);
  await emit({ type: 'boundary', unit: 5 });
  await emit(speech);
  await vi.advanceTimersByTimeAsync(5000);
  expect(latest().active).toBe(false);
  expect(send).toHaveBeenCalledOnce();
  expect(sent()).toEqual([
    { type: 'resolve', key: 'pending', outcome: 'declined' },
    { type: 'resolve', key: goodbye.key, outcome: 'completed' },
  ]);
});

it('drops only rejected silence and recovers without a gap in MiniCPM input', async () => {
  const { input, mic, session, sent, latest } = await setup();
  mic.stream.frame(new Uint8Array(32_000));
  await flush();
  input.mockRejectedValueOnce(new DaemonHttpError(429, {}));
  mic.stream.frame(new Uint8Array(32_000));
  await flush();
  expect(latest().label).toBe('Catching up…');
  const audible = new Uint8Array(32_000);
  audible[1] = 20;
  input.mockRejectedValueOnce(new DaemonHttpError(429, {}));
  mic.stream.frame(audible);
  await vi.advanceTimersByTimeAsync(260);
  expect(latest().label).toBe('Listening');
  mic.stream.frame(new Uint8Array(32_000));
  await flush();
  expect(sent().map((p) => p.type === 'audio' && p.index)).toEqual([
    0, 1, 1, 1, 2,
  ]);
  expect(sent()[3]).toMatchObject({ pcm: audible });
  session.end();
});

it('keeps the order of speech across a brief full queue and never retries an ambiguous failure', async () => {
  const { input, mic, sent, latest } = await setup();
  mic.stream.frame(new Uint8Array(32_000));
  await flush();
  mic.onSpeechStart(false);
  for (let i = 0; i < 4; i++)
    input.mockRejectedValueOnce(new DaemonHttpError(429, {}));
  mic.stream.frame(new Uint8Array(32_000).fill(10));
  await vi.advanceTimersByTimeAsync(1000);
  mic.stream.frame(new Uint8Array(32_000).fill(20));
  await vi.advanceTimersByTimeAsync(1600);
  expect(sent().map((p) => p.type === 'audio' && [p.index, p.pcm[0]])).toEqual([
    [0, 0],
    [1, 10],
    [1, 10],
    [1, 10],
    [1, 10],
    [1, 10],
    [2, 20],
  ]);
  expect(latest().active).toBe(true);
  input.mockRejectedValueOnce(new TypeError('disconnected'));
  mic.stream.frame(new Uint8Array(32_000));
  await vi.advanceTimersByTimeAsync(5000);
  expect(input).toHaveBeenCalledTimes(8);
  expect(latest().active).toBe(false);
});

it.each(['mute', 'end'])(
  'never retries rejected speech after %s',
  async (action) => {
    const { input, mic, session } = await setup();
    mic.stream.frame(new Uint8Array(32_000));
    await flush();
    input.mockRejectedValueOnce(new DaemonHttpError(429, {}));
    mic.onSpeechStart(false);
    mic.stream.frame(new Uint8Array(32_000));
    await flush();
    if (action === 'mute') {
      session.toggleMute();
      session.toggleMute();
    } else session.end();
    await vi.advanceTimersByTimeAsync(2_500);
    expect(input).toHaveBeenCalledTimes(2);
    session.end();
  },
);

it('releases devices on sustained GPU backlog even in silence', async () => {
  const { input, mic, latest, audio } = await setup();
  mic.stream.frame(new Uint8Array(32_000));
  await flush();
  input.mockRejectedValue(new DaemonHttpError(429, {}));
  for (let i = 0; i < 11; i++) {
    mic.stream.frame(new Uint8Array(32_000));
    await vi.advanceTimersByTimeAsync(1000);
  }
  expect(latest().error).toContain('GPU memory');
  expect(audio.stop).toHaveBeenCalledOnce();
});

it('explains audio overload and releases the microphone without retrying old audio', async () => {
  const { input, mic, latest, audio } = await setup();
  input.mockRejectedValueOnce(new DaemonHttpError(429, {}));
  mic.stream.frame(new Uint8Array(32_000));
  mic.stream.frame(new Uint8Array(32_000));
  await flush();
  expect(latest().error).toContain('GPU memory');
  expect(latest().live?.retryAutomatic).toBe(true);
  expect(input).toHaveBeenCalledOnce();
  expect(audio.stop).toHaveBeenCalledOnce();
});
