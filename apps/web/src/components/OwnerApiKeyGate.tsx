import { ConsoleEntry } from './ConsoleEntry';
import {
  CONSOLE_SESSION_STORAGE_KEY,
  CONSOLE_SIGNED_OUT,
  consoleSessionHeaders,
  type ConsoleSessionClaim,
} from '../lib/console-session';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  clearOwnerApiKey,
  ownerApiKeyHeaders,
  setOwnerApiKey,
} from '../lib/owner-api-key';

async function ownerAccessStatus(
  suppliedKey: string | undefined,
  signal: AbortSignal,
): Promise<number> {
  const response = await fetch('/api/capabilities', {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'origin',
    headers: {
      accept: 'application/json',
      ...consoleSessionHeaders(),
      ...(suppliedKey === undefined
        ? ownerApiKeyHeaders()
        : { 'x-api-key': suppliedKey }),
    },
    signal,
  });
  await response.body?.cancel().catch(() => undefined);
  return response.status;
}

/** Owner bootstrap and console launch-code exchange must live inside this gate. */
export function OwnerApiKeyGate({ children, sessionClaim }: { children: ReactNode; sessionClaim?: Promise<ConsoleSessionClaim> }) {
  const [phase, setPhase] = useState<
    'checking' | 'ready' | 'login' | 'approval' | 'unavailable'
  >('checking');
  const [key, setKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const version = useRef(0);
  const active = useRef<AbortController | null>(null);

  const verify = useCallback((suppliedKey?: string) => {
    const current = ++version.current;
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    return Promise.resolve(sessionClaim)
      .then(async (claim) => ({ claim, status: await ownerAccessStatus(suppliedKey, controller.signal) }))
      .then(({ claim, status }) => {
        if (current !== version.current || controller.signal.aborted) return;
        if (status === 200) {
          if (suppliedKey !== undefined) setOwnerApiKey(suppliedKey);
          setKey('');
          setPhase('ready');
        } else if (status === 401) {
          clearOwnerApiKey();
          setPhase('login');
          if (suppliedKey !== undefined)
            setError('That owner API key was not accepted.');
        } else if (status === 403) {
          clearOwnerApiKey();
          setPhase('approval');
          setError(claim?.kind === 'refused' ? claim.warning : null);
        } else {
          setPhase('unavailable');
          setError(
            'Anima could not verify owner access. Check the daemon connection and retry.',
          );
        }
      })
      .catch(() => {
        if (current !== version.current || controller.signal.aborted) return;
        setPhase('unavailable');
        setError(
          'Anima could not verify owner access. Check the daemon connection and retry.',
        );
      })
      .finally(() => {
        if (current === version.current) setBusy(false);
      });
  }, [sessionClaim]);

  const startVerify = useCallback((suppliedKey?: string) => {
    setBusy(true);
    setError(null);
    void verify(suppliedKey);
  }, [verify]);

  useEffect(() => {
    const signOut = () => {
      version.current += 1;
      active.current?.abort();
      clearOwnerApiKey();
      setKey('');
      setError(null);
      setBusy(false);
      setPhase('approval');
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== CONSOLE_SESSION_STORAGE_KEY) return;
      if (event.storageArea !== window.localStorage) return;
      if (event.newValue === null) signOut();
      else startVerify();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener(CONSOLE_SIGNED_OUT, signOut);
    void verify();
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(CONSOLE_SIGNED_OUT, signOut);
      version.current += 1;
      active.current?.abort();
    };
  }, [startVerify, verify]);

  if (phase === 'ready') return <>{children}</>;
  return (
    <ConsoleEntry title="Open your Anima console" checking={phase === 'checking'}>
      {phase === 'checking' && <p role="status">Checking owner access…</p>}
      {phase === 'login' && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy && key.trim()) startVerify(key.trim());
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
              onChange={(event) => setKey(event.target.value)}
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
          onClick={() => startVerify()}
        >
          {phase === 'approval' ? 'Check owner access again' : 'Retry connection'}
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </ConsoleEntry>
  );
}
