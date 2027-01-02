import { useCallback, useEffect, useState } from 'react';

export type NotificationPermissionState =
  | 'unsupported'
  | 'default'
  | 'granted'
  | 'denied';

function currentPermission(): NotificationPermissionState {
  if (typeof Notification === 'undefined') return 'unsupported';
  return Notification.permission;
}

// Why: the owner can change permission from the browser while the page is open.
export function useNotificationPermission() {
  const [permission, setPermission] =
    useState<NotificationPermissionState>(currentPermission);
  useEffect(() => {
    let status: PermissionStatus | null = null;
    let cancelled = false;
    const update = () => setPermission(currentPermission());
    navigator.permissions
      ?.query({ name: 'notifications' })
      .then((result) => {
        if (cancelled) return;
        status = result;
        result.addEventListener('change', update);
      })
      .catch(() => undefined);
    window.addEventListener('focus', update);
    return () => {
      cancelled = true;
      status?.removeEventListener('change', update);
      window.removeEventListener('focus', update);
    };
  }, []);
  const request = useCallback(async () => {
    if (typeof Notification === 'undefined') return;
    try {
      setPermission(await Notification.requestPermission());
    } catch {
      setPermission(currentPermission());
    }
  }, []);
  return { permission, request };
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
