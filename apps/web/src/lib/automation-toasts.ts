import type { AutomationMessageMeta } from '@animaos/sdk';

function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const MAX_TOASTS = 3;
export const TOAST_AUTO_DISMISS_MS = 8_000;

export type ToastKind = 'reminder' | 'report' | 'note';

export interface AutomationToast {
  id: string;
  kind: ToastKind;
  meta: AutomationMessageMeta;
  originSessionId?: string;
}

export function toastKind(meta: AutomationMessageMeta): ToastKind {
  if (meta.kind === 'automationNote') return 'note';
  return meta.reminder ? 'reminder' : 'report';
}

export function autoDismisses(toast: Pick<AutomationToast, 'kind'>): boolean {
  return toast.kind !== 'reminder';
}

export function makeToast(
  messageId: string,
  meta: AutomationMessageMeta,
): AutomationToast {
  return { id: messageId, kind: toastKind(meta), meta };
}

export function pushToast(
  toasts: readonly AutomationToast[],
  toast: AutomationToast,
): AutomationToast[] {
  if (toasts.some((item) => item.id === toast.id)) return [...toasts];
  const next = [toast, ...toasts];
  while (next.length > MAX_TOASTS) {
    let drop = -1;
    for (let index = next.length - 1; index > 0; index -= 1)
      if (autoDismisses(next[index])) {
        drop = index;
        break;
      }
    next.splice(drop < 0 ? next.length - 1 : drop, 1);
  }
  return next;
}

export function dismissToast(
  toasts: readonly AutomationToast[],
  id: string,
): AutomationToast[] {
  return toasts.filter((toast) => toast.id !== id);
}

export interface ChatAttention {
  viewingMainChat: boolean;
  atBottom: boolean;
  documentHidden: boolean;
}

export function shouldToast(attention: ChatAttention): boolean {
  return (
    attention.documentHidden ||
    !attention.viewingMainChat ||
    !attention.atBottom
  );
}

export interface ToastText {
  label: string | null;
  title: string;
  detail: string;
  action: 'Main chat' | 'Show' | 'Open';
}

export function toastText(toast: AutomationToast): ToastText {
  const { meta } = toast;
  const time = clock(meta.firedAtMs);
  if (meta.kind === 'automationNote')
    return {
      label: null,
      title: `${meta.automationName} · Discord`,
      detail: `${meta.destinationLabel} · ${time}`,
      action: meta.destinationSessionId ? 'Open' : 'Show',
    };
  if (meta.reminder)
    return {
      label: `Reminder · ${time}`,
      title: meta.automationName,
      detail: meta.body,
      action: 'Main chat',
    };
  return {
    label: null,
    title: meta.failed
      ? `${meta.automationName} did not finish`
      : `${meta.automationName} posted`,
    detail: `${toast.originSessionId ? 'In originating chat' : 'In main chat'} · ${time}`,
    action: 'Show',
  };
}

interface NotificationEnvironment {
  hidden: boolean;
  permission: string | undefined;
  create: (title: string, options: { body: string; tag: string }) => void;
}

function browserEnvironment(): NotificationEnvironment {
  return {
    hidden: typeof document !== 'undefined' && document.hidden,
    permission:
      typeof Notification === 'undefined' ? undefined : Notification.permission,
    create: (title, options) => {
      const notification = new Notification(title, options);
      notification.onclick = () => {
        window.focus();
        notification.close();
      };
    },
  };
}

// Why: permission is never requested here.
export function notifyToast(
  toast: AutomationToast,
  environment: NotificationEnvironment = browserEnvironment(),
): boolean {
  if (!environment.hidden || environment.permission !== 'granted') return false;
  const text = toastText(toast);
  try {
    environment.create(text.title, { body: text.detail, tag: toast.id });
    return true;
  } catch {
    return false;
  }
}
