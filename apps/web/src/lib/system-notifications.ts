import { useSyncExternalStore } from 'react';

export type NotificationPermissionState =
  | 'unsupported'
  | 'default'
  | 'granted'
  | 'denied';

function currentPermission(): NotificationPermissionState {
  if (typeof Notification === 'undefined') return 'unsupported';
  return Notification.permission;
}

const permissionWatchers = new Set<() => void>();

// Why: the owner can change permission from the browser while the page is open.
function watchPermission(notify: () => void) {
  let status: PermissionStatus | null = null;
  let watching = true;
  navigator.permissions
    ?.query({ name: 'notifications' })
    .then((result) => {
      if (!watching) return;
      status = result;
      result.addEventListener('change', notify);
    })
    .catch(() => undefined);
  window.addEventListener('focus', notify);
  permissionWatchers.add(notify);
  return () => {
    watching = false;
    status?.removeEventListener('change', notify);
    window.removeEventListener('focus', notify);
    permissionWatchers.delete(notify);
  };
}

async function requestPermission() {
  if (typeof Notification === 'undefined') return;
  await Notification.requestPermission().catch(() => undefined);
  for (const notify of permissionWatchers) notify();
}

export function useNotificationPermission() {
  const permission = useSyncExternalStore(watchPermission, currentPermission);
  return { permission, request: requestPermission };
}

export function showSystemNotification(
  title: string,
  options: { body: string; tag: string },
): boolean {
  if (currentPermission() !== 'granted') return false;
  try {
    const notification = new Notification(title, options);
    notification.onclick = () => {
      window.focus();
      notification.close();
    };
    return true;
  } catch {
    return false;
  }
}
