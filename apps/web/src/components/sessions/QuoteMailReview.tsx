import type { MailConnector, MailDraft, MailProvider, MailStatus, QuoteComparison } from '@animaos/sdk';
import { useEffect, useRef, useState } from 'react';
import { useConnectorLifetime } from '../../hooks/useConnectorLifetime';
import { daemon } from '../../lib/daemon-api';
import { loadDraft, storeDraft } from '../../lib/drafts';
import { revealInvisible } from '../../lib/skills';

export const providerNames = { gmail: 'Gmail', outlook: 'Outlook', email: 'Email' } as const;
export const isVersion = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const nonBlank = (value: unknown): value is string => typeof value === 'string' && !!value.trim();

export function activeSender(status: MailStatus, agentId: string, provider: MailProvider) {
  const account = status.connector;
  return status.configured && account?.agentId === agentId && account.type === provider &&
    account.status === 'active' && nonBlank(account.id) && nonBlank(account.accountLabel)
    ? { provider, connectorId: account.id, accountLabel: account.accountLabel }
    : null;
}

export function QuoteSources({ sources }: { sources: { path: string; version?: string | null }[] }) {
  return (
    <div className="min-w-0 space-y-1 text-xs text-ink-2">
      <p className="font-medium">Source versions</p>
      {sources.map(({ path, version }) => (
        <p key={path} className="[overflow-wrap:anywhere]">
          {revealInvisible(path).text}
          <code className="block break-all text-[11px]">{isVersion(version) ? version : 'Unavailable'}</code>
        </p>
      ))}
    </div>
  );
}

export function sameSnapshot(a: MailDraft, b?: MailDraft | null) {
  const review = a.quoteReview;
  const saved = b?.quoteReview;
  return !!review && !!saved && !!b && validQuoteMail(b) && a.id === b.id && a.connectorId === b.connectorId &&
    a.subject === b.subject && a.body === b.body &&
    a.to.length === b.to.length && a.to.every((to, i) => to === b.to[i]) &&
    review.version === saved.version && review.runId === saved.runId &&
    review.messageId === saved.messageId && review.provider === saved.provider &&
    review.accountLabel === saved.accountLabel && review.sources.length === saved.sources.length &&
    review.sources.every(({ path, version }, i) =>
      path === saved.sources[i]?.path && version === saved.sources[i]?.version);
}

function matchesReport(draft: MailDraft, report?: QuoteComparison | null) {
  const review = draft.quoteReview;
  return !!review && !!report && nonBlank(report.draft) && !!draft.to.length && !!draft.subject.trim() &&
    !!draft.body.trim() && report.runId === review.runId &&
    report.messageId === review.messageId && Array.isArray(report.sources) &&
    report.sources.length === 2 && report.sources[0]?.path !== report.sources[1]?.path &&
    report.sources.every((source) => nonBlank(source?.path)) &&
    report.sources.every(({ path, status, version }, i) => status === 'current' &&
      path === review.sources[i]?.path && version === review.sources[i]?.version) &&
    sameSnapshot(draft, report.mailDraft) && draft.state === report.mailDraft?.state;
}

export function validQuoteMail(draft: MailDraft) {
  const review = draft.quoteReview;
  return !!review && nonBlank(draft.id) && nonBlank(draft.connectorId) &&
    nonBlank(review.runId) && nonBlank(review.messageId) && isVersion(review.version) &&
    Object.hasOwn(providerNames, review.provider) && nonBlank(review.accountLabel) &&
    Array.isArray(review.sources) && review.sources.length === 2 &&
    review.sources.every((source) => nonBlank(source?.path) && isVersion(source.version)) &&
    Array.isArray(draft.to) && draft.to.every(nonBlank) &&
    typeof draft.subject === 'string' && typeof draft.body === 'string' &&
    Object.hasOwn(delivery, draft.state);
}

const delivery = {
  pending: 'Saved locally. Review this exact email before sending it once.',
  sending: 'Sending. Refresh to check delivery. Do not resend.',
  sent: 'Email sent.',
  rejected: 'Review discarded. Nothing was sent.',
  failed: 'Sending failed. Check the account in Connectors before preparing another reply.',
  unknown: 'Delivery is uncertain. Check your sent mail and refresh. Do not resend.',
};

export function QuoteMailReview({
  agentId, draft, report, account, disabled = false, onRefresh, onResolved, onPrepare,
}: {
  agentId: string;
  draft: MailDraft;
  report?: QuoteComparison;
  account?: MailConnector;
  disabled?: boolean;
  onRefresh: () => void;
  onResolved: (result: MailDraft) => void;
  onPrepare?: () => void;
}) {
  const review = draft.quoteReview;
  const lifetime = useConnectorLifetime(agentId, !disabled);
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [checked, setChecked] = useState<QuoteComparison | null>();
  const receiptKey = `quote.delivery.${JSON.stringify([agentId, draft.id])}`;
  const [uncertain, setUncertain] = useState(() => loadDraft(receiptKey) === '1');
  const [resolved, setResolved] = useState<MailDraft>();
  const state = draft.state === 'pending' && resolved ? resolved.state : draft.state;
  const blocked = disabled || busy;
  const valid = validQuoteMail(draft);
  const senderMatches = !account || (account.id === draft.connectorId && account.agentId === agentId &&
    account.type === review?.provider && account.accountLabel === review.accountLabel &&
    account.status === 'active');

  useEffect(() => {
    if (report || !valid || !review || disabled || state !== 'pending') return;
    const controller = new AbortController();
    daemon.quoteComparisons.get(agentId, review.runId, { signal: controller.signal })
      .then((fresh) => { if (!controller.signal.aborted) setChecked(fresh); })
      .catch(() => { if (!controller.signal.aborted) setChecked(null); });
    return () => controller.abort();
  }, [agentId, disabled, report, review, state, valid]);

  const current = valid && matchesReport(draft, report ?? checked);
  const lost = uncertain && state === 'pending';
  const live = () => lifetime.isCurrent(lifetime.token);
  async function decide(send: boolean) {
    if (!review || !valid || locked.current || blocked || lost || state !== 'pending' ||
      (send && (!current || !senderMatches))) return;
    locked.current = true;
    setBusy(true);
    setError('');
    let submitted = false;
    try {
      if (send) {
        const [fresh, status] = await Promise.all([
          daemon.quoteComparisons.get(agentId, review.runId),
          daemon.mailStatus(agentId, review.provider),
        ]);
        if (!live()) return;
        const sender = activeSender(status, agentId, review.provider);
        const unchanged = matchesReport(draft, fresh);
        if (!unchanged || sender?.connectorId !== draft.connectorId ||
            sender.accountLabel !== review.accountLabel) {
          setError('The quotes, saved email or account changed. Refresh and review the reply again.');
          setChecked(fresh);
          if (!unchanged) onRefresh();
          return;
        }
        if (loadDraft(receiptKey) === '1') {
          setUncertain(true);
          return;
        }
        storeDraft(receiptKey, '1');
        submitted = true;
      }
      const result = send
        ? await daemon.approveMailDraft(agentId, review.provider, draft.connectorId, draft.id, review.version)
        : await daemon.rejectMailDraft(agentId, review.provider, draft.connectorId, draft.id);
      if (send ? !sameSnapshot(draft, result) || !['sent', 'sending', 'failed', 'unknown'].includes(result.state)
          : result.id !== draft.id || result.connectorId !== draft.connectorId ||
            result.quoteReview?.version !== review.version || result.state !== 'rejected')
        throw new Error('Unexpected draft response');
      if (send) storeDraft(receiptKey, '');
      if (!live()) return;
      setResolved(result);
      onResolved(result);
    } catch (cause) {
      if (!live()) return;
      const status = (cause as { status?: number } | null)?.status;
      if (submitted && status && [400, 403, 404, 409].includes(status)) {
        storeDraft(receiptKey, '');
        setError('Approval was refused. Check delivery status and discard this review before editing.');
      } else if (submitted) setUncertain(true);
      else setError(send ? 'Couldn’t check this email. Refresh to verify it again.' :
        'Couldn’t confirm the review was discarded. Refresh before editing.');
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  if (!valid || !review) return <p role="alert">Couldn’t verify this saved quote email.</p>;
  return (
    <section aria-label="Quote email review" className="min-w-0 space-y-3 text-sm [overflow-wrap:anywhere]">
      <p role={lost || state === 'unknown' || state === 'failed' ? 'alert' : 'status'}>
        {delivery[lost ? 'unknown' : state]}
      </p>
      {(current || (account && account.id === draft.connectorId && account.agentId === agentId)) && (
        <>
          <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 whitespace-pre-wrap">
            <dt>From</dt><dd>{revealInvisible(review.accountLabel).text} · {providerNames[review.provider]}</dd>
            <dt>To</dt><dd>{draft.to.map((to) => revealInvisible(to).text).join(', ')}</dd>
            <dt>Subject</dt><dd>{revealInvisible(draft.subject).text}</dd>
          </dl>
          <p className="whitespace-pre-wrap rounded-lg border border-line p-2">{revealInvisible(draft.body).text}</p>
          <QuoteSources sources={review.sources} />
        </>
      )}
      {!current && state === 'pending' && (
        <p>{!report && checked === undefined ? 'Checking source versions…' :
          'This saved reply is no longer verified. Discard the review or refresh the quotes.'}</p>
      )}
      {!senderMatches && state === 'pending' && <p role="alert">The saved sending account is unavailable.</p>}
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap gap-2">
        {state === 'failed' && current && onPrepare && (
          <button type="button" className="studio-tool-button" disabled={blocked}
            onClick={onPrepare}>Prepare a new review</button>
        )}
        {state === 'pending' && !lost && (
          <>
            {current && senderMatches && !error && (
              <button type="button" className="studio-tool-button" disabled={blocked}
                onClick={() => void decide(true)}>Send saved draft</button>
            )}
            <button type="button" className="studio-tool-button" disabled={blocked}
              onClick={() => void decide(false)}>
              {report && current ? 'Discard review and edit' : 'Reject draft'}
            </button>
          </>
        )}
        {(lost || !!error || state === 'sending' || state === 'unknown') && (
          <button type="button" className="studio-tool-button" disabled={blocked}
            onClick={onRefresh}>Refresh delivery status</button>
        )}
      </div>
    </section>
  );
}
