import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DaemonHttpError,
  DaemonTooOldError,
  isTerminalRunStatus,
  type SessionMessage,
} from '@animaos/sdk';

import { daemon } from '../lib/daemon-api';
import {
  FIRST_CHAT_TURNS,
  closeFirstChatOffer,
  readFirstChats,
  saveFirstChat,
  type FirstChat,
  type FirstChatOffer,
} from '../lib/first-chat';
import type { LiveRun } from '../lib/session-events';
import { isOwnerWritten } from '../lib/transcript';
import type { SessionLedger } from './useSessionRuns';

/** The selected agent's main chat as the page shows it. */
export interface FirstChatView {
  messages: readonly SessionMessage[];
  /** The newest page of messages has been read. */
  loaded: boolean;
  hasOlder: boolean;
  clearGeneration: number;
  runs: readonly LiveRun[];
}

/** Owner messages in the chat, with the ones a run still holds. */
function ownerTurns({ messages, runs }: FirstChatView): number {
  const written = messages.filter(
    (message) => message.role === 'user' && message.metadata.steer !== true,
  );
  const saved = new Set(written.map((message) => message.metadata.runId));
  return (
    written.length +
    runs.filter(
      ({ run }) =>
        !isTerminalRunStatus(run.status) &&
        isOwnerWritten(run) &&
        !saved.has(run.id),
    ).length
  );
}

/** What the open chat says about the first chat: unchanged (`chat` itself),
 *  greeted, or null once it is over. */
function settle(
  chat: FirstChat,
  view: FirstChatView,
  ledgerAnswers: boolean,
): FirstChat | null {
  // A cleared chat starts again as an ordinary one.
  if (view.clearGeneration > 0) return null;
  const first = view.loaded ? view.messages[0] : undefined;
  if (first) {
    if (
      view.hasOlder ||
      first.role !== 'assistant' ||
      ownerTurns(view) >= FIRST_CHAT_TURNS
    )
      return null;
    return chat.stage === 'greeted' ? chat : { stage: 'greeted' };
  }
  if (chat.stage !== 'writing') return chat;
  const run = view.runs.find((item) => item.run.id === chat.runId)?.run;
  if (run)
    return isTerminalRunStatus(run.status) && run.status !== 'completed'
      ? null
      : chat;
  return ledgerAnswers ? null : chat;
}

/**
 * A new agent's first chat: asks for its greeting once, says while it is
 * being written, and says while the offers under it still fit. It survives a
 * reload. Any failure ends in the ordinary empty chat, without another try.
 */
export function useFirstChat({
  agentId,
  online,
  view,
  ledger,
}: {
  agentId: string | null;
  online: boolean;
  /** Null while another conversation, or an old message, is open. */
  view: FirstChatView | null;
  ledger: Pick<SessionLedger, 'landed' | 'started' | 'refresh'>;
}) {
  const [{ closed, chats }, setStored] = useState(readFirstChats);
  const chat = (agentId && chats[agentId]) || null;
  // Storage is a copy: without it this page still keeps the first chat.
  const update = useCallback((id: string, next: FirstChat | null) => {
    saveFirstChat(id, next);
    setStored((current) => {
      const { [id]: _previous, ...rest } = current.chats;
      return { ...current, chats: next ? { ...rest, [id]: next } : rest };
    });
  }, []);

  const asked = useRef(new Set<string>());
  // Asked without an answer; a reload may ask again.
  const [unanswered, setUnanswered] = useState<string | null>(null);
  // The ledger reads begun when the daemon answered: only a later one can
  // show that the greeting is gone.
  const answeredAt = useRef(0);
  const { refresh, started } = ledger;
  const stage = chat?.stage;
  useEffect(() => {
    if (!agentId || !online || stage !== 'ask' || asked.current.has(agentId))
      return;
    asked.current.add(agentId);
    daemon.welcomeAgent(agentId).then(
      (answer) => {
        answeredAt.current = started();
        update(
          agentId,
          answer.status === 'started'
            ? { stage: 'writing', runId: answer.runId }
            : { stage: 'greeted' },
        );
        void refresh();
      },
      (caught: unknown) => {
        // A lost connection (a reload cuts it too) says nothing about the
        // greeting, and the daemon answers a repeat with the same run.
        if (
          caught instanceof DaemonHttpError ||
          caught instanceof DaemonTooOldError
        )
          update(agentId, null);
        else setUnanswered(agentId);
      },
    );
  }, [agentId, online, stage, refresh, started, update]);

  const { landed } = ledger;
  useEffect(() => {
    if (!agentId || !chat || !view) return;
    const next = settle(
      chat,
      view,
      landed !== null && landed > answeredAt.current,
    );
    // The view moves with the daemon's own reads and events.
    // eslint-disable-next-line react/set-state-in-effect
    if (next !== chat) update(agentId, next);
  }, [agentId, chat, view, landed, update]);

  const begin = useCallback(
    (id: string) => update(id, { stage: 'ask' }),
    [update],
  );
  const forget = useCallback((id: string) => update(id, null), [update]);
  const closeOffer = useCallback((offer: FirstChatOffer) => {
    closeFirstChatOffer(offer);
    setStored((current) =>
      current.closed.includes(offer)
        ? current
        : { ...current, closed: [...current.closed, offer] },
    );
  }, []);

  return {
    /** The greeting is on its way and nothing of it is saved yet. */
    greeting:
      stage === 'writing' || (stage === 'ask' && unanswered !== agentId),
    /** The greeting is there and the chat is still young. */
    greeted: stage === 'greeted',
    closed,
    begin,
    forget,
    closeOffer,
  };
}
