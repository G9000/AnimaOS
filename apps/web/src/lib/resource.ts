export interface ResourceState<T> {
  data: T | undefined;
  error: unknown;
  loading: boolean;
  reads: number;
  version: unknown;
}

export type LoadResource<T, V = unknown> = (
  signal: AbortSignal,
  current: () => T | undefined,
  version: V,
) => Promise<T>;

export type NextRead<T> = (settled: ResourceState<T>) => number | null;

export function createResource<T, V = unknown>(
  load: LoadResource<T, V> | null,
  nextRead?: NextRead<T>,
) {
  const listeners = new Set<() => void>();
  let state: ResourceState<T> = {
    data: undefined,
    error: undefined,
    loading: load !== null,
    reads: 0,
    version: undefined,
  };
  let asked: V;
  let reading: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const publish = (change: Partial<ResourceState<T>>) => {
    state = { ...state, ...change };
    for (const notify of listeners) notify();
  };
  const stop = () => {
    reading?.abort();
    reading = null;
    clearTimeout(timer);
  };
  const read = async (reads: number) => {
    if (!load) return;
    stop();
    const controller = new AbortController();
    reading = controller;
    const version = asked;
    if (!state.loading) publish({ loading: true });
    let settled: Partial<ResourceState<T>>;
    try {
      const data = await load(controller.signal, () => state.data, version);
      settled = { data, error: undefined };
    } catch (error) {
      settled = { error };
    }
    if (controller.signal.aborted) return;
    publish({ ...settled, loading: false, reads, version });
    const wait = nextRead?.(state) ?? null;
    if (wait !== null) timer = setTimeout(() => void read(reads + 1), wait);
  };
  const isCurrent = () => listeners.size > 0;
  const refresh = async () => {
    if (isCurrent()) await read(1);
  };

  return {
    get: () => state,
    isCurrent,
    signal: () => reading?.signal,
    refresh,
    restart() {
      publish({ data: undefined, error: undefined });
      return refresh();
    },
    setData(next: T | undefined | ((current: T | undefined) => T | undefined)) {
      publish({
        data:
          typeof next === 'function'
            ? (next as (current: T | undefined) => T | undefined)(state.data)
            : next,
      });
    },
    setError: (error: unknown) => publish({ error }),
    subscribe(notify: () => void, version: V) {
      listeners.add(notify);
      asked = version;
      void read(1);
      return () => {
        listeners.delete(notify);
        if (!isCurrent()) stop();
      };
    },
  };
}
