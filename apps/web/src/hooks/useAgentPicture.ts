import { useCallback, useSyncExternalStore } from 'react';
import { forgetPictureBody } from '../components/character/character-picture';
import { consoleSessionToken } from '../lib/console-session';
import { ownerApiKeyHeaders } from '../lib/owner-api-key';
import { fetchDaemonImage } from './useDaemonImage';

const CHANGED = 'agent-avatar-changed';

export function refreshAgentAvatar(id: string) {
  window.dispatchEvent(new CustomEvent(CHANGED, { detail: id }));
}

interface Picture {
  agentId: string;
  src: string | null;
  request: AbortController | null;
  listeners: Set<() => void>;
}

/** An agent shows in several places at once; they share one download. */
const pictures = new Map<string, Picture>();

function show(picture: Picture, src: string | null) {
  const before = picture.src;
  if (before === src) return;
  picture.src = src;
  for (const listener of picture.listeners) listener();
  if (!before) return;
  URL.revokeObjectURL(before);
  forgetPictureBody(before);
}

async function load(picture: Picture, revision: number) {
  picture.request?.abort();
  const request = new AbortController();
  picture.request = request;
  let blob: Blob | null = null;
  try {
    blob = await fetchDaemonImage(
      `/api/agents/${encodeURIComponent(picture.agentId)}/avatar?v=${revision}`,
      request.signal,
    );
  } catch {
    // No picture was saved, or it cannot be read: the character shows.
  }
  if (!request.signal.aborted)
    show(picture, blob ? URL.createObjectURL(blob) : null);
}

function onChanged(event: Event) {
  const id = (event as CustomEvent<string>).detail;
  for (const picture of pictures.values())
    if (picture.agentId === id) void load(picture, Date.now());
}

function hold(key: string, agentId: string, listener: () => void) {
  let picture = pictures.get(key);
  if (!picture) {
    if (!pictures.size) window.addEventListener(CHANGED, onChanged);
    picture = { agentId, src: null, request: null, listeners: new Set() };
    pictures.set(key, picture);
    void load(picture, 0);
  }
  const held = picture;
  held.listeners.add(listener);
  return () => {
    held.listeners.delete(listener);
    if (held.listeners.size) return;
    held.request?.abort();
    pictures.delete(key);
    show(held, null);
    if (!pictures.size) window.removeEventListener(CHANGED, onChanged);
  };
}

/** Stops showing a picture that turned out to be unreadable. */
export function dropAgentPicture(src: string) {
  for (const picture of pictures.values())
    if (picture.src === src) show(picture, null);
}

/** The picture the owner saved for an agent, as an object URL. */
export function useAgentPicture(agentId: string | null): string | null {
  const ownerKey = ownerApiKeyHeaders()['x-api-key'];
  const sessionToken = consoleSessionToken();
  const key =
    agentId && (ownerKey || sessionToken)
      ? JSON.stringify([agentId, ownerKey, sessionToken])
      : null;
  const subscribe = useCallback(
    (listener: () => void) =>
      key && agentId ? hold(key, agentId, listener) : () => undefined,
    [key, agentId],
  );
  return useSyncExternalStore(
    subscribe,
    () => (key && pictures.get(key)?.src) || null,
  );
}
