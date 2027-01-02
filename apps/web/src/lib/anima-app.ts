import {
  DaemonConnectionError,
  DaemonHttpError,
  type SupervisorStatusJson,
  type SystemAction,
  type SystemActionOptions,
  type SystemStatus,
} from '@animaos/sdk';

const WATCH_MS = 2_000;
const QUIET_MS = 60_000;
const ENDS_SERVER: ReadonlySet<SystemAction> = new Set(['stop', 'quit']);

export type AnimaAppSurface = 'notice' | 'settings';

export interface AnimaAppClient {
  status(): Promise<SystemStatus>;
  action(
    action: SystemAction,
    options?: SystemActionOptions,
  ): Promise<SystemStatus>;
  setAutostart(enabled: boolean): Promise<SystemStatus>;
}

interface AnimaApp {
  status: SystemStatus | null;
  error: string | null;
  busy: boolean;
  stopped: boolean;
  unavailable: boolean;
  reconnecting: boolean;
  autostartTo: boolean | null;
  autostartError: string | null;
  result: { version: string; error: string | null } | null;
}

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : 'Something went wrong.';
}

function checkingInstallation({ state, update }: SupervisorStatusJson) {
  return !update.channel && (state.kind === 'starting' || !!update.stage);
}

function pollEvery(
  { status, unavailable, reconnecting }: AnimaApp,
  surface: AnimaAppSurface,
): number | null {
  if (surface === 'settings') return WATCH_MS;
  const supervised = status?.supervised === false ? null : status;
  const checking = !!supervised && checkingInstallation(supervised);
  if (unavailable || (status && !checking && !supervised?.update.channel))
    return null;
  return reconnecting || checking || supervised?.pending === 'update'
    ? WATCH_MS
    : QUIET_MS;
}

export function createAnimaApp(
  client: AnimaAppClient,
  surface: AnimaAppSurface,
) {
  let state: AnimaApp = {
    status: null,
    error: null,
    busy: false,
    stopped: false,
    unavailable: false,
    reconnecting: false,
    autostartTo: null,
    autostartError: null,
    result: null,
  };
  let notify: (() => void) | undefined;
  let polling: { every: number; stop: () => void } | null = null;
  let previousVersion: string | null = null;
  let hadWindowsChannel = false;
  let reading = false;
  let acting = false;
  let away: SystemAction | null = null;
  let sequence = 0;
  let seen = false;

  const startPolling = (every: number) => {
    const refresh = () => void load();
    const timer = setInterval(refresh, every);
    if (surface === 'notice')
      document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  };
  const followStatus = () => {
    const every = notify ? pollEvery(state, surface) : null;
    if (every === (polling?.every ?? null)) return;
    polling?.stop();
    polling = every === null ? null : { every, stop: startPolling(every) };
  };
  const publish = (change: Partial<AnimaApp>) => {
    if (!notify) return;
    state = { ...state, ...change };
    followStatus();
    notify();
  };

  const updateResult = (
    next: SupervisorStatusJson,
  ): Pick<AnimaApp, 'result'> | null => {
    const updated = away === 'update';
    if (!next.update.channel && !(updated && hadWindowsChannel)) return null;
    if (previousVersion !== next.version)
      return { result: { version: next.version, error: null } };
    if (updated && next.update.lastError)
      return {
        result: { version: next.version, error: next.update.lastError },
      };
    if (next.update.available && !next.update.stage) return { result: null };
    return null;
  };
  const apply = (next: SystemStatus) => {
    seen = true;
    const change: Partial<AnimaApp> = {
      status: next,
      error: null,
      unavailable: false,
    };
    if (next.supervised === false) return publish(change);
    const { kind } = next.state;
    previousVersion ??= next.version;
    if (next.update.channel) hadWindowsChannel = true;
    if (
      next.pending === 'update' &&
      (surface === 'settings' || next.update.channel)
    )
      away = 'update';
    if (kind === 'running' && !next.pending && !checkingInstallation(next)) {
      Object.assign(change, updateResult(next));
      previousVersion = next.version;
      hadWindowsChannel = !!next.update.channel;
      away = null;
    }
    if (
      kind === 'stopped' ||
      (kind === 'stopping' && away && ENDS_SERVER.has(away))
    )
      return publish({ ...change, stopped: true });
    publish({
      ...change,
      stopped: false,
      reconnecting:
        away === 'update' &&
        (kind === 'starting' || checkingInstallation(next)),
    });
  };
  const unreachable = (cause: unknown): Partial<AnimaApp> => {
    if (away && ENDS_SERVER.has(away)) return { stopped: true };
    if (away) return { reconnecting: true };
    const gone = surface === 'notice' ? { status: null } : {};
    if (cause instanceof DaemonHttpError && cause.status === 404)
      return { ...gone, unavailable: true };
    if (surface === 'settings' && (seen || cause instanceof DaemonHttpError))
      return { error: errorText(cause) };
    return gone;
  };
  const load = async () => {
    if (reading || acting || (surface === 'notice' && document.hidden)) return;
    reading = true;
    const mine = ++sequence;
    try {
      const next = await client.status();
      if (mine === sequence) apply(next);
    } catch (cause) {
      if (mine === sequence) publish(unreachable(cause));
    } finally {
      reading = false;
    }
  };

  const act = async (action: SystemAction, options?: SystemActionOptions) => {
    try {
      const next = await (options
        ? client.action(action, options)
        : client.action(action));
      if (!notify) return;
      if (
        ENDS_SERVER.has(action) ||
        action === 'restart' ||
        action === 'update'
      )
        away = action;
      apply(next);
      if (
        ENDS_SERVER.has(action) &&
        next.supervised !== false &&
        next.state.kind !== 'draining' &&
        next.pending !== action
      )
        publish({ stopped: true });
    } catch (cause) {
      if (!notify) return;
      const lost = cause instanceof DaemonConnectionError;
      if (lost && ENDS_SERVER.has(action)) {
        away = action;
        publish({ stopped: true });
      } else if (lost && action === 'update') {
        // Why: the update may already be underway, so
        // reconnect before offering another action.
        away = action;
        publish({ reconnecting: true });
      } else {
        publish({ error: errorText(cause) });
      }
    }
  };

  return {
    get: () => state,
    subscribe(listener: () => void) {
      let active = true;
      notify = listener;
      followStatus();
      void Promise.resolve().then(() => {
        if (active) void load();
      });
      return () => {
        active = false;
        notify = undefined;
        sequence += 1;
        followStatus();
      };
    },
    dismissResult: () => publish({ result: null }),
    async run(action: SystemAction, options?: SystemActionOptions) {
      if (acting) return;
      const { status } = state;
      if (
        action === 'update' &&
        status &&
        status.supervised !== false &&
        status.update.channel
      ) {
        if (!status.update.available || status.update.stage) return;
        options = { expectedVersion: status.update.available };
      }
      acting = true;
      sequence += 1;
      publish({ busy: true, error: null, result: null });
      await act(action, options);
      acting = false;
      sequence += 1;
      publish({ busy: false });
    },
    async changeAutostart(enabled: boolean) {
      // Why: a read already on its way would show the old setting again.
      sequence += 1;
      publish({ autostartTo: enabled, autostartError: null });
      try {
        const next = await client.setAutostart(enabled);
        sequence += 1;
        apply(next);
      } catch (cause) {
        publish({ autostartError: errorText(cause) });
      }
      publish({ autostartTo: null });
    },
  };
}
