import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { MailProvider, OAuthAppProvider } from '@animaos/sdk';
import { primaryBtnCls } from './ui-bits';
import { ConnectionRow, ServiceRow, type ServicePlaces } from './ServiceRow';
import {
  ServiceDirectoryContext,
  isListed,
  useServiceDirectory,
} from './ServiceDirectory';
import { BrandIcon } from './BrandIcon';
import { OAuthGuide } from './OAuthGuide';
import {
  OAuthSetupContext,
  OAuthSetupLink,
  type OAuthProvider,
} from './OAuthSetupLink';
import { AtSignIcon, CheckIcon, CopyIcon, RefreshIcon } from './icons';
import { PhosphorIcon } from './PhosphorIcon';
import { GoogleDriveCard } from './GoogleDriveCard';
import { MicrosoftFilesCard } from './MicrosoftFilesCard';
import { ConnectedAccountsPanel } from './connected-accounts/ConnectedAccountsPanel';
import { GenericEmailSettings } from './GenericEmailSettings';
import { McpConnectionsPanel } from './mcp/McpConnectionsPanel';
import { CommunityBundlesPanel } from './community-bundles/CommunityBundlesPanel';
import {
  SettingsCard,
  SettingsMore,
  SettingsSection,
} from './settings/SettingsKit';
import {
  ConnectorContext,
  connectorClient,
  useConnectorService,
} from '../hooks/useConnectorService';
import { useConnectorLifetime } from '../hooks/useConnectorLifetime';
import { useResetOnChange } from '../hooks/useResetOnChange';

const client = connectorClient;
const button =
  'rounded-lg border border-line px-3 py-2 text-xs text-ink-2 hover:bg-white/[0.04] disabled:cursor-not-allowed disabled:opacity-50';

function authorizationUrl(value: string, provider: 'google' | 'outlook') {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('The provider returned an invalid authorization link.');
  }
  const origin =
    provider === 'google'
      ? 'https://accounts.google.com'
      : 'https://login.microsoftonline.com';
  if (url.origin !== origin || url.username || url.password)
    throw new Error('The provider returned an invalid authorization link.');
  return url.href;
}
function Card({
  id,
  group,
  title,
  description,
  status,
  icon,
  children,
}: {
  id: string;
  group: string;
  title: string;
  description: string;
  status: string;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <ServiceRow
      alone={id === 'email'}
      id={id}
      group={group}
      title={title}
      summary={description}
      status={status}
      icon={icon}
    >
      {children}
    </ServiceRow>
  );
}
function ConnectionControls({
  name,
  configured,
  connected,
  status,
  account,
  busy,
  loading,
  error,
  consent,
  provider,
  onConnect,
  onDisconnect,
  onRefresh,
}: {
  name: string;
  configured: boolean;
  connected: boolean;
  status: string;
  account?: string | null;
  busy: boolean;
  loading: boolean;
  error: string | null;
  consent: string | null;
  provider: 'google' | 'outlook';
  onConnect: () => void;
  onDisconnect: () => void;
  onRefresh: () => void;
}) {
  const provName = provider === 'google' ? 'Google' : 'Microsoft';
  const expired = /reconnect/i.test(status);
  const unfinished = /awaiting/i.test(status);
  const needsAction = !connected || expired || unfinished;
  return (
    <div className="conn-panel">
      {account && (
        <p className="conn-account">
          <span>Account</span>
          <strong>{account}</strong>
        </p>
      )}
      {status === 'Setup required' && !loading && (
        <OAuthSetupLink
          provider={provider === 'google' ? 'google' : 'microsoft'}
        />
      )}
      {consent ? (
        <div className="conn-next">
          <p>One more step: finish signing in with {provName}.</p>
          <a
            href={consent}
            target="_blank"
            rel="noopener noreferrer"
            className="conn-btn conn-btn--primary"
          >
            Continue to {provName}
          </a>
        </div>
      ) : (expired || unfinished) && !loading ? (
        <p className="conn-note">
          {expired
            ? `${provName} needs you to sign in again.`
            : `Signing in with ${provName} was not finished. Reconnect to start again.`}
        </p>
      ) : null}
      <div className="conn-actions">
        <button
          type="button"
          className={`conn-btn${needsAction && !consent ? ' conn-btn--primary' : ''}`}
          disabled={busy || loading || !configured}
          onClick={onConnect}
        >
          {connected ? `Reconnect ${name}` : `Connect ${name}`}
        </button>
        {connected && (
          <button
            type="button"
            className="conn-btn"
            disabled={busy}
            onClick={onDisconnect}
          >
            Disconnect {name}
          </button>
        )}
        <button
          type="button"
          className="conn-btn conn-btn--icon"
          disabled={busy || loading}
          data-loading={loading || undefined}
          onClick={onRefresh}
          aria-label={`Refresh ${name}`}
          title="Refresh"
        >
          <RefreshIcon size={15} />
        </button>
      </div>
      {error && (
        <p role="alert" className="inline-error">
          {error}
        </p>
      )}
    </div>
  );
}
function MailCard({
  agentId,
  provider,
}: {
  agentId: string;
  provider: MailProvider;
}) {
  const context = useContext(ConnectorContext);
  const name =
    provider === 'email' ? 'Email' : provider === 'gmail' ? 'Gmail' : 'Outlook';
  const [consent, setConsent] = useState<string | null>(null);
  const resource = useConnectorService(() =>
    client.mailStatus(agentId, provider),
  );
  const connection = resource.data?.connector;
  useResetOnChange([connection?.status], () => {
    if (connection?.status === 'active') setConsent(null);
  });
  useResetOnChange([context.online, context.epoch, agentId], () => {
    setConsent(null);
  });
  const status = !resource.data
    ? resource.error
      ? 'Status unavailable'
      : ''
    : provider !== 'email' && !resource.data.configured
      ? 'Setup required'
      : !connection
        ? 'Not connected'
        : connection.status === 'active'
          ? 'Connected'
          : connection.status === 'reauthRequired'
            ? 'Reconnect required'
            : 'Awaiting authorization';
  return (
    <Card
      id={provider}
      group={
        provider === 'gmail'
          ? 'google'
          : provider === 'outlook'
            ? 'microsoft'
            : 'email'
      }
      title={name}
      description={
        provider === 'email'
          ? 'Any mailbox (IMAP/SMTP)'
          : 'Read mail, write drafts'
      }
      icon={
        provider === 'email' ? (
          <AtSignIcon size={18} />
        ) : (
          <BrandIcon brand={provider} />
        )
      }
      status={resource.loading && !status ? 'Loading connection…' : status}
    >
      {provider === 'email' ? (
        <>
          {connection?.accountLabel && (
            <p className="conn-account">
              <span>Account</span>
              <strong>{connection.accountLabel}</strong>
            </p>
          )}
          {connection?.email?.autoReply.enabled && (
            <p className="conn-note">
              Automatic replies enabled for{' '}
              {connection.email.autoReply.allowedSenders.length} allowed
              sender(s).
            </p>
          )}
          <GenericEmailSettings
            agentId={agentId}
            online={context.online}
            epoch={context.epoch}
            connected={!!connection}
            settings={connection?.email}
            busy={resource.busy || resource.loading}
            onConnect={(input) => {
              void resource.run(() =>
                client.connectGenericEmail(agentId, input),
              );
            }}
          />
          <div className="conn-actions">
            {connection && (
              <button
                type="button"
                className="conn-btn"
                disabled={resource.busy}
                onClick={() => {
                  void resource.run(() =>
                    client.disconnectMail(agentId, provider, connection.id),
                  );
                }}
              >
                Disconnect Email
              </button>
            )}
            <button
              type="button"
              className="conn-btn conn-btn--icon"
              disabled={resource.busy || resource.loading}
              data-loading={resource.loading || undefined}
              aria-label="Refresh Email"
              title="Refresh"
              onClick={() => void resource.refresh(true, true)}
            >
              <RefreshIcon size={15} />
            </button>
          </div>
          {resource.error && (
            <p role="alert" className="inline-error">
              {resource.error}
            </p>
          )}
        </>
      ) : (
        <ConnectionControls
          name={name}
          configured={resource.data?.configured ?? false}
          connected={!!connection}
          status={status}
          account={connection?.accountLabel}
          {...resource}
          consent={consent}
          provider={provider === 'gmail' ? 'google' : 'outlook'}
          onConnect={() => {
            setConsent(null);
            void resource.run(async () => {
              const result = await client.connectMail(agentId, provider);
              const url = authorizationUrl(
                result.consentUrl,
                provider === 'gmail' ? 'google' : 'outlook',
              );
              return url;
            }, setConsent);
          }}
          onDisconnect={() => {
            setConsent(null);
            void resource.run(() =>
              client.disconnectMail(agentId, provider, connection!.id),
            );
          }}
          onRefresh={() => void resource.refresh(true, true)}
        />
      )}
      {connection?.error && (
        <p role="alert" className="inline-error">
          {connection.error}
        </p>
      )}
      <p className="conn-foot">
        Nothing is sent until you approve it. Drafts wait{' '}
        <a href="#/work/drafts">under Work</a>.
      </p>
    </Card>
  );
}
/** The addresses the daemon registers at its default origin. Shown only when
 *  the daemon cannot answer, so the owner is never left without them. */
const DEFAULT_REDIRECT_URIS: Record<OAuthAppProvider, readonly string[]> = {
  google: [
    'http://127.0.0.1:8080/api/connectors/mail/gmail/callback',
    'http://127.0.0.1:8080/api/connectors/gcalendar/callback',
    'http://127.0.0.1:8080/api/connectors/gdrive/callback',
  ],
  microsoft: [
    'http://127.0.0.1:8080/api/connectors/mail/outlook/callback',
    'http://127.0.0.1:8080/api/connectors/microsoft-files/callback',
  ],
};

function OAuthAppCard({
  provider,
  onChanged,
}: {
  provider: OAuthAppProvider;
  onChanged: () => void;
}) {
  const context = useContext(ConnectorContext);
  const name = provider === 'google' ? 'Google' : 'Microsoft';
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [tenant, setTenant] = useState('common');
  const [validationError, setValidationError] = useState<string | null>(null);
  const resource = useConnectorService(() => client.oauthAppStatus(provider));
  const status = resource.data;
  const environmentManaged = status?.source === 'environment';
  useResetOnChange([context.owner, context.online, context.epoch], () => {
    setClientSecret('');
    setValidationError(null);
  });

  useResetOnChange([provider, status?.tenant], () => {
    if (provider === 'microsoft' && status?.tenant) setTenant(status.tenant);
  });

  const submit = () => {
    setValidationError(null);
    const submittedClientId = clientId.trim();
    const submittedClientSecret = clientSecret.trim();
    const submittedTenant = tenant.trim();
    if (!submittedClientId || !submittedClientSecret) {
      setValidationError('Client ID and client secret are required.');
      return;
    }
    setClientSecret('');
    void resource
      .run(() =>
        client.configureOauthApp(provider, {
          clientId: submittedClientId,
          clientSecret: submittedClientSecret,
          ...(provider === 'microsoft' && submittedTenant
            ? { tenant: submittedTenant }
            : {}),
        }),
      )
      .then((ok) => {
        if (!ok) return;
        setClientId('');
        setClientSecret('');
        onChanged();
      });
  };

  const assumed = !status && Boolean(resource.error);
  const uris =
    status?.redirectUris ?? (assumed ? DEFAULT_REDIRECT_URIS[provider] : []);
  const statusText =
    resource.loading && !status
      ? 'Loading setup…'
      : status?.configured
        ? 'Configured'
        : resource.error
          ? 'Status unavailable'
          : 'Not set up';
  return (
    <section aria-label={`${name} OAuth app`} className="oauth-card">
      <header className="oauth-head">
        <div>
          <h3>{name} OAuth app</h3>
          <p>
            {provider === 'google'
              ? 'One OAuth app enables Gmail, Google Calendar, and selected Google Drive files.'
              : 'Enables Outlook and Microsoft files.'}
          </p>
        </div>
        <span
          role="status"
          className="connections-row-status"
          data-tone={
            status?.configured ? 'ok' : resource.error ? 'attention' : 'idle'
          }
        >
          {statusText}
        </span>
      </header>
      {(status?.source || status?.clientIdHint) && (
        <dl className="oauth-facts">
          {status.source && (
            <div>
              <dt>Stored in</dt>
              <dd>
                {status.source === 'vault' ? 'Daemon vault' : 'Environment'}
              </dd>
            </div>
          )}
          {status.clientIdHint && (
            <div>
              <dt>Client ID</dt>
              <dd>
                <code>{status.clientIdHint}</code>
              </dd>
            </div>
          )}
        </dl>
      )}
      <OAuthGuide
        provider={provider}
        configured={status ? status.configured : null}
      />
      {uris.length > 0 && (
        <div className="oauth-uris">
          <p className="oauth-label">
            Redirect {uris.length === 1 ? 'URI' : 'URIs'}
          </p>
          {uris.map((uri) => (
            <div className="oauth-uri" key={uri}>
              <code>{uri}</code>
              <CopyButton text={uri} />
            </div>
          ))}
          {assumed && (
            <p className="oauth-hint">
              These are the default addresses. The daemon could not confirm
              them, so a custom public address would differ.{' '}
              <button
                type="button"
                className="oauth-inline"
                onClick={() => void resource.refresh(true, true)}
              >
                Try again
              </button>
            </p>
          )}
        </div>
      )}
      {environmentManaged && (
        <div className="oauth-note">
          <p>Managed through the daemon environment.</p>
          <p>These credentials cannot be replaced or removed in the UI.</p>
        </div>
      )}
      <form
        className="oauth-form"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <label className="oauth-field">
          Client ID
          <input
            className="field"
            aria-label={`${name} client ID`}
            value={clientId}
            onChange={(event) => setClientId(event.target.value)}
            disabled={resource.busy || environmentManaged}
          />
        </label>
        <label className="oauth-field">
          Client secret
          <input
            className="field"
            aria-label={`${name} client secret`}
            type="password"
            autoComplete="new-password"
            value={clientSecret}
            onChange={(event) => setClientSecret(event.target.value)}
            disabled={resource.busy || environmentManaged}
          />
        </label>
        {provider === 'microsoft' && (
          <label className="oauth-field oauth-wide">
            Tenant
            <input
              className="field"
              aria-label="Microsoft tenant"
              value={tenant}
              onChange={(event) => setTenant(event.target.value)}
              disabled={resource.busy || environmentManaged}
            />
            <span className="oauth-hint">
              “common” works for work and personal accounts.
            </span>
          </label>
        )}
        <div className="oauth-actions oauth-wide">
          <button
            className="oauth-save"
            type="submit"
            disabled={resource.busy || resource.loading || environmentManaged}
          >
            Save {name} OAuth app
          </button>
          {status?.source === 'vault' && (
            <button
              className="oauth-remove"
              type="button"
              disabled={resource.busy}
              onClick={() => {
                setValidationError(null);
                setClientSecret('');
                void resource
                  .run(() => client.removeOauthApp(provider))
                  .then((ok) => {
                    if (ok) onChanged();
                  });
              }}
            >
              Remove {name} OAuth app
            </button>
          )}
        </div>
      </form>
      {(validationError || resource.error) && (
        <p role="alert" className="inline-error">
          {validationError || resource.error}
        </p>
      )}
    </section>
  );
}

/** Copies a value and says so for a moment. */
function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      className="oauth-copy"
      aria-label={done ? 'Copied' : `Copy ${text}`}
      title={done ? 'Copied' : 'Copy'}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => setDone(false), 1500);
        } catch {
          // Without clipboard access the URI is still there to select.
        }
      }}
    >
      {done ? <CheckIcon size={15} /> : <CopyIcon size={15} />}
    </button>
  );
}

function CalendarCard({ agentId }: { agentId: string }) {
  const context = useContext(ConnectorContext);
  const [consent, setConsent] = useState<string | null>(null);
  const resource = useConnectorService(async (_explicit, current) => {
    const status = await client.calendarStatus(agentId);
    if (!current()) throw new Error('Obsolete connection');
    const [writes] = await Promise.allSettled([
      status.connector
        ? client.calendarWrites(agentId, status.connector.id)
        : Promise.resolve([]),
    ]);
    return {
      ...status,
      writes: writes.status === 'fulfilled' ? writes.value : [],
      writesError: writes.status === 'rejected',
    };
  });
  const connection = resource.data?.connector;
  const status = !resource.data
    ? resource.error
      ? 'Status unavailable'
      : ''
    : !resource.data.configured
      ? 'Setup required'
      : !connection
        ? 'Not connected'
        : connection.status === 'active'
          ? 'Connected'
          : connection.status === 'reauthRequired'
            ? 'Reconnect required'
            : 'Awaiting authorization';
  useResetOnChange([connection?.status], () => {
    if (connection?.status === 'active') setConsent(null);
  });
  useResetOnChange([context.online, context.epoch, agentId], () => {
    setConsent(null);
  });
  return (
    <Card
      id="calendar"
      group="google"
      title="Google Calendar"
      description="See your schedule, review changes"
      icon={<BrandIcon brand="google-calendar" />}
      status={resource.loading && !status ? 'Loading connection…' : status}
    >
      <ConnectionControls
        name="Google Calendar"
        configured={resource.data?.configured ?? false}
        connected={!!connection}
        status={status}
        account={connection?.accountLabel}
        {...resource}
        consent={consent}
        provider="google"
        onConnect={() => {
          setConsent(null);
          void resource.run(async () => {
            const result = await client.connectCalendar(agentId);
            return authorizationUrl(result.consentUrl, 'google');
          }, setConsent);
        }}
        onDisconnect={() => {
          setConsent(null);
          void resource.run(() =>
            client.disconnectCalendar(agentId, connection!.id),
          );
        }}
        onRefresh={() => void resource.refresh()}
      />
      {connection && (
        <div className="space-y-3 border-t border-line pt-4">
          <h3 className="text-sm font-medium text-ink">Calendar approvals</h3>
          {resource.data?.writesError && (
            <p role="alert" className="inline-error">
              Could not load calendar approvals. Refresh to try again.
            </p>
          )}
          {!resource.data?.writesError && !resource.data?.writes.length && (
            <p className="text-xs text-ink-3">
              No calendar changes awaiting review.
            </p>
          )}
          {resource.data?.writes.map((write) => (
            <article
              key={write.id}
              className="space-y-2 rounded-xl border border-line p-3 text-xs"
            >
              <p className="break-words font-medium text-ink">
                {write.summary}
              </p>
              <p className="text-ink-3">
                {write.operation} · {write.state}
              </p>
              <p className="break-words text-ink-2">{write.draft.title}</p>
              <p className="break-words text-ink-3">
                {write.draft.start} → {write.draft.end}
              </p>
              <p className="break-all text-ink-3">
                Calendar: {write.draft.calendarId}
              </p>
              {write.draft.location && (
                <p className="break-words text-ink-2">{write.draft.location}</p>
              )}
              {write.draft.description && (
                <p className="whitespace-pre-wrap break-words text-ink-2">
                  {write.draft.description}
                </p>
              )}
              {write.error && (
                <p role="alert" className="text-danger">
                  {write.error}
                </p>
              )}
              {write.state === 'pending' && (
                <div className="flex flex-wrap gap-2">
                  <button
                    className={primaryBtnCls}
                    disabled={resource.busy || connection.status !== 'active'}
                    onClick={() =>
                      void resource.run(() =>
                        client.approveCalendarWrite(
                          agentId,
                          connection.id,
                          write.id,
                        ),
                      )
                    }
                  >
                    Approve calendar change
                  </button>
                  <button
                    className={button}
                    disabled={resource.busy}
                    onClick={() =>
                      void resource.run(() =>
                        client.rejectCalendarWrite(
                          agentId,
                          connection.id,
                          write.id,
                        ),
                      )
                    }
                  >
                    Reject change
                  </button>
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </Card>
  );
}
/** Everything the agent is connected to: what works or needs the owner first,
 *  then what can be added, then what goes with it. */
export function ConnectorsView({
  agentId,
  agentName = 'anima',
  telegram,
  telegramStatus = null,
  discord,
  discordStatus = null,
  disabled = false,
  online = true,
  epoch = 0,
  onMcpGrantsChanged,
  onMcpBusyChanged,
  onMcpPermissionsUncertain,
  mcpPermissionsUncertain = false,
  mcpPermissionsBusy = false,
}: {
  agentId: string;
  agentName?: string;
  telegram: ReactNode;
  /** Where Telegram stands, or null when it is not connected. */
  telegramStatus?: string | null;
  discord?: ReactNode;
  /** Where Discord stands, or null when it is not connected. */
  discordStatus?: string | null;
  disabled?: boolean;
  online?: boolean;
  epoch?: number;
  onMcpGrantsChanged?: (toolNames: string[]) => void | Promise<void>;
  onMcpBusyChanged?: (busy: boolean) => void;
  onMcpPermissionsUncertain?: () => void;
  mcpPermissionsUncertain?: boolean;
  mcpPermissionsBusy?: boolean;
}) {
  const lifetime = useConnectorLifetime(agentId, online, epoch);
  const [ownerBusy, setOwnerBusy] = useState(false);
  const directory = useServiceDirectory();
  const [connected, setConnected] = useState<HTMLElement | null>(null);
  const [add, setAdd] = useState<HTMLElement | null>(null);
  const places: ServicePlaces = { connected, add };
  const [servers, setServers] = useState<{
    count: number;
    trouble: boolean;
  } | null>(null);
  const [bundles, setBundles] = useState<number | null>(null);
  const page = useRef<HTMLElement>(null);
  /** Opens the sign-in setup and puts the cursor in this provider's first
   *  field. */
  const openOAuthSetup = (provider: OAuthProvider) => {
    const row =
      page.current?.querySelector<HTMLDetailsElement>('#settings-sign-in');
    if (!row) return;
    row.open = true;
    const name = provider === 'google' ? 'Google' : 'Microsoft';
    requestAnimationFrame(() => {
      row.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
      row
        .querySelector<HTMLInputElement>(
          `input[aria-label="${name} client ID"]`,
        )
        ?.focus({ preventScroll: true });
    });
  };
  const busyClaims = useRef(0);
  const [mcpRefreshRequired, setMcpRefreshRequired] = useState(false);
  useResetOnChange([lifetime.token], () => {
    setOwnerBusy(false);
    setMcpRefreshRequired(false);
  });
  useLayoutEffect(() => {
    busyClaims.current = 0;
  }, [lifetime.token]);
  const reportOwnerBusy = (busy: boolean) => {
    if (!lifetime.matches(lifetime.token)) return;
    busyClaims.current = Math.max(0, busyClaims.current + (busy ? 1 : -1));
    const active = busyClaims.current > 0;
    if (lifetime.isCurrent(lifetime.token)) setOwnerBusy(active);
    onMcpBusyChanged?.(active);
  };
  const [oauthGeneration, setOauthGeneration] = useState({
    google: 0,
    microsoft: 0,
  });
  const oauthChanged = (provider: OAuthAppProvider) =>
    setOauthGeneration((current) => ({
      ...current,
      [provider]: current[provider] + 1,
    }));
  const serverStatus =
    servers === null
      ? ''
      : servers.trouble
        ? 'A server has an error'
        : servers.count > 0
          ? 'Connected'
          : 'Not connected';
  const bundleStatus =
    bundles === null ? '' : bundles > 0 ? 'Connected' : 'Not connected';
  const anyConnected =
    directory.entries.some((entry) => isListed(entry.status)) ||
    [
      telegramStatus ?? '',
      discordStatus ?? '',
      serverStatus,
      bundleStatus,
    ].some(isListed);

  return (
    <ConnectorContext.Provider
      value={{ owner: agentId, online, epoch, disabled }}
    >
      <ServiceDirectoryContext.Provider value={directory}>
        <OAuthSetupContext.Provider value={openOAuthSetup}>
          <section
            ref={page}
            aria-label="Connections"
            className="connections-page"
          >
            {!online && (
              <p role="status" className="sk-page-note">
                Offline. Reconnect to see how your connections stand.
              </p>
            )}
            <div hidden={!anyConnected}>
              <SettingsSection title="Connected">
                <div className="sk-card" ref={setConnected} />
              </SettingsSection>
            </div>
            <SettingsSection title="Add">
              <div className="sk-card" ref={setAdd} />
            </SettingsSection>
            <ConnectionRow
              id="google"
              order={1}
              title="Google"
              summary="Email, calendar and Drive"
              icon={<BrandIcon brand="gmail" />}
              places={places}
            >
              <div className="sk-card">
                <MailCard
                  key={`${agentId}:gmail:${oauthGeneration.google}`}
                  agentId={agentId}
                  provider="gmail"
                />
                <CalendarCard
                  key={`${agentId}:calendar:${oauthGeneration.google}`}
                  agentId={agentId}
                />
                <GoogleDriveCard
                  key={`${agentId}:drive:${oauthGeneration.google}`}
                  agentId={agentId}
                  online={online}
                  epoch={epoch}
                  disabled={disabled}
                />
              </div>
            </ConnectionRow>
            <ConnectionRow
              id="telegram"
              order={2}
              title="Telegram"
              summary={`Talk to ${agentName} from your phone`}
              icon={<BrandIcon brand="telegram" />}
              status={telegramStatus ?? 'Not connected'}
              places={places}
            >
              <p>
                Private chats join your main chat; groups get their own thread.
              </p>
              {telegram}
            </ConnectionRow>
            {discord && (
              <ConnectionRow
                id="discord"
                order={3}
                title="Discord"
                summary={`Talk to ${agentName} in your server`}
                icon={<BrandIcon brand="discord" />}
                status={discordStatus ?? 'Not connected'}
                places={places}
              >
                {discord}
              </ConnectionRow>
            )}
            <ConnectionRow
              id="microsoft"
              order={4}
              title="Microsoft 365"
              summary="Email, OneDrive and SharePoint"
              icon={<BrandIcon brand="outlook" />}
              places={places}
            >
              <div className="sk-card">
                <MailCard
                  key={`${agentId}:outlook:${oauthGeneration.microsoft}`}
                  agentId={agentId}
                  provider="outlook"
                />
                <MicrosoftFilesCard
                  key={`${agentId}:microsoft-files:${oauthGeneration.microsoft}`}
                  agentId={agentId}
                  online={online}
                  epoch={epoch}
                  disabled={disabled || ownerBusy}
                />
              </div>
            </ConnectionRow>
            <ConnectionRow
              id="email"
              order={5}
              title="Other email"
              summary="Any account with IMAP"
              icon={<AtSignIcon size={18} />}
              places={places}
            >
              <MailCard
                key={`${agentId}:email`}
                agentId={agentId}
                provider="email"
              />
            </ConnectionRow>
            <ConnectionRow
              id="servers"
              order={6}
              title="Tool servers"
              summary={
                servers && servers.count > 0
                  ? `${servers.count} ${servers.count === 1 ? 'server' : 'servers'}`
                  : 'Add your own tools with MCP'
              }
              icon={<PhosphorIcon name="plug" size={18} />}
              status={online ? serverStatus : 'Not connected'}
              places={places}
              cue="Add"
            >
              <McpConnectionsPanel
                key={`${agentId}:mcp`}
                agentId={agentId}
                online={online}
                epoch={epoch}
                disabled={disabled || ownerBusy || mcpRefreshRequired}
                permissionsUncertain={mcpPermissionsUncertain}
                permissionsBusy={mcpPermissionsBusy || ownerBusy}
                onServers={setServers}
                onGrantsChanged={async (names) => {
                  await onMcpGrantsChanged?.(names);
                  if (lifetime.isCurrent(lifetime.token))
                    setMcpRefreshRequired(false);
                }}
                onBusyChanged={reportOwnerBusy}
                onPermissionsUncertain={onMcpPermissionsUncertain}
              />
              {mcpRefreshRequired && (
                <p>
                  A bundle changed what is saved here. Use Refresh status before
                  editing these servers; what you typed is kept.
                </p>
              )}
            </ConnectionRow>
            <ConnectionRow
              id="bundles"
              order={7}
              title="Bundles"
              summary={
                bundles
                  ? `${bundles} installed`
                  : 'Ready-made sets of servers and skills'
              }
              icon={<PhosphorIcon name="folder" size={18} />}
              status={online ? bundleStatus : 'Not connected'}
              places={places}
              cue="Add"
            >
              <CommunityBundlesPanel
                key={`${agentId}:bundles`}
                agentId={agentId}
                online={online}
                epoch={epoch}
                disabled={disabled || ownerBusy}
                permissionsUncertain={mcpPermissionsUncertain}
                permissionsBusy={mcpPermissionsBusy || ownerBusy}
                onInstalled={setBundles}
                onGrantsChanged={async (names) => {
                  await onMcpGrantsChanged?.(names);
                  if (lifetime.isCurrent(lifetime.token))
                    setMcpRefreshRequired(true);
                }}
                onBusyChanged={reportOwnerBusy}
                onPermissionsUncertain={onMcpPermissionsUncertain}
              />
            </ConnectionRow>
            <SettingsSection title="More">
              <SettingsCard>
                <ConnectedAccountsPanel
                  agentId={agentId}
                  online={online}
                  epoch={epoch}
                  disabled={disabled || ownerBusy}
                  onGrantsChanged={onMcpGrantsChanged}
                />
                <SettingsMore
                  eager
                  part="sign-in"
                  title="Google and Microsoft sign-in"
                  description="Your own app details, needed once before you connect them"
                >
                  <div className="oauth-grid">
                    <OAuthAppCard
                      key={`${agentId}:google`}
                      provider="google"
                      onChanged={() => oauthChanged('google')}
                    />
                    <OAuthAppCard
                      key={`${agentId}:microsoft`}
                      provider="microsoft"
                      onChanged={() => oauthChanged('microsoft')}
                    />
                  </div>
                </SettingsMore>
              </SettingsCard>
            </SettingsSection>
          </section>
        </OAuthSetupContext.Provider>
      </ServiceDirectoryContext.Provider>
    </ConnectorContext.Provider>
  );
}
