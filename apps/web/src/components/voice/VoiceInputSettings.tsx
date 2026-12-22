import { useEffect, useState } from 'react';
import { DICTATION_LANGUAGES } from '@animaos/sdk';
import {
  DICTIONARY_LIMIT,
  saveVoiceSettings,
  SPEECH_LOCALES,
  type VoiceSettings,
} from '../../lib/voice-settings';
import { PhosphorIcon } from '../PhosphorIcon';
import { LocalVoicePreview } from './LocalVoicePreview';

const languages = [...DICTATION_LANGUAGES].sort((a, b) =>
  SPEECH_LOCALES[a][0].localeCompare(SPEECH_LOCALES[b][0]),
);

function MicrophoneInput({ settings }: { settings: VoiceSettings }) {
  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
  const [revision, refresh] = useState(0);
  useEffect(() => {
    const media = navigator.mediaDevices;
    if (!media?.enumerateDevices) return;
    let current = true;
    const update = () => refresh((value) => value + 1);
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

  return (
    <>
      <label className="voice-option">
        <span>
          <PhosphorIcon name="mic" />
          Microphone input
        </span>
        <select
          aria-label="Microphone input"
          value={settings.microphoneId}
          onChange={(event) =>
            saveVoiceSettings({ microphoneId: event.target.value })
          }
        >
          <option value="">System default</option>
          {settings.microphoneId &&
            !inputs.some(
              (device) => device.deviceId === settings.microphoneId,
            ) && (
              <option value={settings.microphoneId}>
                Saved input unavailable
              </option>
            )}
          {inputs.map((device, index) => (
            <option key={device.deviceId} value={device.deviceId}>
              {device.label || 'Microphone ' + (index + 1)}
            </option>
          ))}
        </select>
      </label>
      {!inputs.length && (
        <small>
          Allow access with Record sample to see available microphones.
        </small>
      )}
      <LocalVoicePreview
        key={JSON.stringify([settings.microphoneId, settings.language])}
        onMicrophoneReady={() => refresh((value) => value + 1)}
      />
    </>
  );
}

export function VoiceInputSettings({ settings }: { settings: VoiceSettings }) {
  const { dictationEngine } = settings;
  return (
    <section
      className="settings-item profile-setting-row voice-preferences"
      aria-label="Voice input"
    >
      <div className="voice-preferences-body">
        <label className="voice-option">
          <strong>
            <PhosphorIcon name="mic" />
            Chat microphone
          </strong>
          <select
            aria-label="Chat microphone"
            value={dictationEngine}
            onChange={(event) => {
              const choice = event.target.value;
              if (
                choice === 'auto' ||
                choice === 'off' ||
                choice === 'local' ||
                choice === 'browser'
              )
                saveVoiceSettings({ dictationEngine: choice });
            }}
          >
            <option value="auto">Prefer local</option>
            <option value="local">Local Whisper</option>
            <option value="browser">Browser dictation</option>
            <option value="off">Off</option>
          </select>
        </label>
        {dictationEngine === 'off' ? (
          <small>Chat dictation and its shortcut are off on this device.</small>
        ) : (
          <DictationOptions settings={settings} />
        )}
      </div>
    </section>
  );
}

function DictationOptions({ settings }: { settings: VoiceSettings }) {
  const { dictationEngine, language, pushToTalk, autoClean, dictionary } =
    settings;
  return (
    <>
      <small>
        {dictationEngine === 'local'
          ? 'Whisper runs on your AnimaOS computer. Recordings stay there.'
          : dictationEngine === 'browser'
            ? 'Your browser uses its default microphone and may send audio to its speech service.'
            : 'Use local Whisper on this computer when configured. Ask before using the browser’s speech service.'}
      </small>
      <label className="voice-option">
        <span>
          <PhosphorIcon name="globe" />
          Spoken language
        </span>
        <select
          aria-label="Spoken language"
          value={language}
          onChange={(event) =>
            saveVoiceSettings({
              language:
                languages.find((code) => code === event.target.value) ?? 'auto',
            })
          }
        >
          <option value="auto">
            {dictationEngine === 'browser' ? 'Browser language' : 'Automatic'}
          </option>
          {languages.map((code) => (
            <option key={code} value={code}>
              {SPEECH_LOCALES[code][0]}
            </option>
          ))}
        </select>
      </label>
      <label className="voice-option">
        <span>
          <PhosphorIcon name="bolt" />
          Push to talk
        </span>
        <input
          type="checkbox"
          role="switch"
          aria-label="Push to talk"
          checked={pushToTalk}
          onChange={() => saveVoiceSettings({ pushToTalk: !pushToTalk })}
        />
      </label>
      <small>
        {pushToTalk
          ? 'Hold the mic or focus it and hold Space. Release to insert.'
          : 'Click the mic to start and stop.'}{' '}
        Ctrl or ⌘ + Shift + D toggles dictation in the composer. Esc cancels.
      </small>
      <label className="voice-option">
        <span>
          <PhosphorIcon name="pencil" />
          Clean up automatically
        </span>
        <input
          type="checkbox"
          role="switch"
          aria-label="Clean up automatically"
          checked={autoClean}
          onChange={() => saveVoiceSettings({ autoClean: !autoClean })}
        />
      </label>
      <small>
        Remove English hesitations and common restarts on this device. Undo in
        the draft.
      </small>
      <label className="voice-terms">
        <span>
          <PhosphorIcon name="book" />
          Personal dictionary
        </span>
        <textarea
          aria-label="Personal dictionary"
          rows={2}
          spellCheck={false}
          maxLength={DICTIONARY_LIMIT}
          value={dictionary}
          placeholder="tea three code = T3 Code"
          onChange={(event) =>
            saveVoiceSettings({ dictionary: event.target.value })
          }
        />
      </label>
      <small>
        One spoken phrase = preferred spelling per line. Up to 100 entries,
        saved in this browser.
      </small>
      {dictationEngine !== 'browser' && <MicrophoneInput settings={settings} />}
    </>
  );
}
