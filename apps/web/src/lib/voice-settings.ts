import { useEffect, useState } from 'react';
import { DICTATION_LANGUAGES, type DictationLanguage } from '@animaos/sdk';

export interface VoiceSettings {
  dictationEngine: 'auto' | 'browser' | 'local' | 'off';
  language: 'auto' | DictationLanguage;
  microphoneId: string;
  dictionary: string;
  autoClean: boolean;
  pushToTalk: boolean;
  readRepliesAfterSpeech: boolean;
}

export const DICTIONARY_LIMIT = 4096;
export const SPEECH_LOCALES: Record<DictationLanguage, [string, string]> = {
  ar: ['Arabic', 'ar-SA'],
  de: ['German', 'de-DE'],
  en: ['English', 'en-US'],
  es: ['Spanish', 'es-ES'],
  fr: ['French', 'fr-FR'],
  hi: ['Hindi', 'hi-IN'],
  id: ['Indonesian', 'id-ID'],
  it: ['Italian', 'it-IT'],
  ja: ['Japanese', 'ja-JP'],
  ko: ['Korean', 'ko-KR'],
  ms: ['Malay', 'ms-MY'],
  nl: ['Dutch', 'nl-NL'],
  pl: ['Polish', 'pl-PL'],
  pt: ['Portuguese', 'pt-BR'],
  ru: ['Russian', 'ru-RU'],
  sv: ['Swedish', 'sv-SE'],
  ta: ['Tamil', 'ta-IN'],
  th: ['Thai', 'th-TH'],
  tl: ['Filipino', 'fil-PH'],
  tr: ['Turkish', 'tr-TR'],
  uk: ['Ukrainian', 'uk-UA'],
  vi: ['Vietnamese', 'vi-VN'],
  zh: ['Mandarin Chinese', 'zh-CN'],
};

const STORAGE_KEY = 'anima.voiceSettings';
const BROWSER_CHOICE = 'anima.voiceBrowserAllowed';
const SPOKEN_PREFIX = 'anima.spoken-input:';
const CHANGE_EVENT = 'anima:voice-settings-changed';
const DEFAULTS: VoiceSettings = {
  dictationEngine: 'auto',
  language: 'auto',
  microphoneId: '',
  dictionary: '',
  autoClean: false,
  pushToTalk: false,
  readRepliesAfterSpeech: false,
};

let sessionSettings: VoiceSettings | undefined;

// A browser service may be online. Choosing it in automatic mode applies
// only in this tab, and never overrides a configured local model.
export function browserSpeechAllowed(): boolean {
  try {
    return sessionStorage.getItem(BROWSER_CHOICE) === 'true';
  } catch {
    return false;
  }
}

export function allowBrowserSpeech(allowed: boolean): void {
  try {
    if (allowed) sessionStorage.setItem(BROWSER_CHOICE, 'true');
    else sessionStorage.removeItem(BROWSER_CHOICE);
  } catch {
    // Storage is blocked. The choice applies to the current recording only.
  }
}

export function readVoiceSettings(): VoiceSettings {
  if (sessionSettings) return sessionSettings;
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(STORAGE_KEY) ?? '{}',
    );
    if (typeof value !== 'object' || value === null) return DEFAULTS;
    const settings = value as Partial<VoiceSettings>;
    return {
      dictationEngine:
        settings.dictationEngine === 'off' ||
        settings.dictationEngine === 'local' ||
        settings.dictationEngine === 'browser'
          ? settings.dictationEngine
          : 'auto',
      language:
        DICTATION_LANGUAGES.find((item) => item === settings.language) ??
        'auto',
      microphoneId:
        typeof settings.microphoneId === 'string' &&
        settings.microphoneId.length <= 256
          ? settings.microphoneId
          : '',
      dictionary:
        typeof settings.dictionary === 'string'
          ? settings.dictionary.slice(0, DICTIONARY_LIMIT)
          : '',
      autoClean: settings.autoClean === true,
      pushToTalk: settings.pushToTalk === true,
      readRepliesAfterSpeech: settings.readRepliesAfterSpeech === true,
    };
  } catch {
    return DEFAULTS;
  }
}

export function saveVoiceSettings(patch: Partial<VoiceSettings>): void {
  const next = { ...readVoiceSettings(), ...patch };
  if (patch.dictationEngine) allowBrowserSpeech(false);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    sessionSettings = undefined;
  } catch {
    sessionSettings = next;
  }
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT));
}

export function useVoiceSettings(): VoiceSettings {
  const [settings, setSettings] = useState(readVoiceSettings);
  useEffect(() => {
    const update = () => {
      const next = readVoiceSettings();
      if (next.dictationEngine !== 'auto') allowBrowserSpeech(false);
      setSettings(next);
    };
    const storage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY || event.key === null) update();
    };
    window.addEventListener(CHANGE_EVENT, update);
    window.addEventListener('storage', storage);
    return () => {
      window.removeEventListener(CHANGE_EVENT, update);
      window.removeEventListener('storage', storage);
    };
  }, []);
  return settings;
}

export function markSpokenInput(
  conversationKey: string | null | undefined,
): void {
  if (!conversationKey) return;
  try {
    sessionStorage.setItem(
      `${SPOKEN_PREFIX}${conversationKey}`,
      String(Date.now()),
    );
  } catch {
    // Read-aloud can remain manual when browser storage is unavailable.
  }
}

export function consumeRecentSpokenInput(
  conversationKey: string | null | undefined,
): boolean {
  if (!conversationKey) return false;
  try {
    const key = `${SPOKEN_PREFIX}${conversationKey}`;
    const timestamp = Number(sessionStorage.getItem(key));
    sessionStorage.removeItem(key);
    return Number.isFinite(timestamp) && Date.now() - timestamp < 30 * 60_000;
  } catch {
    return false;
  }
}
