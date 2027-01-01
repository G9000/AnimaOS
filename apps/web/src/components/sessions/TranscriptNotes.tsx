import { useState } from 'react';
import { MarkdownMessage } from '../MarkdownMessage';
import type { SessionSummary } from '@animaos/sdk';
import { CheckIcon, ChevronIcon, SparkIcon } from '../icons';

export function KeptSummary({
  summary,
  onShowOriginals,
  initiallyOpen = false,
}: {
  summary: SessionSummary;
  onShowOriginals?: () => void;
  initiallyOpen?: boolean;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <section className="session-kept-summary" aria-label="Conversation summary">
      <header className="session-kept-summary-head">
        <SparkIcon size={14} aria-hidden />
        <span>
          <span>What anima kept</span>
          {' · '}
          {summary.sourceMessageCount.toLocaleString()}{' '}
          earlier {summary.sourceMessageCount === 1 ? 'message' : 'messages'}
          {' summarized'}
        </span>
        <button
          type="button"
          className="session-kept-summary-toggle"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? 'Hide' : 'Show'}
          <ChevronIcon size={12} />
        </button>
      </header>
      {open && (
        <>
          <div className="session-kept-summary-body">
            <MarkdownMessage>{summary.text}</MarkdownMessage>
          </div>
          {onShowOriginals && (
            <footer className="session-kept-summary-foot">
              <button type="button" onClick={onShowOriginals}>
                Show the {summary.sourceMessageCount.toLocaleString()} original{' '}
                {summary.sourceMessageCount === 1 ? 'message' : 'messages'}
              </button>
              <span>
                <CheckIcon size={11} aria-hidden /> Originals stay searchable
              </span>
            </footer>
          )}
        </>
      )}
    </section>
  );
}

export function TrimmedDivider({
  onCompact,
  compacting = false,
}: {
  onCompact?: () => void;
  compacting?: boolean;
}) {
  return (
    <div className="context-trimmed">
      {/* Why: ARIA forbids focusable children inside a separator. */}
      <span className="context-trimmed-rule" role="separator" />
      <span className="context-trimmed-text">
        Older messages are outside anima’s working memory · they stay here in
        the chat
      </span>
      {onCompact && (
        <button
          type="button"
          className="studio-tool-button"
          onClick={onCompact}
          disabled={compacting}
        >
          {compacting ? 'Compacting…' : 'Compact'}
        </button>
      )}
    </div>
  );
}

export function DelegatedTurn({ from, text }: { from: string; text: string }) {
  return (
    <div className="delegated-turn">
      <p className="delegated-turn-from">From {from}</p>
      <MarkdownMessage>{text}</MarkdownMessage>
    </div>
  );
}
