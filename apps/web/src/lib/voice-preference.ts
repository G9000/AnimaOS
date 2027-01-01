const STORAGE_KEY = 'anima.readAloudVoice';
const LIVE_AUTO_SEND = 'anima.live.autoSend';
const LIVE_CAMERA = 'anima.live.camera';
const LIVE_MODEL = 'anima.live.model';
let unsavedAutoSend: boolean | undefined;

export function readLiveAutoSend(): boolean {
  if (unsavedAutoSend !== undefined) return unsavedAutoSend;
  try {
    const saved = localStorage.getItem(LIVE_AUTO_SEND);
    return saved === null || saved === 'true';
  } catch {
    return false;
  }
}

export function saveLiveAutoSend(automatic: boolean): void {
  try {
    localStorage.setItem(LIVE_AUTO_SEND, String(automatic));
    unsavedAutoSend = undefined;
  } catch {
    unsavedAutoSend = automatic;
  }
}

export function readLiveCamera(): string | undefined {
  try {
    return localStorage.getItem(LIVE_CAMERA) ?? undefined;
  } catch {
    return undefined;
  }
}

export function saveLiveCamera(deviceId: string): void {
  try {
    localStorage.setItem(LIVE_CAMERA, deviceId);
  } catch {
    return;
  }
}

export function readLiveModel(): string | undefined {
  try {
    return localStorage.getItem(LIVE_MODEL) ?? undefined;
  } catch {
    return undefined;
  }
}

export function saveLiveModel(id: string): void {
  try {
    localStorage.setItem(LIVE_MODEL, id);
  } catch {
    return;
  }
}

export function readPreferredVoice(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function savePreferredVoice(voiceURI: string | null): void {
  try {
    if (voiceURI) localStorage.setItem(STORAGE_KEY, voiceURI);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* Storage can be unavailable in private windows; reading aloud still works. */
  }
}

export function preferredVoice(
  synthesis: Pick<SpeechSynthesis, 'getVoices'>,
): SpeechSynthesisVoice | null {
  const uri = readPreferredVoice();
  if (!uri || typeof synthesis.getVoices !== 'function') return null;
  return synthesis.getVoices().find((voice) => voice.voiceURI === uri) ?? null;
}
