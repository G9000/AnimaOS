import type { DaemonSnapshot } from './daemon-api';

const STORAGE_KEY = 'anima.firstChat';

/** A small optional step offered under a new agent's greeting. */
export type FirstChatOffer = 'autostart' | 'telegram' | 'profile';

/** The owner is settled in: the offers end with this message of theirs. */
export const FIRST_CHAT_TURNS = 3;

/** A new agent's first chat, kept from its creation until it is under way:
 *  the greeting is still to be asked for, being written, or there. */
export interface FirstChat {
  stage: 'ask' | 'writing' | 'greeted';
  runId?: string;
}

interface Stored {
  /** Offers dismissed or taken, for every agent of this owner. */
  closed: FirstChatOffer[];
  /** By agent id. Only a creation in this console adds one, so older chats
   *  and owners who upgrade never have an entry. */
  chats: Record<string, FirstChat>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readFirstChats(): Stored {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(STORAGE_KEY) ?? 'null',
    );
    if (!isRecord(value)) return { closed: [], chats: {} };
    const chats: Stored['chats'] = {};
    for (const [id, chat] of Object.entries(
      isRecord(value.chats) ? value.chats : {},
    ))
      if (
        isRecord(chat) &&
        (chat.stage === 'ask' ||
          chat.stage === 'writing' ||
          chat.stage === 'greeted')
      )
        chats[id] = {
          stage: chat.stage,
          ...(typeof chat.runId === 'string' ? { runId: chat.runId } : {}),
        };
    return {
      closed: Array.isArray(value.closed)
        ? value.closed.filter(
            (item): item is FirstChatOffer =>
              item === 'autostart' || item === 'telegram' || item === 'profile',
          )
        : [],
      chats,
    };
  } catch {
    return { closed: [], chats: {} };
  }
}

function save(stored: Stored): void {
  try {
    if (stored.closed.length === 0 && Object.keys(stored.chats).length === 0)
      localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
  } catch {
    /* Storage can be unavailable in private windows; this page still works. */
  }
}

/** Changes one agent's first chat; null ends it. */
export function saveFirstChat(agentId: string, chat: FirstChat | null): void {
  const { closed, chats } = readFirstChats();
  const { [agentId]: _previous, ...rest } = chats;
  save({ closed, chats: chat ? { ...rest, [agentId]: chat } : rest });
}

export function closeFirstChatOffer(offer: FirstChatOffer): void {
  const { closed, chats } = readFirstChats();
  if (!closed.includes(offer)) save({ closed: [...closed, offer], chats });
}

/**
 * Whether setup just made this agent, rather than bringing back a saved one.
 * Setup always saves the permission choice with a new agent; the daemon
 * rebuilds a saved workspace's agents from `anima.yaml` without one. Their
 * creation time says nothing: a rebuilt agent gets a fresh one.
 */
export function isNewAgent(snapshot: DaemonSnapshot): boolean {
  return (
    snapshot.messageCount === 0 &&
    snapshot.state.config.permissionMode !== undefined
  );
}
