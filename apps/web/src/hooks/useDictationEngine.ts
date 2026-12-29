import { useEffect, useState } from 'react';
import type { NativeVoiceScope } from '../components/voice/NativeTranscription';
import { isMicrophoneCaptureSupported } from '../lib/audio-capture';
import { daemon } from '../lib/daemon-api';
import { useWhisperRevision, type VoiceSettings } from '../lib/voice-settings';

type Engine =
  | 'local'
  | 'browser'
  | 'installable'
  | 'checking'
  | 'unknown'
  | 'unavailable'
  | 'off';

function initialEngine(
  preference: VoiceSettings['dictationEngine'],
  scope?: NativeVoiceScope,
): Engine {
  if (preference === 'browser' || preference === 'off') return preference;
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(
    location.hostname,
  );
  if (
    scope &&
    (loopback || preference === 'local') &&
    isMicrophoneCaptureSupported()
  )
    return 'checking';
  return preference === 'local' ? 'local' : 'browser';
}

/** The control is keyed by chat and preference. Resolve the engine before
 * requesting the mic. A failed local operation never switches speech services. */
export function useDictationEngine(
  preference: VoiceSettings['dictationEngine'],
  scope?: NativeVoiceScope,
  disabled = false,
) {
  const initial = initialEngine(preference, scope);
  const [choice, setChoice] = useState(initial);
  const [recording, setRecording] = useState(false);
  const [checked, setChecked] = useState(0);
  const revision = useWhisperRevision(
    initial === 'checking' && choice !== 'local',
  );
  // Another tab can finish installing while the current draft is being dictated.
  const engine = revision !== checked && !recording ? 'checking' : choice;
  const agent = scope?.agentId;
  const session = scope?.sessionId;

  useEffect(() => {
    if (engine !== 'checking' || !agent || disabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    const settle = (next: Engine) => {
      setChecked(revision);
      setChoice(next);
    };
    const timer = setTimeout(() => {
      controller.abort();
      settle('unknown');
    }, 5000);
    const check = session
      ? daemon.voice.capabilities(agent, session, { signal })
      : daemon.voice.previewCapabilities({ signal });
    void check.then(
      ({ provider, model, available, reason }) => {
        if (signal.aborted) return;
        if (provider !== 'local')
          settle(preference === 'local' ? 'unavailable' : 'browser');
        else if (model === 'whisper-base' && reason === 'disabled')
          settle('installable');
        else settle(available ? 'local' : 'unavailable');
      },
      () => {
        if (!signal.aborted) settle('unknown');
      },
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [agent, session, engine, disabled, revision, preference]);

  return { engine, retry: () => setChoice('checking'), setRecording };
}
