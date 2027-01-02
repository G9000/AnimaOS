import type { DaemonClient } from './client.js';
import {
  readVoiceJson,
  requestVoicePack,
  type VoicePackStatus,
} from './voice-pack.js';

export type SpeechAvailabilityReason =
  | 'available'
  | 'disabled'
  | 'missing_credentials'
  | 'unsupported_configuration'
  | 'unavailable';
export interface SpeechCapabilities {
  version: 1;
  provider: 'openai';
  model: 'gpt-4o-mini-tts';
  voice: 'alloy';
  format: 'wav';
  available: boolean;
  reason: SpeechAvailabilityReason;
  maxInputChars: 2048;
  maxInputBytes: 8192;
  maxAudioBytes: 5760044;
  maxDurationMs: 120000;
}
export interface SpeechGenerateInput {
  operationId: string;
  messageId: string;
  text: string;
  consent: true;
}
/** A voice model the local engine host can load, one at a time. */
export interface LiveModel {
  id: string;
  name: string;
  detail: string;
  /** Dedicated graphics memory it needs, in GiB. */
  memoryGib: number;
  /** Whether it can send tasks to chat and end the call by voice. */
  tasks: boolean;
  installed: boolean;
}
export interface LiveModels {
  /** Whether this computer turned Live on. */
  enabled: boolean;
  active: string | null;
  models: LiveModel[];
}
export type LiveOutcome = 'completed' | 'declined' | 'busy' | 'failed';
export type LiveVoiceInput =
  | { type: 'audio'; index: number; pcm: Uint8Array; jpeg?: string }
  | { type: 'resolve'; key: string; outcome: LiveOutcome };
export type LiveVoiceFrame =
  | { type: 'ready' }
  | { type: 'caption'; text: string }
  | { type: 'audio'; unit: number; pcm: Uint8Array }
  | { type: 'boundary'; unit: number }
  | { type: 'listening'; unit: number }
  | { type: 'offer'; key: string; text: string }
  | { type: 'endCall'; key: string; unit: number }
  | { type: 'stopSharing'; key: string; unit: number }
  | { type: 'error'; reason: string };

export type TalkVoice = KokoroVoice | MingVoice | 'browser';
export type TalkFrame =
  | { type: 'start'; text: string; sampleRate: 44100 | 24000 | null }
  | { type: 'audio'; pcm: Uint8Array };

export interface SpeechRequestOptions {
  signal?: AbortSignal;
}

export const KOKORO_VOICES = Object.freeze([
  'af_heart',
  'am_michael',
  'bf_emma',
  'bm_george',
] as const);
export type KokoroVoice = (typeof KOKORO_VOICES)[number];
export function isKokoroVoice(value: unknown): value is KokoroVoice {
  return KOKORO_VOICES.some((voice) => voice === value);
}

export const MING_VOICES = Object.freeze([
  'US_Emma',
  'US_James',
  'UK_George',
  'UK_Charlotte',
] as const);
export type MingVoice = (typeof MING_VOICES)[number];
export function isMingVoice(value: unknown): value is MingVoice {
  return MING_VOICES.some((voice) => voice === value);
}

type LocalEngine = 'kokoro' | 'ming';
export type KokoroStatus = VoicePackStatus<'kokoro'>;
export type MingStatus = VoicePackStatus<'ming'>;

function assertLocalVoice(engine: LocalEngine, voice: unknown) {
  const valid = engine === 'ming' ? isMingVoice : isKokoroVoice;
  if (!valid(voice)) throw new Error('Invalid speech operation');
}

const UUID_V4 =
  /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const REASONS = new Set([
  'available',
  'disabled',
  'missing_credentials',
  'unsupported_configuration',
  'unavailable',
]);
const SAMPLE_RATE = { openai: 24_000, kokoro: 24_000, ming: 44_100 } as const;

function maxWavBytes(sampleRate: number) {
  return 44 + sampleRate * 2 * 120;
}

export function speechTextIsValid(text: string): boolean {
  return (
    typeof text === 'string' &&
    text.trim().length > 0 &&
    !text.includes('\0') &&
    ![...text].some((character) => {
      const codePoint = character.codePointAt(0)!;
      return codePoint >= 0xd800 && codePoint <= 0xdfff;
    }) &&
    [...text].length <= 2048 &&
    new TextEncoder().encode(text).byteLength <= 8192
  );
}

/** Native output is an explicit operation separate from upload/transcription. */
export class SpeechClient {
  constructor(private readonly client: DaemonClient) {}

  kokoroStatus(options: SpeechRequestOptions = {}): Promise<KokoroStatus> {
    return requestVoicePack(this.client, 'kokoro', options.signal, 'status');
  }

  async installKokoro(
    consent: true,
    options: SpeechRequestOptions = {},
  ): Promise<KokoroStatus> {
    return requestVoicePack(this.client, 'kokoro', options.signal, { consent });
  }

  mingStatus(options: SpeechRequestOptions = {}): Promise<MingStatus> {
    return requestVoicePack(this.client, 'ming', options.signal, 'status');
  }

  async installMing(
    consent: true,
    options: SpeechRequestOptions = {},
  ): Promise<MingStatus> {
    return requestVoicePack(this.client, 'ming', options.signal, { consent });
  }

  async capabilities(
    agentId: string,
    sessionId: string,
    options: SpeechRequestOptions = {},
  ): Promise<SpeechCapabilities> {
    const value = await readVoiceJson(
      this.client,
      speechPath(agentId, sessionId),
      { signal: options.signal },
      'Invalid speech response',
    );
    if (
      !closedRecord(value, [
        'version',
        'provider',
        'model',
        'voice',
        'format',
        'available',
        'reason',
        'maxInputChars',
        'maxInputBytes',
        'maxAudioBytes',
        'maxDurationMs',
      ]) ||
      value.version !== 1 ||
      value.provider !== 'openai' ||
      value.model !== 'gpt-4o-mini-tts' ||
      value.voice !== 'alloy' ||
      value.format !== 'wav' ||
      typeof value.available !== 'boolean' ||
      !REASONS.has(value.reason as string) ||
      value.available !== (value.reason === 'available') ||
      value.maxInputChars !== 2048 ||
      value.maxInputBytes !== 8192 ||
      value.maxAudioBytes !== maxWavBytes(SAMPLE_RATE.openai) ||
      value.maxDurationMs !== 120000
    )
      throw new Error('Invalid speech response');
    return value as unknown as SpeechCapabilities;
  }

  /** Lists nothing when the voice engine runs without a host to swap models. */
  async liveModels(options: SpeechRequestOptions = {}): Promise<LiveModels> {
    const invalid = 'Invalid Live models';
    const value = await readVoiceJson(
      this.client,
      '/api/voice/live/models',
      { signal: options.signal, redirect: 'error', cache: 'no-store' },
      invalid,
      32 * 1024,
    );
    if (
      !closedRecord(value, ['enabled', 'active', 'models']) ||
      typeof value.enabled !== 'boolean' ||
      !Array.isArray(value.models) ||
      !value.models.every(isLiveModel) ||
      (value.active !== null &&
        !value.models.some((model) => model.id === value.active))
    )
      throw new Error(invalid);
    return value as unknown as LiveModels;
  }

  async *openLive(
    agentId: string,
    sessionId: string,
    input: {
      operationId: string;
      consent: true;
      screen?: boolean;
      /** From `liveModels`. Keeps the loaded model when absent. */
      model?: string;
    },
    options: SpeechRequestOptions = {},
  ): AsyncGenerator<LiveVoiceFrame> {
    assertOperationId(input.operationId);
    const { screen, model } = input;
    if (
      input.consent !== true ||
      ('screen' in input && typeof screen !== 'boolean') ||
      ('model' in input && !isLiveModelId(model)) ||
      !Object.keys(input).every((key) =>
        ['operationId', 'consent', 'screen', 'model'].includes(key),
      )
    )
      throw new Error('Live requires consent');
    const events = this.client.subscribe(
      speechPath(agentId, sessionId, 'live') + '/' + input.operationId,
      {
        ...jsonPost(
          { consent: true, ...(screen && { screen }), ...(model && { model }) },
          options.signal,
        ),
        redirect: 'error',
        cache: 'no-store',
      },
      { maxEventChars: 260 * 1024 },
    );
    let ready = false;
    for await (const { event, data } of events) {
      if (event !== 'message') throw new Error('Invalid Live stream');
      const frame = liveFrame(data);
      if (frame.type === 'error') {
        yield frame;
        return;
      }
      if (ready === (frame.type === 'ready'))
        throw new Error('Invalid Live sequence');
      ready = true;
      yield frame;
    }
    if (!options.signal?.aborted) throw new Error('Interrupted Live stream');
  }

  async liveInput(
    agentId: string,
    sessionId: string,
    operationId: string,
    input: LiveVoiceInput,
    options: SpeechRequestOptions = {},
  ): Promise<void> {
    assertOperationId(operationId);
    let body: object;
    if (
      input.type === 'audio' &&
      ('jpeg' in input
        ? isScreenFrame(input.jpeg) &&
          closedRecord(input, ['type', 'index', 'pcm', 'jpeg'])
        : closedRecord(input, ['type', 'index', 'pcm'])) &&
      isUnit(input.index) &&
      input.pcm instanceof Uint8Array &&
      input.pcm.length === 32_000
    ) {
      body = {
        type: 'audio',
        index: input.index,
        pcm: btoa(String.fromCharCode(...input.pcm)),
        ...(input.jpeg && { jpeg: input.jpeg }),
      };
    } else if (
      input.type === 'resolve' &&
      closedRecord(input, ['type', 'key', 'outcome']) &&
      ['completed', 'declined', 'busy', 'failed'].includes(input.outcome)
    ) {
      assertOperationId(input.key);
      body = { type: 'resolve', key: input.key, outcome: input.outcome };
    } else {
      throw new Error('Invalid Live input');
    }
    await this.client.requestNoBody(
      speechPath(agentId, sessionId, 'live') + '/' + operationId,
      {
        ...jsonPost(body, options.signal),
        method: 'PUT',
        redirect: 'error',
        cache: 'no-store',
      },
      204,
    );
  }

  async warmMing(
    agentId: string,
    sessionId: string,
    operationId: string,
    options: SpeechRequestOptions = {},
  ): Promise<void> {
    assertOperationId(operationId);
    await this.client.requestNoBody(
      speechPath(agentId, sessionId, 'talk/warm'),
      { ...jsonPost({ operationId }, options.signal), redirect: 'error' },
      204,
    );
  }

  /** The daemon derives the spoken opening from a matching, visible, saved reply. */
  async *talk(
    agentId: string,
    sessionId: string,
    input: SpeechGenerateInput & { voice: TalkVoice },
    options: SpeechRequestOptions = {},
  ): AsyncGenerator<TalkFrame> {
    const { operationId, messageId, text, consent, voice } = input;
    assertOperationId(operationId);
    const sampleRate = isMingVoice(voice)
      ? SAMPLE_RATE.ming
      : isKokoroVoice(voice)
        ? SAMPLE_RATE.kokoro
        : null;
    if (
      !closedRecord(input, [
        'operationId',
        'messageId',
        'text',
        'consent',
        'voice',
      ]) ||
      typeof messageId !== 'string' ||
      !SAFE_ID.test(messageId) ||
      typeof text !== 'string' ||
      !text.trim() ||
      consent !== true ||
      (sampleRate === null && voice !== 'browser')
    )
      throw new Error('Invalid Talk operation');
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(text),
    );
    const textSha256 = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('');
    const events = this.client.subscribe(
      speechPath(agentId, sessionId, 'talk'),
      {
        ...jsonPost(
          { operationId, messageId, textSha256, consent, voice },
          options.signal,
        ),
        redirect: 'error',
        cache: 'no-store',
      },
      { maxEventChars: 90 * 1024 },
    );
    let started = false;
    let done = false;
    let bytes = 0;
    for await (const { data: frame, event } of events) {
      if (done || event !== 'message') throw new Error('Invalid Talk stream');
      if (
        !started &&
        closedRecord(frame, ['type', 'text', 'sampleRate']) &&
        frame.type === 'start' &&
        frame.sampleRate === sampleRate &&
        typeof frame.text === 'string' &&
        speechTextIsValid(frame.text) &&
        [...frame.text].length <= 320
      ) {
        started = true;
        yield { type: 'start', text: frame.text, sampleRate };
      } else if (
        started &&
        sampleRate &&
        closedRecord(frame, ['type', 'pcm']) &&
        frame.type === 'audio' &&
        typeof frame.pcm === 'string'
      ) {
        const decoded = atob(frame.pcm);
        bytes += decoded.length;
        if (
          !decoded.length ||
          decoded.length % 2 ||
          decoded.length > 65536 ||
          bytes > sampleRate * 2 * 120 ||
          btoa(decoded) !== frame.pcm
        ) {
          throw new Error('Invalid Talk audio');
        }
        yield {
          type: 'audio',
          pcm: Uint8Array.from(decoded, (char) => char.charCodeAt(0)),
        };
      } else if (
        started &&
        closedRecord(frame, ['type', 'bytes']) &&
        frame.type === 'done' &&
        frame.bytes === bytes &&
        (sampleRate === null || bytes > 0)
      ) {
        done = true;
      } else {
        throw new Error('Invalid or interrupted Talk stream');
      }
    }
    if (!done) throw new Error('Incomplete Talk stream');
  }

  async generate(
    agentId: string,
    sessionId: string,
    input: SpeechGenerateInput,
    options: SpeechRequestOptions = {},
  ): Promise<Blob> {
    return this.audio(
      speechPath(agentId, sessionId),
      jsonPost(replyBody(input), options.signal),
      'openai',
    );
  }

  generateKokoro(
    agentId: string,
    sessionId: string,
    input: SpeechGenerateInput & { voice: KokoroVoice },
    options: SpeechRequestOptions = {},
  ): Promise<Blob> {
    return this.generateLocal('kokoro', agentId, sessionId, input, options);
  }

  generateMing(
    agentId: string,
    sessionId: string,
    input: SpeechGenerateInput & { voice: MingVoice },
    options: SpeechRequestOptions = {},
  ): Promise<Blob> {
    return this.generateLocal('ming', agentId, sessionId, input, options);
  }

  private async generateLocal(
    engine: LocalEngine,
    agentId: string,
    sessionId: string,
    input: SpeechGenerateInput & { voice: KokoroVoice | MingVoice },
    options: SpeechRequestOptions,
  ): Promise<Blob> {
    const { voice, ...reply } = input;
    assertLocalVoice(engine, voice);
    return this.audio(
      speechPath(agentId, sessionId, engine),
      {
        ...jsonPost({ ...replyBody(reply), voice }, options.signal),
        redirect: 'error',
      },
      engine,
    );
  }

  previewKokoro(
    operationId: string,
    voice: KokoroVoice,
    options: SpeechRequestOptions = {},
  ): Promise<Blob> {
    return this.previewLocal('kokoro', operationId, voice, options);
  }

  previewMing(
    operationId: string,
    voice: MingVoice,
    options: SpeechRequestOptions = {},
  ): Promise<Blob> {
    return this.previewLocal('ming', operationId, voice, options);
  }

  private async previewLocal(
    engine: LocalEngine,
    operationId: string,
    voice: KokoroVoice | MingVoice,
    options: SpeechRequestOptions,
  ): Promise<Blob> {
    assertOperationId(operationId);
    assertLocalVoice(engine, voice);
    return this.audio(
      `/api/voice/${engine}/preview`,
      {
        ...jsonPost({ operationId, voice }, options.signal),
        redirect: 'error',
      },
      engine,
    );
  }

  private async audio(
    path: string,
    init: RequestInit,
    provider: LocalEngine | 'openai',
  ): Promise<Blob> {
    const sampleRate = SAMPLE_RATE[provider];
    const blob = await this.client.requestBoundedBlob(path, init, {
      maxBytes: maxWavBytes(sampleRate),
      contentType: 'audio/wav',
    });
    await validateCanonicalWav(blob, sampleRate);
    return blob;
  }

  cancelKokoroPreview(
    operationId: string,
    options: SpeechRequestOptions = {},
  ): Promise<void> {
    return this.cancelLocalPreview('kokoro', operationId, options);
  }

  cancelMingPreview(
    operationId: string,
    options: SpeechRequestOptions = {},
  ): Promise<void> {
    return this.cancelLocalPreview('ming', operationId, options);
  }

  private async cancelLocalPreview(
    engine: LocalEngine,
    operationId: string,
    options: SpeechRequestOptions,
  ): Promise<void> {
    assertOperationId(operationId);
    await this.client.requestNoBody(
      `/api/voice/${engine}/preview/${operationId}`,
      { method: 'DELETE', signal: options.signal, redirect: 'error' },
      204,
    );
  }

  async cancel(
    agentId: string,
    sessionId: string,
    operationId: string,
    options: SpeechRequestOptions = {},
  ): Promise<void> {
    assertOperationId(operationId);
    await this.client.requestNoBody(
      `${speechPath(agentId, sessionId)}/${encodeURIComponent(operationId)}`,
      {
        method: 'DELETE',
        signal: options.signal,
      },
      204,
    );
  }
}

function isScreenFrame(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.length > 349_528 ||
    !value.startsWith('/9j/')
  )
    return false;
  try {
    const raw = atob(value);
    return (
      raw.length <= 256 * 1024 &&
      raw.endsWith('\xff\xd9') &&
      btoa(raw) === value
    );
  } catch {
    return false;
  }
}

function isUnit(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 0xffffffff
  );
}

function isLiveModelId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-z\d.-]{1,64}$/.test(id);
}

function isLiveModel(value: unknown): value is LiveModel {
  return (
    closedRecord(value, [
      'id',
      'name',
      'detail',
      'memoryGib',
      'tasks',
      'installed',
    ]) &&
    isLiveModelId(value.id) &&
    typeof value.name === 'string' &&
    typeof value.detail === 'string' &&
    Number.isSafeInteger(value.memoryGib) &&
    typeof value.tasks === 'boolean' &&
    typeof value.installed === 'boolean'
  );
}

function liveFrame(data: unknown): LiveVoiceFrame {
  if (closedRecord(data, ['type']) && data.type === 'ready')
    return { type: 'ready' };
  if (
    closedRecord(data, ['type', 'reason']) &&
    data.type === 'error' &&
    typeof data.reason === 'string' &&
    /^[a-z]{1,32}$/.test(data.reason)
  )
    return { type: 'error', reason: data.reason };
  if (
    closedRecord(data, ['type', 'unit']) &&
    (data.type === 'boundary' || data.type === 'listening') &&
    isUnit(data.unit)
  )
    return { type: data.type, unit: data.unit };
  if (
    closedRecord(data, ['type', 'text']) &&
    data.type === 'caption' &&
    typeof data.text === 'string' &&
    data.text.length &&
    data.text.length <= 4096
  )
    return { type: 'caption', text: data.text };
  if (
    closedRecord(data, ['type', 'key', 'unit']) &&
    (data.type === 'endCall' || data.type === 'stopSharing') &&
    typeof data.key === 'string' &&
    isUnit(data.unit)
  ) {
    assertOperationId(data.key);
    return { type: data.type, key: data.key, unit: data.unit };
  }
  if (
    closedRecord(data, ['type', 'key', 'text']) &&
    data.type === 'offer' &&
    typeof data.key === 'string' &&
    typeof data.text === 'string' &&
    data.text.trim() &&
    data.text.length <= 4096
  ) {
    assertOperationId(data.key);
    return { type: 'offer', key: data.key, text: data.text };
  }
  if (
    closedRecord(data, ['type', 'unit', 'pcm']) &&
    data.type === 'audio' &&
    isUnit(data.unit) &&
    typeof data.pcm === 'string'
  ) {
    const bytes = atob(data.pcm);
    if (
      bytes.length &&
      bytes.length <= 192_000 &&
      !(bytes.length % 2) &&
      btoa(bytes) === data.pcm
    )
      return {
        type: 'audio',
        unit: data.unit,
        pcm: Uint8Array.from(bytes, (ch) => ch.charCodeAt(0)),
      };
  }
  throw new Error('Invalid Live frame');
}

function speechPath(
  agentId: string,
  sessionId: string,
  route: 'speech' | 'talk' | 'talk/warm' | 'live' | LocalEngine = 'speech',
): string {
  return `/api/agents/${encodeURIComponent(agentId)}/sessions/${encodeURIComponent(sessionId)}/voice/${route}`;
}

function assertOperationId(id: string): void {
  if (typeof id !== 'string' || !UUID_V4.test(id))
    throw new Error('Invalid speech operation');
}

function replyBody(input: SpeechGenerateInput): SpeechGenerateInput {
  const { operationId, messageId, text, consent } = input;
  assertOperationId(operationId);
  if (
    typeof messageId !== 'string' ||
    !SAFE_ID.test(messageId) ||
    !speechTextIsValid(text) ||
    consent !== true ||
    !closedRecord(input, ['operationId', 'messageId', 'text', 'consent'])
  )
    throw new Error('Invalid speech operation');
  return { operationId, messageId, text, consent };
}

function jsonPost(body: object, signal?: AbortSignal): RequestInit {
  return {
    method: 'POST',
    signal,
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  };
}

function closedRecord(
  value: unknown,
  keys: readonly string[],
): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const actual = Object.keys(value);
  return (
    actual.length === keys.length && actual.every((key) => keys.includes(key))
  );
}

async function validateCanonicalWav(
  blob: Blob,
  sampleRate: number,
): Promise<void> {
  if (
    blob.size < 46 ||
    blob.size > maxWavBytes(sampleRate) ||
    blob.size % 2 !== 0
  )
    throw new Error('Invalid speech audio');
  const header = new Uint8Array(await blob.slice(0, 44).arrayBuffer());
  const ascii = (offset: number, text: string) =>
    [...text].every((c, i) => header[offset + i] === c.charCodeAt(0));
  const view = new DataView(header.buffer);
  const payload = blob.size - 44;
  if (
    !ascii(0, 'RIFF') ||
    view.getUint32(4, true) !== blob.size - 8 ||
    !ascii(8, 'WAVE') ||
    !ascii(12, 'fmt ') ||
    view.getUint32(16, true) !== 16 ||
    view.getUint16(20, true) !== 1 ||
    view.getUint16(22, true) !== 1 ||
    view.getUint32(24, true) !== sampleRate ||
    view.getUint32(28, true) !== sampleRate * 2 ||
    view.getUint16(32, true) !== 2 ||
    view.getUint16(34, true) !== 16 ||
    !ascii(36, 'data') ||
    view.getUint32(40, true) !== payload
  )
    throw new Error('Invalid speech audio');
}
