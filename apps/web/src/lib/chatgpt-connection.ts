import { createDaemonClient, type ChatGptStatus } from '@animaos/sdk';
import { ownerFetch } from './owner-fetch';

const client = createDaemonClient({ baseUrl: '', fetch: ownerFetch }).chatgpt;
const POLL_MS = 3000;

type ChatGptAction = 'status' | 'login' | 'cancel' | 'disconnect';

interface Listeners {
  changed: () => void;
  accountChanged: (accountId: string | null) => void | Promise<void>;
  modelScopeChanged: (pending: boolean) => void;
}

export function createChatGptConnection() {
  let state = {
    status: null as ChatGptStatus | null,
    error: null as string | null,
    busy: true,
  };
  let listeners: Listeners | undefined;
  let generation = 0;
  let connected: boolean | null = null;
  let account: string | null = null;
  let timer: number | undefined;

  const publish = (change: Partial<typeof state>) => {
    state = { ...state, ...change };
    listeners?.changed();
  };
  const accept = (
    next: ChatGptStatus,
    foreground: boolean,
    isCurrent: () => boolean,
  ) => {
    const changed = connected !== next.connected || account !== next.accountId;
    publish({ status: next });
    if (changed && (connected !== null || next.connected))
      void Promise.resolve(listeners?.accountChanged(next.accountId)).catch(
        () => {
          if (isCurrent())
            publish({
              error:
                'Account updated, but the provider catalog could not refresh. Retry the provider catalog.',
            });
        },
      );
    if (!foreground && changed) listeners?.modelScopeChanged(false);
    connected = next.connected;
    account = next.accountId;
  };
  const request = async (action: ChatGptAction, foreground: boolean) => {
    const version = ++generation;
    const isCurrent = () => version === generation;
    window.clearTimeout(timer);
    if (foreground) listeners?.modelScopeChanged(true);
    try {
      const next = await client[action]();
      if (!isCurrent()) return;
      accept(next, foreground, isCurrent);
    } catch (cause) {
      if (!isCurrent()) return;
      publish({
        error:
          cause instanceof Error
            ? cause.message
            : 'Unable to update ChatGPT connection.',
      });
    }
    if (foreground) listeners?.modelScopeChanged(false);
    publish({ busy: false });
    const login = state.status?.login;
    const remaining = login ? login.expiresAtMs - Date.now() : 0;
    if (remaining <= 0) return;
    timer = window.setTimeout(
      () => {
        publish({ error: null });
        void request('status', false);
      },
      Math.min(POLL_MS, remaining),
    );
  };

  return {
    get: () => state,
    request(action: ChatGptAction) {
      publish({ busy: true, error: null });
      void request(action, true);
    },
    subscribe(next: Listeners) {
      listeners = next;
      void request('status', true);
      return () => {
        generation += 1;
        window.clearTimeout(timer);
        listeners = undefined;
      };
    },
  };
}
