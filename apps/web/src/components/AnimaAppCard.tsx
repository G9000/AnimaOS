import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button } from '@ui-sdk/react/button';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import {
  DaemonConnectionError,
  DaemonHttpError,
  type SupervisorStatusJson,
  type SystemAction,
  type SystemActionOptions,
  type SystemInFlight,
  type SystemStatus,
} from '@animaos/sdk';

import { systemApi } from '../lib/daemon-api';
import { RevealedText } from './memory/RevealedText';
import {
  SettingsLine,
  SettingsMore,
  SettingsRow,
} from './settings/SettingsKit';

export const ANIMA_APP_POLL_MS = 2_000;
export const ANIMA_STOPPED =
  'Anima is stopped. Start it from the tray or run `anima start`.';

export interface AnimaAppClient {
  status(): Promise<SystemStatus>;
  action(
    action: SystemAction,
    options?: SystemActionOptions,
  ): Promise<SystemStatus>;
  setAutostart(enabled: boolean): Promise<SystemStatus>;
}

const IN_FLIGHT_LABELS: [keyof SystemInFlight, string][] = [
  ['chatRuns', 'Agent runs'],
  ['queuedRuns', 'Queued messages'],
  ['swarmRuns', 'Swarm runs'],
  ['helperRuns', 'Helper runs'],
  ['jobs', 'Jobs'],
  ['backgroundProcesses', 'Background processes'],
  ['appSessions', 'App sessions'],
  ['acpSessions', 'External agent sessions'],
  ['memoryReviews', 'Learning reviews'],
  ['skillEvaluations', 'Skill evaluations'],
  ['taskRegressions', 'Task comparisons'],
  ['doctorRepairs', 'Repairs'],
  ['standingIntentChanges', 'Saved instruction changes'],
  ['executionJobs', 'Commands'],
  ['mcpOperations', 'Connected tool operations'],
  ['browserProfileLogins', 'Browser sign-ins'],
];

const NOW_LABELS: Partial<Record<SystemAction, string>> = {
  restart: 'Restart now',
  update: 'Update now',
  quit: 'Quit now',
};

const AFTER_DRAIN: Partial<Record<SystemAction, string>> = {
  stop: 'Anima will stop',
  quit: 'Anima will quit',
  restart: 'Anima will restart',
  update: 'Anima will update',
};

/** Stop and Quit end the server; the console then cannot reach it. */
const ENDS_SERVER: ReadonlySet<SystemAction> = new Set(['stop', 'quit']);

export const withV = (version: string) =>
  version.startsWith('v') ? version : `v${version}`;

export const updateConfirmation = (version: string) =>
  `Install Anima ${withV(version)} and restart after active work finishes`;

export function ReloadConsole() {
  return (
    <Button
      className="ui-button"
      data-agent-confirm="Reload the console and discard any unsaved changes"
      onClick={() => window.location.reload()}
    >
      Reload console
    </Button>
  );
}

const total = (inFlight: SystemInFlight) =>
  IN_FLIGHT_LABELS.reduce((sum, [key]) => sum + (inFlight[key] ?? 0), 0);

function stateLabel(status: SupervisorStatusJson): string {
  const { state } = status;
  switch (state.kind) {
    case 'starting':
      return 'Starting';
    case 'running':
      return 'Running';
    case 'draining':
      return 'Finishing work';
    case 'stopping':
      return 'Stopping';
    case 'stopped':
      return 'Stopped';
    case 'crashed':
      return 'Crashed';
    case 'updating':
      return `Updating (${state.stage})`;
  }
}

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : 'Something went wrong.';
}

function checkingInstallation({ state, update }: SupervisorStatusJson) {
  return !update.channel && (state.kind === 'starting' || !!update.stage);
}

export function useAnimaApp(
  client: AnimaAppClient,
  surface: 'notice' | 'settings',
) {
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  // Where the switch is being moved to, until the app answers.
  const [autostartTo, setAutostartTo] = useState<boolean | null>(null);
  const [autostartError, setAutostartError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    version: string;
    error: string | null;
  } | null>(null);
  const previousVersion = useRef<string | null>(null);
  const hadWindowsChannel = useRef(false);
  const reading = useRef(false);
  const acting = useRef(false);
  // The action the console last sent that takes the server away for a while.
  const away = useRef<SystemAction | null>(null);
  const sequence = useRef(0);
  // Whether any status has been read: an unreachable daemon is the page's news.
  const seen = useRef(false);
  const unmounted = useRef(false);

  const apply = useCallback(
    (next: SystemStatus) => {
      seen.current = true;
      setStatus(next);
      setError(null);
      setUnavailable(false);
      if (next.supervised === false) return;
      const { kind } = next.state;
      previousVersion.current ??= next.version;
      if (next.update.channel) hadWindowsChannel.current = true;
      if (
        next.pending === 'update' &&
        (surface === 'settings' || next.update.channel)
      )
        away.current = 'update';
      if (kind === 'running' && !next.pending && !checkingInstallation(next)) {
        if (
          next.update.channel ||
          (away.current === 'update' && hadWindowsChannel.current)
        ) {
          if (previousVersion.current !== next.version) {
            setResult({ version: next.version, error: null });
          } else if (away.current === 'update' && next.update.lastError) {
            setResult({ version: next.version, error: next.update.lastError });
          } else if (next.update.available && !next.update.stage) {
            setResult(null);
          }
        }
        previousVersion.current = next.version;
        hadWindowsChannel.current = !!next.update.channel;
        away.current = null;
      }
      if (
        kind === 'stopped' ||
        (kind === 'stopping' && away.current && ENDS_SERVER.has(away.current))
      ) {
        setStopped(true);
        return;
      }
      // The server answers again: whatever was stopping is over.
      setStopped(false);
      setReconnecting(
        away.current === 'update' &&
          (kind === 'starting' || checkingInstallation(next)),
      );
    },
    [surface],
  );

  const load = useCallback(async () => {
    if (
      reading.current ||
      acting.current ||
      (surface === 'notice' && document.hidden)
    )
      return;
    reading.current = true;
    const mine = ++sequence.current;
    try {
      const next = await client.status();
      if (unmounted.current || mine !== sequence.current) return;
      apply(next);
    } catch (cause) {
      if (unmounted.current || mine !== sequence.current) return;
      if (away.current && ENDS_SERVER.has(away.current)) {
        setStopped(true);
      } else if (away.current) {
        setReconnecting(true);
      } else if (cause instanceof DaemonHttpError && cause.status === 404) {
        setUnavailable(true);
        if (surface === 'notice') setStatus(null);
      } else if (surface === 'notice') {
        setStatus(null);
      } else if (seen.current || cause instanceof DaemonHttpError) {
        setError(errorText(cause));
      }
      // Otherwise the daemon is unreachable and the page says so itself.
    } finally {
      reading.current = false;
    }
  }, [client, apply, surface]);

  useEffect(() => {
    unmounted.current = false;
    let ignore = false;
    void Promise.resolve().then(() => {
      if (!ignore) void load();
    });
    return () => {
      ignore = true;
      unmounted.current = true;
      sequence.current += 1;
    };
  }, [load]);

  const supervised = status?.supervised === false ? null : status;
  const checking = !!supervised && checkingInstallation(supervised);
  const skipPolling =
    surface === 'notice' &&
    (unavailable || (!!status && !checking && !supervised?.update.channel));
  const watching = reconnecting || checking || supervised?.pending === 'update';
  const delay = surface === 'settings' || watching ? ANIMA_APP_POLL_MS : 60_000;
  useEffect(() => {
    if (skipPolling) return;
    const refresh = () => void load();
    const timer = setInterval(refresh, delay);
    if (surface === 'notice')
      document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [delay, load, skipPolling, surface]);

  async function run(action: SystemAction, options?: SystemActionOptions) {
    if (acting.current) return;
    if (action === 'update' && supervised?.update.channel) {
      if (!supervised.update.available || supervised.update.stage) return;
      options = { expectedVersion: supervised.update.available };
    }
    acting.current = true;
    // A newer answer than any read that is still on its way.
    sequence.current += 1;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const next = await (options
        ? client.action(action, options)
        : client.action(action));
      if (unmounted.current) return;
      if (
        ENDS_SERVER.has(action) ||
        action === 'restart' ||
        action === 'update'
      ) {
        away.current = action;
      }
      apply(next);
      if (ENDS_SERVER.has(action) && next.supervised !== false) {
        const settled =
          next.state.kind !== 'draining' && next.pending !== action;
        if (settled) setStopped(true);
      }
    } catch (cause) {
      if (unmounted.current) return;
      if (ENDS_SERVER.has(action) && cause instanceof DaemonConnectionError) {
        // The server went away before it could answer.
        away.current = action;
        setStopped(true);
      } else if (
        action === 'update' &&
        cause instanceof DaemonConnectionError
      ) {
        // The update may already be underway. Reconnect before offering another action.
        away.current = action;
        setReconnecting(true);
      } else {
        setError(errorText(cause));
      }
    } finally {
      acting.current = false;
      sequence.current += 1;
      if (!unmounted.current) setBusy(false);
    }
  }

  async function changeAutostart(enabled: boolean) {
    // A read already on its way would show the old setting again.
    sequence.current += 1;
    setAutostartTo(enabled);
    setAutostartError(null);
    try {
      const next = await client.setAutostart(enabled);
      sequence.current += 1;
      if (!unmounted.current) apply(next);
    } catch (cause) {
      if (!unmounted.current) setAutostartError(errorText(cause));
    } finally {
      if (!unmounted.current) setAutostartTo(null);
    }
  }

  return {
    status,
    error,
    stopped,
    busy,
    unavailable,
    reconnecting,
    result,
    dismissResult: () => setResult(null),
    run,
    autostartTo,
    autostartError,
    changeAutostart,
  };
}

/** The Anima app: its version, state and folders, and
 *  the lifecycle buttons. Renders nothing for a daemon without `/api/system`. */
export function AnimaAppCard({
  client = systemApi,
}: {
  client?: AnimaAppClient;
}) {
  const {
    status,
    error,
    stopped,
    busy,
    unavailable,
    reconnecting,
    result,
    run,
    autostartTo,
    autostartError,
    changeAutostart,
  } = useAnimaApp(client, 'settings');
  const autostartHelp = useId();

  if (stopped)
    return (
      <SettingsRow
        part="updates"
        title="The Anima app"
        description={<span role="status">{ANIMA_STOPPED}</span>}
      />
    );

  if (!status) {
    if (unavailable || !error) return null;
    return (
      <SettingsRow
        part="updates"
        title="The Anima app"
        description={
          <span role="alert" className="settings-late">
            {error}
          </span>
        }
      />
    );
  }

  if (status.supervised === false)
    return (
      <SettingsRow
        part="updates"
        title="The Anima app"
        value={`${withV(status.version)} (running without the Anima app)`}
      />
    );

  const { state, update } = status;
  const settling =
    state.kind === 'starting' ||
    state.kind === 'stopping' ||
    state.kind === 'updating';
  const idle = !busy && !settling && !reconnecting && !status.pending;
  const cancelling = status.pending === 'cancel';

  return (
    <SettingsMore
      eager
      part="updates"
      className="anima-app-row"
      title="The Anima app"
      value={
        state.kind === 'crashed' ||
        status.workspaceProblem ||
        (update.lastError && !update.available && !update.stage) ? (
          <span className="settings-late">
            {state.kind === 'crashed' ? 'Crashed' : 'Needs you to look at it'}
          </span>
        ) : update.stage ? (
          <span role="status">{update.stage}</span>
        ) : update.available && state.kind !== 'updating' ? (
          `Update available: ${withV(update.available)}`
        ) : (
          `${withV(status.version)}, ${stateLabel(status).toLowerCase()}`
        )
      }
    >
      <dl className="anima-app-facts">
        <dt>Version</dt>
        <dd>{withV(status.version)}</dd>
        {update.channel && (
          <>
            <dt>Update channel</dt>
            <dd>{update.channel === 'preview' ? 'Preview' : 'Stable'}</dd>
          </>
        )}
        <dt>Workspace</dt>
        <dd>{status.workspace ?? 'Not set'}</dd>
        <dt>Data folder</dt>
        <dd>{status.dataDir}</dd>
      </dl>
      <SettingsLine
        as="label"
        label="Start at login"
        description={
          <>
            <span id={autostartHelp}>
              Check-ins keep working after a restart.
            </span>
            {autostartError && (
              <span role="alert" className="anima-app-line-error">
                {autostartError}
              </span>
            )}
          </>
        }
      >
        <Switch
          aria-label="Start at login"
          aria-describedby={autostartHelp}
          aria-busy={autostartTo !== null || undefined}
          checked={autostartTo ?? status.autostart}
          disabled={autostartTo !== null || !idle}
          onCheckedChange={(checked) => void changeAutostart(checked)}
        >
          <SwitchThumb />
        </Switch>
      </SettingsLine>
      {status.workspaceProblem && (
        <p className="system-error">
          <RevealedText text={status.workspaceProblem} />
        </p>
      )}
      {state.kind === 'crashed' && (
        <p className="system-error">
          <RevealedText text={state.message} /> Starting again in{' '}
          {state.retryInSecs} seconds.
        </p>
      )}
      {status.update.lastError && (
        <p className="system-note" role="alert">
          Update problem: <RevealedText text={status.update.lastError} />
        </p>
      )}
      {reconnecting && (
        <p className="system-note" role="status">
          Waiting for Anima to come back…
        </p>
      )}
      {result && !result.error && (
        <div className="sk-actions">
          <span role="status">
            Anima was updated. Save any changes before reloading.
          </span>
          <ReloadConsole />
        </div>
      )}
      {state.kind === 'draining' ? (
        <div className="anima-app-drain">
          <p className="system-card-summary" role="status">
            {total(state.inFlight) === 0
              ? 'Finishing up'
              : `Waiting for ${total(state.inFlight)} ${
                  total(state.inFlight) === 1 ? 'task' : 'tasks'
                } to finish`}
          </p>
          <ul className="system-card-details">
            {IN_FLIGHT_LABELS.filter(
              ([key]) => (state.inFlight[key] ?? 0) > 0,
            ).map(([key, label]) => (
              <li key={key}>
                {label}: {state.inFlight[key]}
              </li>
            ))}
          </ul>
          {AFTER_DRAIN[state.action] && (
            <p className="system-note">{AFTER_DRAIN[state.action]}.</p>
          )}
          <div className="sk-actions">
            {!(
              state.action === 'update' &&
              (update.channel || update.stage)
            ) && (
              <button
                type="button"
                className="ui-button"
                disabled={busy}
                onClick={() => void run(state.action, { force: true })}
              >
                {NOW_LABELS[state.action] ?? 'Stop now'}
              </button>
            )}
            {cancelling ? (
              <span className="system-note" role="status">
                Cancelling…
              </span>
            ) : (
              <button
                type="button"
                className="ui-button"
                disabled={busy}
                onClick={() => void run('cancel')}
              >
                Cancel
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="sk-actions">
          {update.available ? (
            <Button
              key={update.available}
              className="ui-button"
              disabled={!idle || !!update.stage}
              data-agent-confirm={updateConfirmation(update.available)}
              onClick={() => run('update')}
            >
              {update.channel
                ? 'Restart to update'
                : `Update to ${withV(update.available)}`}
            </Button>
          ) : (
            <Button
              className="ui-button"
              disabled={!idle || !!update.stage}
              onClick={() => run('check-update')}
            >
              Check for updates
            </Button>
          )}
          <button
            type="button"
            className="ui-button"
            disabled={!idle}
            onClick={() => void run('restart')}
          >
            Restart
          </button>
          <button
            type="button"
            className="ui-button"
            disabled={!idle}
            onClick={() => void run('stop')}
          >
            Stop
          </button>
          {cancelling && (
            <span className="system-note" role="status">
              Cancelling…
            </span>
          )}
        </div>
      )}
      {error && (
        <p className="system-error" role="alert">
          {error}
        </p>
      )}
    </SettingsMore>
  );
}
