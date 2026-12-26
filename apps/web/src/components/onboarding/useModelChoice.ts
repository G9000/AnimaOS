import { useCallback, useEffect, useRef, useState } from 'react';
import type { LocalProviderServer } from '@animaos/sdk';
import {
  daemon,
  MODEL_SUGGESTIONS,
  type DaemonProvider,
} from '../../lib/daemon-api';
import { useResetOnChange } from '../../hooks/useResetOnChange';

export type ModelSource = 'local' | 'chatgpt' | 'key';

export interface LocalModel {
  provider: string;
  model: string;
}

export function errorText(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}

/** The catalog label without its note: `Ollama (local)` reads as `Ollama`. */
export function shortLabel(label: string): string {
  return label.split(' (')[0];
}

function defaultModel(provider: string): string {
  return provider === 'chatgpt'
    ? ''
    : (MODEL_SUGGESTIONS[provider]?.[0] ?? '__custom__');
}

/** Which local model servers are up, read again each time the list is shown. */
function useLocalServers(shown: boolean) {
  const [servers, setServers] = useState<LocalProviderServer[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const request = useRef(0);
  const load = useCallback(async () => {
    const id = ++request.current;
    const result = await daemon.localProviders().then(
      (found) => ({ servers: found.servers, error: null }),
      (caught) => ({ servers: null, error: errorText(caught) }),
    );
    if (id !== request.current) return;
    setServers(result.servers);
    setError(result.error);
    setChecking(false);
  }, []);
  useEffect(() => {
    if (!shown) return;
    void load();
    return () => {
      request.current += 1;
    };
  }, [shown, load]);
  return {
    servers,
    error,
    checking,
    check: () => {
      setChecking(true);
      void load();
    },
  };
}

/** The owner's provider and model. Each source and provider keeps its own
 *  choice, so looking at another one loses nothing. */
export function useModelChoice(
  providers: DaemonProvider[] | null,
  shown: boolean,
) {
  const [source, setSource] = useState<ModelSource | null>(null);
  const [keyProvider, setKeyProvider] = useState('');
  const [localPick, setLocalPick] = useState<LocalModel | null>(null);
  const [picks, setPicks] = useState<
    Record<string, { model: string; custom: string }>
  >({});
  const [keyRevision, setKeyRevision] = useState(0);
  const [account, setAccount] = useState<string | null>(null);
  const local = useLocalServers(shown && source === 'local');

  const keyProviders = (providers ?? [])
    .filter((item) => item.requiresKey)
    .sort((left, right) => Number(right.configured) - Number(left.configured));
  const chatGpt = providers?.find((item) => item.id === 'chatgpt');
  useResetOnChange([providers, shown, source], () => {
    if (!shown || !providers?.length || source) return;
    setSource(
      chatGpt?.configured
        ? 'chatgpt'
        : keyProviders[0]?.configured
          ? 'key'
          : 'local',
    );
    setKeyProvider(keyProviders[0]?.id ?? '');
  });

  const available = (local.servers ?? []).flatMap((server) =>
    server.running
      ? server.models.map((model) => ({ provider: server.id, model }))
      : [],
  );
  const localModel = localPick ?? available[0] ?? null;
  const provider =
    source === 'local'
      ? (localModel?.provider ?? '')
      : source === 'chatgpt'
        ? 'chatgpt'
        : source === 'key'
          ? keyProvider
          : '';
  const pick = picks[provider] ?? { model: defaultModel(provider), custom: '' };
  const model =
    source === 'local'
      ? (localModel?.model ?? '')
      : (pick.model === '__custom__' ? pick.custom : pick.model).trim();
  const listed = providers?.find((item) => item.id === provider);
  const ready =
    !!model &&
    (source === 'local'
      ? available.some(
          (item) => item.provider === provider && item.model === model,
        )
      : !!listed?.configured);

  return {
    source,
    setSource,
    provider,
    providerLabel: shortLabel(
      local.servers?.find((server) => server.id === provider)?.label ??
        listed?.label ??
        provider,
    ),
    configured: !!listed?.configured,
    /** The model to use, with a custom name filled in. */
    model,
    ready,
    /** Changes with the provider, the model, the key and the account: a reply
     *  proves only the exact choice that gave it. */
    identity: JSON.stringify([
      provider,
      model,
      source === 'key' ? keyRevision : source === 'chatgpt' ? account : null,
    ]),
    pick,
    setPick: (next: Partial<typeof pick>) =>
      setPicks((current) => ({ ...current, [provider]: { ...pick, ...next } })),
    chatGpt,
    keyProviders,
    setKeyProvider,
    keyAdded: () => setKeyRevision((value) => value + 1),
    setAccount,
    local,
    localModel,
    setLocalModel: setLocalPick,
  };
}

export type ModelChoice = ReturnType<typeof useModelChoice>;
