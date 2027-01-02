import {
  DaemonHttpError,
  type LiveModel,
  type LiveOutcome,
  type LiveVoiceFrame,
  type LiveVoiceInput,
} from '@animaos/sdk';
import { daemon } from './daemon-api';
import {
  chooseLiveScreen,
  openLiveCamera,
  type LiveView,
  type LiveViewKind,
} from './live-screen';
import { createTalkAudio, type TalkAudio } from './talk-audio';
import { idleTalk, type TalkStatus } from './talk-session';
import {
  maxLiveTasks,
  needsTalkApproval,
  savedTalkReply,
  type SpokenTurn,
  type TalkHistory,
} from './talk-turn';

const missingEngine =
  'Start the local voice server on this computer, then try Live again.';
const disconnected = 'Live disconnected. Sent tasks will continue in chat.';
const busy =
  'The voice model is in use. End the other voice session and try again.';
// Why: a mode switch can race the GPU finishing the previous second.
const switchDelays = [250, 500, 1_000, 1_500, 2_000, 2_500, 3_000];
const maxMissedSilenceSeconds = 10;
const inputDelays = [250, 500, 750, 1_000, 1_000];

function failure(reason: string) {
  if (reason === 'unavailable') return missingEngine;
  if (reason === 'busy') return busy;
  if (reason === 'model')
    return 'That voice model is no longer on this computer. Choose another one.';
  if (reason === 'scope') return 'This conversation changed. Start Live again.';
  if (reason === 'expired')
    return 'Live ended after 30 minutes. Start again to keep talking.';
  if (reason === 'slow')
    return 'The voice model fell behind. Choose a lighter one or free GPU memory, then restart Live. Sent tasks continue in chat.';
  if (reason === 'timeout')
    return 'The voice model timed out. Choose a lighter one or free GPU memory, then retry.';
  return disconnected;
}

function viewFailure(kind: LiveViewKind, error: unknown) {
  const name = error instanceof DOMException ? error.name : '';
  if (kind === 'screen')
    return name === 'NotAllowedError' || name === 'AbortError'
      ? 'No screen was shared. Choose a window or screen to try again.'
      : 'Could not access the screen. Check display permissions and try again.';
  if (name === 'NotAllowedError')
    return 'Camera access is blocked. Allow the camera for this site and try again.';
  if (name === 'NotFoundError')
    return 'No camera was found. Connect a camera and try again.';
  return 'The camera could not start. Close other apps using the camera and try again.';
}

type VoiceControl = Extract<
  LiveVoiceFrame,
  { type: 'endCall' | 'stopSharing' }
>;

interface Farewell {
  unit: number;
  key?: string;
  prompt?: ReturnType<typeof setTimeout>;
  last?: number;
  draining?: boolean;
}

function silent(pcm: Uint8Array) {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  for (let offset = 0; offset < view.byteLength; offset += 2) {
    if (Math.abs(view.getInt16(offset, true)) > 110) return false;
  }
  return true;
}

class LiveConnection {
  readonly id = crypto.randomUUID();
  readonly controller = new AbortController();
  constructor(readonly images: boolean) {}
  writes = Promise.resolve();
  index = 0;
  queued = 0;
  backlogged = false;
  missedSilence = 0;
}

export class LiveTalkSession {
  private readonly audio: TalkAudio;
  private connection?: LiveConnection;
  private view?: LiveView;
  private selecting?: LiveViewKind;
  private readonly lifetime = new AbortController();
  private started = false;
  private ready = false;
  private connectedAt?: number;
  private muted = false;
  private approval: boolean;
  private hearing = false;
  private playing = false;
  private skipping = false;
  private boundary = -1;
  private spokenEnd = -1;
  private audioThrough = -1;
  private pendingControl?: VoiceControl;
  private speechFrom = 0;
  private farewell?: Farewell;
  private controlTimer?: ReturnType<typeof setTimeout>;
  private skippedThrough = -1;
  private newCaption = true;
  private caption = '';
  private notice?: string;
  private recentSpeech = 0;
  private offer?: SpokenTurn;
  private tasks: (SpokenTurn & { operationId: string })[] = [];
  private seconds?: number;
  private held = false;
  private timer?: ReturnType<typeof setTimeout>;
  private idle?: ReturnType<typeof setTimeout>;
  private micEpoch = 0;

  constructor(
    private history: TalkHistory,
    microphoneId: string,
    private readonly automatic: boolean,
    private readonly send: (key: string, text: string) => boolean,
    private readonly onStatus: (state: TalkStatus) => void,
    onLevel?: (level: number) => void,
    private readonly model?: LiveModel,
  ) {
    this.approval = needsTalkApproval(history);
    this.audio = createTalkAudio({
      deviceId: microphoneId || undefined,
      onLevel,
      onSpeechStart: () => {
        if (this.blocked) return;
        this.hearing = true;
        this.speechFrom = this.connection?.index ?? 0;
        this.cancelControl();
        this.recentSpeech = 0;
        this.notice = undefined;
        this.touch();
        if (this.offer && !document.hidden) this.decline();
        if (this.playing || !this.newCaption) this.skip();
        this.report();
      },
      onFalseStart: () => {
        this.cancelControl();
        this.hearing = false;
        if (this.offer && !document.hidden) this.decline();
        this.settle();
      },
      stream: {
        frame: (pcm) => {
          if (this.blocked) return;
          if (this.hearing) this.touch();
          this.write(pcm);
        },
        quiet: () => {
          if (this.blocked) return;
          this.hearing = false;
          // Why: a held task must not block a spoken goodbye.
          this.recentSpeech =
            this.offer && !document.hidden ? 0 : Date.now() + 10_000;
          if (this.pendingControl) this.confirmControl();
          else if (this.offer) this.schedule();
          this.settle();
        },
      },
      onPlaying: (playing) => {
        this.playing = playing;
        this.settle();
      },
      onError: (message) => this.end(message),
    });
    this.audio.setMuted(true);
  }

  private get closed() {
    return this.lifetime.signal.aborted;
  }
  private get blocked() {
    return (
      this.closed ||
      !this.ready ||
      this.muted ||
      this.approval ||
      !!this.selecting
    );
  }

  async start(kind?: LiveViewKind, deviceId?: string) {
    if (this.started || this.closed) return;
    this.started = true;
    this.touch();
    if (kind && !(await this.selectView(kind, deviceId))) {
      this.end(this.notice);
      return;
    }
    if (this.closed) return;
    this.report();
    try {
      await this.audio.start();
    } catch (error) {
      this.end(
        error instanceof Error
          ? error.message
          : 'The microphone could not start.',
      );
      return;
    }
    if (!this.closed) this.connect();
  }

  private async selectView(kind: LiveViewKind, deviceId?: string) {
    this.selecting = kind;
    this.notice = undefined;
    this.syncMic();
    try {
      const ended = () =>
        this.stopSharing(
          kind === 'camera'
            ? 'The camera disconnected. Voice only.'
            : undefined,
        );
      const selected = await (kind === 'camera'
        ? openLiveCamera(this.lifetime.signal, ended, deviceId)
        : chooseLiveScreen(this.lifetime.signal, ended));
      if (this.closed || this.approval) {
        selected.stop();
        return false;
      }
      this.view?.stop();
      this.view = selected;
      return true;
    } catch (error) {
      this.notice = viewFailure(kind, error);
      return false;
    } finally {
      this.selecting = undefined;
    }
  }

  async share(kind: LiveViewKind, deviceId?: string) {
    if (this.blocked || document.hidden) return;
    // Why: phones cannot open a second camera while the first is in use.
    const replaced =
      kind === 'camera' && this.view?.kind === 'camera' ? this.view : undefined;
    replaced?.stop();
    const added = await this.selectView(kind, deviceId);
    if (this.closed) return;
    if (!added && replaced && this.view === replaced)
      return this.stopSharing(this.notice);
    if (added && !this.connection?.images) return this.connect();
    this.syncMic();
    this.settle();
  }

  stopSharing(notice?: string) {
    if (!this.view) return;
    this.view.stop();
    this.notice =
      notice ??
      (this.view.kind === 'camera'
        ? 'Camera off. Voice only.'
        : 'Screen sharing stopped. Voice only.');
    this.view = undefined;
    if (this.connection) this.connect();
    else this.report();
  }

  private disconnect() {
    const previous = this.connection;
    if (!previous) return;
    this.connection = undefined;
    previous.controller.abort();
    const { agentId, sessionId } = this.history;
    void daemon.speech.cancel(agentId, sessionId, previous.id).catch(() => {});
  }

  // Why: MiniCPM fixes at session.init whether it takes images, so a new mode
  // needs a new session. The microphone and sent tasks stay alive.
  private connect() {
    const switching = !!this.connection;
    this.disconnect();
    this.ready = false;
    this.audioThrough =
      this.spokenEnd =
      this.boundary =
      this.skippedThrough =
        -1;
    this.skipping = false;
    this.newCaption = true;
    this.takeOffer();
    this.syncMic();
    this.touch();
    void this.read(switching ? switchDelays : []);
  }

  private async read(retries: readonly number[]) {
    if (this.closed) return;
    const { agentId, sessionId } = this.history;
    const connection = new LiveConnection(!!this.view);
    this.connection = connection;
    const { signal } = connection.controller;
    let reason = disconnected;
    try {
      for await (const event of daemon.speech.openLive(
        agentId,
        sessionId,
        {
          operationId: connection.id,
          consent: true,
          ...(connection.images && { screen: true }),
          ...(this.model && { model: this.model.id }),
        },
        { signal },
      )) {
        if (signal.aborted) return;
        if (event.type === 'error') {
          reason = failure(event.reason);
          break;
        }
        this.receive(event);
      }
    } catch (error) {
      if (error instanceof DaemonHttpError && error.status === 429)
        reason = busy;
    }
    if (signal.aborted) return;
    if (!this.ready && reason === busy && retries.length) {
      await new Promise((resolve) => setTimeout(resolve, retries[0]));
      if (!signal.aborted) void this.read(retries.slice(1));
      return;
    }
    this.end(reason);
  }

  private receive(event: Exclude<LiveVoiceFrame, { type: 'error' }>) {
    if (event.type === 'ready') {
      this.ready = true;
      this.connectedAt ??= Date.now();
      this.touch();
      this.syncMic();
      return;
    }
    if (event.type === 'endCall' || event.type === 'stopSharing') {
      this.requestControl(event);
    } else if (event.type === 'offer') {
      if (
        this.blocked ||
        this.pendingControl ||
        this.farewell ||
        (!this.hearing && Date.now() >= this.recentSpeech)
      ) {
        this.resolve(event.key, 'declined');
      } else {
        this.recentSpeech = 0;
        const duplicate = this.tasks.some(
          (task) => task.text.toLowerCase() === event.text.toLowerCase(),
        );
        if (this.offer || duplicate || this.tasks.length >= maxLiveTasks) {
          this.notice = duplicate
            ? 'That request is already in chat.'
            : this.held
              ? 'Another request is waiting for you. This one was not sent.'
              : 'The voice queue is full. This request was not sent.';
          this.resolve(event.key, 'busy');
        } else {
          this.offer = { key: event.key, text: event.text };
          this.notice = undefined;
          if (!this.hearing) this.schedule();
        }
      }
    } else if (event.type === 'boundary' || event.type === 'listening') {
      this.boundary = Math.max(this.boundary, event.unit);
      if (event.type === 'boundary') {
        this.spokenEnd = event.unit;
        if (this.farewell && event.unit >= this.farewell.unit)
          this.farewell.last ??= event.unit;
      }
      if (this.skipping || this.blocked) this.skippedThrough = this.boundary;
      this.newCaption = true;
      this.skipping = false;
    } else if (!this.blocked && !this.skipping && !this.farewell?.draining) {
      if (event.type === 'audio') {
        if (event.unit > this.skippedThrough && !this.hearing) {
          this.audioThrough = Math.max(this.audioThrough, event.unit);
          this.audio.enqueue(event.pcm, 24_000);
        }
      } else {
        this.caption = (
          (this.newCaption ? '' : this.caption) + event.text
        ).slice(-600);
        this.newCaption = false;
      }
    }
    this.finishFarewell();
    this.report();
  }

  private requestControl(event: VoiceControl) {
    if (
      this.blocked ||
      this.pendingControl ||
      this.farewell ||
      this.skipping ||
      event.unit < this.speechFrom ||
      event.unit <= this.skippedThrough ||
      (!this.hearing && Date.now() >= this.recentSpeech) ||
      (event.type === 'stopSharing' && !this.view)
    ) {
      this.resolve(event.key, 'declined');
      return;
    }
    this.decline();
    this.pendingControl = event;
    if (this.hearing) {
      // Why: a tool call can arrive before the speaker finishes the phrase.
      this.controlTimer = setTimeout(() => this.cancelControl(), 1_400);
    } else this.confirmControl();
  }

  private confirmControl() {
    const action = this.pendingControl;
    if (!action) return;
    clearTimeout(this.controlTimer);
    this.pendingControl = undefined;
    this.recentSpeech = 0;
    if (action.type === 'stopSharing') return this.stopSharing();
    this.notice = undefined;
    const call: Farewell = { unit: action.unit, key: action.key };
    this.farewell = call;
    if (this.spokenEnd >= action.unit) call.last = this.spokenEnd;
    // Why: MiniCPM usually says goodbye on its own. An open result leaves room
    // for an interruption.
    call.prompt = setTimeout(() => {
      if (this.farewell === call && this.audioThrough < call.unit)
        this.resolveFarewell('completed');
    }, 1_500);
    this.controlTimer = setTimeout(() => this.end(), 10_000);
    this.finishFarewell();
  }

  private resolveFarewell(outcome: 'completed' | 'declined') {
    const call = this.farewell;
    if (!call?.key) return;
    const key = call.key;
    call.key = undefined;
    clearTimeout(call.prompt);
    this.resolve(key, outcome);
  }

  private finishFarewell() {
    const call = this.farewell;
    // Why: MiniCPM often ends a turn before its final sound arrives.
    if (
      !call ||
      call.draining ||
      call.last === undefined ||
      this.audioThrough < call.last
    )
      return;
    call.draining = true;
    clearTimeout(this.controlTimer);
    this.controlTimer = setTimeout(() => this.end(), 10_000);
    void this.audio.finish().then(
      () => {
        if (this.closed || this.farewell !== call) return;
        this.resolveFarewell('completed');
        clearTimeout(this.controlTimer);
        this.controlTimer = setTimeout(() => this.end(), 350);
      },
      () => {
        if (this.farewell === call) this.end();
      },
    );
  }

  private cancelControl() {
    clearTimeout(this.controlTimer);
    this.resolveFarewell('declined');
    const pending = this.pendingControl;
    this.pendingControl = this.farewell = undefined;
    if (pending) this.resolve(pending.key, 'declined');
  }

  stay() {
    if (!this.farewell || this.closed) return;
    this.cancelControl();
    this.skip();
    this.settle();
  }

  private canStream(epoch: number) {
    return !this.blocked && !this.farewell?.draining && epoch === this.micEpoch;
  }

  // Why: frames waiting at mute must never replay after unmute.
  private write(
    input: Uint8Array | Extract<LiveVoiceInput, { type: 'resolve' }>,
  ) {
    const connection = this.connection;
    if (!connection || this.closed) return;
    if (connection.queued >= 5) return this.end(failure('slow'));
    const { signal } = connection.controller;
    const epoch = this.micEpoch;
    connection.queued++;
    connection.writes = connection.writes
      .then(async () => {
        if (signal.aborted) return;
        let packet: LiveVoiceInput;
        if (input instanceof Uint8Array) {
          if (!this.canStream(epoch)) return;
          let jpeg: string | undefined;
          if (this.view) {
            try {
              jpeg = this.view.frame();
            } catch {
              jpeg = undefined;
            }
            if (!jpeg)
              return this.stopSharing(
                this.view.kind === 'camera'
                  ? 'The camera stopped sending pictures. Voice only.'
                  : 'The shared view became unavailable. Voice only.',
              );
          }
          packet = {
            type: 'audio',
            pcm: input,
            index: connection.index,
            ...(jpeg && { jpeg }),
          };
        } else packet = input;
        await this.submit(connection, packet, epoch);
      })
      .catch((error: unknown) => {
        if (!signal.aborted)
          this.end(
            error instanceof DaemonHttpError && error.status === 429
              ? failure('slow')
              : disconnected,
          );
      })
      .finally(() => {
        connection.queued--;
      });
  }

  private async submit(
    connection: LiveConnection,
    packet: LiveVoiceInput,
    epoch: number,
  ) {
    const { agentId, sessionId } = this.history;
    const { signal } = connection.controller;
    for (let attempt = 0; !signal.aborted; attempt++) {
      if (packet.type === 'audio' && !this.canStream(epoch)) return;
      try {
        await daemon.speech.liveInput(
          agentId,
          sessionId,
          connection.id,
          packet,
          { signal },
        );
      } catch (error) {
        // Why: only a full daemon queue proves this packet was not accepted.
        if (signal.aborted) return;
        if (!(error instanceof DaemonHttpError) || error.status !== 429)
          throw error;
        if (packet.type === 'audio' && !this.canStream(epoch)) return;
        if (!connection.index || attempt >= inputDelays.length) throw error;
        connection.backlogged = true;
        this.report();
        if (packet.type === 'audio' && !this.hearing && silent(packet.pcm)) {
          if (++connection.missedSilence > maxMissedSilenceSeconds) throw error;
          return;
        }
        await new Promise((resolve) =>
          setTimeout(resolve, inputDelays[attempt]),
        );
        continue;
      }
      if (packet.type === 'audio') {
        connection.index++;
        connection.missedSilence = 0;
      }
      if (connection.backlogged && !signal.aborted) {
        connection.backlogged = false;
        this.report();
      }
      return;
    }
  }

  private resolve(key: string, outcome: LiveOutcome) {
    this.write({ type: 'resolve', key, outcome });
  }

  pageVisibilityChanged() {
    if (this.closed || !this.offer || this.hearing) return;
    this.schedule();
    this.report();
  }

  private schedule() {
    clearTimeout(this.timer);
    this.seconds = undefined;
    if (document.hidden) {
      this.held = true;
      return;
    }
    if (!this.automatic || this.view || this.held) {
      this.timer = setTimeout(() => this.decline(), 30_000);
      return;
    }
    this.seconds = 4;
    const tick = () => {
      if (!this.offer || this.blocked || this.hearing || !this.seconds) return;
      if (--this.seconds === 0) return this.accept();
      this.report();
      this.timer = setTimeout(tick, 1_000);
    };
    this.timer = setTimeout(tick, 1_000);
  }

  private takeOffer() {
    clearTimeout(this.timer);
    this.seconds = undefined;
    this.held = false;
    const offer = this.offer;
    this.offer = undefined;
    return offer;
  }

  accept() {
    if (this.blocked || this.hearing || !this.connection || document.hidden)
      return;
    const turn = this.takeOffer();
    if (!turn) return;
    this.touch();
    if (this.send(turn.key, turn.text)) {
      this.tasks.push({ ...turn, operationId: this.connection.id });
    } else {
      this.notice = 'Could not send this task. Check your connection.';
      this.resolve(turn.key, 'failed');
    }
    this.report();
  }

  decline() {
    const turn = this.takeOffer();
    if (!turn) return;
    this.resolve(turn.key, 'declined');
    this.notice = 'Request cancelled.';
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
    const approval = needsTalkApproval(history);
    if (this.approval !== approval) {
      this.approval = approval;
      this.syncMic();
    }
    this.settle();
  }

  private settle() {
    if (this.closed) return;
    if (
      !this.blocked &&
      !this.farewell &&
      !this.hearing &&
      !this.playing &&
      this.tasks.length
    ) {
      this.tasks = this.tasks.filter((task) => {
        const answer = savedTalkReply(this.history, task);
        if (answer === 'waiting') return true;
        if (task.operationId === this.connection?.id)
          this.resolve(task.key, answer === 'failed' ? 'failed' : 'completed');
        this.notice =
          answer === 'failed'
            ? 'Task ended without an answer. Check chat.'
            : 'Answer in chat.';
        this.touch();
        return false;
      });
    }
    this.report();
  }

  private syncMic() {
    if (this.blocked) {
      this.micEpoch++;
      this.cancelControl();
      this.hearing = false;
      this.recentSpeech = 0;
      this.decline();
      this.audio.clear();
      this.caption = '';
    }
    this.view?.pause(this.muted || this.approval);
    this.audio.setMuted(this.blocked);
    this.report();
  }

  toggleMute() {
    if (this.closed || this.approval) return;
    this.muted = !this.muted;
    this.touch();
    this.syncMic();
    this.settle();
  }

  skip() {
    if (this.closed) return;
    this.skippedThrough = this.boundary;
    this.skipping = !this.newCaption;
    this.audio.clear();
    this.caption = '';
    this.report();
  }

  private touch() {
    clearTimeout(this.idle);
    this.idle = setTimeout(
      () => this.end('Live ended after three minutes of inactivity.'),
      180_000,
    );
  }

  private progress() {
    const task = this.tasks[0];
    if (!task) return;
    const run = this.history.runs.find(
      (entry) => entry.run.idempotencyKey === task.key,
    )?.run;
    if (!run) return 'sending';
    if (run.status === 'queued') return 'queued';
    if (run.status === 'running' || run.status === 'awaiting_approval')
      return 'working';
    return 'finishing';
  }

  private report() {
    if (this.closed) return;
    const label = this.farewell
      ? 'Saying goodbye…'
      : this.selecting
        ? this.selecting === 'camera'
          ? 'Starting the camera…'
          : 'Choose a window or screen…'
        : !this.ready
          ? 'Starting MiniCPM…'
          : this.approval
            ? 'Approve in chat · Mic off'
            : this.muted
              ? 'Mic off'
              : this.hearing
                ? 'Hearing you…'
                : this.playing
                  ? 'Speaking'
                  : this.connection?.backlogged
                    ? 'Catching up…'
                    : 'Listening';
    this.onStatus({
      active: true,
      muted: this.muted,
      approval: this.approval,
      speaking: this.playing,
      skip: this.playing,
      label,
      live: {
        caption: this.caption,
        ending: !!this.farewell,
        selecting: !!this.selecting,
        ready: this.ready,
        hearing: this.hearing,
        connectedAt: this.connectedAt,
        view: this.view && {
          kind: this.view.kind,
          surface: this.view.surface,
          deviceId: this.view.deviceId,
          video: this.view.video,
        },
        offer: this.hearing ? undefined : this.offer,
        seconds: this.seconds,
        progress: this.progress(),
        additional: this.tasks.length > 1 ? this.tasks.length - 1 : undefined,
        notice: this.notice,
        model: this.model,
      },
    });
  }

  end(error?: string) {
    if (this.closed) return;
    clearTimeout(this.timer);
    clearTimeout(this.idle);
    clearTimeout(this.controlTimer);
    clearTimeout(this.farewell?.prompt);
    this.pendingControl = this.farewell = undefined;
    this.lifetime.abort();
    this.view?.stop();
    this.view = undefined;
    this.audio.stop();
    this.disconnect();
    this.onStatus({
      ...idleTalk,
      error,
      live: error
        ? { caption: '', retryAutomatic: this.automatic, model: this.model }
        : undefined,
    });
  }
}
