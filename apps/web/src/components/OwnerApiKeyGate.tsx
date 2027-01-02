import { useCallback, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ConsoleEntry } from './ConsoleEntry';
import type { ConsoleSessionClaim } from '../lib/console-session';
import { createOwnerAccess } from '../lib/owner-access';

// Why: owner sign-in and the launch-code exchange must stay inside this gate.
export function OwnerApiKeyGate({ children, sessionClaim }: { children: ReactNode; sessionClaim?: Promise<ConsoleSessionClaim> }) {
  const [access] = useState(createOwnerAccess);
  const subscribe = useCallback(
    (notify: () => void) => access.subscribe(notify, sessionClaim),
    [access, sessionClaim],
  );
  const { phase, key, error, busy } = useSyncExternalStore(subscribe, access.get);

  if (phase === 'ready') return <>{children}</>;
  return (
    <ConsoleEntry title="Open your Anima console" checking={phase === 'checking'}>
      {phase === 'checking' && <p role="status">Checking owner access…</p>}
      {phase === 'login' && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy && key.trim()) access.verifyAgain(key.trim());
          }}
        >
          <p>
            This installation requires its owner API key. The key stays in this
            page’s memory until you close or reload it, or open a shared
            conversation.
          </p>
          <label>
            Owner API key
            <input
              className="field"
              type="password"
              autoComplete="off"
              value={key}
              maxLength={4096}
              onChange={(event) => access.setKey(event.target.value)}
              required
            />
          </label>
          <button
            className="ui-button is-primary"
            type="submit"
            disabled={busy || !key.trim()}
          >
            {busy ? 'Checking…' : 'Unlock owner console'}
          </button>
        </form>
      )}
      {phase === 'approval' && (
        <p>
          {import.meta.env.DEV ? <>
            With <code>bun dev</code> running, run <code>bun dev --console</code> in another terminal.
          </> : 'Choose Open Console from the Anima tray menu.'}{' '}
          This tab will connect automatically when you sign in with this browser.
        </p>
      )}
      {(phase === 'approval' || phase === 'unavailable') && (
        <button
          className="ui-button"
          type="button"
          disabled={busy}
          onClick={() => access.verifyAgain()}
        >
          {phase === 'approval' ? 'Check owner access again' : 'Retry connection'}
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </ConsoleEntry>
  );
}
