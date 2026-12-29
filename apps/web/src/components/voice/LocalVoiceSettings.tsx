import { isMingVoice, KOKORO_VOICES, MING_VOICES } from '@animaos/sdk';
import { Button } from '@ui-sdk/react/button';
import { useSpeechPlayer } from '../../hooks/useSpeechPlayer';
import {
  VOICE_LABELS,
  saveVoiceSettings,
  type LocalVoice,
} from '../../lib/voice-settings';
import { SettingsChoice, SettingsRow } from '../settings/SettingsKit';
import { PhosphorIcon } from '../PhosphorIcon';
import { useVoicePack, VoicePackDownload } from './VoicePackDownload';

export function LocalVoiceSettings(choice: LocalVoice) {
  const { engine, voice } = choice;
  const download = useVoicePack(engine);
  const { pack, model } = download;
  const player = useSpeechPlayer(voice, pack?.status !== 'ready', true);
  if (pack?.status !== 'ready') return <VoicePackDownload {...download} />;
  const voices = engine === 'ming' ? MING_VOICES : KOKORO_VOICES;
  const region =
    voice.startsWith('a') || voice.startsWith('US_') ? 'American' : 'British';
  return (
    <>
      <SettingsRow
        title="Voice"
        description={`${VOICE_LABELS[voice]} · ${region} English`}
        control={
          <SettingsChoice<LocalVoice['voice']>
            label={`${model.name} voice`}
            options={voices.map((value) => ({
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
