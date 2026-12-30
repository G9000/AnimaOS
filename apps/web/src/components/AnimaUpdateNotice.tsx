import { useEffect, useState } from 'react';
import { Button } from '@ui-sdk/react/button';
import { systemApi } from '../lib/daemon-api';
import {
  ReloadConsole,
  updateConfirmation,
  useAnimaApp,
  withV,
  type AnimaAppClient,
} from './AnimaAppCard';
import { PhosphorIcon } from './PhosphorIcon';
import { RevealedText } from './memory/RevealedText';

const REMINDER_KEY = 'anima.updateReminder';
const DAY_MS = 24 * 60 * 60_000;

function reminderTime(version: string) {
  try {
    const value = JSON.parse(localStorage.getItem(REMINDER_KEY) ?? 'null');
    if (
      value?.version === version &&
      Number.isFinite(value.until) &&
      value.until > Date.now()
    ) {
      return value.until as number;
    }
  } catch {
    // A tab can still snooze if browser storage is unavailable.
  }
  return null;
}

function Ready({
  version,
  busy,
  error,
  restart,
}: {
  version: string;
  busy: boolean;
  error: string | null;
  restart: () => Promise<void>;
}) {
  const [until, setUntil] = useState(() => reminderTime(version));
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === REMINDER_KEY) setUntil(reminderTime(version));
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [version]);
  useEffect(() => {
    if (!until) return;
    const timer = window.setTimeout(() => setUntil(null), until - Date.now());
    return () => window.clearTimeout(timer);
  }, [until]);

  function later() {
    const next = Date.now() + DAY_MS;
    setUntil(next);
    try {
      localStorage.setItem(
        REMINDER_KEY,
        JSON.stringify({ version, until: next }),
      );
    } catch {
      // The in-memory reminder still applies to this tab.
    }
  }

  if (until) return null;
  return (
    <div className="anima-update-notice">
      <div className="anima-update-summary">
        <PhosphorIcon name="download" />
        <div>
          <p role="status">Anima {withV(version)} is ready</p>
          {error ? (
            <p role="alert">
              <RevealedText text={error} />
            </p>
          ) : (
            <p>Active tasks will finish before the restart.</p>
          )}
        </div>
      </div>
      <div className="anima-update-actions">
        <Button
          className="ui-button is-primary"
          disabled={busy}
          data-agent-confirm={updateConfirmation(version)}
          onClick={restart}
        >
          Restart to update
        </Button>
        <Button className="ui-button" disabled={busy} onClick={later}>
          Remind me later
        </Button>
      </div>
    </div>
  );
}

export function AnimaUpdateNotice({
  client = systemApi,
}: {
  client?: AnimaAppClient;
}) {
  const { status, error, busy, reconnecting, run, result, dismissResult } =
    useAnimaApp(client, 'notice');
  if (
    !status ||
    status.supervised === false ||
    (!status.update.channel && !reconnecting && !result)
  )
    return null;
  const { state, update, pending } = status;
  if (reconnecting || pending === 'update') {
    return (
      <div className="anima-update-notice">
        <p role="status">
          {reconnecting
            ? 'Waiting for Anima to come back…'
            : state.kind === 'draining'
              ? 'Waiting for active tasks to finish before updating…'
              : 'Updating Anima…'}
        </p>
        {state.kind === 'draining' && !reconnecting && (
          <a href="#/system/updates">View tasks</a>
        )}
      </div>
    );
  }
  if (state.kind !== 'running' || pending) return null;
  if (result) {
    return (
      <div className="anima-update-notice">
        {result.error ? (
          <p role="alert">
            <RevealedText text={result.error} />
          </p>
        ) : (
          <>
            <p role="status">
              Anima {withV(result.version)} is running. Save any changes before
              reloading.
            </p>
            <ReloadConsole />
          </>
        )}
        <Button className="ui-button" onClick={dismissResult}>
          Dismiss
        </Button>
      </div>
    );
  }
  if (!update.available || update.stage) return null;
  return (
    <Ready
      key={update.available}
      version={update.available}
      busy={busy}
      error={error}
      restart={() => run('update')}
    />
  );
}
