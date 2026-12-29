import { useEffect, useRef, useState } from 'react';
import {
  isMingVoice,
  KOKORO_VOICES,
  MING_VOICES,
  type KokoroStatus,
  type MingStatus,
} from '@animaos/sdk';
import { Button } from '@ui-sdk/react/button';
import { useSpeechPlayer } from '../../hooks/useSpeechPlayer';
import { daemon } from '../../lib/daemon-api';
import {
  LOCAL_NAMES,
  VOICE_LABELS,
  saveVoiceSettings,
  type LocalVoice,
} from '../../lib/voice-settings';
import { SettingsChoice, SettingsRow } from '../settings/SettingsKit';
import { PhosphorIcon } from '../PhosphorIcon';

const models = {
  ming: {
    title: 'Ming 3.0 · 0.5B',
    description:
      'Download Ming from Hugging Face and audio.cpp from GitHub once. Replies stay on your AnimaOS computer.',
    voices: MING_VOICES,
    status: 'mingStatus',
    install: 'installMing',
  },
  kokoro: {
    title: 'Kokoro-82M',
    description:
      'Download four English voices from Hugging Face once. Replies stay on your AnimaOS computer.',
    voices: KOKORO_VOICES,
    status: 'kokoroStatus',
    install: 'installKokoro',
  },
} as const;

type VoicePack = (MingStatus | KokoroStatus) & { owned?: boolean };

function useVoicePack(engine: LocalVoice['engine']) {
  const model = models[engine];
  const [pack, setPack] = useState<VoicePack | null>(null);
  const [error, setError] = useState('');
  const download = useRef<AbortController | null>(null);
  const checking = !pack || pack.status === 'installing';
  const canCancel = pack?.owned === true;

  useEffect(() => () => download.current?.abort(), []);

  useEffect(() => {
    if (!checking || error) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;
    const check = async () => {
      const owner = download.current;
      try {
        const next = await daemon.speech[model.status]({ signal });
        if (signal.aborted || owner !== download.current) return;
        if (!owner || next.status === 'installing')
          setPack({ ...next, owned: Boolean(owner) });
        if (next.status === 'installing' || owner)
          timer = window.setTimeout(check, 1000);
      } catch {
        if (signal.aborted || owner !== download.current) return;
        if (owner) timer = window.setTimeout(check, 1000);
        else
          setError(
            `Could not check ${LOCAL_NAMES[engine]}. Reconnect to AnimaOS and try again.`,
          );
      }
    };
    if (canCancel) timer = window.setTimeout(check, 750);
    else void check();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [checking, canCancel, error, engine, model]);

  const install = async () => {
    if (download.current || pack?.status !== 'not_installed') return;
    const controller = new AbortController();
    download.current = controller;
    setPack({ ...pack, status: 'installing', downloadedBytes: 0, owned: true });
    try {
      const next = await daemon.speech[model.install](true, {
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setPack(next);
    } catch {
      if (!controller.signal.aborted)
        setError(
          'The voice download did not finish. Check your connection and free space.',
        );
    } finally {
      if (download.current === controller) download.current = null;
    }
  };
  const checkAgain = () => {
    download.current?.abort();
    download.current = null;
    setError('');
    setPack(null);
  };
  return { pack, error, install, checkAgain, canCancel };
}

export function LocalVoiceSettings(choice: LocalVoice) {
  const { engine, voice } = choice;
  const model = models[engine];
  const { pack, error, install, checkAgain, canCancel } = useVoicePack(engine);
  const player = useSpeechPlayer(voice, pack?.status !== 'ready', true);
  if (error || pack?.status === 'unavailable')
    return (
      <SettingsRow
        title={model.title}
        description={
          <span role="alert">
            {error ||
              `${LOCAL_NAMES[engine]} is unavailable on your AnimaOS computer.`}
          </span>
        }
        control={
          <Button className="ui-button" onClick={checkAgain}>
            Check again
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
            Download {size}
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
              ? `Downloading voices… ${progress}%`
              : 'Checking the download…'}
          </span>
        }
        control={
          canCancel && (
            <Button className="ui-button" onClick={checkAgain}>
              Cancel
            </Button>
          )
        }
      >
        <progress
          aria-label="Voice model download"
          value={pack.downloadedBytes}
          max={pack.downloadBytes}
          className="w-full"
        />
      </SettingsRow>
    );
  }
  const region =
    voice.startsWith('a') || voice.startsWith('US_') ? 'American' : 'British';
  return (
    <>
      <SettingsRow
        title="Voice"
        description={`${VOICE_LABELS[voice]} · ${region} English`}
        control={
          <SettingsChoice<LocalVoice['voice']>
            label={`${LOCAL_NAMES[engine]} voice`}
            options={model.voices.map((value) => ({
              value,
              label: VOICE_LABELS[value],
            }))}
            value={voice}
            onChange={(next) =>
              saveVoiceSettings(
                isMingVoice(next) ? { mingVoice: next } : { kokoroVoice: next },
              )
            }
          />
        }
      />
      <SettingsRow
        title={model.title}
        description={
          player.notice ? (
            <span role="alert">{player.notice}</span>
          ) : player.pending ? (
            'Finish the other speech first'
          ) : player.activeOwner?.phase === 'generating' ? (
            'Preparing the preview…'
          ) : (
            'Installed · Works offline'
          )
        }
        control={
          <Button
            className="ui-button"
            disabled={player.pending}
            onClick={() =>
              player.activeOwner
                ? player.discard()
                : player.generate({ kind: 'preview', ...choice })
            }
          >
            <PhosphorIcon name={player.activeOwner ? 'stop' : 'play'} />
            {player.activeOwner ? 'Stop' : 'Preview'}
          </Button>
        }
      />
    </>
  );
}
