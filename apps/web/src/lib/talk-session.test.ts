import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DaemonHttpError, type TalkFrame } from '@animaos/sdk';
import { runFixture } from '../test/live';
import { daemon } from './daemon-api';
import { emptyLiveRun } from './session-events';
import { createTalkAudio, type TalkAudioOptions } from './talk-audio';
import { TalkSession, type TalkStatus } from './talk-session';
import {
  savedTalkReply,
  talkIntent,
  unfinishedThought,
  type TalkHistory,
} from './talk-turn';
import { readVoiceSettings } from './voice-settings';

vi.mock('./talk-audio', () => ({ createTalkAudio: vi.fn() }));

const clip = new File(['audio'], 'recording.wav', { type: 'audio/wav' });
const answer = {
  id: 'answer-1',
  role: 'Assistant' as const,
  created_at_ms: 50,
  content: {
    text: 'It works. Look in chat for details.\n\n' + 'code '.repeat(1000),
  },
};
const initial: TalkHistory = {
  agentId: 'agent-main',
  sessionId: 'chat:1',
  receipts: [],
  runs: [],
  messages: [],
};

function reply(key: string, text = 'Hello') {
  return emptyLiveRun(
    runFixture('live', {
      idempotencyKey: key,
      replyMessageId: answer.id,
      status: 'completed',
      input: { text, attachmentIds: [], skill: null },
    }),
  );
}

function deferred<T>() {
  let resolve!: (result: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

function setup() {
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
  let mic!: TalkAudioOptions;
  vi.mocked(createTalkAudio).mockImplementation((options) => {
    if (options.stream) throw new Error('Expected utterance capture');
    mic = options;
    return audio;
  });
  const send = vi.fn((_key: string, _text: string) => true);
  const status = vi.fn<(value: TalkStatus) => void>();
  const settings = {
    ...readVoiceSettings(),
    dictionary: 'amma=Anima',
    autoClean: true,
    language: 'ms' as const,
  };
  const session = new TalkSession(initial, settings, send, status);
  const turn = async (interrupting = false) => {
    mic.onSpeechStart(interrupting);
    mic.onTurn(clip, interrupting);
    await vi.advanceTimersByTimeAsync(0);
  };
  return { session, audio, mic, send, turn, status, settings };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(daemon.voice, 'capabilities').mockResolvedValue({
    version: 1,
    provider: 'local',
    model: 'faster-whisper',
    available: true,
    reason: 'available',
  });
  vi.spyOn(daemon.voice, 'checkLocal').mockResolvedValue();
  vi.spyOn(daemon.voice, 'cancelPreview').mockResolvedValue();
  vi.spyOn(daemon.voice, 'cancel').mockResolvedValue();
  vi.spyOn(daemon.voice, 'dictate').mockResolvedValue('Hello');
  vi.spyOn(daemon.speech, 'mingStatus').mockResolvedValue({
    model: 'Ming-3.0-TTS-0.5B',
    status: 'ready',
    downloadBytes: 1,
    downloadedBytes: 1,
  });
  vi.spyOn(daemon.speech, 'warmMing').mockResolvedValue();
  vi.spyOn(daemon.speech, 'cancel').mockResolvedValue();
  vi.spyOn(daemon.speech, 'talk').mockImplementation(async function* () {
    yield {
      type: 'start',
      text: 'It works. Look in chat for details.',
      sampleRate: 44100,
    } as const;
    yield { type: 'audio', pcm: new Uint8Array([0, 1]) } as const;
  });
  vi.spyOn(daemon, 'stopRun').mockRejectedValue(
    new Error('must not reach run cancellation'),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('warms both models on opt-in and reads exactly the accepted saved reply once', async () => {
  const { session, audio, turn, send } = setup();
  expect(daemon.voice.capabilities).not.toHaveBeenCalled();
  await session.start();
  expect(audio.setMuted.mock.calls.map(([muted]) => muted)).toEqual([
    true,
    false,
  ]);
  expect(daemon.voice.checkLocal).toHaveBeenCalledOnce();
  expect(daemon.speech.warmMing).toHaveBeenCalledOnce();
  vi.mocked(daemon.voice.dictate).mockResolvedValueOnce('Um Hello amma');
  await turn();
  expect(daemon.voice.dictate).toHaveBeenCalledWith(
    'agent-main',
    'chat:1',
    expect.any(String),
    clip,
    expect.objectContaining({ language: 'ms' }),
  );
  expect(send).toHaveBeenCalledWith(expect.any(String), 'Hello Anima');
  const [key, text] = send.mock.calls[0];
  session.observe({
    ...initial,
    runs: [reply('other', text)],
    messages: [answer],
  });
  session.observe({ ...initial, runs: [reply(key, text)] });
  expect(daemon.speech.talk).not.toHaveBeenCalled();
  const history = { ...initial, runs: [reply(key, text)], messages: [answer] };
  session.observe(history);
  session.observe(history);
  await vi.advanceTimersByTimeAsync(0);
  expect(daemon.speech.talk).toHaveBeenCalledOnce();
  expect(daemon.speech.talk).toHaveBeenCalledWith(
    'agent-main',
    'chat:1',
    expect.objectContaining({
      voice: 'US_Emma',
      messageId: answer.id,
      text: answer.content.text,
      consent: true,
    }),
    expect.anything(),
  );
  expect(audio.enqueue).toHaveBeenCalledWith(new Uint8Array([0, 1]), 44100);
  expect(audio.finish).toHaveBeenCalledOnce();
  session.end();
});

it('merges a thought over a natural pause and keeps listening during transcription', async () => {
  const { session, turn, mic, send } = setup();
  await session.start();
  vi.mocked(daemon.voice.dictate)
    .mockResolvedValueOnce('Could you.')
    .mockResolvedValueOnce('read the report?');
  await turn();
  await vi.advanceTimersByTimeAsync(1000);
  expect(send).not.toHaveBeenCalled();
  mic.onSpeechStart(false);
  await vi.advanceTimersByTimeAsync(2000);
  expect(send).not.toHaveBeenCalled();
  mic.onTurn(clip, false);
  await vi.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenCalledWith(
    expect.any(String),
    'Could you read the report?',
  );
  const delayed = deferred<string>();
  vi.mocked(daemon.voice.dictate)
    .mockReturnValueOnce(delayed.promise)
    .mockResolvedValueOnce('Tomorrow.');
  await turn();
  await turn();
  delayed.resolve('Send the summary.');
  await vi.advanceTimersByTimeAsync(0);
  expect(send.mock.calls.map(([, text]) => text)).toEqual([
    'Could you read the report?',
    'Send the summary. Tomorrow.',
  ]);
  session.end();
});

it('resumes after a false start, no speech, echo or backchannel and discards late PCM on a correction', async () => {
  const { session, turn, send, mic, audio } = setup();
  await session.start();
  const next = deferred<void>();
  vi.mocked(daemon.speech.talk).mockImplementationOnce(
    async function* (): AsyncGenerator<TalkFrame> {
      yield {
        type: 'start',
        text: 'It works perfectly now.',
        sampleRate: 44100,
      };
      yield { type: 'audio', pcm: new Uint8Array([1, 2]) };
      await next.promise;
      yield { type: 'audio', pcm: new Uint8Array([3, 4]) };
    },
  );
  await turn();
  const history = {
    ...initial,
    runs: [reply(send.mock.calls[0][0])],
    messages: [answer],
  };
  session.observe(history);
  await vi.advanceTimersByTimeAsync(0);
  mic.onPlaying?.(true);
  mic.onSpeechStart(true);
  mic.onFalseStart();
  vi.mocked(daemon.voice.dictate)
    .mockRejectedValueOnce(new DaemonHttpError(422, { code: 'no_speech' }))
    .mockResolvedValueOnce('It works perfectly now!')
    .mockResolvedValueOnce('Mm hmm.')
    .mockResolvedValueOnce('Actually, do the other one.');
  await turn(true);
  await turn(true);
  await turn(true);
  expect(audio.resume).toHaveBeenCalledTimes(4);
  expect(daemon.speech.cancel).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledOnce();
  await turn(true);
  expect(daemon.speech.cancel).toHaveBeenCalledOnce();
  expect(daemon.stopRun).not.toHaveBeenCalled();
  next.resolve();
  session.observe(history);
  await vi.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenCalledTimes(2);
  expect(audio.enqueue).toHaveBeenCalledOnce();
  expect(daemon.speech.talk).toHaveBeenCalledOnce();
  session.end();
});

it('plays the waiting reply when muting discards an unfinished correction', async () => {
  const { session, turn, send, audio } = setup();
  await session.start();
  await turn();
  const transcription = deferred<string>();
  vi.mocked(daemon.voice.dictate).mockReturnValueOnce(transcription.promise);
  await turn();
  session.observe({
    ...initial,
    runs: [reply(send.mock.calls[0][0])],
    messages: [answer],
  });
  expect(daemon.speech.talk).not.toHaveBeenCalled();
  session.toggleMute();
  transcription.resolve('Ignore this');
  await vi.advanceTimersByTimeAsync(0);
  expect(audio.setMuted).toHaveBeenLastCalledWith(true);
  expect(send).toHaveBeenCalledOnce();
  expect(daemon.speech.talk).toHaveBeenCalledOnce();
  expect(audio.enqueue).toHaveBeenCalledOnce();
  session.end();
});

it('pauses the chosen browser voice during a backchannel and stops just the reply on request', async () => {
  class Utterance extends EventTarget {
    constructor(readonly text: string) {
      super();
    }
  }
  const speech = {
    speak: vi.fn((item: Utterance) => item.dispatchEvent(new Event('start'))),
    pause: vi.fn(),
    resume: vi.fn(),
    cancel: vi.fn(),
  };
  vi.stubGlobal('SpeechSynthesisUtterance', Utterance);
  vi.stubGlobal('speechSynthesis', speech);
  vi.mocked(daemon.speech.talk).mockImplementationOnce(
    async function* (): AsyncGenerator<TalkFrame> {
      yield { type: 'start', text: 'A short answer.', sampleRate: null };
    },
  );
  const { session, turn, send, settings, audio } = setup();
  settings.playbackEngine = 'browser';
  await session.start();
  await turn();
  session.observe({
    ...initial,
    runs: [reply(send.mock.calls[0][0])],
    messages: [answer],
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(daemon.speech.warmMing).not.toHaveBeenCalled();
  expect(speech.speak.mock.calls[0][0].text).toBe('A short answer.');
  expect(audio.setSpeaking).toHaveBeenLastCalledWith(true);
  vi.mocked(daemon.voice.dictate)
    .mockResolvedValueOnce('Okay')
    .mockResolvedValueOnce('Stop.');
  await turn(true);
  expect(speech.pause).toHaveBeenCalledOnce();
  expect(speech.resume).toHaveBeenCalledOnce();
  await turn(true);
  expect(speech.cancel).toHaveBeenCalledOnce();
  expect(audio.setSpeaking).toHaveBeenLastCalledWith(false);
  expect(send).toHaveBeenCalledOnce();
  expect(daemon.stopRun).not.toHaveBeenCalled();
  session.end();
  expect(speech.cancel).toHaveBeenCalledOnce();
});

it('waits for a replayed correction and follows its own run if requeued', () => {
  const turn = { key: 'correction', text: 'New question' };
  const waiting = {
    ...initial,
    receipts: [{ key: turn.key, runId: 'live' }],
    messages: [answer],
    runs: [reply('old')],
  };
  expect(savedTalkReply(waiting, turn)).toBe('waiting');
  const user = {
    ...answer,
    id: 'user',
    role: 'User' as const,
    content: { text: turn.text, metadata: { clientRequestId: turn.key } },
  };
  expect(
    savedTalkReply({ ...waiting, messages: [user, answer] }, turn),
  ).toEqual(answer);
  expect(savedTalkReply({ ...waiting, messages: [answer, user] }, turn)).toBe(
    'waiting',
  );
  const failed = reply('old');
  failed.run.status = 'failed';
  failed.run.replyMessageId = null;
  expect(
    savedTalkReply({ ...waiting, runs: [failed], messages: [user] }, turn),
  ).toBe('failed');
  expect(
    savedTalkReply(
      { ...waiting, receipts: [{ key: turn.key, runId: null }] },
      turn,
    ),
  ).toBe('failed');
  const rerouted = reply(turn.key, turn.text);
  rerouted.run.id = 'next';
  rerouted.run.replyMessageId = 'new';
  const latest = { ...answer, id: 'new' };
  const history = {
    ...waiting,
    messages: [answer, user, latest],
    runs: [...waiting.runs, rerouted],
  };
  expect(savedTalkReply(history, turn)).toEqual(latest);
  rerouted.run.sessionId = 'other';
  expect(savedTalkReply(history, turn)).toBe('failed');
});

it.each(['mute', 'approval', 'change', 'end'])(
  'drops pending input on %s and never sends it',
  async (reason) => {
    const { session, turn, send, audio } = setup();
    await session.start();
    const pending = deferred<string>();
    vi.mocked(daemon.voice.dictate).mockReturnValueOnce(pending.promise);
    await turn();
    if (reason === 'mute') session.toggleMute();
    if (reason === 'approval')
      session.observe({
        ...initial,
        runs: [emptyLiveRun(runFixture('id', { status: 'awaiting_approval' }))],
      });
    if (reason === 'change')
      session.observe({ ...initial, sessionId: 'other' });
    if (reason === 'end') session.end();
    pending.resolve('Do it now');
    await vi.advanceTimersByTimeAsync(1500);
    expect(send).not.toHaveBeenCalled();
    expect(daemon.voice.cancel).toHaveBeenCalledOnce();
    const paused = reason === 'approval' || reason === 'mute';
    expect(audio.setMuted).toHaveBeenLastCalledWith(paused);
    if (reason === 'approval') session.observe(initial);
    if (reason === 'mute') session.toggleMute();
    expect(audio.setMuted).toHaveBeenLastCalledWith(false);
    session.end();
    expect(audio.stop).toHaveBeenCalledOnce();
  },
);

it('stops on idle, ignores late microphone input and never selects online transcription', async () => {
  const { session, audio, turn } = setup();
  await session.start();
  await vi.advanceTimersByTimeAsync(180000);
  expect(audio.stop).toHaveBeenCalledOnce();
  await turn();
  expect(daemon.voice.dictate).not.toHaveBeenCalled();
  const other = setup();
  vi.mocked(daemon.voice.capabilities).mockResolvedValueOnce({
    version: 1,
    provider: 'openai',
    model: 'whisper-1',
    available: true,
    reason: 'available',
  });
  await other.session.start();
  expect(other.audio.stop).toHaveBeenCalledOnce();
  expect(other.status).toHaveBeenLastCalledWith(
    expect.objectContaining({
      active: false,
      error: expect.stringContaining('local Whisper'),
    }),
  );
});

it('separates playback controls and backchannels from ordinary speech', () => {
  expect(talkIntent('Stop.', true, '')).toBe('skip');
  expect(talkIntent('Stop.', false, '')).toBe('send');
  expect(talkIntent('Stop it!', true, '')).toBe('skip');
  expect(talkIntent('Please stop.', true, '')).toBe('skip');
  expect(talkIntent('Stop it.', false, '')).toBe('send');
  expect(talkIntent('Stop it after lunch.', true, '')).toBe('send');
  expect(talkIntent('End voice chat!', false, '')).toBe('end');
  expect(talkIntent('No!', true, '')).toBe('send');
  expect(talkIntent('Okay', true, '')).toBe('ignore');
  expect(talkIntent('Okay', false, '')).toBe('send');
  expect(talkIntent('Please stop talking about release dates.', true, '')).toBe(
    'send',
  );
  expect(unfinishedThought('Saya nak')).toBe(true);
  expect(unfinishedThought('Give me...')).toBe(true);
  expect(unfinishedThought('Can you?')).toBe(true);
  expect(unfinishedThought('When is the meeting?')).toBe(false);
});
