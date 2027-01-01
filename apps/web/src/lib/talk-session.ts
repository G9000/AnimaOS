import type { LiveModel } from '@animaos/sdk';
import { daemon } from './daemon-api';
import { applyDictationDictionary, cleanDictation } from './dictation-cleanup';
import type { LiveView } from './live-screen';
import { LOCAL_RESPONSE_TIMEOUT_MS, localVoiceFailure } from './local-voice';
import { createTalkAudio, type TalkAudio } from './talk-audio';
import { MING_RESPONSE_TIMEOUT_MS, TalkOutput } from './talk-output';
import {
  needsTalkApproval,
  savedTalkReply,
  talkIntent,
  unfinishedThought,
  type SpokenTurn,
  type TalkHistory,
} from './talk-turn';
import { localVoice, type VoiceSettings } from './voice-settings';

const IDLE_MS = 3 * 60_000;
const CONTINUE_MS = 1_200;
const ECHO_TAIL_MS = 1_200;

export interface TalkStatus {
  active: boolean;
  muted: boolean;
  approval: boolean;
  speaking: boolean;
  skip: boolean;
  label: string;
  error?: string;
  live?: {
    caption: string;
    selecting?: boolean;
    ready?: boolean;
    hearing?: boolean;
    connectedAt?: number;
    ending?: boolean;
    view?: Pick<LiveView, 'kind' | 'surface' | 'video' | 'deviceId'>;
    retryAutomatic?: boolean;
    model?: LiveModel;
    offer?: SpokenTurn;
    seconds?: number;
    additional?: number;
    progress?: 'sending' | 'queued' | 'working' | 'finishing';
    notice?: string;
  };
}

export const idleTalk: TalkStatus = {
  active: false,
  muted: false,
  approval: false,
  speaking: false,
  skip: false,
  label: '',
};

export class TalkSession {
  private readonly audio: TalkAudio;
  private readonly startup = new AbortController();
  private closed = false;
  private ready = false;
  private muted = false;
  private approval = false;
  private hearing = false;
  private playing = false;
  private partial = '';
  private pending?: SpokenTurn;
  private output?: TalkOutput;
  private lastSpeech = '';
  private echoUntil = 0;
  private next?: ReturnType<typeof setTimeout>;
  private idle?: ReturnType<typeof setTimeout>;
  private input?: AbortController;
  private readonly clips: {
    file: File;
    interrupting: boolean;
    echo: string;
  }[] = [];

  constructor(
    private history: TalkHistory,
    private readonly settings: VoiceSettings,
    private readonly send: (key: string, text: string) => boolean,
    private readonly onStatus: (state: TalkStatus) => void,
    onLevel?: (level: number) => void,
  ) {
    this.approval = this.needsApproval();
    this.audio = createTalkAudio({
      deviceId: settings.microphoneId || undefined,
      onLevel,
      onSpeechStart: () => {
        if (this.closed || this.blocked) return;
        clearTimeout(this.next);
        this.hearing = true;
        this.output?.hold(true);
        this.touch();
        this.report();
      },
      onTurn: (file, interrupting) => {
        this.hearing = false;
        if (this.closed || this.blocked) return;
        if (this.clips.length >= 2)
          return this.end(
            'Transcription fell behind. Try again with shorter turns.',
          );
        const echo =
          this.output?.text ||
          (Date.now() < this.echoUntil ? this.lastSpeech : '');
        this.clips.push({ file, interrupting, echo });
        void this.transcribe();
      },
      onFalseStart: () => {
        this.hearing = false;
        this.settle();
      },
      onPlaying: (playing) => this.setPlaying(playing),
      onError: (message) => this.end(message),
    });
    this.audio.setMuted(true);
  }

  private get blocked() {
    return !this.ready || this.muted || this.approval;
  }
  private get busy() {
    return (
      this.hearing || !!this.input || !!this.clips.length || !!this.partial
    );
  }
  private needsApproval() {
    return needsTalkApproval(this.history);
  }

  private touch() {
    clearTimeout(this.idle);
    if (!this.closed)
      this.idle = setTimeout(
        () => this.end('Talk ended after three minutes of inactivity.'),
        IDLE_MS,
      );
  }

  private report() {
    if (this.closed) return;
    const label = !this.ready
      ? 'Getting ready…'
      : this.approval
        ? 'Approve in chat · Mic off'
        : this.hearing
          ? 'Hearing you…'
          : this.input
            ? 'Transcribing…'
            : this.partial
              ? 'Go on…'
              : this.playing
                ? 'Speaking'
                : this.output
                  ? 'Preparing reply…'
                  : this.muted
                    ? 'Mic off'
                    : this.pending
                      ? 'Working · Listening'
                      : 'Listening';
    this.onStatus({
      active: true,
      muted: this.muted,
      approval: this.approval,
      speaking: this.playing,
      skip: !!this.output,
      label,
    });
  }

  async start() {
    this.report();
    this.touch();
    const signal = this.startup.signal;
    const timeout = setTimeout(
      () => this.end('Local Whisper took too long to start.'),
      LOCAL_RESPONSE_TIMEOUT_MS,
    );
    try {
      await Promise.all([
        this.audio
          .start()
          .catch((error: unknown) =>
            this.end(
              error instanceof Error
                ? error.message
                : 'Microphone unavailable.',
            ),
          ),
        this.prepareInput(signal),
        this.checkVoice(signal),
      ]);
      if (this.closed) return;
      this.ready = true;
      this.audio.setMuted(this.blocked);
      this.report();
    } catch {
      if (!this.closed)
        this.end('Talk needs local Whisper. Check your microphone settings.');
    } finally {
      clearTimeout(timeout);
    }
  }

  private async prepareInput(signal: AbortSignal) {
    const { agentId, sessionId } = this.history;
    const cap = await daemon.voice.capabilities(agentId, sessionId, { signal });
    if (this.closed) return;
    if (!cap.available || cap.provider !== 'local') {
      this.end('Talk needs local Whisper. Set it up in microphone settings.');
      return;
    }
    const id = crypto.randomUUID();
    const cancel = () => void daemon.voice.cancelPreview(id).catch(() => {});
    signal.addEventListener('abort', cancel, { once: true });
    try {
      await daemon.voice.checkLocal(id, { signal });
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }

  private async checkVoice(signal: AbortSignal) {
    const local = localVoice(this.settings);
    if (!local) {
      if (
        !window.speechSynthesis?.speak ||
        typeof SpeechSynthesisUtterance === 'undefined'
      )
        this.end(
          'Browser speech is unavailable. Choose a local voice in Voice settings.',
        );
      return;
    }
    const ming = local.engine === 'ming';
    try {
      const pack = await (ming
        ? daemon.speech.mingStatus({ signal })
        : daemon.speech.kokoroStatus({ signal }));
      if (this.closed) return;
      if (pack.status !== 'ready') {
        this.end('Set up your selected voice in Voice settings to start Talk.');
        return;
      }
      if (ming) void this.warm(signal);
    } catch {
      this.end('Your selected voice is unavailable. Check Voice settings.');
    }
  }

  private async warm(signal: AbortSignal) {
    const { agentId, sessionId } = this.history;
    const id = crypto.randomUUID();
    const cancel = () =>
      void daemon.speech.cancel(agentId, sessionId, id).catch(() => {});
    const timeout = setTimeout(
      () => this.end('Ming took too long to start.'),
      MING_RESPONSE_TIMEOUT_MS,
    );
    signal.addEventListener('abort', cancel, { once: true });
    try {
      await daemon.speech.warmMing(agentId, sessionId, id, { signal });
    } catch {
      if (!signal.aborted)
        this.end('Ming could not start. Check Voice settings.');
    } finally {
      signal.removeEventListener('abort', cancel);
      clearTimeout(timeout);
    }
  }

  private async transcribe() {
    if (this.input || this.closed || this.blocked) return;
    const clip = this.clips.shift();
    if (!clip) return;
    const { agentId, sessionId } = this.history;
    const request = new AbortController();
    this.input = request;
    this.report();
    const id = crypto.randomUUID();
    const timeout = setTimeout(
      () => this.end('Local Whisper timed out.'),
      LOCAL_RESPONSE_TIMEOUT_MS,
    );
    request.signal.addEventListener(
      'abort',
      () => {
        void daemon.voice.cancel(agentId, sessionId, id).catch(() => {});
      },
      { once: true },
    );
    try {
      const text = await daemon.voice.dictate(
        agentId,
        sessionId,
        id,
        clip.file,
        {
          signal: request.signal,
          ...(this.settings.language !== 'auto'
            ? { language: this.settings.language }
            : {}),
        },
      );
      if (request.signal.aborted) return;
      const intent = talkIntent(text, clip.interrupting, clip.echo);
      if (intent === 'end') this.end();
      else if (intent === 'skip') this.skip();
      else if (intent === 'send') {
        const previous = unfinishedThought(this.partial)
          ? this.partial.replace(/[.?!…。！？]+$/u, '')
          : this.partial;
        this.partial = (previous + ' ' + text).trim();
        if (new TextEncoder().encode(this.partial).length > 32_768)
          this.end('Your spoken message was too long. Try a shorter turn.');
      }
    } catch (error) {
      const failure = localVoiceFailure(error);
      if (!request.signal.aborted && !failure.silent) this.end(failure.message);
    } finally {
      clearTimeout(timeout);
      if (this.input === request) {
        this.input = undefined;
        if (this.clips.length) void this.transcribe();
        else this.settle();
      }
    }
  }

  private settle() {
    if (this.closed) return;
    if (this.hearing || this.input || this.clips.length) {
      this.audio.pause();
    } else if (this.partial) {
      if (unfinishedThought(this.partial)) {
        this.audio.pause();
        clearTimeout(this.next);
        this.next = setTimeout(() => this.commit(), CONTINUE_MS);
      } else this.commit();
    } else {
      this.audio.resume();
      this.output?.hold(false);
      this.respond();
    }
    this.report();
  }

  private commit() {
    if (
      this.closed ||
      this.blocked ||
      !this.partial ||
      this.hearing ||
      this.input
    )
      return;
    const { dictionary, autoClean } = this.settings;
    const text = applyDictationDictionary(
      autoClean ? cleanDictation(this.partial) : this.partial,
      dictionary,
    ).trim();
    this.partial = '';
    this.skip();
    this.touch();
    const key = crypto.randomUUID();
    this.pending = { key, text };
    if (!this.send(key, text))
      this.end('Talk could not send this message. Check the current chat.');
    this.report();
  }

  private setPlaying(playing: boolean) {
    this.playing = playing;
    if (playing && this.output?.text) this.lastSpeech = this.output.text;
    if (!playing) this.echoUntil = Date.now() + ECHO_TAIL_MS;
    this.report();
  }

  observe(history: TalkHistory) {
    if (this.closed) return;
    if (
      this.history.agentId !== history.agentId ||
      this.history.sessionId !== history.sessionId
    )
      return this.end();
    this.history = history;
    const approval = this.needsApproval();
    if (this.approval !== approval) {
      this.approval = approval;
      this.syncMic();
    }
    const source = this.output?.message;
    if (
      source &&
      !history.messages.some(
        (m) =>
          m.id === source.id &&
          m.role === 'Assistant' &&
          !m.content.metadata?.hidden &&
          m.content.text === source.content.text,
      )
    )
      this.skip();
    this.respond();
  }

  private respond() {
    if (this.closed || !this.pending || this.busy || this.approval) return;
    const reply = savedTalkReply(this.history, this.pending);
    if (reply === 'waiting') return;
    this.pending = undefined;
    if (reply === 'failed') {
      this.report();
      return;
    }
    const output = new TalkOutput(
      this.audio,
      this.history.agentId,
      this.history.sessionId,
      reply,
      localVoice(this.settings)?.voice ?? 'browser',
      (playing) => this.setPlaying(playing),
    );
    this.output = output;
    this.touch();
    this.report();
    void output.play().then(
      () => {
        if (this.output !== output) return;
        this.output = undefined;
        this.touch();
        this.report();
      },
      () => {
        if (this.output === output)
          this.end('Playback stopped. The full reply is in chat.');
      },
    );
  }

  private syncMic() {
    if (this.blocked) {
      clearTimeout(this.next);
      this.partial = '';
      this.clips.length = 0;
      this.input?.abort();
      this.input = undefined;
      this.hearing = false;
      this.audio.resume();
      this.output?.hold(false);
    }
    this.audio.setMuted(this.blocked);
    this.report();
  }

  toggleMute() {
    if (this.closed || this.approval) return;
    this.muted = !this.muted;
    this.touch();
    this.syncMic();
    this.respond();
  }

  skip() {
    const output = this.output;
    this.output = undefined;
    if (output) output.stop();
    else this.audio.clear();
    this.playing = false;
    this.report();
  }

  end(error?: string) {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.next);
    clearTimeout(this.idle);
    this.partial = '';
    this.pending = undefined;
    this.clips.length = 0;
    this.startup.abort();
    this.input?.abort();
    this.output?.stop();
    this.output = undefined;
    this.audio.stop();
    this.onStatus({ ...idleTalk, error });
  }
}
