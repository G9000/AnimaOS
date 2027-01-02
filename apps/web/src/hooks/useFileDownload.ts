import { useMemo, useSyncExternalStore } from 'react';

const idle = { busy: false, error: null as string | null };

function createFileDownload(path: string | null) {
  const urls = new Map<string, number>();
  let state = idle;
  let active: AbortController | null = null;
  let notify: (() => void) | undefined;

  const publish = (next: typeof idle) => {
    state = next;
    notify?.();
  };
  const cancel = () => {
    active?.abort();
    active = null;
    publish(idle);
  };
  const save = (blob: Blob, name: string) => {
    const url = URL.createObjectURL(blob);
    const timer = window.setTimeout(() => {
      URL.revokeObjectURL(url);
      urls.delete(url);
    }, 0);
    urls.set(url, timer);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
  };

  return {
    get: () => state,
    cancel,
    subscribe(listener: () => void) {
      notify = listener;
      return () => {
        notify = undefined;
        cancel();
        for (const [url, timer] of urls) {
          window.clearTimeout(timer);
          URL.revokeObjectURL(url);
        }
        urls.clear();
      };
    },
    async start(fetchFile: (signal: AbortSignal) => Promise<Blob>) {
      if (path === null || active || !notify) return;
      const operation = new AbortController();
      active = operation;
      publish({ busy: true, error: null });
      let error: string | null = null;
      try {
        const blob = await fetchFile(operation.signal);
        if (operation.signal.aborted) return;
        save(blob, path.split('/').at(-1) || 'workspace-file');
      } catch (caught) {
        error = caught instanceof Error ? caught.message : String(caught);
      }
      if (operation.signal.aborted) return;
      active = null;
      publish({ busy: false, error });
    },
  };
}

export function useFileDownload(path: string | null) {
  const download = useMemo(() => createFileDownload(path), [path]);
  const { busy, error } = useSyncExternalStore(
    download.subscribe,
    download.get,
  );
  return { busy, error, start: download.start, cancel: download.cancel };
}
