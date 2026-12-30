import { useEffect, useState } from 'react';
import { DICTATION_LANGUAGES } from '@animaos/sdk';
import { Button } from '@ui-sdk/react/button';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import {
  DEFAULT_DICTATION_ENGINE,
  DICTIONARY_LIMIT,
  saveVoiceSettings,
  SPEECH_LOCALES,
  type VoiceSettings,
} from '../../lib/voice-settings';
import {
  SettingsLine,
  SettingsMore,
  SettingsRow,
} from '../settings/SettingsKit';
import { LocalVoicePreview } from './LocalVoicePreview';
import { useVoicePack, VoicePackDownload } from './VoicePackDownload';

const languages = [...DICTATION_LANGUAGES].sort((a, b) =>
  SPEECH_LOCALES[a][0].localeCompare(SPEECH_LOCALES[b][0]),
);

const transcription = {
  local: 'Only this computer',
  auto: 'Prefer this computer',
  browser: 'In the browser',
};

/** The microphones the browser names; it names them after access is given. */
function useMicrophones() {
  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const media = navigator.mediaDevices;
    if (!media?.enumerateDevices) return;
    let current = true;
    const update = () => setRevision((value) => value + 1);
    media.addEventListener?.('devicechange', update);
    void media.enumerateDevices().then(
      (devices) => {
        if (current)
          setInputs(
            devices.filter(
              (item) =>
                item.kind === 'audioinput' &&
                item.deviceId &&
                item.deviceId !== 'default',
            ),
          );
      },
      () => {
        if (current) setInputs([]);
      },
    );
    return () => {
      current = false;
      media.removeEventListener?.('devicechange', update);
    };
  }, [revision]);
  return { inputs, refresh: () => setRevision((value) => value + 1) };
}

/** Which microphone dictation uses, and how speech becomes text. */
export function VoiceInputSettings({ settings }: { settings: VoiceSettings }) {
  const {
    dictationEngine: engine,
    microphoneId,
    language,
    pushToTalk,
    autoClean,
    dictionary,
  } = settings;
  const { inputs, refresh } = useMicrophones();
  const off = engine === 'off';
  const whisper = useVoicePack('whisper');
  const installed = whisper.pack?.status === 'ready';
  const managed = whisper.pack?.status === 'managed';
  return (
    <>
      <SettingsRow
        title="Input device"
        description={
          off
            ? 'Dictation and its shortcut are off on this device'
            : engine === 'browser'
              ? 'Your browser picks the microphone'
              : undefined
        }
        control={
          <select
            aria-label="Input device"
            className="field"
            value={off ? 'off' : engine === 'browser' ? '' : microphoneId}
            onChange={(event) => {
              const choice = event.target.value;
              if (choice === 'off')
                saveVoiceSettings({ dictationEngine: 'off' });
              else
                saveVoiceSettings({
                  microphoneId: choice,
                  ...(off ? { dictationEngine: DEFAULT_DICTATION_ENGINE } : {}),
                });
            }}
          >
            <option value="">System default</option>
            {engine !== 'browser' &&
              microphoneId &&
              !inputs.some((device) => device.deviceId === microphoneId) && (
                <option value={microphoneId}>Saved input unavailable</option>
              )}
            {engine !== 'browser' &&
              inputs.map((device, index) => (
                <option key={device.deviceId} value={device.deviceId}>
                  {device.label || 'Microphone ' + (index + 1)}
                </option>
              ))}
            <option value="off">Off</option>
          </select>
        }
      />
      {managed ? (
        <SettingsRow
          title="Transcription"
          description="Configured outside Voice settings on your AnimaOS computer."
        />
      ) : installed ? (
        <SettingsRow
          title={whisper.model.title}
          description={
            off
              ? 'Installed for audio files. Dictation is off.'
              : engine === 'browser'
                ? 'Installed. Dictation still uses your browser.'
                : 'Installed · Works offline. Test it in More voice options.'
          }
          control={
            engine === 'browser' && (
              <Button
                className="ui-button"
                onClick={() => saveVoiceSettings({ dictationEngine: 'local' })}
              >
                Use Whisper
              </Button>
            )
          }
        />
      ) : (
        <VoicePackDownload {...whisper} />
      )}
      {!off && (
        <>
          <SettingsRow
            title="Spoken language"
            part="language"
            control={
              <select
                aria-label="Spoken language"
                className="field"
                value={language}
                onChange={(event) =>
                  saveVoiceSettings({
                    language:
                      languages.find((code) => code === event.target.value) ??
                      'auto',
                  })
                }
              >
                <option value="auto">
                  {engine === 'browser' ? 'Browser language' : 'Automatic'}
                </option>
                {languages.map((code) => (
                  <option key={code} value={code}>
                    {SPEECH_LOCALES[code][0]}
                  </option>
                ))}
              </select>
            }
          />
          <SettingsRow
            as="label"
            title="Push to talk"
            part="push-to-talk"
            description={
              pushToTalk
                ? 'Hold the mic or focus it and hold Space. Release to insert.'
                : 'Click the mic to start and stop.'
            }
            control={
              <Switch
                aria-label="Push to talk"
                checked={pushToTalk}
                onCheckedChange={(checked) =>
                  saveVoiceSettings({ pushToTalk: checked })
                }
              >
                <SwitchThumb />
              </Switch>
            }
          />
          <SettingsMore
            title="More voice options"
            className="voice-preferences"
            part="dictation"
            value={transcription[engine]}
            eager
          >
            <SettingsLine
              as="label"
              label="Turn speech into text"
              description={
                engine === 'local'
                  ? 'Whisper runs on your AnimaOS computer. Recordings stay there.'
                  : engine === 'browser'
                    ? 'Your browser may send audio to its speech service.'
                    : 'On this computer when Whisper is set up. It asks before using the browser’s speech service.'
              }
            >
              <select
                aria-label="Turn speech into text"
                className="field"
                value={engine}
                onChange={(event) => {
                  const choice = event.target.value;
                  if (
                    choice === 'auto' ||
                    choice === 'local' ||
                    choice === 'browser'
                  )
                    saveVoiceSettings({ dictationEngine: choice });
                }}
              >
                {Object.entries(transcription).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </SettingsLine>
            <SettingsLine
              as="label"
              label="Tidy up what you say"
              description="Removes English hesitations and restarts. You can undo it in the draft."
            >
              <Switch
                aria-label="Tidy up what you say"
                checked={autoClean}
                onCheckedChange={(checked) =>
                  saveVoiceSettings({ autoClean: checked })
                }
              >
                <SwitchThumb />
              </Switch>
            </SettingsLine>
            <label className="sk-field">
              <span>Words to spell your way</span>
              <textarea
                aria-label="Words to spell your way"
                className="field"
                rows={2}
                spellCheck={false}
                maxLength={DICTIONARY_LIMIT}
                value={dictionary}
                placeholder="tea three code = T3 Code"
                onChange={(event) =>
                  saveVoiceSettings({ dictionary: event.target.value })
                }
              />
              <small>
                One spoken phrase = preferred spelling per line. Up to 100,
                saved in this browser.
              </small>
            </label>
            <p className="sk-note">
              Press Ctrl or ⌘ + Shift + D to start dictation. Esc cancels.
            </p>
            {engine !== 'browser' && (installed || managed) && (
              <LocalVoicePreview
                key={JSON.stringify([microphoneId, language])}
                onMicrophoneReady={refresh}
              />
            )}
          </SettingsMore>
        </>
      )}
    </>
  );
}
