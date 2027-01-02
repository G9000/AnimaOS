import { useId, useMemo, useSyncExternalStore } from 'react';
import { Button } from '@ui-sdk/react/button';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import {
  type SupervisorStatusJson,
  type SystemAction,
  type SystemInFlight,
} from '@animaos/sdk';

import {
  createAnimaApp,
  type AnimaAppClient,
  type AnimaAppSurface,
} from '../lib/anima-app';
import { systemApi } from '../lib/daemon-api';
import { RevealedText } from './memory/RevealedText';
import {
  SettingsLine,
  SettingsMore,
  SettingsRow,
} from './settings/SettingsKit';

export const ANIMA_STOPPED =
  'Anima is stopped. Start it from the tray or run `anima start`.';

export type { AnimaAppClient };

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

export function useAnimaApp(client: AnimaAppClient, surface: AnimaAppSurface) {
  const app = useMemo(() => createAnimaApp(client, surface), [client, surface]);
  const state = useSyncExternalStore(app.subscribe, app.get);
  return {
    ...state,
    dismissResult: app.dismissResult,
    run: app.run,
    changeAutostart: app.changeAutostart,
  };
}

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
