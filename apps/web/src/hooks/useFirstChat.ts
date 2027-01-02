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

export interface FirstChatView {
  messages: readonly SessionMessage[];
  loaded: boolean;
  hasOlder: boolean;
  clearGeneration: number;
  runs: readonly LiveRun[];
}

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

function settle(
  chat: FirstChat,
  view: FirstChatView,
  ledgerAnswers: boolean,
): FirstChat | null {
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

export function useFirstChat({
  agentId,
  online,
  view,
  ledger,
}: {
  agentId: string | null;
  online: boolean;
  view: FirstChatView | null;
  ledger: Pick<SessionLedger, 'landed' | 'started' | 'refresh'>;
}) {
  const [{ closed, chats }, setStored] = useState(readFirstChats);
  const chat = (agentId && chats[agentId]) || null;
  const update = useCallback((id: string, next: FirstChat | null) => {
    saveFirstChat(id, next);
    setStored((current) => {
      const { [id]: _previous, ...rest } = current.chats;
      return { ...current, chats: next ? { ...rest, [id]: next } : rest };
    });
  }, []);

  const asked = useRef(new Set<string>());
  const [unanswered, setUnanswered] = useState<string | null>(null);
  // Why: only a read begun after this point can show that the greeting is gone.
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
        // Why: a lost connection proves nothing,
        // and a repeat returns the same run.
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
    greeting:
      stage === 'writing' || (stage === 'ask' && unanswered !== agentId),
    greeted: stage === 'greeted',
    closed,
    begin,
    forget,
    closeOffer,
  };
}
