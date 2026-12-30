import { useContext, useEffect, useState, type ReactNode } from 'react';
import { isTerminalRunStatus, type Automation } from '@animaos/sdk';

import { isActiveRun, type LiveRun } from '../../lib/session-events';
import {
  formatElapsed,
  hasWrittenInput,
  isWelcomeRun,
  liveToolSteps,
  RECOVERY_WORK_NOTICE,
  type PendingBubble,
  type ToolStep,
  type TranscriptActions,
} from '../../lib/transcript';
import type { ChatMessage } from '../../lib/types';
import { pixelOrb } from '../PixelArt';
import { ApprovalCard, ComposerApprovalId } from './ApprovalCard';
import { ApprovalRecord } from './ApprovalRecord';
import { DecidedApprovals, decidedForSteps } from '../../lib/decided-approvals';
import { AutomationNoticeCard } from './AutomationNoticeCard';
import { HelperCard } from './HelperCard';
import { PlanNoteCard } from './PlanCard';
import { ToolStepCard } from './ToolStepCard';
import { ChatExportDownload, chatExportResult } from './ChatExportDownload';
import { LookChangeNotice } from './LookChangeNotice';
import { CodingSessionCard } from '../coding/CodingSessionCard';
import { ChevronIcon } from '../icons';
import { formatTime } from '../ui-bits';
import { HaloOrb } from '../halo/HaloOrb';
import { orbPixel, useAgentOrbStyle } from '../../lib/orb-style-preferences';
import { useAppearancePreferences } from '../../lib/appearance-preferences';
import { workStatus } from '../../lib/work-status';
import { usePresenceSignals } from '../../lib/presence';
import { lookChangeResult } from '../../lib/owner-look';
import {
  mergeAcpSnapshots,
  parseCodingSession,
  type CodingSessionView,
} from '../../lib/coding-sessions';
import { AttachmentReferences } from '../attachments/AttachmentReferences';
import { messageAttachment } from '../../lib/attachments';
import {
  attachmentsForRun,
  EMPTY_RUN_ATTACHMENTS,
  type KnownRunAttachments,
} from '../../lib/run-attachments';

type RenderMessage = (message: ChatMessage, streaming?: boolean) => ReactNode;

function useElapsed(
  startedAtMs: number | null,
  finishedAtMs: number | null,
): number {
  const [now, setNow] = useState(() => Date.now());
  const running = startedAtMs !== null && finishedAtMs === null;
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [running]);
  if (startedAtMs === null) return 0;
  return Math.max(0, (finishedAtMs ?? now) - startedAtMs);
}

/**
 * Each card's key: its step and call id, which the daemon's live registry
 * keys cards by too, since a provider may reuse a call id in every step of
 * a run (the adapters' synthesized ids are unique within a response). A
 * pair seen again (a recovered result beside its call's card) takes its
 * occurrence, so no two cards share a key.
 */
function stepKeys(steps: readonly ToolStep[]): string[] {
  const seen = new Map<string, number>();
  return steps.map((step) => {
    const base = `${step.stepId ?? ''}\u0000${step.toolCallId}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}\u0000${count}`;
  });
}

interface SessionSnapshot {
  session: CodingSessionView;
  /** Where its latest snapshot is among the steps. */
  index: number;
  typed: number;
}

/** The latest snapshot of each app or coding-agent session the steps
 *  touched, in the order they first appear. */
function sessionSnapshots(steps: readonly ToolStep[]): SessionSnapshot[] {
  const byId = new Map<string, SessionSnapshot>();
  steps.forEach((step, index) => {
    if (step.status !== 'success') return;
    const parsed = parseCodingSession(step.result);
    if (!parsed) return;
    const key = `${parsed.kind}:${parsed.id}`;
    const known = byId.get(key);
    const session =
      parsed.kind === 'acp_session' && known?.session.kind === 'acp_session'
        ? mergeAcpSnapshots(known.session, parsed)
        : parsed;
    const typed = (known?.typed ?? 0) + (step.name === 'app_send' ? 1 : 0);
    byId.set(key, { session, index, typed });
  });
  // A later call on the same session that is still running (a prompt the
  // coding agent is working on, maybe waiting on an approval) outranks the
  // last finished snapshot's status.
  steps.forEach((step, index) => {
    if (step.status !== 'running') return;
    const kind = step.name.startsWith('acp_')
      ? 'acp_session'
      : step.name.startsWith('app_')
        ? 'app_session'
        : null;
    const id = /(?:^|,\s*)id:\s*([a-z]+-\d+)/.exec(step.argumentsPreview)?.[1];
    if (!kind || !id) return;
    const known = byId.get(`${kind}:${id}`);
    if (!known || known.index > index) return;
    const status = known.session.status;
    if (status === 'stopped' || status === 'exited') return;
    byId.set(`${kind}:${id}`, {
      ...known,
      session: { ...known.session, status: 'running' } as CodingSessionView,
    });
  });
  return [...byId.values()];
}

function typedNote(typed: number): string | undefined {
  if (typed === 0) return undefined;
  return `Typed ${typed} ${typed === 1 ? 'message' : 'messages'}`;
}

/** Who a turn of tool work belongs to: the turn's name line sits above
 *  its first activity, as it does above a reply. */
export interface TurnHead {
  name: string;
  time?: string;
}

/** Tool requests (spec §15.2): open while the run works, then
 *  collapsed to one "Worked for Ns · N steps" row. With Show work off, the
 *  steps stay hidden: one plain line while it works, then nothing but what
 *  the owner can act on (a plan, a session, an automation, a download). */
export function ToolBlock({
  steps,
  active,
  pendingApprovals,
  elapsedMs,
  actions,
  onStop,
  head,
}: {
  steps: readonly ToolStep[];
  active: boolean;
  /** The run may be waiting before its first approval request arrives. */
  pendingApprovals?: LiveRun['approvals'];
  elapsedMs?: number;
  actions?: TranscriptActions;
  /** Stops the run these steps belong to (a plan card's Stop). */
  onStop?: () => void;
  head?: TurnHead;
}) {
  const [open, setOpen] = useState(false);
  const [{ showWork }] = useAppearancePreferences();
  const orbStyle = useAgentOrbStyle(actions?.sessionAgentId ?? '');
  const count = steps.length;
  const total =
    elapsedMs ?? steps.reduce((sum, step) => sum + (step.durationMs ?? 0), 0);
  const stepCount = `${count} ${count === 1 ? 'step' : 'steps'}`;
  const awaitingApproval = pendingApprovals !== undefined;
  const activity = awaitingApproval ? 'Waiting for your OK' : 'Working';
  const decided = decidedForSteps(useContext(DecidedApprovals), steps);
  const title = active ? activity : `Worked for ${formatElapsed(total)}`;
  const meta = active
    ? count === 0
      ? formatElapsed(total)
      : `${stepCount} · ${formatElapsed(total)}`
    : stepCount;
  const label = `${title} · ${meta}`;
  const expanded = active || open;
  const keys = stepKeys(steps);
  const agentId = actions?.sessionAgentId;
  const snapshots = sessionSnapshots(steps);
  const pinned = new Set(snapshots.map((snapshot) => snapshot.index));
  // Spec §15.2: an automation the companion created stays visible with
  // Undo, even when the block is collapsed.
  const notices: Automation[] = [];
  for (const candidate of steps) {
    const automation = actions?.automationNotice?.(candidate) ?? null;
    if (automation && !notices.some((known) => known.id === automation.id))
      notices.push(automation);
  }
  // A plan the agent showed and started on its own (Free autonomy); one
  // waiting for the owner is an approval card instead.
  const plans = steps.flatMap((step, index) =>
    step.status === 'success' && step.plan
      ? [{ plan: step.plan, key: keys[index] }]
      : [],
  );
  // A download is the answer itself, not a trace of the work.
  const exports = showWork
    ? []
    : steps.flatMap((step, index) => {
        const exported =
          step.status === 'success'
            ? chatExportResult(step.name, step.result)
            : null;
        return exported ? [{ exported, key: keys[index] }] : [];
      });
  // The new look speaks for itself; its note and Undo are part of the work.
  const lookChanges = !showWork
    ? []
    : steps.flatMap((step, index) => {
        const change = lookChangeResult(step.name, step.status, step.result);
        return change ? [{ change, key: keys[index] }] : [];
      });
  const { waitingRunIds } = usePresenceSignals();
  const status = workStatus(steps, waitingRunIds);
  return (
    <div
      className="tool-block"
      data-active={active || undefined}
      data-simple={!showWork || undefined}
    >
      {head && (
        <div className="chat-agent-head">
          <span className="chat-agent-name">
            {pixelOrb}
            {head.name}
          </span>
          {head.time && <span className="chat-time">{head.time}</span>}
        </div>
      )}
      {plans.map(({ plan, key }) => (
        <PlanNoteCard
          key={key}
          plan={plan}
          working={active}
          onStop={active ? onStop : undefined}
        />
      ))}
      {decided.map((approval) => (
        <ApprovalRecord key={approval.id} approval={approval} />
      ))}
      {!showWork && active && !awaitingApproval && (
        <div className="tool-block-label tool-block-simple" aria-label={status}>
          <span className="tool-block-live" aria-hidden>
            <HaloOrb
              accent={orbStyle.color}
              energy={0.85}
              pixel={orbPixel(orbStyle.grain)}
            />
          </span>
          <span className="tool-block-title">{status}</span>
        </div>
      )}
      {exports.map(({ exported, key }) => (
        <ChatExportDownload key={key} {...exported} />
      ))}
      {showWork && (
        <div className="tool-block-card" data-open={expanded || undefined}>
          {active ? (
            <div className="tool-block-label" aria-label={label}>
              {!awaitingApproval && (
                <span className="tool-block-live" aria-hidden>
                  <HaloOrb
                    accent={orbStyle.color}
                    energy={0.85}
                    pixel={orbPixel(orbStyle.grain)}
                  />
                </span>
              )}
              <span className="tool-block-title">{title}</span>
              <span className="tool-block-meta">{meta}</span>
            </div>
          ) : (
            <button
              type="button"
              className="tool-block-toggle"
              aria-expanded={open}
              aria-label={label}
              onClick={() => setOpen((value) => !value)}
            >
              <ChevronIcon size={14} className="tool-block-chevron" />
              <span className="tool-block-title">{title}</span>
              <span className="tool-block-meta">{meta}</span>
            </button>
          )}
          {expanded && count > 0 && (
            <ul className="tool-block-steps">
              {steps.map((step, index) => (
                <li key={keys[index]}>
                  {step.helper ? (
                    <HelperCard
                      step={step}
                      target={actions?.helperSession?.(step) ?? null}
                      onOpen={actions?.onOpenSession}
                    />
                  ) : (
                    <ToolStepCard
                      step={step}
                      agentId={agentId}
                      pinned={pinned.has(index)}
                      awaitingApproval={pendingApprovals?.some(
                        (request) =>
                          request.toolCallId === step.toolCallId &&
                          request.tool === step.name,
                      )}
                    />
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {snapshots.map(({ session, typed, index }) => (
        // A newer snapshot mounts afresh: a local Stop or Cancel no longer
        // stands in for what the daemon reported.
        <CodingSessionCard
          key={`${session.kind}:${session.id}:${keys[index]}`}
          session={session}
          agentId={agentId}
          active={active}
          footer={typedNote(typed)}
        />
      ))}
      {notices.map((automation) => (
        <AutomationNoticeCard
          key={automation.id}
          automation={automation}
          onUndo={actions?.onUndoAutomation}
        />
      ))}
      {lookChanges.map(({ change, key }) => (
        <LookChangeNotice key={key} change={change} />
      ))}
    </div>
  );
}

/** A run not yet in the session's history (spec §15.2): a queued message,
 *  the reply in progress, or a finished one waiting for its messages. */
export function RunActivity({
  live,
  agentName,
  actions,
  renderMessage,
  knownAttachments = EMPTY_RUN_ATTACHMENTS,
}: {
  live: LiveRun;
  agentName: string;
  actions?: TranscriptActions;
  renderMessage: RenderMessage;
  knownAttachments?: KnownRunAttachments;
}) {
  const { run } = live;
  const attachments = attachmentsForRun(knownAttachments, run);
  const unknownIds = run.input.attachmentIds.filter(
    (id) => !attachments.some((item) => item.id === id),
  );
  // Nothing of the owner's waits in a queued greeting: it is already work.
  const queuedGreeting = run.status === 'queued' && isWelcomeRun(run);
  const active = isActiveRun(run) || queuedGreeting;
  const awaitingApproval =
    active && (run.status === 'awaiting_approval' || live.approvals.length > 0);
  const inBox = useContext(ComposerApprovalId);
  // The message box is asking: the chat need not say so as well.
  const askedInBox = live.approvals.some((approval) => approval.id === inBox);
  const [{ showWork }] = useAppearancePreferences();
  const elapsed = useElapsed(
    run.startedAtMs,
    isTerminalRunStatus(run.status)
      ? (run.finishedAtMs ?? run.startedAtMs)
      : null,
  );
  const input = run.recoveryOf ? (
    <p className="model-note">{RECOVERY_WORK_NOTICE}</p>
  ) : hasWrittenInput(run) ? (
    renderMessage({
      id: `${run.id}:input`,
      role: 'User',
      content: {
        text: run.input.text,
        ...(attachments.length
          ? { attachments: attachments.map(messageAttachment) }
          : {}),
      },
      created_at_ms: run.createdAtMs,
    })
  ) : null;

  if (run.status === 'queued' && !queuedGreeting) {
    return (
      <div className="run-queued">
        {input}
        <AttachmentReferences ids={unknownIds} />
        {/* Simple view: a waiting message is just the message. */}
        {showWork && (
          <div className="run-queued-meta">
            <span>{run.plan ? 'Queued · Plan' : 'Queued'}</span>
            {/* Steering takes text only; a message with files or a skill
             *  waits its turn. */}
            {actions?.onSteerQueued &&
              !run.outcome &&
              !run.plan &&
              run.input.text.trim() !== '' &&
              run.input.attachmentIds.length === 0 &&
              !run.input.skill &&
              !run.input.readOnly && (
                <button
                  type="button"
                  className="studio-tool-button"
                  title="Add this to the reply in progress"
                  onClick={() => actions.onSteerQueued?.(run)}
                >
                  Steer
                </button>
              )}
            {actions?.onCancelQueued && (
              <button
                type="button"
                className="studio-tool-button"
                onClick={() => actions.onCancelQueued?.(run)}
              >
                Cancel
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  const steps = liveToolSteps(live);
  const at = run.startedAtMs ?? run.createdAtMs;
  return (
    <section
      className="run-activity"
      aria-label={active ? `${agentName} is replying` : `${agentName}’s reply`}
    >
      {input}
      <AttachmentReferences ids={unknownIds} />
      {live.steers.map((steer) => (
        <div key={steer.messageId}>
          {renderMessage({
            id: steer.messageId,
            role: 'User',
            content: {
              text: steer.text,
              metadata: { steer: true },
              ...(steer.attachments ? { attachments: steer.attachments } : {}),
            },
            created_at_ms: at,
          })}
        </div>
      ))}
      {(active || steps.length > 0) && (
        <ToolBlock
          steps={steps}
          active={active}
          pendingApprovals={awaitingApproval ? live.approvals : undefined}
          elapsedMs={active ? elapsed : undefined}
          actions={actions}
          head={{ name: agentName, time: formatTime(at) }}
          onStop={
            active && actions?.onStopRun
              ? () => actions.onStopRun?.(run)
              : undefined
          }
        />
      )}
      {/* The status region stays mounted and only its text changes, so a
       *  screen reader announces the phase when it starts (S3b-E). */}
      <div role="status">
        {awaitingApproval && (
          <p className={showWork || askedInBox ? 'sr-only' : 'run-phase'}>
            Waiting for your OK
          </p>
        )}
        {!awaitingApproval && live.phase === 'compacting' && (
          <p className="run-phase">Compacting earlier messages…</p>
        )}
      </div>
      {live.approvals.map((approval) => (
        <ApprovalCard
          key={approval.id}
          inline
          approval={approval}
          onDecide={actions?.onDecideApproval}
          canPersist={approval.agentId === actions?.companionAgentId}
        />
      ))}
      {live.steps
        .filter((step) => step.text)
        .map((step) => (
          <div key={step.stepId}>
            {renderMessage(
              {
                id: step.stepId,
                role: 'Assistant',
                content: {
                  text: step.textOffset > 0 ? `…${step.text}` : step.text,
                },
                created_at_ms: at,
              },
              active && step === live.steps.at(-1),
            )}
          </div>
        ))}
    </section>
  );
}

const PENDING_LABELS: Record<PendingBubble['status'], string> = {
  sending: 'Sending…',
  retrying: 'Not delivered yet · retrying…',
  steering: 'Joining the reply in progress…',
};

/** A message on its way to the daemon (spec §15.5). */
export function PendingMessage({
  pending,
  onCancel,
  renderMessage,
}: {
  pending: PendingBubble;
  /** Offered until the daemon accepts it: a steer it took is not (S3b-I). */
  onCancel?: (key: string) => void;
  renderMessage: RenderMessage;
}) {
  const [{ showWork }] = useAppearancePreferences();
  // Simple view says nothing while a message is on its way; a send that
  // keeps failing still tells the owner.
  const quiet = !showWork && pending.status !== 'retrying';
  return (
    <div className="pending-message" data-status={pending.status}>
      {renderMessage({
        id: `pending:${pending.key}`,
        role: 'User',
        content: {
          text: pending.text,
          ...(pending.attachments ? { attachments: pending.attachments } : {}),
        },
        created_at_ms: pending.createdAtMs,
      })}
      {!quiet && (
        <p className="pending-message-label">
          {PENDING_LABELS[pending.status]}
          {onCancel && pending.status !== 'steering' ? (
            <>
              {' '}
              <button
                type="button"
                className="studio-tool-button"
                aria-label="Cancel sending"
                onClick={() => onCancel(pending.key)}
              >
                Cancel
              </button>
            </>
          ) : null}
        </p>
      )}
    </div>
  );
}
