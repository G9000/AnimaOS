import { useCallback, useMemo, useRef, useState } from 'react';
import {
  DaemonHttpError,
  type Approval,
  type ApprovalMatcher,
  type ApprovalPolicy,
  type ApprovalRule,
  type ApprovalTool,
} from '@animaos/sdk';

import { useRenderScope } from './useRenderScope';
import { useResource } from './useResource';
import { COMPANION_UNREACHABLE } from '../lib/approvals';
import { daemon } from '../lib/daemon-api';
import { pendingApprovals, type LiveState } from '../lib/session-events';
export interface ApprovalsOptions {
  agentId: string;
  streamApprovals: LiveState['approvals'];
  streamOpen: boolean;
  epoch: number;
  policyRevision?: number;
}

export interface ApprovalsView {
  pending: Approval[];
  decided: Approval[];
  hasMoreDecided: boolean;
  loadMoreDecided: () => void;
  policy: ApprovalPolicy | null;
  rules: ApprovalRule[];
  tools: ApprovalTool[];
  error: string | null;
  addRule: (tool: string, matcher: ApprovalMatcher) => Promise<boolean>;
  removeRule: (rule: ApprovalRule) => Promise<void>;
  refresh: () => void;
}

const NONE: Approval[] = [];
const NO_RULES: ApprovalRule[] = [];
const NO_TOOLS: ApprovalTool[] = [];

function message(error: unknown): string {
  return error instanceof DaemonHttpError
    ? error.message
    : COMPANION_UNREACHABLE;
}

export function useApprovals({
  agentId,
  streamApprovals,
  streamOpen,
  epoch,
  policyRevision = 0,
}: ApprovalsOptions): ApprovalsView {
  const readDecided = useCallback(
    (signal: AbortSignal) =>
      daemon.listApprovals({ status: 'decided', agentId, signal }),
    [agentId],
  );
  const readPending = useCallback(
    (signal: AbortSignal) =>
      daemon.listApprovals({ status: 'pending', agentId, signal }),
    [agentId],
  );
  const readSettings = useCallback(
    async (signal: AbortSignal) => {
      void policyRevision;
      const [policy, { rules, tools }] = await Promise.all([
        daemon.approvalPolicy(agentId, { signal }),
        daemon.approvalRules(agentId, { signal }),
      ]);
      return { policy, rules, tools };
    },
    [agentId, policyRevision],
  );
  const pendingKey = Object.keys(streamApprovals).sort().join('\u0000');
  const decidedRead = useResource(readDecided, {
    version: useRenderScope(pendingKey, epoch),
  });
  const pendingRead = useResource(readPending, {
    enabled: !streamOpen,
    version: epoch,
  });
  const settingsRead = useResource(readSettings);
  const [actionError, setActionError] = useState<string | null>(null);
  const cursor = decidedRead.data?.nextCursor ?? null;
  // Why: one failed read must not hide the
  // others or be cleared by their success.
  const failure = [pendingRead, decidedRead, settingsRead].find(
    ({ error }) => error !== undefined,
  );

  const refreshDecided = decidedRead.refresh;
  const refreshPending = pendingRead.refresh;
  const refreshSettings = settingsRead.refresh;
  const refresh = useCallback(() => {
    void refreshDecided();
    void refreshPending();
    void refreshSettings();
  }, [refreshDecided, refreshPending, refreshSettings]);

  const pending = useMemo(
    () =>
      streamOpen
        ? pendingApprovals(streamApprovals)
        : (pendingRead.data?.approvals ?? NONE),
    [streamOpen, streamApprovals, pendingRead.data],
  );

  const loadingMore = useRef<AbortSignal | null>(null);
  const { setData: setDecided, signal: decidedSignal } = decidedRead;
  const loadMoreDecided = useCallback(() => {
    const signal = decidedSignal();
    if (!cursor || !signal || loadingMore.current === signal) return;
    loadingMore.current = signal;
    void daemon
      .listApprovals({ status: 'decided', agentId, cursor, signal })
      .then(
        (page) => {
          if (signal.aborted) return;
          setDecided((current) => ({
            nextCursor: page.nextCursor,
            approvals: [
              ...(current?.approvals ?? []),
              ...page.approvals.filter(
                (approval) =>
                  !current?.approvals.some((known) => known.id === approval.id),
              ),
            ],
          }));
        },
        (caught: unknown) => {
          if (!signal.aborted) setActionError(message(caught));
        },
      )
      .finally(() => {
        if (loadingMore.current === signal) loadingMore.current = null;
      });
  }, [agentId, cursor, decidedSignal, setDecided]);
  const setSettings = settingsRead.setData;

  const addRule = useCallback(
    async (tool: string, matcher: ApprovalMatcher) => {
      try {
        const rule = await daemon.addApprovalRule(agentId, { tool, matcher });
        setSettings(
          (current) =>
            current && {
              ...current,
              rules: current.rules.some((known) => known.id === rule.id)
                ? current.rules
                : [...current.rules, rule],
            },
        );
        setActionError(null);
        return true;
      } catch (caught) {
        setActionError(message(caught));
        return false;
      }
    },
    [agentId, setSettings],
  );

  const removeRule = useCallback(
    async (rule: ApprovalRule) => {
      try {
        await daemon.removeApprovalRule(agentId, rule.id);
        setSettings(
          (current) =>
            current && {
              ...current,
              rules: current.rules.filter((known) => known.id !== rule.id),
            },
        );
        setActionError(null);
      } catch (caught) {
        setActionError(message(caught));
      }
    },
    [agentId, setSettings],
  );

  return {
    pending,
    decided: decidedRead.data?.approvals ?? NONE,
    hasMoreDecided: cursor !== null,
    loadMoreDecided,
    policy: settingsRead.data?.policy ?? null,
    rules: settingsRead.data?.rules ?? NO_RULES,
    tools: settingsRead.data?.tools ?? NO_TOOLS,
    error: failure ? message(failure.error) : actionError,
    addRule,
    removeRule,
    refresh,
  };
}
