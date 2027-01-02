export interface ConnectionState<T> {
  data: T;
  loading: boolean;
  available: boolean;
  busy: string | null;
  error: string | null;
}

interface ConnectionOptions<T> {
  empty: T;
  load: ((current: () => T) => Promise<T>) | null;
  describeError: (cause: unknown) => string;
  rereadAfterAction?: boolean;
  withoutAccess?: (data: T) => T;
  poll?: {
    everyMs: number;
    limit: number;
    key: (data: T) => string | null;
  };
}

interface Action<T, R> {
  busy: string;
  run: () => Promise<R>;
  apply?: (data: T, value: R) => T;
  keepsAccess?: boolean;
}

// Why: one connection serves one agent and one online
// spell, so anything that settles after it closes is dropped.
export function createConnection<T>({
  empty,
  load,
  describeError,
  rereadAfterAction = true,
  withoutAccess = (data) => data,
  poll,
}: ConnectionOptions<T>) {
  let state: ConnectionState<T> = {
    data: empty,
    loading: load !== null,
    available: false,
    busy: null,
    error: null,
  };
  let notify: (() => void) | undefined;
  let session = {};
  let revision = 0;
  let reading: { revision: number; promise: Promise<void> } | null = null;
  let locked = false;
  let polling: { key: string; stop: () => void } | null = null;

  const startPolling = (
    everyMs: number,
    limit = Infinity,
    isPaused = () => false,
  ) => {
    let polls = 0;
    const timer = setInterval(() => {
      if (++polls >= limit) clearInterval(timer);
      if (!locked && !reading && !isPaused()) void read(true);
    }, everyMs);
    return () => clearInterval(timer);
  };
  const followPoll = () => {
    const key = (notify && poll?.key(state.data)) ?? null;
    if (!poll || key === (polling?.key ?? null)) return;
    polling?.stop();
    polling =
      key === null
        ? null
        : {
            key,
            stop: startPolling(
              poll.everyMs,
              poll.limit,
              () => document.visibilityState === 'hidden',
            ),
          };
  };
  const publish = (change: Partial<ConnectionState<T>>) => {
    state = { ...state, ...change };
    followPoll();
    notify?.();
  };

  const read = async (keepError = false): Promise<void> => {
    if (!load || !notify || locked) return;
    const mine = session;
    // Why: wait for an older read to settle before the one a change requires.
    while (reading) {
      const previous = reading;
      await previous.promise;
      if (session !== mine || locked) return;
      if (previous.revision === revision) return;
    }
    const claim = { revision, promise: Promise.resolve() };
    const isCurrent = () => session === mine && claim.revision === revision;
    reading = claim;
    publish({ loading: true });
    claim.promise = (async () => {
      try {
        const data = await load(() => state.data);
        if (isCurrent())
          publish({
            data,
            available: true,
            ...(!keepError && { error: null }),
          });
      } catch (cause) {
        if (isCurrent())
          publish({
            data: withoutAccess(state.data),
            available: false,
            error: (keepError && state.error) || describeError(cause),
          });
      }
      if (reading === claim) reading = null;
      if (session === mine) publish({ loading: false });
    })();
    await claim.promise;
  };

  const act = async <R>({
    busy,
    run,
    apply,
    keepsAccess = false,
  }: Action<T, R>): Promise<{ value: R } | null> => {
    if (!load || !notify || locked) return null;
    const mine = session;
    const claimed = ++revision;
    const isCurrent = () => session === mine && revision === claimed;
    locked = true;
    publish({
      busy,
      error: null,
      ...(!keepsAccess && {
        available: false,
        data: withoutAccess(state.data),
      }),
    });
    let done: { value: R } | null = null;
    try {
      const value = await run();
      if (!isCurrent()) return null;
      if (apply) publish({ data: apply(state.data, value) });
      done = { value };
    } catch (cause) {
      if (!isCurrent()) return null;
      publish({ error: describeError(cause) });
    }
    locked = false;
    publish({ busy: null });
    // Why: a failed request may still have
    // changed something, so read the real state.
    if (rereadAfterAction) await read(true);
    return done;
  };

  return {
    get: () => state,
    subscribe(listener: () => void) {
      notify = listener;
      followPoll();
      void read();
      return () => {
        notify = undefined;
        session = {};
        revision += 1;
        reading = null;
        locked = false;
        followPoll();
      };
    },
    watch(everyMs: number) {
      if (!load) return () => undefined;
      void read(true);
      return startPolling(everyMs);
    },
    refresh: () => read(),
    act,
  };
}
