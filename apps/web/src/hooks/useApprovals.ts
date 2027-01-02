import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DaemonHttpError,
  type Approval,
  type ApprovalMatcher,
  type ApprovalPolicy,
  type ApprovalRule,
  type ApprovalTool,
} from '@animaos/sdk';

import { COMPANION_UNREACHABLE } from '../lib/approvals';
import { daemon } from '../lib/daemon-api';
import { pendingApprovals, type LiveState } from '../lib/session-events';
import { useResetOnChange } from './useResetOnChange';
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

type ErrorSource = 'pending' | 'decided' | 'settings' | 'action';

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
  const [readPending, setReadPending] = useState<Approval[]>([]);
  const [decided, setDecided] = useState<Approval[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [policy, setPolicy] = useState<ApprovalPolicy | null>(null);
  const [rules, setRules] = useState<ApprovalRule[]>([]);
  const [tools, setTools] = useState<ApprovalTool[]>([]);
  // Why: one failed read must not hide the
  // others or be cleared by their success.
  const [errors, setErrors] = useState<Record<ErrorSource, string | null>>({
    pending: null,
    decided: null,
    settings: null,
    action: null,
  });
  const setError = useCallback(
    (source: ErrorSource, value: string | null) =>
      setErrors((current) =>
        current[source] === value ? current : { ...current, [source]: value },
      ),
    [],
  );
  const [reads, setReads] = useState(0);
  const refresh = useCallback(() => setReads((value) => value + 1), []);
  const pendingKey = Object.keys(streamApprovals).sort().join('\u0000');
  useResetOnChange([agentId, policyRevision], () => {
    setPolicy(null);
    setRules([]);
    setTools([]);
  });
  const loadMore = useRef<AbortController | null>(null);

  useEffect(() => () => loadMore.current?.abort(), []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    loadMore.current?.abort();
    void daemon.listApprovals({ status: 'decided', agentId, signal }).then(
      (page) => {
        if (signal.aborted) return;
        setDecided(page.approvals);
        setCursor(page.nextCursor);
        setError('decided', null);
      },
      (caught: unknown) => {
        if (!signal.aborted) setError('decided', message(caught));
      },
    );
    return () => controller.abort();
  }, [agentId, reads, pendingKey, epoch, setError]);

  useEffect(() => {
    if (streamOpen) return;
    const controller = new AbortController();
    const { signal } = controller;
    void daemon.listApprovals({ status: 'pending', agentId, signal }).then(
      (page) => {
        if (signal.aborted) return;
        setReadPending(page.approvals);
        setError('pending', null);
      },
      (caught: unknown) => {
        if (!signal.aborted) setError('pending', message(caught));
      },
    );
    return () => controller.abort();
  }, [agentId, streamOpen, reads, epoch, setError]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void Promise.all([
      daemon.approvalPolicy(agentId, { signal }),
      daemon.approvalRules(agentId, { signal }),
    ]).then(
      ([nextPolicy, nextRules]) => {
        if (signal.aborted) return;
        setPolicy(nextPolicy);
        setRules(nextRules.rules);
        setTools(nextRules.tools);
        setError('settings', null);
      },
      (caught: unknown) => {
        if (!signal.aborted) setError('settings', message(caught));
      },
    );
    return () => controller.abort();
  }, [agentId, reads, policyRevision, setError]);

  const pending = useMemo(
    () => (streamOpen ? pendingApprovals(streamApprovals) : readPending),
    [streamOpen, streamApprovals, readPending],
  );

  const loadMoreDecided = useCallback(() => {
    if (!cursor) return;
    loadMore.current?.abort();
    const controller = new AbortController();
    loadMore.current = controller;
    const { signal } = controller;
    void daemon
      .listApprovals({ status: 'decided', agentId, cursor, signal })
      .then(
        (page) => {
          if (signal.aborted) return;
          setDecided((current) => [
            ...current,
            ...page.approvals.filter(
              (approval) => !current.some((known) => known.id === approval.id),
            ),
          ]);
          setCursor(page.nextCursor);
        },
        (caught: unknown) => {
          if (!signal.aborted) setError('action', message(caught));
        },
      );
  }, [agentId, cursor, setError]);

  const addRule = useCallback(
    async (tool: string, matcher: ApprovalMatcher) => {
      try {
        const rule = await daemon.addApprovalRule(agentId, { tool, matcher });
        setRules((current) =>
          current.some((known) => known.id === rule.id)
            ? current
            : [...current, rule],
        );
        setError('action', null);
        return true;
      } catch (caught) {
        setError('action', message(caught));
        return false;
      }
    },
    [agentId, setError],
  );

  const removeRule = useCallback(
    async (rule: ApprovalRule) => {
      try {
        await daemon.removeApprovalRule(agentId, rule.id);
        setRules((current) => current.filter((known) => known.id !== rule.id));
        setError('action', null);
      } catch (caught) {
        setError('action', message(caught));
      }
    },
    [agentId, setError],
  );

  return {
    pending,
    decided,
    hasMoreDecided: cursor !== null,
    loadMoreDecided,
    policy,
    rules,
    tools,
    error: Object.values(errors).find((value) => value !== null) ?? null,
    addRule,
    removeRule,
    refresh,
  };
}
