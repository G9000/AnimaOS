import type { DaemonClient } from './client.js';
import { requestVoicePack, type VoicePackStatus } from './voice-pack.js';

export type WhisperStatus = VoicePackStatus<'whisper'>;
type VoiceModel = 'whisper-1' | 'faster-whisper' | WhisperStatus['model'];

export type VoiceAvailabilityReason =
  | 'available'
  | 'disabled'
  | 'missing_credentials'
  | 'unsupported_configuration'
  | 'unavailable';
export interface VoiceCapabilities {
  version: 1;
  provider: 'openai' | 'local';
  model: VoiceModel;
  available: boolean;
  reason: VoiceAvailabilityReason;
}
export interface VoiceTranscriptionInput {
  operationId: string;
  attachmentId: string;
  provider: 'openai' | 'local';
  consent: true;
}
export interface VoiceTranscription {
  version: 1;
  operationId: string;
  attachmentId: string;
  provider: 'openai' | 'local';
  model: VoiceModel;
  text: string;
}
export interface VoiceRequestOptions {
  signal?: AbortSignal;
}

/** Local microphone hints only. Omit the hint for automatic language detection. */
export const DICTATION_LANGUAGES = [
  'ar',
  'de',
  'en',
  'es',
  'fr',
  'hi',
  'id',
  'it',
  'ja',
  'ko',
  'ms',
  'nl',
  'pl',
  'pt',
  'ru',
  'sv',
  'ta',
  'th',
  'tl',
  'tr',
  'uk',
  'vi',
  'zh',
] as const;
export type DictationLanguage = (typeof DICTATION_LANGUAGES)[number];
export interface DictationOptions extends VoiceRequestOptions {
  language?: DictationLanguage;
}

function validModel(provider: unknown, model: unknown): model is VoiceModel {
  return (
    (provider === 'openai' && model === 'whisper-1') ||
    (provider === 'local' &&
      (model === 'faster-whisper' || model === 'whisper-base'))
  );
}

const UUID_V4 =
  /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const REASONS: readonly VoiceAvailabilityReason[] = [
  'available',
  'disabled',
  'missing_credentials',
  'unsupported_configuration',
  'unavailable',
];

/** Explicit ephemeral owner operations only. No retry, upload or chat side effect. */
export class VoiceClient {
  constructor(private readonly client: DaemonClient) {}

  whisperStatus(options: VoiceRequestOptions = {}): Promise<WhisperStatus> {
    return requestVoicePack(this.client, 'whisper', options.signal, 'status');
  }

  installWhisper(
    consent: true,
    options: VoiceRequestOptions = {},
  ): Promise<WhisperStatus> {
    return requestVoicePack(this.client, 'whisper', options.signal, {
      consent,
    });
  }

  async capabilities(
    agentId: string,
    sessionId: string,
    options: VoiceRequestOptions = {},
  ): Promise<VoiceCapabilities> {
    return this.readCapabilities(voicePath(agentId, sessionId), options);
  }

  /** Owner-only configuration probe for drafts without a session. */
  previewCapabilities(
    options: VoiceRequestOptions = {},
  ): Promise<VoiceCapabilities> {
    return this.readCapabilities('/api/voice/local/capabilities', options);
  }

  private async readCapabilities(
    path: string,
    options: VoiceRequestOptions,
  ): Promise<VoiceCapabilities> {
    const value = await this.client.requestJson<unknown>(path, {
      signal: options.signal,
    });
    const item = closedRecord(value, [
      'version',
      'provider',
      'model',
      'available',
      'reason',
    ]);
    if (
      !item ||
      item.version !== 1 ||
      !validModel(item.provider, item.model) ||
      typeof item.available !== 'boolean' ||
      !REASONS.includes(item.reason as VoiceAvailabilityReason) ||
      item.available !== (item.reason === 'available')
    )
      throw new Error('Invalid voice response');
    return item as unknown as VoiceCapabilities;
  }

  async dictate(
    agentId: string,
    sessionId: string,
    operationId: string,
    wav: Blob,
    options: DictationOptions = {},
  ): Promise<string> {
    assertOperationId(operationId);
    return this.microphoneTranscript(
      `${voicePath(agentId, sessionId)}/dictation/${operationId}`,
      wav,
      options,
    );
  }

  async previewLocal(
    operationId: string,
    wav: Blob,
    options: DictationOptions = {},
  ): Promise<string> {
    return this.microphoneTranscript(
      localPreviewPath(operationId),
      wav,
      options,
    );
  }

  async checkLocal(
    operationId: string,
    options: VoiceRequestOptions = {},
  ): Promise<void> {
    await this.client.requestJson<unknown>(
      `${localPreviewPath(operationId)}/check`,
      {
        method: 'POST',
        signal: options.signal,
      },
    );
  }

  async cancelPreview(operationId: string): Promise<void> {
    await this.client.requestJson<unknown>(localPreviewPath(operationId), {
      method: 'DELETE',
    });
  }

  private async microphoneTranscript(
    path: string,
    wav: Blob,
    options: DictationOptions,
  ): Promise<string> {
    if (wav.type !== 'audio/wav' || wav.size > 4 * 1024 * 1024 || !wav.size)
      throw new Error('Invalid microphone recording');
    if (options.language !== undefined) {
      if (!DICTATION_LANGUAGES.includes(options.language))
        throw new Error('Invalid dictation language');
      path += `?language=${options.language}`;
    }
    const text = await this.client.requestJson<unknown>(path, {
      method: 'POST',
      headers: { 'content-type': 'audio/wav' },
      body: wav,
      signal: options.signal,
    });
    if (
      typeof text !== 'string' ||
      !text.trim() ||
      text.includes('\0') ||
      new TextEncoder().encode(text).length > 16 * 1024
    )
      throw new Error('Invalid dictation response');
    return text.trim();
  }

  async transcribe(
    agentId: string,
    sessionId: string,
    input: VoiceTranscriptionInput,
    options: VoiceRequestOptions = {},
  ): Promise<VoiceTranscription> {
    if (
      !UUID_V4.test(input.operationId) ||
      typeof input.attachmentId !== 'string' ||
      !input.attachmentId ||
      input.attachmentId.length > 128 ||
      /[\s\p{Cf}\p{Cc}]/u.test(input.attachmentId) ||
      (input.provider !== 'openai' && input.provider !== 'local') ||
      input.consent !== true
    )
      throw new Error('Invalid voice operation');
    const value = await this.client.requestJson<unknown>(
      `${voicePath(agentId, sessionId)}/transcriptions`,
      {
        method: 'POST',
        signal: options.signal,
        body: {
          operationId: input.operationId,
          attachmentId: input.attachmentId,
          provider: input.provider,
          consent: true,
        },
      },
    );
    const item = closedRecord(value, [
      'version',
      'operationId',
      'attachmentId',
      'provider',
      'model',
      'text',
    ]);
    if (
      !item ||
      item.version !== 1 ||
      item.operationId !== input.operationId ||
      item.attachmentId !== input.attachmentId ||
      item.provider !== input.provider ||
      !validModel(item.provider, item.model) ||
      typeof item.text !== 'string' ||
      !item.text.trim() ||
      item.text.includes('\0') ||
      new TextEncoder().encode(item.text).byteLength > 16 * 1024
    )
      throw new Error('Invalid voice response');
    return {
      version: 1,
      operationId: input.operationId,
      attachmentId: input.attachmentId,
      provider: input.provider,
      model: item.model,
      text: item.text.trim(),
    };
  }

  /** Acknowledges local cancellation; it cannot establish remote inference or billing stopped. */
  async cancel(
    agentId: string,
    sessionId: string,
    operationId: string,
    options: VoiceRequestOptions = {},
  ): Promise<void> {
    if (!UUID_V4.test(operationId)) throw new Error('Invalid voice operation');
    await this.client.requestJson<unknown>(
      `${voicePath(agentId, sessionId)}/transcriptions/${encodeURIComponent(operationId)}`,
      { method: 'DELETE', signal: options.signal },
    );
  }
}

function assertOperationId(id: string): void {
  if (!UUID_V4.test(id)) throw new Error('Invalid voice operation');
}

function localPreviewPath(id: string): string {
  assertOperationId(id);
  return `/api/voice/local/preview/${id}`;
}

function voicePath(agentId: string, sessionId: string): string {
  return `/api/agents/${encodeURIComponent(agentId)}/sessions/${encodeURIComponent(sessionId)}/voice`;
}
function closedRecord(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const actual = Object.keys(value);
  return actual.length === keys.length &&
    actual.every((key) => keys.includes(key))
    ? (value as Record<string, unknown>)
    : null;
}
