import { useEffect, useState } from 'react';
import { Button } from '@ui-sdk/react/button';
import {
  readPreferredVoice,
  savePreferredVoice,
} from '../lib/voice-preference';
import {
  localVoice,
  saveVoiceSettings,
  useVoiceSettings,
} from '../lib/voice-settings';
import {
  SettingsCard,
  SettingsChoice,
  SettingsRow,
  SettingsSection,
} from './settings/SettingsKit';
import { VoiceInputSettings } from './voice/VoiceInputSettings';
import { LocalVoiceSettings } from './voice/LocalVoiceSettings';

function synthesisOrNull(): SpeechSynthesis | null {
  if (
    typeof window === 'undefined' ||
    typeof window.speechSynthesis?.getVoices !== 'function' ||
    typeof window.SpeechSynthesisUtterance !== 'function'
  )
    return null;
  return window.speechSynthesis;
}

function BrowserVoice({ agentName }: { agentName: string }) {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(
    () => synthesisOrNull()?.getVoices() ?? [],
  );
  const [chosen, setChosen] = useState(() => readPreferredVoice() ?? '');
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    const synthesis = synthesisOrNull();
    if (!synthesis) return;
    const update = () => setVoices(synthesis.getVoices());
    update();
    synthesis.addEventListener?.('voiceschanged', update);
    return () => {
      synthesis.removeEventListener?.('voiceschanged', update);
      synthesis.cancel();
    };
  }, []);

  const synthesis = synthesisOrNull();
  const canChoose = synthesis && voices.length > 0;
  const voice = voices.find((item) => item.voiceURI === chosen) ?? null;
  const defaultVoice = voices.find((item) => item.default) ?? null;
  const voiceSummary = voice
    ? `${voice.name} · ${voice.lang}`
    : defaultVoice
      ? `${defaultVoice.name} · ${defaultVoice.lang}`
      : "This computer's default voice";

  const preview = () => {
    if (!synthesis) return;
    if (playing) {
      synthesis.cancel();
      setPlaying(false);
      return;
    }
    synthesis.cancel();
    const utterance = new window.SpeechSynthesisUtterance(
      `Hi, this is how ${agentName} sounds.`,
    );
    if (voice) utterance.voice = voice;
    const done = () => setPlaying(false);
    utterance.onend = done;
    utterance.onerror = done;
    setPlaying(true);
    synthesis.speak(utterance);
  };

  return (
    <SettingsRow
      className="profile-playback"
      title="Voice"
      description={
        synthesis
          ? 'For replies it reads aloud'
          : 'Speech playback is unavailable in this browser'
      }
      control={
        <>
          {canChoose && (
            <select
              id="settings-browser-voice"
              aria-label="Voice"
              className="field"
              title={voiceSummary}
              value={voice ? chosen : ''}
              onChange={(event) => {
                setChosen(event.target.value);
                savePreferredVoice(event.target.value || null);
              }}
            >
              <option value="">This computer’s own</option>
              {voices.map((item) => (
                <option key={item.voiceURI} value={item.voiceURI}>
                  {item.name} · {item.lang}
                </option>
              ))}
            </select>
          )}
          <Button
            type="button"
            className="ui-button"
            disabled={!synthesis}
            onClick={preview}
          >
            {playing ? 'Stop' : 'Preview'}
          </Button>
        </>
      }
    />
  );
}

export function ProfileVoice({ agentName }: { agentName: string }) {
  const voiceSettings = useVoiceSettings();
  const local = localVoice(voiceSettings);
  return (
    <SettingsSection title="Voice" part="voice" note="For all agents">
      <SettingsCard>
        <SettingsRow
          title="Read aloud with"
          description={
            local
              ? local.engine === 'ming'
                ? 'Expressive English AI voices. Ming uses your GPU when available and can be slower on a CPU.'
                : 'Lightweight AI voices for English replies'
              : 'Some browser voices use an online service'
          }
          control={
            <SettingsChoice
              label="Read aloud with"
              value={voiceSettings.playbackEngine}
              options={[
                { value: 'ming', label: 'Ming · Local' },
                { value: 'kokoro', label: 'Kokoro · Local' },
                { value: 'browser', label: 'Browser' },
              ]}
              onChange={(playbackEngine) =>
                saveVoiceSettings({ playbackEngine })
              }
            />
          }
        />
        {local ? (
          <LocalVoiceSettings key={local.engine} {...local} />
        ) : (
          <BrowserVoice agentName={agentName} />
        )}
        <SettingsRow
          as="label"
          title="Read replies aloud"
          description="Only when you spoke first"
          control={
            <input
              type="checkbox"
              role="switch"
              checked={voiceSettings.readRepliesAfterSpeech}
              onChange={(event) =>
                saveVoiceSettings({
                  readRepliesAfterSpeech: event.target.checked,
                })
              }
              aria-label="Read replies aloud, only when you spoke first"
            />
          }
        />
        <VoiceInputSettings settings={voiceSettings} />
      </SettingsCard>
    </SettingsSection>
  );
}
