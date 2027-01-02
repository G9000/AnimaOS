import { useCallback, useState, useSyncExternalStore } from 'react';
import { useDeadlineClock } from '../hooks/useClock';
import { useLatest } from '../hooks/useLatest';
import { createChatGptConnection } from '../lib/chatgpt-connection';

const verificationUrl = 'https://auth.openai.com/codex/device';
const buttonClass = 'ui-button';
const compactButtonClass =
  'onboarding__button onboarding__button--secondary onboarding__button--small';

export function ChatGptConnection({
  onConnectionChange,
  onModelScopeChange,
  compact = false,
}: {
  compact?: boolean;
  onConnectionChange?: (accountId: string | null) => void | Promise<void>;
  onModelScopeChange?: (pending: boolean) => void;
}) {
  const [connection] = useState(createChatGptConnection);
  const accountChange = useLatest(onConnectionChange);
  const modelScopeChange = useLatest(onModelScopeChange);
  const subscribe = useCallback(
    (changed: () => void) =>
      connection.subscribe({
        changed,
        accountChanged: (accountId) => accountChange.current?.(accountId),
        modelScopeChanged: (pending) => modelScopeChange.current?.(pending),
      }),
    [connection, accountChange, modelScopeChange],
  );
  const { status, error, busy } = useSyncExternalStore(
    subscribe,
    connection.get,
  );
  const login = status?.login;
  const now = useDeadlineClock([
    status?.credentialExpiresAtMs ?? Infinity,
    login?.expiresAtMs ?? Infinity,
  ]);
  const expired = Boolean(login && now >= login.expiresAtMs);

  return (
    <section
      aria-label="ChatGPT subscription"
      className={
        compact
          ? 'onboarding__connection'
          : 'chatgpt-connection space-y-3 border border-line p-4'
      }
    >
      {!compact && (
        <h3 className="text-sm font-semibold text-ink">ChatGPT subscription</h3>
      )}
      {!status?.connected && (
        <p className="text-xs leading-relaxed text-ink-3">
          Your ChatGPT plan covers these requests. Enable device-code login in
          ChatGPT security settings or ask your workspace administrator to allow
          it.
        </p>
      )}
      <p role="status" className="text-sm text-ink-2">
        {busy
          ? 'Updating ChatGPT connection…'
          : !status
            ? 'ChatGPT connection status is unavailable.'
            : status.connected
              ? `Connected${status.planType ? ` · ${status.planType}` : ''}`
              : expired
                ? 'Sign-in expired. Start again for a new code.'
                : login
                  ? 'Waiting for you to finish signing in…'
                  : 'ChatGPT is not connected.'}
      </p>
      {status?.connected && status.credentialExpiresAtMs !== undefined && (
        <p className="text-xs text-ink-3">
          {status.credentialExpiresAtMs <= now
            ? 'The access token needs renewal. Anima will try to renew it on the next request.'
            : `Access token expires ${new Date(status.credentialExpiresAtMs).toLocaleString()}. Anima renews it on demand.`}
        </p>
      )}
      {status?.connected && status.accountId && (
        <p className="break-all text-xs text-ink-3">
          Account · {status.accountId}
        </p>
      )}
      {(error || status?.error) && (
        <p role="alert" className="text-sm text-danger">
          {error || status?.error}
        </p>
      )}
      {login && !expired && (
        <div className="space-y-2 text-sm text-ink">
          <p>
            Enter this code on OpenAI:{' '}
            <strong className="select-all font-mono">{login.userCode}</strong>
          </p>
          <p className="text-xs text-ink-3">
            Expires at {new Date(login.expiresAtMs).toLocaleTimeString()}.
          </p>
          {login.verificationUrl === verificationUrl ? (
            <a
              href={verificationUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-block text-accent underline"
            >
              Continue on OpenAI
            </a>
          ) : (
            <p role="alert" className="text-danger">
              The daemon returned an unexpected verification address. Cancel and
              try again.
            </p>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {status?.connected ? (
          <button
            type="button"
            className={compact ? compactButtonClass : buttonClass}
            disabled={busy}
            onClick={() => connection.request('disconnect')}
          >
            Disconnect ChatGPT
          </button>
        ) : !login || expired ? (
          <button
            type="button"
            className={compact ? compactButtonClass : buttonClass}
            disabled={busy}
            onClick={() => connection.request('login')}
          >
            Connect ChatGPT
          </button>
        ) : null}
        {login && (
          <button
            type="button"
            className={compact ? compactButtonClass : buttonClass}
            disabled={busy}
            onClick={() => connection.request('cancel')}
          >
            Cancel sign-in
          </button>
        )}
        {error && (
          <button
            type="button"
            className={compact ? compactButtonClass : buttonClass}
            disabled={busy}
            onClick={() => connection.request('status')}
          >
            Refresh connection
          </button>
        )}
        {!status && error && (
          <button
            type="button"
            className={compact ? compactButtonClass : buttonClass}
            disabled={busy}
            onClick={() => connection.request('disconnect')}
          >
            Clear saved ChatGPT connection
          </button>
        )}
      </div>
    </section>
  );
}
