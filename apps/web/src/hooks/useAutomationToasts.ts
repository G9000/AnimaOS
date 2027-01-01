import { useCallback, useEffect, useRef, useState } from 'react';
import { automationMessageMeta, type AgentEvent } from '@animaos/sdk';

import {
  dismissToast,
  makeToast,
  notifyToast,
  pushToast,
  shouldToast,
  type AutomationToast,
  type ChatAttention,
} from '../lib/automation-toasts';
import { daemon } from '../lib/daemon-api';
import { useAgentEvents } from './useAgentEvents';
import { useLatest } from './useLatest';
import { useRenderScope } from './useRenderScope';

// Why: a read can race the announcement of the message it looks for.
export const TOAST_READ_RETRY_MS: readonly number[] = [0, 400, 1_200];
const NEWEST_MESSAGES = 20;

export interface AutomationToastsOptions {
  agentId: string | null;
  mainSessionId: string | null;
  enabled: boolean;
  attention: (sessionId: string) => ChatAttention;
  notify?: (toast: AutomationToast) => void;
}

export function useAutomationToasts({
  agentId,
  mainSessionId,
  enabled,
  attention,
  notify = notifyToast,
}: AutomationToastsOptions) {
  const [toasts, setToasts] = useState<AutomationToast[]>([]);
  const latestRef = useLatest({
    agentId,
    mainSessionId,
    enabled,
    attention,
    notify,
  });
  const scope = useRenderScope(agentId, mainSessionId);
  const [previousScope, setPreviousScope] = useState(scope);
  if (previousScope !== scope) {
    setPreviousScope(scope);
    setToasts([]);
  }
  const seen = useRef(new Set<string>());
  const timers = useRef(new Set<number>());

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending) window.clearTimeout(timer);
      pending.clear();
    };
  }, []);
  useEffect(() => {
    seen.current.clear();
  }, [agentId, mainSessionId]);

  const announce = useCallback(
    function announceMessage(agent: string, session: string, messageId: string, attempt = 0) {
      const initialMain = latestRef.current.mainSessionId;
      if (!latestRef.current.enabled || latestRef.current.agentId !== agent) return;
      void daemon
        .sessionMessages(agent, session, { limit: NEWEST_MESSAGES })
        .then((page) => page.messages.find((item) => item.id === messageId))
        .catch(() => undefined)
        .then((message) => {
          const current = latestRef.current;
          if (!current.enabled || current.agentId !== agent || current.mainSessionId !== initialMain)
            return;
          if (!message) {
            const wait = TOAST_READ_RETRY_MS[attempt + 1];
            if (wait === undefined) return;
            const timer = window.setTimeout(() => {
              timers.current.delete(timer);
              announceMessage(agent, session, messageId, attempt + 1);
            }, wait);
            timers.current.add(timer);
            return;
          }
          const meta = automationMessageMeta(message);
          if (!meta || seen.current.has(message.id)) return;
          const goalReport = meta.kind === 'automation' && Boolean(meta.goalId);
          if (session !== current.mainSessionId && !goalReport) return;
          seen.current.add(message.id);
          if (!shouldToast(current.attention(session))) return;
          const toast = makeToast(message.id, meta);
          if (goalReport) toast.originSessionId = session;
          setToasts((existing) => pushToast(existing, toast));
          current.notify(toast);
        });
    },
    [latestRef],
  );

  const onEvent = useCallback(
    (event: AgentEvent) => {
      if (event.type !== 'message.created' || event.role !== 'assistant')
        return;
      const {
        agentId: agent,
        mainSessionId: session,
        enabled: on,
      } = latestRef.current;
      if (!on || event.agentId !== agent || !event.sessionId) return;
      // Why: ordinary run messages are not automation
      // posts, and older streams may omit runId.
      if ((event.runId || event.sessionId !== session) && !event.messageId.startsWith('automation:'))
        return;
      announce(event.agentId, event.sessionId, event.messageId);
    },
    [announce, latestRef],
  );
  useAgentEvents(agentId, onEvent);

  const dismiss = useCallback(
    (id: string) => setToasts((existing) => dismissToast(existing, id)),
    [],
  );
  return { toasts, dismiss };
}
