import { useEffect, useMemo, useRef, useState } from 'react';
import type { Automation, AutomationResend, Run, Session } from '@animaos/sdk';

import {
  decideApproval as sendApprovalDecision,
  type ApprovalDecide,
} from '../lib/approvals';
import { automationNoticeFor } from '../lib/automations';
import type { LiveState } from '../lib/session-events';
import type {
  HelperTarget,
  ToolStep,
  TranscriptActions,
} from '../lib/transcript';

export function helperSessionTarget(
  step: ToolStep,
  liveRuns: LiveState['runs'],
  sessions: readonly Session[],
): HelperTarget | null {
  return helperSessionFromChildren(
    step,
    Object.values(liveRuns).map((item) => item.run),
    sessions,
  );
}

function helperSessionFromChildren(
  step: ToolStep,
  children: readonly Pick<Run, 'parentRunId' | 'agentId' | 'sessionId'>[],
  sessions: readonly Session[],
): HelperTarget | null {
  const helperAgentId = step.helper?.agentId;
  if (!helperAgentId || !step.runId) return null;
  const child = children.find(
    (run) => run.parentRunId === step.runId && run.agentId === helperAgentId,
  );
  if (child) return { agentId: child.agentId, sessionId: child.sessionId };
  const session = sessions.find(
    (item) => item.agentId === helperAgentId && item.parentRunId === step.runId,
  );
  return session ? { agentId: session.agentId, sessionId: session.id } : null;
}

export interface TranscriptActionOptions {
  session: Session | null;
  resendable: boolean;
  liveRuns: LiveState['runs'];
  sessions: readonly Session[];
  stopRun: (run: Run) => void;
  steerQueued?: (run: Run) => void;
  cancelPending: (key: string) => void;
  sendAgain: (run: Run) => boolean;
  compact: (session: Session) => void;
  compacting: boolean;
  openSession: (target: HelperTarget) => void;
  decideApproval?: ApprovalDecide;
  companionId?: string | null;
  automations?: readonly Automation[];
  undoAutomation?: (automation: Automation) => Promise<boolean>;
  editAutomation?: (automation: Automation) => void;
  automationsLoaded?: boolean;
  online?: boolean;
  completeAutomation?: (automation: Automation) => Promise<boolean>;
  resendAutomation?: (
    automation: Automation,
    input: AutomationResend,
  ) => Promise<boolean>;
  snoozeAutomation?: (
    automation: Automation,
    minutes: number,
  ) => Promise<boolean>;
  openSessionAt?: (sessionId: string, messageId?: string) => void;
}

const NO_AUTOMATIONS: readonly Automation[] = [];

export function useTranscriptActions({
  session,
  resendable,
  liveRuns,
  sessions,
  stopRun,
  steerQueued,
  cancelPending,
  sendAgain,
  compact,
  compacting,
  openSession,
  decideApproval,
  companionId,
  automations = NO_AUTOMATIONS,
  undoAutomation,
  editAutomation,
  automationsLoaded = false,
  online = true,
  completeAutomation,
  snoozeAutomation,
  resendAutomation,
  openSessionAt,
}: TranscriptActionOptions): TranscriptActions {
  const latest = {
    stopRun,
    steerQueued,
    cancelPending,
    sendAgain,
    compact,
    openSession,
    decideApproval,
    undoAutomation,
    completeAutomation,
    snoozeAutomation,
    openSessionAt,
  };
  const latestRef = useRef(latest);
  useEffect(() => {
    latestRef.current = latest;
  });
  const [resent, setResent] = useState<ReadonlySet<string>>(() => new Set());
  const resentRef = useRef(resent);
  const cancellable = session?.capabilities.stop === true;
  const steerable = cancellable && steerQueued !== undefined;
  const canResend = resendable && session?.capabilities.send === true;
  const compactable = session?.capabilities.compact ? session : null;
  const canUndo = undoAutomation !== undefined;
  const canAnswerReminders =
    completeAutomation !== undefined && snoozeAutomation !== undefined;
  const sessionAgentId = session?.agentId;
  // Why: progress must not rebuild every
  // transcript action; only a new target should.
  const helperSignature = JSON.stringify(
    Object.values(liveRuns)
      .filter(({ run }) => run.parentRunId)
      .map(({ run }) => ({
        parentRunId: run.parentRunId,
        agentId: run.agentId,
        sessionId: run.sessionId,
      })),
  );
  const helperChildren = useMemo<
    Pick<Run, 'parentRunId' | 'agentId' | 'sessionId'>[]
  >(() => JSON.parse(helperSignature), [helperSignature]);
  return useMemo<TranscriptActions>(
    () => ({
      ...(cancellable
        ? {
            onCancelQueued: (run: Run) => latestRef.current.stopRun(run),
            onStopRun: (run: Run) => latestRef.current.stopRun(run),
          }
        : {}),
      ...(steerable
        ? {
            onSteerQueued: (run: Run) => latestRef.current.steerQueued?.(run),
          }
        : {}),
      onCancelPending: (key) => latestRef.current.cancelPending(key),
      ...(canResend
        ? {
            onSendAgain: (run: Run) => {
              if (resentRef.current.has(run.id)) return;
              if (!latestRef.current.sendAgain(run)) return;
              resentRef.current = new Set(resentRef.current).add(run.id);
              setResent(resentRef.current);
            },
          }
        : {}),
      resentRunIds: resent,
      ...(compactable
        ? {
            onCompact: () => latestRef.current.compact(compactable),
            compacting,
          }
        : {}),
      helperSession: (step) =>
        helperSessionFromChildren(step, helperChildren, sessions),
      onOpenSession: (target) => latestRef.current.openSession(target),
      onDecideApproval: (approval, input) =>
        (latestRef.current.decideApproval ?? sendApprovalDecision)(
          approval,
          input,
        ),
      automationNotice: (step: ToolStep) =>
        automationNoticeFor(step, automations),
      ...(canUndo
        ? {
            onUndoAutomation: (automation: Automation) =>
              latestRef.current.undoAutomation?.(automation) ??
              Promise.resolve(false),
          }
        : {}),
      ...(canAnswerReminders
        ? {
            automationCards: {
              automations,
              loaded: automationsLoaded,
              online,
              onEditAutomation: editAutomation,
              onResend: resendAutomation,
              onDone: (automation: Automation) =>
                latestRef.current.completeAutomation?.(automation) ??
                Promise.resolve(false),
              onSnooze: (automation: Automation, minutes: number) =>
                latestRef.current.snoozeAutomation?.(automation, minutes) ??
                Promise.resolve(false),
              onOpenSession: (sessionId: string, messageId?: string) =>
                latestRef.current.openSessionAt?.(sessionId, messageId),
            },
          }
        : {}),
      ...(companionId ? { companionAgentId: companionId } : {}),
      ...(sessionAgentId ? { sessionAgentId } : {}),
    }),
    [
      cancellable,
      steerable,
      canResend,
      compactable,
      sessions,
      helperChildren,
      resent,
      compacting,
      companionId,
      sessionAgentId,
      automations,
      editAutomation,
      resendAutomation,
      canUndo,
      canAnswerReminders,
      automationsLoaded,
      online,
    ],
  );
}
