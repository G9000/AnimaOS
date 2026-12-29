import { useCallback, useEffect, useId, useRef, useState } from 'react';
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

const withV = (version: string) =>
  version.startsWith('v') ? version : `v${version}`;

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

/** The Anima app: its version, state and folders, and
 *  the lifecycle buttons. Renders nothing for a daemon without `/api/system`. */
export function AnimaAppCard({
  client = systemApi,
}: {
  client?: AnimaAppClient;
}) {
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  // Where the switch is being moved to, until the app answers.
  const [autostartTo, setAutostartTo] = useState<boolean | null>(null);
  const [autostartError, setAutostartError] = useState<string | null>(null);
  const autostartHelp = useId();
  // The action the console last sent that takes the server away for a while.
  const away = useRef<SystemAction | null>(null);
  const sequence = useRef(0);
  // Whether any status has been read: an unreachable daemon is the page's news.
  const seen = useRef(false);
  const unmounted = useRef(false);

  const apply = useCallback((next: SystemStatus) => {
    seen.current = true;
    setStatus(next);
    setError(null);
    setUnavailable(false);
    if (next.supervised === false) return;
    const { kind } = next.state;
    if (kind === 'stopped' || (kind === 'stopping' && away.current)) {
      setStopped(true);
      return;
    }
    // The server answers again: whatever was stopping is over.
    setStopped(false);
    setReconnecting(false);
    if (kind === 'running' && next.pending === null) away.current = null;
  }, []);

  const load = useCallback(async () => {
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
      } else if (seen.current || cause instanceof DaemonHttpError) {
        setError(errorText(cause));
      }
      // Otherwise the daemon is unreachable and the page says so itself.
    }
  }, [client, apply]);

  useEffect(() => {
    unmounted.current = false;
    // The status request settles before load applies any state changes.
    // eslint-disable-next-line react/set-state-in-effect
    void load();
    const timer = setInterval(() => void load(), ANIMA_APP_POLL_MS);
    return () => {
      unmounted.current = true;
      clearInterval(timer);
    };
  }, [load]);

  async function run(action: SystemAction, options?: SystemActionOptions) {
    // A newer answer than any read that is still on its way.
    sequence.current += 1;
    setBusy(true);
    setError(null);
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

  const { state } = status;
  const settling =
    state.kind === 'starting' ||
    state.kind === 'stopping' ||
    state.kind === 'updating';
  const idle = !busy && !settling && !reconnecting;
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
        status.update.lastError ? (
          <span className="settings-late">
            {state.kind === 'crashed' ? 'Crashed' : 'Needs you to look at it'}
          </span>
        ) : status.update.available ? (
          `Update available: ${withV(status.update.available)}`
        ) : (
          `${withV(status.version)}, ${stateLabel(status).toLowerCase()}`
        )
      }
    >
      <dl className="anima-app-facts">
        <dt>Version</dt>
        <dd>{withV(status.version)}</dd>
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
            <button
              type="button"
              className="ui-button"
              disabled={busy}
              onClick={() => void run(state.action, { force: true })}
            >
              {NOW_LABELS[state.action] ?? 'Stop now'}
            </button>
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
          {status.update.available ? (
            <button
              type="button"
              className="ui-button"
              disabled={!idle}
              onClick={() => void run('update')}
            >
              Update to {withV(status.update.available)}
            </button>
          ) : (
            <button
              type="button"
              className="ui-button"
              disabled={!idle}
              onClick={() => void run('check-update')}
            >
              Check for updates
            </button>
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
