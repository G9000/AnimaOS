import { useState } from 'react';
import type {
  Run,
  Session,
  SessionQueuedRunPatch,
  SessionReviseInput,
} from '@animaos/sdk';
import type { ChatMessage } from '../../lib/types';
import { ghostBtnCls } from '../ui-bits';
import { PhosphorIcon } from '../PhosphorIcon';
import { isOwnerWritten } from '../../lib/transcript';
import { useAppearancePreferences } from '../../lib/appearance-preferences';

export interface ConversationControlProps {
  session: Session;
  messages: readonly ChatMessage[];
  runs: readonly Run[];
  enabled: boolean;
  revising?: boolean;
  onRevise?: (
    mode: SessionReviseInput['mode'],
    throughMessageId?: string,
  ) => void;
  onOpenSource?: (sessionId: string) => void;
  onQueuePatch?: (run: Run, patch: SessionQueuedRunPatch) => Promise<boolean>;
  onCancel?: (run: Run) => void;
}

/** Native mutations stay scoped to an ordinary web conversation. */
const isOwnChat = (session: Session) =>
  session.kind === 'chat' &&
  ['web', 'api'].includes(session.origin) &&
  !session.parentRunId &&
  session.capabilities.send;

/** Ways to take a chat back or further, in its options. */
export function ConversationRevisions({
  session,
  messages,
  runs,
  enabled,
  revising,
  onRevise,
  onOpenSource,
}: Omit<ConversationControlProps, 'onQueuePatch' | 'onCancel'>) {
  const [boundary, setBoundary] = useState('');
  const blocked =
    !enabled ||
    revising ||
    session.activeRuns > 0 ||
    runs.some((run) =>
      ['queued', 'running', 'awaiting_approval'].includes(run.status),
    );
  if (!isOwnChat(session)) return null;
  return (
    <>
      {session.parentSessionId && onOpenSource && (
        <button
          type="button"
          className={ghostBtnCls}
          onClick={() => onOpenSource(session.parentSessionId!)}
        >
          <PhosphorIcon name="return" />
          Open original chat
        </button>
      )}
      {onRevise && (
        <details
          onToggle={(event) => {
            const section = event.currentTarget;
            if (section.open) section.scrollIntoView?.({ block: 'nearest' });
          }}
        >
          <summary className="cursor-pointer">
            <PhosphorIcon name="workflow" />
            {revising ? 'Opening revision…' : 'Branch, undo or retry'}
            <PhosphorIcon name="down" className="chat-options-chevron" />
          </summary>
          <div className="chat-revisions">
            <p>
              Revisions keep the original chat and cannot reverse completed
              actions. Retry opens a draft for review.
            </p>
            <label>
              Branch through
              <select
                aria-label="Branch through message"
                value={boundary}
                onChange={(event) => setBoundary(event.target.value)}
                className="field"
              >
                <option value="">Latest message</option>
                {messages
                  .filter(
                    (message) =>
                      message.role === 'User' || message.role === 'Assistant',
                  )
                  .map((message) => (
                    <option key={message.id} value={message.id}>
                      {message.role}: {message.content.text.slice(0, 70)}
                    </option>
                  ))}
              </select>
            </label>
            <button
              type="button"
              className={ghostBtnCls}
              disabled={blocked}
              onClick={() =>
                onRevise('branch', ...(boundary ? [boundary] : []))
              }
            >
              <PhosphorIcon name="workflow" />
              Branch chat
            </button>
            <button
              type="button"
              className={ghostBtnCls}
              disabled={blocked}
              onClick={() => onRevise('undo')}
            >
              <PhosphorIcon name="undo" />
              Undo latest exchange
            </button>
            <button
              type="button"
              className={ghostBtnCls}
              disabled={blocked}
              onClick={() => onRevise('retry')}
            >
              <PhosphorIcon name="again" />
              Retry latest prompt
            </button>
            {blocked && (
              <p>
                Wait for active and queued work to finish before opening a
                revision.
              </p>
            )}
          </div>
        </details>
      )}
    </>
  );
}

/** Messages waiting their turn, above the conversation. */
export function ConversationControls({
  session,
  runs,
  enabled,
  onQueuePatch,
  onCancel,
}: Omit<ConversationControlProps, 'messages'>) {
  const [editing, setEditing] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [{ showWork }] = useAppearancePreferences();
  const waiting = runs
    .filter(
      (run) =>
        run.status === 'queued' &&
        !run.input.readOnly &&
        run.startedAtMs === null &&
        !run.stop &&
        run.agentId === session.agentId &&
        run.sessionId === session.id &&
        ['web', 'api'].includes(run.source) &&
        isOwnerWritten(run) &&
        !run.parentRunId &&
        !run.helperCompletion,
    )
    .sort(
      (left, right) =>
        (left.queueOrder ?? left.createdAtMs) -
        (right.queueOrder ?? right.createdAtMs),
    );
  if (!isOwnChat(session)) return null;
  const patch = async (run: Run, input: SessionQueuedRunPatch) => {
    if (!onQueuePatch || busy || (run.outcome && input.text !== undefined))
      return;
    setBusy(run.id);
    try {
      if (await onQueuePatch(run, input)) setEditing(null);
    } finally {
      setBusy(null);
    }
  };
  // Simple view: every message waits a moment before its reply starts, so
  // the queue editor would only flash past.
  if (!showWork || waiting.length === 0 || !onQueuePatch) return null;
  return (
    <div
      className="space-y-2 px-4 py-2 text-xs text-ink-3"
      aria-label="Chat controls"
    >
      <details open>
        <summary>Waiting messages ({waiting.length})</summary>
        <ol className="max-h-48 space-y-2 overflow-y-auto pt-2">
          {waiting.map((run, index) => (
            <li key={run.id} className="rounded border border-line p-2">
              {run.plan && <strong>Plan · Review before changes</strong>}
              {editing === run.id && !run.outcome ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void patch(run, { text });
                  }}
                >
                  <textarea
                    aria-label={`Edit waiting message ${index + 1}`}
                    value={text}
                    maxLength={200000}
                    onChange={(event) => setText(event.target.value)}
                    className="w-full rounded border border-line bg-surface p-2"
                  />
                  <button
                    type="submit"
                    className={ghostBtnCls}
                    disabled={!enabled || Boolean(busy) || !text.trim()}
                  >
                    Save waiting message
                  </button>
                  <button
                    type="button"
                    className={ghostBtnCls}
                    onClick={() => setEditing(null)}
                  >
                    Discard edit
                  </button>
                </form>
              ) : (
                <>
                  <p className="whitespace-pre-wrap">
                    {index + 1} · {run.input.text || 'Attached files'}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {run.outcome ? (
                      <span className="self-center text-xs text-ink-3">
                        Cancel and resend to change this message or its checks.
                      </span>
                    ) : (
                      <button
                        type="button"
                        className={ghostBtnCls}
                        disabled={!enabled || Boolean(busy)}
                        aria-label={`Edit queued message ${index + 1}`}
                        onClick={() => {
                          setEditing(run.id);
                          setText(run.input.text);
                        }}
                      >
                        Edit
                      </button>
                    )}
                    <button
                      type="button"
                      className={ghostBtnCls}
                      disabled={!enabled || Boolean(busy) || index === 0}
                      aria-label={`Move queued message ${index + 1} up`}
                      onClick={() =>
                        void patch(run, {
                          beforeRunId: waiting[index - 1].id,
                        })
                      }
                    >
                      Move up
                    </button>
                    <button
                      type="button"
                      className={ghostBtnCls}
                      disabled={
                        !enabled ||
                        Boolean(busy) ||
                        index === waiting.length - 1
                      }
                      aria-label={`Move queued message ${index + 1} down`}
                      onClick={() =>
                        void patch(run, {
                          beforeRunId: waiting[index + 2]?.id ?? null,
                        })
                      }
                    >
                      Move down
                    </button>
                    {onCancel && (
                      <button
                        type="button"
                        className={ghostBtnCls}
                        disabled={!enabled || Boolean(busy)}
                        onClick={() => onCancel(run)}
                      >
                        Cancel waiting message
                      </button>
                    )}
                  </div>
                </>
              )}
            </li>
          ))}
        </ol>
      </details>
    </div>
  );
}
