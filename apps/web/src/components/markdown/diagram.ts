import { createContext } from 'react';

export interface Diagram {
  url: string;
  width: number;
  height: number;
}

// A live turn is remounted when the daemon persists its reply.
export const DiagramCache = createContext<Map<string, Diagram> | null>(null);

interface Request {
  source: string;
  complete: (result: Diagram | null) => void;
  cancel?: () => void;
}

// One worker for a batch of diagrams, released when the transcript is ready.
const queue = new Set<Request>();
let worker: Worker | undefined;

function renderNext() {
  const request = queue.values().next().value;
  if (!request) {
    worker?.terminate();
    worker = undefined;
    return;
  }

  const listeners = new AbortController();
  const finish = (result: Diagram | null | undefined, restart = false) => {
    if (!queue.delete(request)) return;
    clearTimeout(timer);
    listeners.abort();
    if (restart) {
      worker?.terminate();
      worker = undefined;
    }
    if (result !== undefined) request.complete(result);
    renderNext();
  };

  const timer = setTimeout(() => finish(null, true), 5_000);
  request.cancel = () => finish(undefined, true);
  try {
    worker ??= new Worker(new URL('./mermaid.worker.ts', import.meta.url), {
      type: 'module',
    });
    const { signal } = listeners;
    worker.addEventListener(
      'message',
      ({ data }: MessageEvent<Diagram | null>) => finish(data),
      { signal },
    );
    worker.addEventListener(
      'error',
      (event) => {
        event.preventDefault();
        finish(null, true);
      },
      { signal },
    );
    worker.postMessage(request.source, []);
  } catch {
    finish(null, true);
  }
}

export function requestDiagram(
  source: string,
  cache: Map<string, Diagram> | null,
  onResult: Request['complete'],
  container: HTMLElement | null,
) {
  const previous = cache?.get(source);
  if (previous) {
    onResult(previous);
    return;
  }
  if (source.length > 16_384 || !source.trim()) {
    onResult(null);
    return;
  }
  const request: Request = {
    source,
    complete(image) {
      if (image && cache) {
        const oldest = cache.keys().next().value;
        if (oldest && cache.size >= 4) cache.delete(oldest);
        cache.set(source, image);
      }
      onResult(image);
    },
  };
  const enqueue = () => {
    queue.add(request);
    if (queue.size === 1) renderNext();
  };
  // Settings keeps the conversation mounted behind its own page.
  let pending: IntersectionObserver | undefined;
  if (container && typeof IntersectionObserver !== 'undefined') {
    pending = new IntersectionObserver((entries) => {
      if (!pending || !entries.some((entry) => entry.isIntersecting)) return;
      pending.disconnect();
      pending = undefined;
      enqueue();
    });
    pending.observe(container);
  } else {
    enqueue();
  }
  return () => {
    pending?.disconnect();
    pending = undefined;
    if (request.cancel) request.cancel();
    else queue.delete(request);
  };
}
