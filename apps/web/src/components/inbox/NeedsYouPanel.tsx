import { useState } from 'react';
import { Button } from '@ui-sdk/react/button';
import type {
  ApprovalDecision,
  LearningDecision,
  LearningProposal,
  LearningReview,
} from '@animaos/sdk';

import type { ApprovalDecide } from '../../lib/approvals';
import type { HashPage } from '../../lib/hash-route';
import {
  coreEditLine,
  proposalKind,
  proposalSkillName,
} from '../../lib/learning';
import {
  approvalHeadline,
  type DoneAction,
  type NeedsYouItem,
} from '../../lib/needs-you';
import { PLAN_TOOL } from '../../lib/plan';
import { XIcon } from '../icons';
import { SectionTabs } from '../SectionTabs';
import { ApprovalCard } from '../sessions/ApprovalCard';

export type DoneToday =
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'ready'; actions: readonly DoneAction[] };

const KIND_LABEL: Record<Exclude<NeedsYouItem['kind'], 'review'>, string> = {
  approve: 'Approve',
  pair: 'Approve',
  fix: 'Fix',
};

const FULL_REVIEW = new Map([
  ['desktop_observe', 'Read a desktop window'],
  ['desktop_act', 'Interact with a desktop window'],
  ['bash', 'Run a command'],
  ['bg_start', 'Start a background command'],
  ['app_start', 'Start an app'],
  ['acp_start', 'Start an external agent'],
  ['acp_execute', 'Run an external agent’s command'],
]);

const LESSON_LABEL = {
  skill: 'New skill',
  memory: 'Memory',
  advice: 'Suggestion',
} as const;

const kindLabel = (item: NeedsYouItem) =>
  item.kind === 'review'
    ? LESSON_LABEL[proposalKind(item.proposal)]
    : KIND_LABEL[item.kind];

function timeAgo(ms: number, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - ms) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(ms).toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
  });
}

function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** The "Needs you" inbox: everything waiting on the owner in one place, and
 *  what the agent did today. Decisions here are the same ones the chat and
 *  Settings offer. */
export function NeedsYouPanel({
  items,
  agentName,
  decideApproval,
  approvePairing,
  openSession,
  openPage,
  decideLesson,
  done,
  onShowDone,
  onClose,
}: {
  items: readonly NeedsYouItem[];
  agentName: string;
  decideApproval: ApprovalDecide;
  approvePairing: (connectorId: string, chatId: string) => Promise<unknown>;
  openSession: (agentId: string, sessionId: string) => void;
  openPage: (page: HashPage, section?: string) => void;
  decideLesson: (
    review: LearningReview,
    proposal: LearningProposal,
    decision: LearningDecision,
  ) => Promise<string | null>;
  done: DoneToday;
  onShowDone: () => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<'needs' | 'done'>('needs');
  const [reviewId, setReviewId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const run = async (id: string, action: () => Promise<string | null>) => {
    setBusy(id);
    setErrors(({ [id]: _, ...rest }) => rest);
    const error = await action();
    setBusy(null);
    if (error) setErrors((current) => ({ ...current, [id]: error }));
  };

  const decide = (
    item: NeedsYouItem & { kind: 'approve' },
    decision: ApprovalDecision,
  ) => run(item.id, () => decideApproval(item.approval, { decision }));

  const go = (action: () => void) => {
    action();
    onClose();
  };

  const doneCount = done.state === 'ready' ? done.actions.length : null;

  return (
    <div className="needs-you-panel">
      <SectionTabs
        label="Inbox"
        items={[
          { id: 'needs', label: `Needs you · ${items.length}` },
          {
            id: 'done',
            label:
              doneCount === null ? 'Done today' : `Done today · ${doneCount}`,
          },
        ]}
        value={tab}
        onChange={(next) => {
          setTab(next);
          if (next === 'done') onShowDone();
        }}
        actions={
          <button
            type="button"
            className="studio-tool-button"
            aria-label="Close inbox"
            onClick={onClose}
          >
            <XIcon />
          </button>
        }
      >
        {tab === 'needs' ? (
          items.length === 0 ? (
            <p className="needs-you-empty">
              Nothing needs you right now. {agentName} will put anything that
              does here, and on Telegram if it’s connected.
            </p>
          ) : (
            <ul className="needs-you-list" aria-label="Waiting for you">
              {items.map((item) => {
                const key =
                  item.kind === 'approve' && FULL_REVIEW.has(item.approval.tool)
                    ? `${item.id}:${item.approval.revision}`
                    : null;
                const expanded = key !== null && key === reviewId;
                return (
                  <li
                    key={item.id}
                    className="needs-you-item"
                    data-kind={item.kind}
                    data-agent-hidden={item.kind === 'approve' || undefined}
                  >
                    <div className="needs-you-meta">
                      <span className="needs-you-kind">{kindLabel(item)}</span>
                      <span>{timeAgo(item.atMs)}</span>
                    </div>
                    {item.kind === 'approve' &&
                    item.approval.tool === PLAN_TOOL ? (
                      <ApprovalCard
                        key={item.approval.revision}
                        approval={item.approval}
                        onDecide={decideApproval}
                      />
                    ) : (
                      <ItemBody item={item} />
                    )}
                    <div className="needs-you-actions">
                      {item.kind === 'approve' &&
                        item.approval.tool !== PLAN_TOOL &&
                        !key && (
                          <>
                            <button
                              type="button"
                              className="needs-you-primary"
                              disabled={busy === item.id}
                              onClick={() => void decide(item, 'allow_once')}
                            >
                              Allow once
                            </button>
                            <button
                              type="button"
                              disabled={busy === item.id}
                              onClick={() => void decide(item, 'deny')}
                            >
                              Deny
                            </button>
                          </>
                        )}
                      {key && (
                        <Button
                          className="needs-you-primary"
                          aria-expanded={expanded}
                          onClick={() => setReviewId(expanded ? null : key)}
                        >
                          {expanded ? 'Hide request' : 'Review request'}
                        </Button>
                      )}
                      {item.kind === 'approve' && (
                        <Button
                          onClick={() =>
                            go(() =>
                              openSession(
                                item.approval.agentId,
                                item.approval.sessionId,
                              ),
                            )
                          }
                        >
                          Open chat
                        </Button>
                      )}
                      {item.kind === 'pair' && (
                        <>
                          <button
                            type="button"
                            className="needs-you-primary"
                            disabled={busy === item.id}
                            onClick={() =>
                              void run(item.id, async () =>
                                (await approvePairing(
                                  item.connector.id,
                                  item.chatId,
                                ))
                                  ? null
                                  : 'Could not approve the chat. Try again from Connections.',
                              )
                            }
                          >
                            Approve chat
                          </button>
                          <button
                            type="button"
                            onClick={() => go(() => openPage('connections'))}
                          >
                            Open Connections
                          </button>
                        </>
                      )}
                      {item.kind === 'fix' && (
                        <button
                          type="button"
                          className="needs-you-primary"
                          onClick={() => go(() => openPage('connections'))}
                        >
                          Open Connections
                        </button>
                      )}
                      {item.kind === 'review' &&
                        (proposalKind(item.proposal) === 'skill' ? (
                          <button
                            type="button"
                            className="needs-you-primary"
                            onClick={() =>
                              go(() => openPage('models', 'skills'))
                            }
                          >
                            Look at it
                          </button>
                        ) : (
                          <LessonActions
                            memory={item.proposal.coreEdit != null}
                            disabled={busy === item.id}
                            decide={(decision) =>
                              void run(item.id, () =>
                                decideLesson(
                                  item.review,
                                  item.proposal,
                                  decision,
                                ),
                              )
                            }
                          />
                        ))}
                    </div>
                    {expanded && item.kind === 'approve' && (
                      <ApprovalCard
                        key={key}
                        currentRunOnly
                        approval={item.approval}
                        onDecide={decideApproval}
                      />
                    )}
                    {errors[item.id] && (
                      <p className="needs-you-error" role="alert">
                        {errors[item.id]}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )
        ) : done.state === 'loading' ? (
          <p className="needs-you-empty" role="status">
            Reading today’s activity…
          </p>
        ) : done.state === 'error' ? (
          <p className="needs-you-error" role="alert">
            {done.message}
          </p>
        ) : done.actions.length === 0 ? (
          <p className="needs-you-empty">
            {agentName} hasn’t changed anything today. Reads and searches aren’t
            listed.
          </p>
        ) : (
          <ul className="needs-you-list" aria-label="Done today">
            {done.actions.map((action) => (
              <li
                key={action.id}
                className="needs-you-done"
                data-failed={action.failed || undefined}
              >
                <div className="needs-you-done-text">
                  <strong>
                    {action.title}
                    {action.failed && (
                      <span className="needs-you-failed"> · didn’t work</span>
                    )}
                  </strong>
                  {action.detail && <span>{action.detail}</span>}
                </div>
                <time dateTime={new Date(action.atMs).toISOString()}>
                  {clock(action.atMs)}
                </time>
              </li>
            ))}
          </ul>
        )}
      </SectionTabs>
      <div className="needs-you-foot">
        <span>
          {tab === 'needs'
            ? 'Approvals here are the same ones shown in the chat.'
            : 'Everything the agent changed today. Reads and searches are left out.'}
        </span>
      </div>
    </div>
  );
}

/** A memory edit is saved or not; advice is only read. */
function LessonActions({
  memory,
  disabled,
  decide,
}: {
  memory: boolean;
  disabled: boolean;
  decide: (decision: LearningDecision) => void;
}) {
  return (
    <>
      <button
        type="button"
        className="needs-you-primary"
        disabled={disabled}
        onClick={() => decide('acknowledged')}
      >
        {memory ? 'Remember it' : 'Got it'}
      </button>
      <button
        type="button"
        disabled={disabled}
        onClick={() => decide('dismissed')}
      >
        {memory ? 'Don’t' : 'Dismiss'}
      </button>
    </>
  );
}

function ItemBody({ item }: { item: NeedsYouItem }) {
  if (item.kind === 'approve') {
    const review = FULL_REVIEW.get(item.approval.tool);
    if (review) return <strong className="needs-you-title">{review}</strong>;
    const { title, detail } = approvalHeadline(item.approval);
    return (
      <>
        <strong className="needs-you-title">{title}</strong>
        <span className="needs-you-detail">{detail}</span>
      </>
    );
  }
  if (item.kind === 'pair')
    return (
      <>
        <strong className="needs-you-title">
          {item.chatName} wants to talk on Telegram
        </strong>
        <span className="needs-you-detail">
          Approve it only if it’s you or a group you trust.
        </span>
      </>
    );
  if (item.kind === 'fix')
    return (
      <>
        <strong className="needs-you-title">{item.title}</strong>
        <span className="needs-you-detail">{item.detail}</span>
      </>
    );
  const { proposal } = item;
  const kind = proposalKind(proposal);
  if (kind === 'skill')
    return (
      <>
        <strong className="needs-you-title">
          {proposalSkillName(proposal) ?? 'Something it learned to do'}
        </strong>
        <span className="needs-you-detail">
          It isn’t used until you keep it.
        </span>
      </>
    );
  return (
    <>
      <strong className="needs-you-title">
        {proposal.coreEdit
          ? coreEditLine(proposal.coreEdit)
          : proposal.suggestion}
      </strong>
      <span className="needs-you-detail">{proposal.observation}</span>
    </>
  );
}
