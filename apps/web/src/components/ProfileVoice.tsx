import { useEffect, useState } from 'react';
import { Button } from '@ui-sdk/react/button';
import {
  readPreferredVoice,
  savePreferredVoice,
} from '../lib/voice-preference';
import { saveVoiceSettings, useVoiceSettings } from '../lib/voice-settings';
import { PhosphorIcon } from './PhosphorIcon';
import { VoiceInputSettings } from './voice/VoiceInputSettings';

function synthesisOrNull(): SpeechSynthesis | null {
  if (
    typeof window === 'undefined' ||
    typeof window.speechSynthesis?.getVoices !== 'function' ||
    typeof window.SpeechSynthesisUtterance !== 'function'
  )
    return null;
  return window.speechSynthesis;
}

/** Browser playback preferences and device-wide microphone controls. */
export function ProfileVoice({
  agentName,
  inheritedFrom,
}: {
  agentName: string;
  inheritedFrom?: string;
}) {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(
    () => synthesisOrNull()?.getVoices() ?? [],
  );
  const [chosen, setChosen] = useState(() => readPreferredVoice() ?? '');
  const [playing, setPlaying] = useState(false);
  const voiceSettings = useVoiceSettings();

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
  const canChoose = !inheritedFrom && synthesis && voices.length > 0;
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
    <>
      <div className="settings-item profile-setting-row profile-playback">
        <span className="settings-item-icon" aria-hidden="true">
          <PhosphorIcon name="speaker" />
        </span>
        <div className="settings-item-text">
          {canChoose ? (
            <label htmlFor="settings-voice">Voice</label>
          ) : (
            <strong>Voice</strong>
          )}
          {inheritedFrom ? (
            <small>
              Same as {inheritedFrom} · {voiceSummary}
            </small>
          ) : canChoose ? (
            <select
              id="settings-voice"
              className="profile-voice-select"
              title={voiceSummary}
              value={voice ? chosen : ''}
              onChange={(event) => {
                setChosen(event.target.value);
                savePreferredVoice(event.target.value || null);
              }}
            >
              <option value="">
                {defaultVoice
                  ? `${defaultVoice.name} · ${defaultVoice.lang}`
                  : "This computer's default voice"}
              </option>
              {voices.map((item) => (
                <option key={item.voiceURI} value={item.voiceURI}>
                  {item.name} · {item.lang}
                </option>
              ))}
            </select>
          ) : (
            <small>
              {synthesis
                ? "This computer's default voice"
                : 'Speech playback is unavailable in this browser'}
            </small>
          )}
        </div>
        {!inheritedFrom && (
          <Button
            type="button"
            className="settings-item-action profile-voice-preview"
            disabled={!synthesis}
            onClick={preview}
          >
            <PhosphorIcon name={playing ? 'stop' : 'play'} />
            {playing ? 'Stop' : 'Preview'}
          </Button>
        )}
      </div>
      {!inheritedFrom && (
        <label className="settings-item settings-preference-row profile-setting-row">
          <span className="settings-item-icon" aria-hidden="true">
            <PhosphorIcon name="chat" />
          </span>
          <span className="settings-item-text">
            <strong>Read replies aloud</strong>
            <small>Only when you spoke first</small>
          </span>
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
        </label>
      )}
      {!inheritedFrom && <VoiceInputSettings settings={voiceSettings} />}
    </>
  );
}
