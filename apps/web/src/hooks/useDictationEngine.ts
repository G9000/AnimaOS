import { useEffect, useState } from 'react';
import type { NativeVoiceScope } from '../components/voice/NativeTranscription';
import { isMicrophoneCaptureSupported } from '../lib/audio-capture';
import { daemon } from '../lib/daemon-api';
import type { VoiceSettings } from '../lib/voice-settings';

type Engine =
  'local' | 'browser' | 'checking' | 'unknown' | 'unavailable' | 'off';

function initialEngine(
  preference: VoiceSettings['dictationEngine'],
  scope?: NativeVoiceScope,
): Engine {
  if (preference !== 'auto') return preference;
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(
    location.hostname,
  );
  return scope && loopback && isMicrophoneCaptureSupported()
    ? 'checking'
    : 'browser';
}

/** The control is keyed by chat and preference. Resolve the engine before
 * requesting the mic. A failed local operation never switches speech services. */
export function useDictationEngine(
  preference: VoiceSettings['dictationEngine'],
  scope?: NativeVoiceScope,
  disabled = false,
) {
  const [engine, setEngine] = useState(() => initialEngine(preference, scope));
  const agent = scope?.agentId;
  const session = scope?.sessionId;

  useEffect(() => {
    if (engine !== 'checking' || !agent || disabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => {
      controller.abort();
      setEngine('unknown');
    }, 5000);
    const check = session
      ? daemon.voice.capabilities(agent, session, { signal })
      : daemon.voice.previewCapabilities({ signal });
    void check.then(
      ({ provider, available }) => {
        if (signal.aborted) return;
        if (provider !== 'local') setEngine('browser');
        else setEngine(available ? 'local' : 'unavailable');
      },
      () => {
        if (!signal.aborted) setEngine('unknown');
      },
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [agent, session, engine, disabled]);

  return { engine, retry: () => setEngine('checking') };
}
