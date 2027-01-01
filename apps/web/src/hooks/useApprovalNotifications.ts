import { useEffect, useRef } from 'react';
import type { Approval } from '@animaos/sdk';
import { showSystemNotification } from '../lib/system-notifications';

export function useApprovalNotifications(
  approvals: readonly Approval[],
  agentName: (agentId: string) => string,
  notify: typeof showSystemNotification = showSystemNotification,
) {
  const seen = useRef(new Set<string>());
  useEffect(() => {
    for (const approval of approvals) {
      if (seen.current.has(approval.id)) continue;
      seen.current.add(approval.id);
      if (typeof document === 'undefined' || !document.hidden) continue;
      notify(`${agentName(approval.agentId)} needs your approval`, {
        body: `Wants to use ${approval.tool}. Open anima to allow or deny it.`,
        tag: `approval:${approval.id}`,
      });
    }
  }, [approvals, agentName, notify]);
}
