import type { DaemonClient } from './client.js';

const MODELS = {
  kokoro: 'Kokoro-82M-v1.0',
  ming: 'Ming-3.0-TTS-0.5B',
  whisper: 'whisper-base',
} as const;

type Engine = keyof typeof MODELS;

export interface VoicePackStatus<E extends Engine> {
  model: (typeof MODELS)[E];
  status:
    | 'not_installed'
    | 'installing'
    | 'ready'
    | 'unavailable'
    | (E extends 'whisper' ? 'managed' : never);
  downloadBytes: number;
  downloadedBytes: number;
}

export async function readVoiceJson(
  client: DaemonClient,
  path: string,
  init: RequestInit,
  invalid: string,
  maxBytes = 4096,
): Promise<unknown> {
  const response = await client.requestBoundedBlob(path, init, {
    maxBytes,
    contentType: 'application/json',
  });
  try {
    return JSON.parse(await response.text());
  } catch {
    throw new Error(invalid);
  }
}

export async function requestVoicePack<E extends Engine>(
  client: DaemonClient,
  engine: E,
  signal: AbortSignal | undefined,
  action: 'status' | { consent: true },
): Promise<VoicePackStatus<E>> {
  const kind = engine === 'whisper' ? 'voice' : 'speech';
  const invalid = `Invalid ${kind} response`;
  const init: RequestInit = { signal, redirect: 'error' };
  if (action !== 'status') {
    if (action.consent !== true) throw new Error(`Invalid ${kind} operation`);
    init.method = 'POST';
    init.body = JSON.stringify({ consent: true });
    init.headers = { 'content-type': 'application/json' };
  }
  const data = await readVoiceJson(
    client,
    `/api/voice/${engine}`,
    init,
    invalid,
  );
  if (!data || typeof data !== 'object' || Object.keys(data).length !== 4)
    throw new Error(invalid);
  const { model, status, downloadBytes, downloadedBytes } = data as Record<
    string,
    unknown
  >;
  if (
    model !== MODELS[engine] ||
    (status !== 'not_installed' &&
      status !== 'installing' &&
      status !== 'ready' &&
      status !== 'unavailable' &&
      !(engine === 'whisper' && status === 'managed')) ||
    typeof downloadBytes !== 'number' ||
    !Number.isSafeInteger(downloadBytes) ||
    downloadBytes <
      (status === 'unavailable' || status === 'managed' ? 0 : 1) ||
    typeof downloadedBytes !== 'number' ||
    !Number.isSafeInteger(downloadedBytes) ||
    downloadedBytes < 0 ||
    downloadedBytes > downloadBytes ||
    (status === 'ready' && downloadedBytes !== downloadBytes) ||
    (status !== 'ready' && status !== 'installing' && downloadedBytes !== 0) ||
    (action !== 'status' && status !== 'ready')
  )
    throw new Error(invalid);
  return data as VoicePackStatus<E>;
}
