const REFRESH_MS = 15_000;
const INVALID_LINK = 'The provider returned an invalid authorization link.';

export type LoadConnector<T> = (
  explicit: boolean,
  isCurrent: () => boolean,
) => Promise<T>;

// Why: one service serves one owner and one online
// spell, so anything that settles after it closes is dropped.
export function createConnectorService<T>(online: boolean) {
  let state = {
    data: null as T | null,
    error: null as string | null,
    busy: false,
    loading: online,
  };
  let notify: (() => void) | undefined;
  let load: LoadConnector<T> | undefined;
  let session = {};
  let sequence = 0;
  let locked = false;

  const publish = (change: Partial<typeof state>) => {
    state = { ...state, ...change };
    notify?.();
  };
  const claim = () => {
    const claimed = ++sequence;
    return () => claimed === sequence;
  };
  const refresh = async (clearError = true, explicit = false) => {
    if (!load || locked) return;
    const isCurrent = claim();
    publish({ loading: true });
    try {
      const data = await load(explicit, isCurrent);
      if (isCurrent()) publish({ data, ...(clearError && { error: null }) });
    } catch {
      if (isCurrent())
        publish({ error: 'Could not refresh this connection. Try again.' });
    }
    if (isCurrent()) publish({ loading: false });
  };

  return {
    get: () => state,
    refresh,
    async run<R>(action: () => Promise<R>, onSuccess?: (result: R) => void) {
      if (!load || locked) return false;
      const mine = session;
      const isCurrent = claim();
      locked = true;
      publish({ busy: true, error: null });
      let success = false;
      try {
        const result = await action();
        success = true;
        if (isCurrent()) onSuccess?.(result);
      } catch (cause) {
        if (isCurrent())
          publish({
            error:
              cause instanceof Error && cause.message === INVALID_LINK
                ? cause.message
                : 'This action could not be completed. Refresh the connection before trying again.',
          });
      }
      if (session !== mine) return false;
      locked = false;
      await refresh(false);
      if (session !== mine) return false;
      publish({ busy: false });
      return success;
    },
    subscribe(listener: () => void, loader: LoadConnector<T>) {
      notify = listener;
      if (!online)
        return () => {
          notify = undefined;
        };
      load = loader;
      void refresh();
      const timer = window.setInterval(() => {
        if (document.visibilityState !== 'hidden') void refresh();
      }, REFRESH_MS);
      return () => {
        window.clearInterval(timer);
        notify = undefined;
        load = undefined;
        session = {};
        sequence += 1;
        locked = false;
      };
    },
  };
}
