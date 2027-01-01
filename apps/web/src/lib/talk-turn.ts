import { isTerminalRunStatus } from '@animaos/sdk';
import type { LiveRun } from './session-events';
import type { ChatMessage } from './types';

export interface TalkReceipt {
  key: string;
  runId: string | null;
}

export const maxLiveTasks = 3;

export function recordTalkReceipt(
  receipts: readonly TalkReceipt[],
  receipt: TalkReceipt,
): TalkReceipt[] {
  return [
    receipt,
    ...receipts.filter((item) => item.key !== receipt.key),
  ].slice(0, maxLiveTasks);
}

export interface TalkChat {
  receipts: readonly TalkReceipt[];
  epoch: number;
  model?: string;
  provider?: string;
  send(key: string, text: string, mode?: 'live'): boolean;
}

export interface TalkHistory {
  agentId: string;
  sessionId: string;
  runs: readonly LiveRun[];
  messages: readonly ChatMessage[];
  receipts: readonly TalkReceipt[];
}

export function needsTalkApproval(history: TalkHistory) {
  return history.runs.some(
    ({ run, approvals }) =>
      run.status === 'awaiting_approval' || approvals.length > 0,
  );
}

export interface SpokenTurn {
  key: string;
  text: string;
}

/** A replayed correction may no longer carry a pending steer marker.
 * Require its message in history unless it has its own run. */
export function savedTalkReply(
  { agentId, sessionId, runs, messages, receipts }: TalkHistory,
  turn: SpokenTurn,
): ChatMessage | 'failed' | 'waiting' {
  const accepted = receipts.find(({ key }) => key === turn.key);
  if (accepted?.runId === null) return 'failed';
  const direct = runs.find(({ run }) => run.idempotencyKey === turn.key);
  const target = direct ?? runs.find(({ run }) => run.id === accepted?.runId);
  if (!target) return 'waiting';
  const { run } = target;
  if (
    run.agentId !== agentId ||
    run.sessionId !== sessionId ||
    run.source !== 'web' ||
    run.parentRunId ||
    (direct && run.input.text !== turn.text)
  )
    return 'failed';
  if (!isTerminalRunStatus(run.status)) return 'waiting';
  const sent = direct
    ? -1
    : messages.findIndex(
        (entry) =>
          entry.role === 'User' &&
          entry.content.metadata?.clientRequestId === turn.key,
      );
  if (!direct && sent < 0) return 'waiting';
  if (run.status !== 'completed' || !run.replyMessageId) return 'failed';
  const reply = messages.findIndex((entry) => entry.id === run.replyMessageId);
  if (reply <= sent) return 'waiting';
  const message = messages[reply];
  return message.role === 'Assistant' &&
    message.content.text.trim() &&
    !message.content.metadata?.hidden &&
    (!message.roomId || message.roomId === sessionId)
    ? message
    : 'failed';
}

function words(text: string) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
    .trim();
}

export function talkIntent(text: string, interrupting: boolean, echo: string) {
  const heard = words(text);
  if (
    !heard ||
    /^(?:u+h+|u+m+|h+m+|m+|m+ h+m+|uh huh|ah+|silence|music|applause|background noise)$/.test(
      heard,
    )
  )
    return 'ignore';
  if (echo && heard.length >= 5) {
    const spoken = words(echo);
    if (
      (' ' + spoken + ' ').includes(' ' + heard + ' ') ||
      (!heard.includes(' ') &&
        /\p{Script=Han}/u.test(heard) &&
        spoken.includes(heard))
    )
      return 'ignore';
  }
  if (/^(?:end talk|end voice chat|exit talk mode|stop listening)$/.test(heard))
    return 'end';
  if (interrupting && /^(?:yeah|okay|ok|right|got it|i see)$/.test(heard))
    return 'ignore';
  if (
    interrupting &&
    /^(?:(?:please )?stop(?: it| talking| speaking)?|quiet)$/.test(heard)
  )
    return 'skip';
  return 'send';
}

/** Wait a little longer on an unfinished clause, even if Whisper added a period. */
export function unfinishedThought(text: string): boolean {
  return (
    /(?:[,，、…—-]|\.{3})\s*$/.test(text) ||
    /(?:^| )(?:and|but|because|or|then|so that|if|like|i want to|can you|could you|i was|um+|uh+|dan|atau|sebab|kalau|tapi|saya nak|boleh tak)$/.test(
      words(text),
    )
  );
}
