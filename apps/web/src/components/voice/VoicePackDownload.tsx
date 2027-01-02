import { useState, useSyncExternalStore } from 'react';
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
  onWhisperReady,
} from '../../lib/voice-settings';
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

type VoiceEngine = keyof typeof models;

function createVoicePack(engine: VoiceEngine) {
  const model = models[engine];
  let state: { pack?: VoicePack; error?: string } = {};
  let notify: (() => void) | undefined;
  let download: AbortController | null = null;
  let reading: AbortController | null = null;
  let timer: number | undefined;

  const publish = (next: typeof state) => {
    state = next;
    notify?.();
  };
  const stopReading = () => {
    reading?.abort();
    window.clearTimeout(timer);
  };
  const stopDownload = () => {
    download?.abort();
    download = null;
  };
  const follow = (wait = 0) => {
    stopReading();
    const controller = new AbortController();
    const { signal } = controller;
    const owned = download !== null;
    let following = false;
    reading = controller;
    const check = async () => {
      try {
        const next = await model.status(signal);
        if (signal.aborted) return;
        const installing = next.status === 'installing';
        if (!owned || installing) publish({ pack: { ...next, owned } });
        if (
          engine === 'whisper' &&
          following &&
          !owned &&
          next.status === 'ready'
        )
          notifyWhisperReady();
        following = installing;
        if (!owned && !installing) return;
      } catch {
        if (signal.aborted) return;
        if (!owned) {
          publish({
            error: `Could not check ${model.name}. Reconnect to AnimaOS and try again.`,
          });
          return;
        }
      }
      timer = window.setTimeout(check, 1000);
    };
    if (wait) timer = window.setTimeout(check, wait);
    else void check();
  };
  const show = (next: typeof state) => {
    stopReading();
    publish(next);
    if (!next.error && (!next.pack || next.pack.status === 'installing'))
      follow();
  };

  return {
    get: () => state,
    subscribe(listener: () => void) {
      notify = listener;
      show(state);
      const ignoreReady =
        engine === 'whisper'
          ? onWhisperReady(() => {
              if (state.pack?.status === 'not_installed') show({});
            })
          : undefined;
      return () => {
        ignoreReady?.();
        notify = undefined;
        stopReading();
        stopDownload();
      };
    },
    async install() {
      const { pack } = state;
      if (download || pack?.status !== 'not_installed') return;
      const controller = new AbortController();
      download = controller;
      publish({
        pack: {
          ...pack,
          status: 'installing',
          downloadedBytes: 0,
          owned: true,
        },
      });
      follow(750);
      try {
        const next = await model.install(controller.signal);
        if (controller.signal.aborted) return;
        download = null;
        show({ pack: next });
        if (engine === 'whisper' && next.status === 'ready')
          notifyWhisperReady();
      } catch (cause) {
        if (controller.signal.aborted) return;
        download = null;
        show(
          cause instanceof DaemonHttpError && cause.status === 429
            ? {}
            : {
                error: `The ${model.name} download did not finish. Check your connection and free space.`,
              },
        );
      }
    },
    checkAgain() {
      stopDownload();
      show({});
    },
  };
}

export function useVoicePack(engine: VoiceEngine) {
  const [voicePack] = useState(() => createVoicePack(engine));
  const { pack, error } = useSyncExternalStore(
    voicePack.subscribe,
    voicePack.get,
  );
  return {
    engine,
    model: models[engine],
    pack,
    error,
    install: voicePack.install,
    checkAgain: voicePack.checkAgain,
    canCancel: pack?.owned === true,
  };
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
