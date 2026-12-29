import type { TalkVoice } from '@animaos/sdk';
import { daemon } from './daemon-api';
import type { TalkAudio } from './talk-audio';
import type { ChatMessage } from './types';
import { preferredVoice } from './voice-preference';

export const MING_RESPONSE_TIMEOUT_MS = 185_000;

export class TalkOutput {
  private readonly controller = new AbortController();
  private readonly operation = crypto.randomUUID();
  private readonly timeout: ReturnType<typeof setTimeout>;
  private streaming = true;
  private browser?: SpeechSynthesisUtterance;
  private resumePending?: () => void;
  private held = false;
  text = '';

  constructor(
    private readonly audio: TalkAudio,
    private readonly agent: string,
    private readonly session: string,
    readonly message: ChatMessage,
    private readonly voice: TalkVoice,
    private readonly playing: (active: boolean) => void,
  ) {
    this.timeout = setTimeout(() => this.stop(), MING_RESPONSE_TIMEOUT_MS);
  }

  async play() {
    const signal = this.controller.signal;
    let rate: 44100 | 24000 | null = null;
    try {
      for await (const frame of daemon.speech.talk(
        this.agent,
        this.session,
        {
          operationId: this.operation,
          messageId: this.message.id,
          text: this.message.content.text,
          voice: this.voice,
          consent: true,
        },
        { signal },
      )) {
        signal.throwIfAborted();
        if (frame.type === 'start') {
          this.text = frame.text;
          rate = frame.sampleRate;
        } else if (rate) {
          this.audio.enqueue(frame.pcm, rate);
        }
      }
      this.streaming = false;
      signal.throwIfAborted();
      if (this.voice === 'browser') {
        if (this.held)
          await new Promise<void>((resolve) => {
            this.resumePending = resolve;
          });
        signal.throwIfAborted();
        await this.speakInBrowser();
      } else {
        await this.audio.finish();
      }
      signal.throwIfAborted();
    } finally {
      clearTimeout(this.timeout);
    }
  }

  private speakInBrowser(): Promise<void> {
    return new Promise((resolve, reject) => {
      const speech = window.speechSynthesis;
      const utterance = new SpeechSynthesisUtterance(this.text);
      const voice = preferredVoice(speech);
      if (voice) utterance.voice = voice;
      this.browser = utterance;
      const finish = (error?: Error) => {
        if (this.browser !== utterance) return;
        this.browser = undefined;
        this.controller.signal.removeEventListener('abort', abort);
        utterance.removeEventListener('start', start);
        utterance.removeEventListener('end', end);
        utterance.removeEventListener('error', fail);
        this.audio.setSpeaking(false);
        this.playing(false);
        if (error) reject(error);
        else resolve();
      };
      const abort = () => {
        finish(new Error('Talk ended'));
        speech.cancel();
        if (this.held) speech.resume();
      };
      this.controller.signal.addEventListener('abort', abort, { once: true });
      const start = () => {
        this.audio.setSpeaking(true);
        this.playing(!this.held);
        if (this.held) speech.pause();
      };
      const end = () => finish();
      const fail = () => finish(new Error('Browser playback failed'));
      utterance.addEventListener('start', start);
      utterance.addEventListener('end', end);
      utterance.addEventListener('error', fail);
      speech.speak(utterance);
    });
  }

  hold(value: boolean) {
    if (this.held === value) return;
    this.held = value;
    if (!value) {
      this.resumePending?.();
      this.resumePending = undefined;
    }
    if (this.browser) {
      if (value) window.speechSynthesis.pause();
      else window.speechSynthesis.resume();
      this.playing(!value);
    }
  }

  stop() {
    if (this.controller.signal.aborted) return;
    clearTimeout(this.timeout);
    this.controller.abort();
    this.resumePending?.();
    this.audio.clear();
    if (this.streaming) {
      void daemon.speech
        .cancel(this.agent, this.session, this.operation)
        .catch(() => {});
    }
  }
}
