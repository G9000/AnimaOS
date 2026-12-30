import { createContext, useMemo, useSyncExternalStore } from 'react';

export const DEFAULT_REPLY_PREFERENCES = {
  math: true,
  diagrams: true,
  wrapCode: false,
  lineNumbers: false,
};

export type ReplyPreferences = typeof DEFAULT_REPLY_PREFERENCES;
export const ReplyDisplay = createContext(DEFAULT_REPLY_PREFERENCES);

const key = 'anima.replyDisplay';
const listeners = new Set<() => void>();
let temporary: string | undefined;
let cached: string | null = null;

function readStored() {
  if (temporary !== undefined) return temporary;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function parse(raw: string | null): ReplyPreferences {
  if (!raw) return DEFAULT_REPLY_PREFERENCES;
  try {
    const stored = JSON.parse(raw);
    const preferences = { ...DEFAULT_REPLY_PREFERENCES };
    for (const name of Object.keys(preferences) as (keyof ReplyPreferences)[]) {
      if (typeof stored?.[name] === 'boolean') preferences[name] = stored[name];
    }
    return preferences;
  } catch {
    return DEFAULT_REPLY_PREFERENCES;
  }
}

export function saveReplyPreferences(patch: Partial<ReplyPreferences>) {
  const next = JSON.stringify({ ...parse(readStored()), ...patch });
  try {
    localStorage.setItem(key, next);
    temporary = undefined;
  } catch {
    temporary = next;
  }
  publish(next);
}

function snapshot() {
  return listeners.size ? cached : readStored();
}

function publish(raw: string | null) {
  if (raw === cached) return;
  cached = raw;
  for (const update of listeners) update();
}

function onStorage(event: StorageEvent) {
  if (event.key !== key && event.key !== null) return;
  temporary = undefined;
  publish(readStored());
}

function subscribe(update: () => void) {
  if (!listeners.size) {
    cached = readStored();
    window.addEventListener('storage', onStorage);
  }
  listeners.add(update);
  return () => {
    listeners.delete(update);
    if (!listeners.size) window.removeEventListener('storage', onStorage);
  };
}

export function useReplyPreferences() {
  const raw = useSyncExternalStore(subscribe, snapshot, () => null);
  return useMemo(() => parse(raw), [raw]);
}
