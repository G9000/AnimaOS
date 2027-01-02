import {
  CONSOLE_SESSION_STORAGE_KEY,
  CONSOLE_SIGNED_OUT,
  consoleSessionHeaders,
  type ConsoleSessionClaim,
} from './console-session';
import {
  clearOwnerApiKey,
  ownerApiKeyHeaders,
  setOwnerApiKey,
} from './owner-api-key';

const UNVERIFIED =
  'Anima could not verify owner access. Check the daemon connection and retry.';

interface OwnerAccess {
  phase: 'checking' | 'ready' | 'login' | 'approval' | 'unavailable';
  key: string;
  error: string | null;
  busy: boolean;
}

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

export function createOwnerAccess() {
  let state: OwnerAccess = {
    phase: 'checking',
    key: '',
    error: null,
    busy: true,
  };
  let notify: (() => void) | undefined;
  let sessionClaim: Promise<ConsoleSessionClaim> | undefined;
  let checking: AbortController | null = null;

  const publish = (change: Partial<OwnerAccess>) => {
    state = { ...state, ...change };
    notify?.();
  };
  const settle = (
    status: number,
    suppliedKey: string | undefined,
    claim: ConsoleSessionClaim | undefined,
  ) => {
    if (status === 200) {
      if (suppliedKey !== undefined) setOwnerApiKey(suppliedKey);
      publish({ phase: 'ready', key: '', busy: false });
    } else if (status === 401) {
      clearOwnerApiKey();
      publish({
        phase: 'login',
        busy: false,
        ...(suppliedKey !== undefined && {
          error: 'That owner API key was not accepted.',
        }),
      });
    } else if (status === 403) {
      clearOwnerApiKey();
      publish({
        phase: 'approval',
        error: claim?.kind === 'refused' ? claim.warning : null,
        busy: false,
      });
    } else {
      publish({ phase: 'unavailable', error: UNVERIFIED, busy: false });
    }
  };
  const verify = async (suppliedKey?: string) => {
    checking?.abort();
    const controller = new AbortController();
    const { signal } = controller;
    checking = controller;
    try {
      const claim = await sessionClaim;
      const status = await ownerAccessStatus(suppliedKey, signal);
      if (!signal.aborted) settle(status, suppliedKey, claim);
    } catch {
      if (!signal.aborted)
        publish({ phase: 'unavailable', error: UNVERIFIED, busy: false });
    }
  };
  const verifyAgain = (suppliedKey?: string) => {
    publish({ busy: true, error: null });
    void verify(suppliedKey);
  };
  const signOut = () => {
    checking?.abort();
    clearOwnerApiKey();
    publish({ phase: 'approval', key: '', error: null, busy: false });
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== CONSOLE_SESSION_STORAGE_KEY) return;
    if (event.storageArea !== window.localStorage) return;
    if (event.newValue === null) signOut();
    else verifyAgain();
  };

  return {
    get: () => state,
    setKey: (key: string) => publish({ key }),
    verifyAgain,
    subscribe(listener: () => void, claim?: Promise<ConsoleSessionClaim>) {
      notify = listener;
      sessionClaim = claim;
      window.addEventListener('storage', onStorage);
      window.addEventListener(CONSOLE_SIGNED_OUT, signOut);
      void verify();
      return () => {
        window.removeEventListener('storage', onStorage);
        window.removeEventListener(CONSOLE_SIGNED_OUT, signOut);
        checking?.abort();
        notify = undefined;
      };
    },
  };
}
