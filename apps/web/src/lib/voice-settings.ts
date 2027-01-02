import { useState, useSyncExternalStore } from 'react';
import {
  DICTATION_LANGUAGES,
  isKokoroVoice,
  isMingVoice,
  type DictationLanguage,
  type KokoroVoice,
  type MingVoice,
} from '@animaos/sdk';
import { readPreferredVoice } from './voice-preference';

export type LocalVoice =
  | { engine: 'ming'; voice: MingVoice }
  | { engine: 'kokoro'; voice: KokoroVoice };

export const LOCAL_NAMES = { ming: 'Ming', kokoro: 'Kokoro' };
export const VOICE_LABELS: Record<LocalVoice['voice'], string> = {
  US_Emma: 'Emma',
  US_James: 'James',
  UK_George: 'George',
  UK_Charlotte: 'Charlotte',
  af_heart: 'Heart',
  am_michael: 'Michael',
  bf_emma: 'Emma',
  bm_george: 'George',
};

export interface VoiceSettings {
  playbackEngine: 'browser' | LocalVoice['engine'];
  mingVoice: MingVoice;
  kokoroVoice: KokoroVoice;
  dictationEngine: 'auto' | 'browser' | 'local' | 'off';
  language: 'auto' | DictationLanguage;
  microphoneId: string;
  dictionary: string;
  autoClean: boolean;
  pushToTalk: boolean;
  readRepliesAfterSpeech: boolean;
  miniCpmLive: boolean;
}

export function localVoice(settings: VoiceSettings): LocalVoice | null {
  switch (settings.playbackEngine) {
    case 'ming':
      return { engine: 'ming', voice: settings.mingVoice };
    case 'kokoro':
      return { engine: 'kokoro', voice: settings.kokoroVoice };
    case 'browser':
      return null;
  }
}

export const DEFAULT_DICTATION_ENGINE = 'local';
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
const WHISPER_READY = 'anima:whisper-ready';
const DEFAULTS: VoiceSettings = {
  playbackEngine: 'ming',
  mingVoice: 'US_Emma',
  kokoroVoice: 'af_heart',
  dictationEngine: DEFAULT_DICTATION_ENGINE,
  language: 'auto',
  microphoneId: '',
  dictionary: '',
  autoClean: false,
  pushToTalk: false,
  readRepliesAfterSpeech: false,
  miniCpmLive: false,
};

let sessionSettings: VoiceSettings | undefined;

export function notifyWhisperReady() {
  window.dispatchEvent(new Event(WHISPER_READY));
  try {
    localStorage.setItem(WHISPER_READY, String(Date.now()));
  } catch {
    // Other tabs can still discover the model when they open a chat.
  }
}

export function onWhisperReady(listener: () => void) {
  const storage = (event: StorageEvent) => {
    if (event.key === WHISPER_READY) listener();
  };
  window.addEventListener(WHISPER_READY, listener);
  window.addEventListener('storage', storage);
  return () => {
    window.removeEventListener(WHISPER_READY, listener);
    window.removeEventListener('storage', storage);
  };
}

function createWhisperRevision() {
  let revision = 0;
  return {
    get: () => revision,
    subscribe: (notify: () => void) =>
      onWhisperReady(() => {
        revision += 1;
        notify();
      }),
  };
}

const notWatching = () => () => undefined;

export function useWhisperRevision(enabled: boolean) {
  const [whisper] = useState(createWhisperRevision);
  return useSyncExternalStore(
    enabled ? whisper.subscribe : notWatching,
    whisper.get,
  );
}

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

function playbackEngine(value: unknown): VoiceSettings['playbackEngine'] {
  if (value === 'ming' || value === 'kokoro' || value === 'browser')
    return value;
  // Older profiles saved a browser voice before there was an engine picker.
  if (value === undefined && readPreferredVoice()) return 'browser';
  return DEFAULTS.playbackEngine;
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
      playbackEngine: playbackEngine(settings.playbackEngine),
      mingVoice: isMingVoice(settings.mingVoice)
        ? settings.mingVoice
        : DEFAULTS.mingVoice,
      kokoroVoice: isKokoroVoice(settings.kokoroVoice)
        ? settings.kokoroVoice
        : DEFAULTS.kokoroVoice,
      dictationEngine:
        settings.dictationEngine === 'auto' ||
        settings.dictationEngine === 'off' ||
        settings.dictationEngine === 'local' ||
        settings.dictationEngine === 'browser'
          ? settings.dictationEngine
          : DEFAULTS.dictationEngine,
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
      miniCpmLive: settings.miniCpmLive === true,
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

function createVoiceSettings() {
  let settings = readVoiceSettings();
  return {
    get: () => settings,
    subscribe(notify: () => void) {
      const update = () => {
        settings = readVoiceSettings();
        if (settings.dictationEngine !== 'auto') allowBrowserSpeech(false);
        notify();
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
    },
  };
}

export function useVoiceSettings(): VoiceSettings {
  const [voiceSettings] = useState(createVoiceSettings);
  return useSyncExternalStore(voiceSettings.subscribe, voiceSettings.get);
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
