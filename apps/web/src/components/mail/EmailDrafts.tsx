import type { MailDraft, MailProvider } from '@animaos/sdk';
import { useContext, useEffect, useState } from 'react';

import {
  ConnectorContext,
  connectorClient as client,
  useConnectorService,
} from '../../hooks/useConnectorService';
import { QuoteMailReview } from '../sessions/QuoteMailReview';
import {
  SettingsCard,
  SettingsEmpty,
  SettingsLine,
  SettingsMore,
  SettingsSection,
} from '../settings/SettingsKit';

const PROVIDERS = ['gmail', 'outlook', 'email'] as const;
const NAMES: Record<MailProvider, string> = {
  gmail: 'Gmail',
  outlook: 'Outlook',
  email: 'Email',
};

const isOpen = (draft: MailDraft) =>
  draft.state !== 'sent' && draft.state !== 'rejected';

/** Emails the agent wrote. Each one waits here until the owner sends it or
 *  throws it away; nothing leaves on its own from this page. */
export function EmailDrafts({
  agentId,
  agentName,
  online,
  epoch,
  disabled,
}: {
  agentId: string;
  agentName: string;
  online: boolean;
  epoch: number;
  disabled: boolean;
}) {
  const [rows, setRows] = useState<Partial<Record<MailProvider, number>>>({});
  const shown = Object.values(rows).reduce((sum, count) => sum + count, 0);
  return (
    <ConnectorContext.Provider
      value={{ owner: agentId, online, epoch, disabled }}
    >
      <SettingsSection
        id="email-drafts-heading"
        title="Email drafts"
        part="drafts"
      >
        <SettingsCard>
          {PROVIDERS.map((provider) => (
            <AccountDrafts
              key={`${agentId}:${provider}`}
              agentId={agentId}
              provider={provider}
              onRows={(count) =>
                setRows((current) =>
                  current[provider] === count
                    ? current
                    : { ...current, [provider]: count },
                )
              }
            />
          ))}
          {shown === 0 && (
            <SettingsEmpty>
              {online
                ? `No drafts. An email ${agentName} writes waits here until you send it.`
                : 'Reconnect to see drafts.'}
            </SettingsEmpty>
          )}
        </SettingsCard>
      </SettingsSection>
    </ConnectorContext.Provider>
  );
}

function AccountDrafts({
  agentId,
  provider,
  onRows,
}: {
  agentId: string;
  provider: MailProvider;
  onRows: (count: number) => void;
}) {
  const { online } = useContext(ConnectorContext);
  const name = NAMES[provider];
  const [to, setTo] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [deleting, setDeleting] = useState<string | null>(null);
  const resource = useConnectorService(async (_explicit, current) => {
    const status = await client.mailStatus(agentId, provider);
    if (!current()) throw new Error('Obsolete connection');
    const id = status.connector?.id;
    if (!id) return { connector: null, drafts: [], failed: false };
    try {
      return {
        connector: status.connector,
        drafts: await client.mailDrafts(agentId, provider, id),
        failed: false,
      };
    } catch {
      return { connector: status.connector, drafts: [], failed: true };
    }
  });
  const connection = online ? (resource.data?.connector ?? null) : null;
  const active = connection?.status === 'active';
  const drafts = connection ? (resource.data?.drafts ?? []) : [];
  const waiting = drafts.filter(isOpen);
  const finished = drafts.filter((draft) => !isOpen(draft));
  const failed = Boolean(connection && resource.data?.failed);
  const rows =
    waiting.length +
    (finished.length > 0 ? 1 : 0) +
    (failed || (connection && resource.error) ? 1 : 0) +
    (active ? 1 : 0);
  useEffect(() => {
    onRows(rows);
    // Only the number of rows matters to the card.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);
  if (!connection) return null;

  const settle = (draft: MailDraft, send: boolean) => {
    setDeleting(null);
    void resource.run(() =>
      send
        ? client.approveMailDraft(agentId, provider, connection.id, draft.id)
        : client.rejectMailDraft(agentId, provider, connection.id, draft.id),
    );
  };

  return (
    <>
      {(failed || resource.error) && (
        <div className="sk-row">
          <p role="alert" className="inline-error">
            {resource.error ??
              `Could not load the ${name} drafts. They are safe; try again.`}
          </p>
          <div className="sk-actions">
            <button
              type="button"
              className="ui-button"
              disabled={resource.busy || resource.loading}
              onClick={() => void resource.refresh(true, true)}
            >
              Try again
            </button>
          </div>
        </div>
      )}
      {waiting.map((draft) => (
        <SettingsMore
          key={draft.id}
          eager
          title={draft.subject || '(No subject)'}
          description={
            draft.state === 'unknown' ? (
              <span className="settings-late">It may have been sent</span>
            ) : draft.state === 'pending' ? (
              `Not sent. To ${draft.to.join(', ')}`
            ) : (
              `To ${draft.to.join(', ')} · ${draft.state}`
            )
          }
        >
          {draft.quoteReview ? (
            <QuoteMailReview
              key={`${draft.id}.${draft.state}.${draft.quoteReview.version}`}
              agentId={agentId}
              draft={draft}
              account={connection}
              disabled={resource.busy}
              onResolved={() => void resource.refresh()}
              onRefresh={() => void resource.refresh()}
            />
          ) : (
            <>
              <p className="sk-pre">{draft.body}</p>
              {draft.error && (
                <p role="alert" className="inline-error">
                  {draft.error}
                </p>
              )}
              {draft.state === 'unknown' && (
                <p>
                  Delivery is uncertain. Check your sent mail before creating
                  another draft.
                </p>
              )}
              {draft.state === 'pending' && (
                <div className="sk-actions">
                  {deleting === draft.id ? (
                    <>
                      <span>Delete this draft? It cannot come back.</span>
                      <button
                        type="button"
                        className="ui-button"
                        disabled={resource.busy}
                        onClick={() => settle(draft, false)}
                      >
                        Delete draft
                      </button>
                      <button
                        type="button"
                        className="ui-button"
                        onClick={() => setDeleting(null)}
                      >
                        Keep it
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="ui-button is-primary"
                        disabled={resource.busy || !active}
                        onClick={() => settle(draft, true)}
                      >
                        Send
                      </button>
                      <button
                        type="button"
                        className="ui-button"
                        disabled={resource.busy}
                        onClick={() => setDeleting(draft.id)}
                      >
                        Delete
                      </button>
                    </>
                  )}
                </div>
              )}
              {!active && draft.state === 'pending' && (
                <p>Sign in to {name} again under Connections to send it.</p>
              )}
            </>
          )}
        </SettingsMore>
      ))}
      {finished.length > 0 && (
        <SettingsMore
          title={`${finished.length} earlier from ${name}`}
          description="Sent or deleted"
        >
          {finished.map((draft) => (
            <SettingsLine
              key={draft.id}
              label={draft.subject || '(No subject)'}
              description={`To ${draft.to.join(', ')}`}
            >
              <span>{draft.state === 'sent' ? 'Sent' : 'Deleted'}</span>
            </SettingsLine>
          ))}
        </SettingsMore>
      )}
      {active && (
        <SettingsMore
          title="Write one yourself"
          description={`From ${connection.accountLabel ?? name}`}
        >
          <form
            className="sk-fields"
            onSubmit={(event) => {
              event.preventDefault();
              void resource
                .run(() =>
                  client.createMailDraft(agentId, provider, connection.id, {
                    to: to
                      .split(',')
                      .map((value) => value.trim())
                      .filter(Boolean),
                    subject,
                    body,
                  }),
                )
                .then((saved) => {
                  if (!saved) return;
                  setTo('');
                  setSubject('');
                  setBody('');
                });
            }}
          >
            <label className="sk-field">
              To
              <input
                className="field"
                aria-label={`${name} draft recipients`}
                placeholder="name@example.com, another@example.com"
                value={to}
                onChange={(event) => setTo(event.target.value)}
                required
                disabled={resource.busy}
              />
            </label>
            <label className="sk-field">
              Subject
              <input
                className="field"
                aria-label={`${name} draft subject`}
                value={subject}
                onChange={(event) => setSubject(event.target.value)}
                maxLength={998}
                disabled={resource.busy}
              />
            </label>
            <label className="sk-field">
              Message
              <textarea
                className="field min-h-28 resize-y"
                aria-label={`${name} draft message`}
                value={body}
                onChange={(event) => setBody(event.target.value)}
                required
                maxLength={100000}
                disabled={resource.busy}
              />
            </label>
            <div className="sk-actions">
              <button
                className="ui-button is-primary"
                type="submit"
                disabled={resource.busy || !to.trim() || !body.trim()}
              >
                Save draft
              </button>
            </div>
          </form>
        </SettingsMore>
      )}
    </>
  );
}
