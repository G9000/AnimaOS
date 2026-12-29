import { useEffect, useRef, useState } from 'react';
import {
  DaemonHttpError,
  type KokoroStatus,
  type MingStatus,
  type WhisperStatus,
} from '@animaos/sdk';
import { Button } from '@ui-sdk/react/button';
import {
  Progress,
  ProgressIndicator,
  ProgressTrack,
} from '@ui-sdk/react/progress';
import { daemon } from '../../lib/daemon-api';
import {
  LOCAL_NAMES,
  notifyWhisperReady,
  useWhisperRevision,
} from '../../lib/voice-settings';
import { useRenderScope } from '../../hooks/useRenderScope';
import { SettingsRow } from '../settings/SettingsKit';

const models = {
  ming: {
    name: LOCAL_NAMES.ming,
    title: 'Ming 3.0 · 0.5B',
    description:
      'Download Ming from Hugging Face and audio.cpp from GitHub once. Replies stay on your AnimaOS computer.',
    status: (signal: AbortSignal) => daemon.speech.mingStatus({ signal }),
    install: (signal: AbortSignal) =>
      daemon.speech.installMing(true, { signal }),
  },
  kokoro: {
    name: LOCAL_NAMES.kokoro,
    title: 'Kokoro-82M',
    description:
      'Download four English voices from Hugging Face once. Replies stay on your AnimaOS computer.',
    status: (signal: AbortSignal) => daemon.speech.kokoroStatus({ signal }),
    install: (signal: AbortSignal) =>
      daemon.speech.installKokoro(true, { signal }),
  },
  whisper: {
    name: 'Whisper',
    title: 'Whisper Base',
    description:
      'Download once from Hugging Face to turn speech into text offline on your AnimaOS computer.',
    status: (signal: AbortSignal) => daemon.voice.whisperStatus({ signal }),
    install: (signal: AbortSignal) =>
      daemon.voice.installWhisper(true, { signal }),
  },
} as const;

type VoicePack = (MingStatus | KokoroStatus | WhisperStatus) & {
  owned?: boolean;
};

export function useVoicePack(engine: keyof typeof models) {
  const model = models[engine];
  const [result, setResult] = useState<{
    scope: ReturnType<typeof useRenderScope>;
    pack?: VoicePack;
    error?: string;
  }>();
  const revision = useWhisperRevision(
    engine === 'whisper' && result?.pack?.status === 'not_installed',
  );
  const scope = useRenderScope(engine, revision);
  const { pack, error } = result?.scope === scope ? result : {};
  const download = useRef<AbortController | null>(null);
  const checking = !pack || pack.status === 'installing';
  const canCancel = pack?.owned === true;

  useEffect(() => {
    return () => {
      download.current?.abort();
      download.current = null;
    };
  }, []);

  useEffect(() => {
    if (!checking || error) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;
    let following = false;
    const check = async () => {
      const owner = download.current;
      try {
        const next = await model.status(signal);
        if (signal.aborted || owner !== download.current) return;
        if (!owner || next.status === 'installing')
          setResult({ scope, pack: { ...next, owned: Boolean(owner) } });
        if (
          engine === 'whisper' &&
          following &&
          !owner &&
          next.status === 'ready'
        )
          notifyWhisperReady();
        following = next.status === 'installing';
        if (next.status === 'installing' || owner)
          timer = window.setTimeout(check, 1000);
      } catch {
        if (signal.aborted || owner !== download.current) return;
        if (owner) timer = window.setTimeout(check, 1000);
        else
          setResult({
            scope,
            error: `Could not check ${model.name}. Reconnect to AnimaOS and try again.`,
          });
      }
    };
    if (canCancel) timer = window.setTimeout(check, 750);
    else void check();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [checking, canCancel, error, model, engine, scope]);

  const install = async () => {
    if (download.current || pack?.status !== 'not_installed') return;
    const controller = new AbortController();
    download.current = controller;
    setResult({
      scope,
      pack: { ...pack, status: 'installing', downloadedBytes: 0, owned: true },
    });
    try {
      const next = await model.install(controller.signal);
      if (controller.signal.aborted) return;
      setResult({ scope, pack: next });
      if (engine === 'whisper' && next.status === 'ready') notifyWhisperReady();
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof DaemonHttpError && cause.status === 429)
        setResult(undefined);
      else
        setResult({
          scope,
          error: `The ${model.name} download did not finish. Check your connection and free space.`,
        });
    } finally {
      if (download.current === controller) download.current = null;
    }
  };
  const checkAgain = () => {
    download.current?.abort();
    download.current = null;
    setResult(undefined);
  };
  return { engine, model, pack, error, install, checkAgain, canCancel };
}

export function VoicePackDownload({
  engine,
  model,
  pack,
  error,
  install,
  checkAgain,
  canCancel,
}: ReturnType<typeof useVoicePack>) {
  const whisper = engine === 'whisper';
  if (error || pack?.status === 'unavailable')
    return (
      <SettingsRow
        title={model.title}
        description={
          <span role="alert">
            {error || `${model.name} is unavailable on your AnimaOS computer.`}
          </span>
        }
        control={
          <Button className="ui-button" onClick={checkAgain}>
            {whisper ? 'Check Whisper again' : 'Check again'}
          </Button>
        }
      />
    );
  if (!pack)
    return (
      <SettingsRow title={model.title} description="Checking local files…" />
    );
  if (pack.status === 'not_installed') {
    const size =
      pack.downloadBytes >= 1_000_000_000
        ? `${Math.ceil(pack.downloadBytes / 10_000_000) / 100} GB`
        : `${Math.ceil(pack.downloadBytes / 1_000_000)} MB`;
    return (
      <SettingsRow
        title={model.title}
        description={model.description}
        control={
          <Button
            className="ui-button"
            onClick={() => {
              void install();
            }}
            data-agent-confirm={`Downloads ${size} for ${model.title} to your AnimaOS computer`}
          >
            {whisper ? `Download Whisper · ${size}` : `Download ${size}`}
          </Button>
        }
      />
    );
  }
  if (pack.status === 'installing') {
    const progress = Math.floor(
      (100 * pack.downloadedBytes) / pack.downloadBytes,
    );
    return (
      <SettingsRow
        title={model.title}
        description={
          <span role="status">
            {progress < 100
              ? `Downloading ${whisper ? 'Whisper' : 'voices'}… ${progress}%`
              : 'Checking the download…'}
          </span>
        }
        control={
          canCancel && (
            <Button className="ui-button" onClick={checkAgain}>
              {whisper ? 'Cancel Whisper download' : 'Cancel'}
            </Button>
          )
        }
      >
        <Progress
          aria-label={whisper ? 'Whisper download' : 'Voice model download'}
          value={pack.downloadedBytes}
          max={pack.downloadBytes}
        >
          <ProgressTrack className="voice-download-track">
            <ProgressIndicator />
          </ProgressTrack>
        </Progress>
      </SettingsRow>
    );
  }
  return null;
}
