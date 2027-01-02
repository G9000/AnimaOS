import { useEffect, useState } from 'react';
import { Button } from '@ui-sdk/react/button';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import { useLiveAllowed } from '../lib/live-allowed';
import {
  readPreferredVoice,
  savePreferredVoice,
} from '../lib/voice-preference';
import {
  LOCAL_NAMES,
  localVoice,
  saveVoiceSettings,
  useVoiceSettings,
  type VoiceSettings,
} from '../lib/voice-settings';
import {
  SettingsCard,
  SettingsChoice,
  SettingsMore,
  SettingsRow,
  SettingsSection,
} from './settings/SettingsKit';
import { PhosphorIcon } from './PhosphorIcon';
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
        !synthesis
          ? 'Speech playback is unavailable in this browser'
          : 'Some browser voices use an online service'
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
            <PhosphorIcon name={playing ? 'stop' : 'play'} />
            {playing ? 'Stop' : 'Preview'}
          </Button>
        </>
      }
    />
  );
}

function LiveSettings({ settings }: { settings: VoiceSettings }) {
  return (
    <SettingsSection title="Live conversation" note="This browser">
      <SettingsCard>
        <SettingsRow
          as="label"
          title="MiniCPM Live"
          part="live-voice"
          description="Add Live to chat for local conversation, with an optional camera or shared screen, while your agent works."
          control={
            <Switch
              aria-label="MiniCPM Live"
              data-agent-hidden
              checked={settings.miniCpmLive}
              onCheckedChange={(checked, details) => {
                if (details.source === 'agent') return details.cancel();
                saveVoiceSettings({ miniCpmLive: checked });
              }}
            >
              <SwitchThumb />
            </Switch>
          }
        />
      </SettingsCard>
      <p className="sk-note">
        Requires a separate MiniCPM-o server on the computer running AnimaOS.
        The full 5.5 model with full GPU acceleration used about 26 GiB of video
        memory in testing. If your server offers more voice models, pick one
        when you start Live.
      </p>
      {settings.miniCpmLive && (
        <p className="sk-note">
          {settings.dictationEngine === 'off'
            ? 'Choose an input device under Microphone to use Live.'
            : 'In chat, choose Live, then Start Live for voice, Camera to let Anima see, or Share screen to pick a window, tab or screen. You choose what to share each time.'}
        </p>
      )}
    </SettingsSection>
  );
}

export function ProfileVoice({ agentName }: { agentName: string }) {
  const voiceSettings = useVoiceSettings();
  const local = localVoice(voiceSettings);
  const liveAllowed = useLiveAllowed();
  return (
    <>
      <SettingsSection title="Read aloud" part="voice" note="For all agents">
        <SettingsCard>
          <SettingsMore
            title="Voice engine"
            part="engine"
            value={local ? LOCAL_NAMES[local.engine] : 'Browser'}
          >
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
            <p className="sk-note">
              Ming and Kokoro read English replies locally. Ming can be slower
              without a GPU. Some browser voices use an online service.
            </p>
          </SettingsMore>
          {local ? (
            <LocalVoiceSettings key={local.engine} {...local} />
          ) : (
            <BrowserVoice agentName={agentName} />
          )}
          <SettingsRow
            as="label"
            title="Read replies aloud"
            part="read-aloud"
            description="Only when you spoke first"
            control={
              <Switch
                checked={voiceSettings.readRepliesAfterSpeech}
                onCheckedChange={(readRepliesAfterSpeech) =>
                  saveVoiceSettings({ readRepliesAfterSpeech })
                }
                aria-label="Read replies aloud, only when you spoke first"
              >
                <SwitchThumb />
              </Switch>
            }
          />
        </SettingsCard>
      </SettingsSection>
      {liveAllowed && <LiveSettings settings={voiceSettings} />}
      <SettingsSection title="Microphone" part="microphone">
        <SettingsCard>
          <VoiceInputSettings settings={voiceSettings} />
        </SettingsCard>
      </SettingsSection>
    </>
  );
}
