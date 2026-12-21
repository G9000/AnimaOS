import type { QuoteComparison } from '@animaos/sdk';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { daemon } from '../../lib/daemon-api';
import { loadDraft, storeDraft } from '../../lib/drafts';
import { revealInvisible } from '../../lib/skills';
import type { ChatMessage } from '../../lib/types';
import { MarkdownMessage } from '../MarkdownMessage';

type Edits = { draft: string | null; withdrawn: string | null };

function loadEdits(key: string): Edits {
  try {
    const saved = JSON.parse(loadDraft(key));
    if (
      (saved.draft === null || typeof saved.draft === 'string') &&
      (saved.withdrawn === null || typeof saved.withdrawn === 'string')
    )
      return saved;
  } catch {
    // No local edit yet, or the tab's storage is unavailable.
  }
  return { draft: null, withdrawn: null };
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
  const inputId = useId();
  const request = useRef<AbortController | null>(null);
  const [report, setReport] = useState<QuoteComparison | 'checking' | 'failed'>('checking');
  const [edits, setEdits] = useState(() => loadEdits(storageKey));
  const [copyStatus, setCopyStatus] = useState('');
  useEffect(() => {
    if (edits.draft !== null || edits.withdrawn !== null)
      storeDraft(storageKey, JSON.stringify(edits));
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
        if (currentDraft(fresh) === null)
          setEdits((old) => (old.draft === null ? old : { draft: null, withdrawn: old.draft }));
        setReport(fresh);
        return fresh;
      })
      .catch(() => {
        if (!controller.signal.aborted) setReport('failed');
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
  async function copy() {
    if (!draft) return;
    const fresh = await refresh();
    if (!fresh || currentDraft(fresh) !== original) return;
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
      {draft !== null && (
        <div className="space-y-2 rounded-xl border border-line bg-panel p-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="font-medium" htmlFor={inputId}>
              Unsent reply
            </label>
            <button
              type="button"
              className="studio-tool-button"
              disabled={!draft.trim()}
              onClick={() => void copy()}
            >
              Copy draft
            </button>
          </div>
          <textarea
            id={inputId}
            rows={6}
            className="block w-full resize-y rounded-lg border border-line bg-panel-2 p-2 text-ink"
            value={draft}
            onChange={(event) => {
              setEdits({ ...edits, draft: event.target.value });
              setCopyStatus('');
            }}
          />
          <p className="text-xs text-ink-2">Edits stay in this tab. Nothing is sent.</p>
          {copyStatus && <p role="status">{copyStatus}</p>}
        </div>
      )}
      {edits.withdrawn !== null && (
        <details className="text-sm text-ink-2">
          <summary>Withdrawn draft · local notes only</summary>
          <p className="mt-2 whitespace-pre-wrap">{edits.withdrawn || 'You cleared this draft.'}</p>
        </details>
      )}
    </section>
  );
}
