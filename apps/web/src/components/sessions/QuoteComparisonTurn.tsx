import type { MailDraft, QuoteComparison } from '@animaos/sdk';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useConnectorLifetime } from '../../hooks/useConnectorLifetime';
import { daemon } from '../../lib/daemon-api';
import { loadDraft, storeDraft } from '../../lib/drafts';
import { revealInvisible } from '../../lib/skills';
import type { ChatMessage } from '../../lib/types';
import { MarkdownMessage } from '../MarkdownMessage';
import {
  activeSender, isVersion, providerNames, QuoteMailReview, QuoteSources, sameSnapshot, validQuoteMail,
} from './QuoteMailReview';

type Edits = { draft: string | null; to: string; subject: string; withdrawn: string | null };
const emptyEdits: Edits = { draft: null, to: '', subject: '', withdrawn: null };

function loadEdits(key: string): Edits {
  try {
    const saved = JSON.parse(loadDraft(key));
    if (
      (saved.draft === null || typeof saved.draft === 'string') &&
      (saved.withdrawn === null || typeof saved.withdrawn === 'string')
    )
      return {
        draft: saved.draft,
        withdrawn: saved.withdrawn,
        to: typeof saved.to === 'string' ? saved.to : '',
        subject: typeof saved.subject === 'string' ? saved.subject : '',
      };
  } catch {
    // No local edit yet, or the tab's storage is unavailable.
  }
  return emptyEdits;
}

function withdraw(old: Edits): Edits {
  if (old.draft === null && !old.to && !old.subject) return old;
  return { ...emptyEdits, withdrawn: [
    old.to && `To: ${old.to}`, old.subject && `Subject: ${old.subject}`, old.draft,
  ].filter(Boolean).join('\n') };
}

function currentDraft(report: QuoteComparison): string | null {
  return report.sources.every((source) => source.status === 'current') ? report.draft : null;
}

export function QuoteComparisonTurn({
  agentId,
  conversationKey,
  message,
}: {
  agentId: string;
  conversationKey?: string | null;
  message: ChatMessage;
}) {
  const runId = message.content.metadata?.runId;
  if (typeof runId !== 'string' || !runId.trim() || !message.id)
    return <p role="alert">This comparison could not be verified.</p>;
  const scope = JSON.stringify([agentId, conversationKey ?? message.roomId, runId, message.id]);
  return (
    <Report
      key={scope}
      storageKey={`quote.${scope}`}
      agentId={agentId}
      runId={runId}
      messageId={message.id}
    />
  );
}

function Report({
  agentId,
  runId,
  messageId,
  storageKey,
}: {
  agentId: string;
  runId: string;
  messageId: string;
  storageKey: string;
}) {
  const request = useRef<AbortController | null>(null);
  const [report, setReport] = useState<QuoteComparison | 'checking' | 'failed'>('checking');
  const [edits, setEdits] = useState(() => loadEdits(storageKey));
  const [editingFailed, setEditingFailed] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState('');
  useEffect(() => {
    const hasEdits = edits.draft !== null || edits.withdrawn !== null || edits.to || edits.subject;
    storeDraft(storageKey, hasEdits ? JSON.stringify(edits) : '');
  }, [storageKey, edits]);

  const read = useCallback(() => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    return daemon.quoteComparisons
      .get(agentId, runId, {
        signal: controller.signal,
      })
      .then((fresh) => {
        if (controller.signal.aborted) return;
        if (
          fresh.runId !== runId ||
          fresh.messageId !== messageId ||
          typeof fresh.markdown !== 'string' ||
          !fresh.markdown.trim() ||
          (fresh.draft !== null && typeof fresh.draft !== 'string') ||
          (fresh.mailDraft != null && (
            !validQuoteMail(fresh.mailDraft) ||
            fresh.mailDraft.quoteReview?.runId !== runId ||
            fresh.mailDraft.quoteReview.messageId !== messageId
          )) ||
          !Array.isArray(fresh.sources) ||
          fresh.sources.length !== 2 ||
          fresh.sources[0].path === fresh.sources[1].path ||
          !fresh.sources.every(
            ({ path, status }) =>
              typeof path === 'string' &&
              path.trim() &&
              ['current', 'changed', 'expired', 'unavailable'].includes(status),
          )
        ) {
          setReport('failed');
          return;
        }
        if (currentDraft(fresh) === null) setEdits(withdraw);
        setReport(fresh);
        return fresh;
      })
      .catch(() => {
        if (!controller.signal.aborted) setReport('failed');
        return undefined;
      });
  }, [agentId, runId, messageId]);

  const refresh = useCallback(() => {
    setReport('checking');
    setCopyStatus('');
    return read();
  }, [read]);

  useEffect(() => {
    void read();
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      request.current?.abort();
    };
  }, [read, refresh]);

  const original = typeof report === 'string' ? null : currentDraft(report);
  const draft = original === null ? null : (edits.draft ?? original);
  const linked = typeof report === 'string' ? null : report.mailDraft;
  const editing = draft !== null && linked?.state === 'failed' && linked.id === editingFailed;
  function restoreFields(saved: MailDraft) {
    if (draft === null || !saved.to.length || !saved.body) return;
    setEdits((old) => {
      const different = (old.draft !== null && old.draft !== saved.body) ||
        (old.subject && old.subject !== saved.subject) ||
        (old.to && old.to.split(',').map((to) => to.trim()).join(',') !== saved.to.join(','));
      return {
        ...(different ? withdraw(old) : old),
        draft: saved.body, to: saved.to.join(', '), subject: saved.subject,
      };
    });
  }
  async function copy() {
    if (!draft) return;
    const fresh = await refresh();
    if (!fresh || (fresh.mailDraft && fresh.mailDraft.state !== 'failed') ||
        currentDraft(fresh) !== original) return;
    try {
      await navigator.clipboard.writeText(draft);
      setCopyStatus('Draft copied.');
    } catch {
      setCopyStatus('Select the draft and copy it manually.');
    }
  }

  return (
    <section aria-label="Supplier quote comparison" className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span role="status" className="text-ink-2">
          {report === 'checking' ? 'Checking quotes…' : 'Supplier quotes'}
        </span>
        <button
          type="button"
          className="studio-tool-button"
          disabled={report === 'checking'}
          onClick={() => void refresh()}
        >
          Refresh comparison
        </button>
      </div>
      {report === 'failed' && (
        <p role="alert">Couldn’t verify these quotes. Refresh to check the source files again.</p>
      )}
      {typeof report !== 'string' && (
        <div className="[&_table]:min-w-0 [&_table]:table-fixed [&_th:first-child]:w-1/4 [&_th]:[overflow-wrap:anywhere] [&_td]:[overflow-wrap:anywhere]">
          <MarkdownMessage>{revealInvisible(report.markdown).text}</MarkdownMessage>
        </div>
      )}
      {typeof report !== 'string' && (report.mailDraft || draft !== null) && (
        <div className="min-w-0 space-y-3 rounded-xl border border-line bg-panel p-3 text-sm">
          {linked && !editing ? (
            <QuoteMailReview
              key={linked.id}
              agentId={agentId}
              draft={linked}
              report={report}
              onRefresh={() => void refresh()}
              onPrepare={() => {
                restoreFields(linked);
                setEditingFailed(linked.id);
              }}
              onResolved={(result) => {
                if (result.state === 'rejected') {
                  restoreFields(linked);
                  void refresh();
                } else setReport({ ...report, mailDraft: result });
              }}
            />
          ) : (
            <LocalReply
              agentId={agentId}
              report={report}
              draft={draft!}
              edits={edits}
              onEdit={(patch) => {
                setEdits((old) => ({ ...old, ...patch }));
                setCopyStatus('');
              }}
              copy={copy}
              copyStatus={copyStatus}
              read={read}
              onSaved={async (saved) => {
                const fresh = await refresh();
                if (fresh && currentDraft(fresh) !== null && !sameSnapshot(saved, fresh.mailDraft))
                  setReport('failed');
              }}
            />
          )}
        </div>
      )}
      {edits.withdrawn !== null && (
        <details className="text-sm text-ink-2">
          <summary>Withdrawn draft · local notes only</summary>
          <p className="mt-2 whitespace-pre-wrap [overflow-wrap:anywhere]">{edits.withdrawn || 'You cleared this draft.'}</p>
        </details>
      )}
    </section>
  );
}

type Sender = NonNullable<ReturnType<typeof activeSender>>;
const field = 'block min-w-0 w-full rounded-lg border border-line bg-panel-2 p-2 text-ink';

function LocalReply({
  agentId, report, draft, edits, onEdit, copy, copyStatus, read, onSaved,
}: {
  agentId: string;
  report: QuoteComparison;
  draft: string;
  edits: Edits;
  onEdit: (patch: Partial<Edits>) => void;
  copy: () => Promise<void>;
  copyStatus: string;
  read: () => Promise<QuoteComparison | undefined>;
  onSaved: (draft: MailDraft) => Promise<void>;
}) {
  const lifetime = useConnectorLifetime(agentId);
  const locked = useRef(false);
  const [accounts, setAccounts] = useState<Sender[] | null>(null);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const sender = accounts?.find(({ connectorId }) => connectorId === selected);
  const versions = report.sources.map(({ version }) => version).filter(isVersion);
  const to = edits.to.split(',').map((address) => address.trim());
  const validRecipients = to.length <= 20 && to.every((address) =>
    address.length <= 254 && /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(address));
  const ready = !!sender && validRecipients && !!edits.subject.trim() && !!draft.trim();

  async function chooseAccount() {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError('');
    setSelected('');
    const results = await Promise.allSettled((['gmail', 'outlook', 'email'] as const).map(
      async (provider) => activeSender(await daemon.mailStatus(agentId, provider), agentId, provider),
    ));
    if (!lifetime.isCurrent(lifetime.token)) return;
    setAccounts(results.flatMap((result) => result.status === 'fulfilled' && result.value ? [result.value] : []));
    locked.current = false;
    setBusy(false);
  }

  async function review() {
    if (locked.current || !ready || !sender || versions.length !== 2 || error) return;
    locked.current = true;
    setBusy(true);
    try {
      const fresh = await read();
      if (!lifetime.isCurrent(lifetime.token) || !fresh) return;
      if (fresh.mailDraft && (fresh.mailDraft.state !== 'failed' ||
          !sameSnapshot(fresh.mailDraft, report.mailDraft))) return;
      if (fresh.draft !== report.draft || !fresh.sources.every(({ path, status, version }, i) =>
        status === 'current' && path === report.sources[i].path && version === versions[i])) {
        setError('The quotes changed. Refresh before reviewing this email.');
        return;
      }
      const saved = await daemon.quoteComparisons.createDraft(agentId, report.runId, {
        messageId: report.messageId, sourceVersions: versions, ...sender,
        to, subject: edits.subject, body: draft,
      });
      if (!lifetime.isCurrent(lifetime.token)) return;
      await onSaved(saved);
    } catch {
      if (lifetime.isCurrent(lifetime.token))
        setError('Couldn’t confirm the local review. Refresh the comparison before trying again.');
    } finally {
      locked.current = false;
      if (lifetime.isCurrent(lifetime.token)) setBusy(false);
    }
  }

  return (
    <fieldset disabled={busy} className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>Unsent reply</strong>
        <button type="button" className="studio-tool-button" disabled={!draft.trim()}
          onClick={() => void copy()}>Copy draft</button>
      </div>
      <label className="block">To
        <input className={field} type="email" multiple autoComplete="off"
          placeholder="Separate addresses with commas" value={edits.to}
          onChange={(event) => onEdit({ to: event.target.value })} />
      </label>
      <label className="block">Subject
        <input className={field} maxLength={998} autoComplete="off" value={edits.subject}
          onChange={(event) => onEdit({ subject: event.target.value })} />
      </label>
      <textarea aria-label="Unsent reply" rows={6} maxLength={100000} className={field + ' resize-y'}
        value={draft} onChange={(event) => onEdit({ draft: event.target.value })} />
      <p className="text-xs text-ink-2">Edits stay in this tab. Copy draft copies only the message body. Nothing is sent.</p>
      {copyStatus && <p role="status">{copyStatus}</p>}
      {versions.length === 2 && (
        <>
          <QuoteSources sources={report.sources} />
          {accounts === null ? (
            <button type="button" className="studio-tool-button" onClick={() => void chooseAccount()}>
              Choose email account
            </button>
          ) : accounts.length === 0 ? (
            <>
              <p role="status">No available email account. Check Connectors or copy this reply.</p>
              <button type="button" className="studio-tool-button" onClick={() => void chooseAccount()}>
                Check accounts again
              </button>
            </>
          ) : (
            <>
              <label className="block">From
                <select className={field} value={selected} onChange={(event) => setSelected(event.target.value)}>
                  <option value="">Choose an account</option>
                  {accounts.map(({ accountLabel, provider, connectorId }) => (
                    <option key={connectorId} value={connectorId}>
                      {revealInvisible(accountLabel).text} · {providerNames[provider]}
                    </option>
                  ))}
                </select>
              </label>
              {edits.to && !validRecipients && <p role="alert">Enter up to 20 email addresses separated by commas.</p>}
              <p className="text-xs text-ink-2">
                Review saves a local copy in Anima. Your mailbox stays unchanged until you choose to send.
              </p>
              <button type="button" className="studio-tool-button" disabled={!ready || !!error}
                onClick={() => void review()}>Review email</button>
            </>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
