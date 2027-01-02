import { useCallback, useState } from 'react';
import { useLatest } from '../../hooks/useLatest';
import { useRenderScope } from '../../hooks/useRenderScope';
import { useResource } from '../../hooks/useResource';
import type { ResourceState } from '../../lib/resource';
import type {
  McpConnection,
  McpOAuthStart,
  McpOAuthStatus,
  mcpOwnerApi,
} from '../../lib/daemon-api';

export type McpOAuthApi = Pick<
  typeof mcpOwnerApi,
  'startOAuth' | 'getOAuthStatus' | 'cancelOAuth' | 'signOutOAuth'
>;
interface Account {
  status: McpOAuthStatus | null;
  attempt: McpOAuthStart | null;
  error: string | null;
  checking: boolean;
  watching: boolean;
}

interface McpOAuthAccountProps {
  connection: McpConnection;
  api: McpOAuthApi;
  lifetime: object;
  blocked: boolean;
  stale: boolean;
  runAction: (action: () => Promise<void>) => Promise<void>;
  onSettled: () => void;
}

const POLL_MS = 2000;
const unread: Account = {
  status: null,
  attempt: null,
  error: null,
  checking: true,
  watching: false,
};
// Why: an attempt started here already waits before each read.
const nextAccountRead = ({ data }: ResourceState<Account>) =>
  data?.watching ? (data.attempt ? 0 : POLL_MS) : null;

const button = 'ui-button';
const loopback = (host: string) =>
  ['127.0.0.1', '[::1]', 'localhost'].includes(host);

function safeAuthorizationUrl(raw: string, resource: string): boolean {
  try {
    const url = new URL(raw);
    const endpoint = new URL(resource);
    return (
      !url.username &&
      !url.password &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' &&
          loopback(url.hostname) &&
          loopback(endpoint.hostname)))
    );
  } catch {
    return false;
  }
}

function pause(signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, POLL_MS);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

// Why: account credentials and callback codes stay in the daemon.
export function McpOAuthAccount(props: McpOAuthAccountProps) {
  const { api, connection, lifetime } = props;
  const { generation } = useRenderScope(
    api,
    connection.agentId,
    connection.id,
    connection.endpoint,
    connection.version,
    lifetime,
  );
  return <ConnectionAccount key={generation} {...props} />;
}

function ConnectionAccount({
  connection,
  api,
  blocked,
  stale,
  runAction,
  onSettled,
}: McpOAuthAccountProps) {
  const { agentId, id } = connection;
  const [clientId, setClientId] = useState('');
  const settled = useLatest(onSettled);
  const availability = useRenderScope(stale);
  const currentAvailability = useLatest(availability);
  const readAccount = useCallback(
    async (
      signal: AbortSignal,
      current: () => Account | undefined,
    ): Promise<Account> => {
      // Why: leave time for the browser sign-in before the first poll.
      if (current()?.attempt) await pause(signal);
      const shown = current() ?? unread;
      if (signal.aborted) return shown;
      try {
        const status = await api.getOAuthStatus(agentId, id, { signal });
        const { attempt, watching } = current() ?? unread;
        const pending = status.state === 'pending';
        if (!signal.aborted && !pending && (watching || attempt))
          settled.current();
        return {
          status,
          attempt:
            pending && attempt?.attemptId === status.attemptId ? attempt : null,
          error: current()?.error ?? null,
          checking: false,
          watching: pending,
        };
      } catch {
        return {
          status: current()?.status ?? null,
          attempt: null,
          error:
            'Account status is unavailable. Refresh status before trying again.',
          checking: false,
          watching: false,
        };
      }
    },
    [api, agentId, id, settled],
  );
  const account = useResource<Account>(readAccount, {
    enabled: !stale,
    nextRead: nextAccountRead,
  });
  const { status, attempt, error, checking } = account.data ?? unread;
  const show = (change: Partial<Account>) =>
    account.setData((shown = unread) => ({ ...shown, ...change }));
  const isLate = () =>
    !account.isCurrent() || currentAvailability.current !== availability;

  async function start() {
    await runAction(async () => {
      // Why: opening during the click avoids popup
      // blocking; the provider must not get an opener.
      let popup: Window | null = null;
      try {
        popup = window.open('about:blank', '_blank');
        if (popup) {
          popup.opener = null;
          const referrer = popup.document.createElement('meta');
          referrer.name = 'referrer';
          referrer.content = 'no-referrer';
          popup.document.head.append(referrer);
        }
      } catch {
        popup?.close();
        popup = null;
      }
      try {
        const next = await api.startOAuth(agentId, id, {
          expectedVersion: connection.version,
          ...(clientId.trim() ? { clientId: clientId.trim() } : {}),
        });
        if (isLate()) {
          popup?.close();
          return;
        }
        if (!safeAuthorizationUrl(next.authorizationUrl, connection.endpoint)) {
          popup?.close();
          show({
            error:
              'The sign-in link could not be verified. Refresh status before trying again.',
          });
          return;
        }
        show({
          attempt: next,
          status: {
            state: 'pending',
            attemptId: next.attemptId,
            expiresAt: next.expiresAt,
          },
          error: null,
        });
        void account.refresh();
        try {
          popup?.location.replace(next.authorizationUrl);
        } catch {
          popup?.close();
        }
      } catch (caught) {
        popup?.close();
        if (!isLate())
          show({
            error:
              'Sign-in could not be confirmed. Refresh status before trying again.',
          });
        throw caught;
      }
    });
  }

  async function end(signOut: boolean) {
    await runAction(async () => {
      try {
        if (signOut)
          await api.signOutOAuth(agentId, id, {
            expectedVersion: connection.version,
          });
        else if (status?.attemptId)
          await api.cancelOAuth(agentId, id, {
            expectedVersion: connection.version,
            attemptId: status.attemptId,
          });
        else return;
        if (isLate()) return;
        show({
          attempt: null,
          status: { state: 'signed_out' },
          error: null,
          watching: false,
        });
        if (attempt) void account.refresh();
        settled.current();
      } catch (caught) {
        if (!isLate())
          show({
            error:
              'The account change could not be confirmed. Refresh status before trying again.',
          });
        throw caught;
      }
    });
  }

  const pending = status?.state === 'pending';
  const signedIn = status?.state === 'connected';
  const uncertain = stale || checking || !!error;
  return (
    <div
      className="space-y-2 rounded-lg border border-line p-3 text-xs"
      aria-label="Account sign-in"
    >
      <p className="font-medium">Account connection</p>
      <p role="status" className="text-ink-3">
        {stale
          ? 'Account status unavailable — refresh to verify'
          : checking
            ? 'Checking account status…'
            : pending
              ? 'Waiting for browser sign-in'
              : signedIn
                ? 'Account signed in'
                : status?.state === 'needs_sign_in'
                  ? 'Sign in again to reconnect this account'
                  : status?.state === 'failed'
                    ? 'Sign-in did not finish. Try again.'
                    : 'No account signed in'}
      </p>
      <p className="text-ink-3">
        Sign in to this server in your browser. Account access follows the
        agent’s tool permissions.
      </p>
      {error && <p role="alert">{error}</p>}
      {!uncertain &&
        pending &&
        attempt &&
        status.attemptId === attempt.attemptId && (
          <a
            className="inline-block underline"
            href={attempt.authorizationUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            Continue sign-in in browser
          </a>
        )}
      <div className="flex flex-wrap gap-2">
        {!pending && (
          <button
            className={button}
            disabled={blocked || uncertain}
            onClick={() => void start()}
          >
            {signedIn ? 'Sign in again' : 'Sign in'}
          </button>
        )}
        {pending && (
          <button
            className={button}
            disabled={blocked || uncertain || !status.attemptId}
            onClick={() => void end(false)}
          >
            Cancel sign-in
          </button>
        )}
        {(signedIn || connection.hasOAuthCredential) && (
          <button
            className={button}
            disabled={blocked || uncertain}
            onClick={() => void end(true)}
          >
            Sign out
          </button>
        )}
        {error && (
          <button
            className={button}
            disabled={blocked || stale}
            onClick={() => {
              show({ error: null, checking: true });
              void account.refresh();
            }}
          >
            Check account status
          </button>
        )}
      </div>
      {!pending && (
        <details>
          <summary>Advanced sign-in settings</summary>
          <label className="mt-2 block">
            Client ID (optional)
            <input
              className="field mt-1 w-full"
              value={clientId}
              maxLength={2048}
              autoComplete="off"
              disabled={blocked || uncertain}
              onChange={(event) => setClientId(event.target.value)}
            />
          </label>
          <p className="mt-1 text-ink-3">
            Only needed when the provider requires a pre-registered app. Use a
            public desktop client.
          </p>
        </details>
      )}
      {(signedIn || connection.hasOAuthCredential) && (
        <p className="text-ink-3">
          Disconnect server keeps this sign-in. Sign out removes credentials
          from this device; manage other sessions with the provider.
        </p>
      )}
    </div>
  );
}
