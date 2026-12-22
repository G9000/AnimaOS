import { useId, useState, type ReactNode } from 'react';
import {
  MAX_APPROVAL_NOTE_CHARS,
  type Approval,
  type ApprovalDecision,
  type ApprovalMatcher,
  type ApprovalMatcherKind,
} from '@animaos/sdk';

import {
  CLASS_LABELS,
  DECISION_LABELS,
  MATCHER_KIND_LABELS,
  MAX_MATCHER_VALUE_CHARS,
  describeMatcher,
  isBroadExecMatcher,
  revealHiddenCharacters,
  type ApprovalDecide,
} from '../../lib/approvals';
import {
  codingAgentDetails,
  codingAgentHeadline,
} from '../../lib/needs-you';
import { PLAN_TOOL, parsePlan } from '../../lib/plan';
import { formatTime } from '../ui-bits';
import { PlanCard } from './PlanCard';
import { DocumentEditCard } from '../documents/DocumentEditCard';
import { ImageApprovalCard } from '../images/ImageApprovalCard';
import { daemon } from '../../lib/daemon-api';
import { useModalDialog } from '../../hooks/useModalDialog';
import { CheckIcon, ChevronIcon, TerminalIcon, XIcon } from '../icons';

const loadDocumentReview = (proposalId: string, agentId: string, sessionId: string, options: { signal: AbortSignal }): Promise<unknown> =>
  daemon.documentEdits.review(proposalId, agentId, sessionId, options);

const DECISIONS: readonly ApprovalDecision[] = [
  'allow_once',
  'allow_session',
  'allow_always',
  'deny',
];

const SENT: Record<ApprovalDecision, string> = {
  allow_once: 'Allowed once. Continuing…',
  allow_session: 'Allowed for this session. Continuing…',
  allow_always: 'Always allowed. Continuing…',
  deny: 'Denied. The companion carries on without it.',
};

function isScoped(decision: ApprovalDecision): boolean {
  return decision === 'allow_session' || decision === 'allow_always';
}

function MatcherEditor({
  kinds,
  matcher,
  onChange,
  onDone,
}: {
  kinds: readonly ApprovalMatcherKind[];
  matcher: ApprovalMatcher;
  onChange: (matcher: ApprovalMatcher) => void;
  onDone: () => void;
}) {
  return (
    <fieldset className="approval-card-matcher">
      <legend className="approval-card-label">
        What “for this session” and “always” cover
      </legend>
      <select
        aria-label="Match by"
        className="approval-card-input"
        value={matcher.kind}
        onChange={(event) => {
          const kind = event.target.value as ApprovalMatcherKind;
          onChange({ kind, value: kind === 'any' ? '' : matcher.value });
        }}
      >
        {kinds.map((kind) => (
          <option key={kind} value={kind}>
            {MATCHER_KIND_LABELS[kind]}
          </option>
        ))}
      </select>
      {matcher.kind !== 'any' && (
        <input
          aria-label="Match value"
          className="approval-card-input"
          maxLength={MAX_MATCHER_VALUE_CHARS}
          value={matcher.value}
          onChange={(event) =>
            onChange({ ...matcher, value: event.target.value })
          }
        />
      )}
      <button type="button" className="studio-tool-button" onClick={onDone}>
        Done
      </button>
    </fieldset>
  );
}

/**
 * A call waiting for the owner (spec §7.3, §15.2): what it wants to do,
 * shown as plain text, and the four decisions with an optional note and an
 * editable scope for "for this session" and "always".
 */
export function ApprovalCard(props: ApprovalCardProps) {
  if (props.approval.tool === 'generate_image' || props.approval.tool === 'edit_image') {
    return <ImageApprovalCard approval={props.approval} onDecide={props.onDecide} />;
  }
  if (props.approval.tool === 'apply_document_edit') {
    return <DocumentEditCard approval={props.approval} onDecide={props.onDecide} load={loadDocumentReview} />;
  }
  // A plan reads as steps; one cut short falls back to the plain card.
  const plan =
    props.approval.tool === PLAN_TOOL ? parsePlan(props.approval.arguments) : null;
  return plan ? (
    <PlanCard
      approval={props.approval}
      plan={plan}
      onDecide={props.onDecide}
      canPersist={props.canPersist ?? false}
      context={props.context}
    />
  ) : (
    <ToolApprovalCard {...props} />
  );
}

interface ApprovalCardProps {
  approval: Approval;
  inline?: boolean;
  onDecide?: ApprovalDecide;
  /** Shown in the header, such as the session the call came from. */
  context?: ReactNode;
  /** Offer "Always allow": only for the companion's calls; another
   *  agent's rules are not managed in this console yet. */
  canPersist?: boolean;
}

/** Only abbreviate a complete single-command request. Round-tripping also
 * excludes duplicate keys and any additional execution parameters. */
function plainCommand(approval: Approval): string | null {
  if (
    approval.tool !== 'bash' ||
    approval.class !== 'exec' ||
    approval.argumentsTruncated ||
    approval.reason ||
    approval.reasonDetail
  )
    return null;
  try {
    const command: unknown = JSON.parse(approval.arguments)?.command;
    if (
      typeof command === 'string' &&
      command.trim() &&
      JSON.stringify({ command }) === approval.arguments &&
      !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(command)
    )
      return command;
  } catch {
    // Unrecognized requests stay visible verbatim.
  }
  return null;
}

function ApprovalDialog({
  title,
  children,
  onClose,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
}) {
  const dialog = useModalDialog();
  const titleId = useId();
  return (
    <dialog
      ref={dialog}
      className="approval-dialog"
      aria-labelledby={titleId}
      onCancel={onClose}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="approval-dialog-body">
        <header>
          <h2 id={titleId}>{title}</h2>
          <button type="button" aria-label="Close" onClick={onClose}>
            <XIcon size={18} />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

function ToolApprovalCard({
  approval,
  inline = false,
  onDecide,
  context,
  canPersist = false,
}: ApprovalCardProps) {
  const [note, setNote] = useState('');
  const [matcher, setMatcher] = useState<ApprovalMatcher>(
    approval.suggestedMatcher,
  );
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<ApprovalDecision | null>(null);
  const [sent, setSent] = useState<ApprovalDecision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [panel, setPanel] = useState<'details' | 'options' | null>(null);
  const noteId = useId();
  const hintId = useId();

  // The owner cannot scope a rule on arguments they cannot fully see, and
  // the daemon rejects a scope with no value.
  const scopeEmpty = matcher.kind !== 'any' && matcher.value.trim() === '';
  const scopeBlocked = approval.argumentsTruncated || scopeEmpty;
  const broad = isBroadExecMatcher(approval.class, matcher);

  const decide = async (decision: ApprovalDecision) => {
    if (!onDecide || busy) return;
    setBusy(decision);
    setError(null);
    const trimmed = note.trim();
    const failure = await onDecide(approval, {
      decision,
      ...(trimmed ? { note: trimmed } : {}),
      ...(isScoped(decision) ? { matcher } : {}),
    });
    setBusy(null);
    if (failure) setError(failure);
    else setSent(decision);
  };

  const coding = codingAgentHeadline(approval);
  const codingRows = codingAgentDetails(approval);
  const command = inline ? plainCommand(approval) : null;
  const reason = approval.reasonDetail || approval.reason;
  const request = (
    <>
      <header className="approval-card-header">
        <strong className="approval-card-tool">
          {revealHiddenCharacters(approval.tool)}
        </strong>
        <span className="approval-card-class">
          {CLASS_LABELS[approval.class]}
        </span>
        {context}
      </header>
      {approval.reason === 'dangerous_command' ? (
        <p className="approval-card-lead approval-card-reason">
          {approval.reasonDetail
            ? `Asked because this command ${revealHiddenCharacters(approval.reasonDetail)}.`
            : 'Asked because this command is hard to undo.'}
        </p>
      ) : (
        reason && (
          <p className="approval-card-lead approval-card-reason">
            {revealHiddenCharacters(reason)}
          </p>
        )
      )}
      {coding && (
        <p className="approval-card-lead">
          {revealHiddenCharacters(coding)}. It waits until you answer.
        </p>
      )}
      {codingRows ? (
        <>
          <dl className="approval-card-details">
            {codingRows.map((row) => (
              <div key={row.label} className="approval-card-detail">
                <dt>{row.label}</dt>
                <dd>{row.value}</dd>
              </div>
            ))}
          </dl>
          <details className="approval-card-raw">
            <summary>Full request</summary>
            <pre className="approval-card-arguments" aria-label="Arguments">
              {revealHiddenCharacters(approval.arguments)}
            </pre>
          </details>
        </>
      ) : (
        /* The model wrote these: a text node, never markup (spec §14). */
        <pre className="approval-card-arguments" aria-label="Arguments">
          {revealHiddenCharacters(approval.arguments)}
        </pre>
      )}
      {approval.argumentsTruncated && (
        <p className="approval-card-note">Arguments shortened to 16 KiB.</p>
      )}
    </>
  );
  const expiry = (
    <p className="approval-card-expiry">
      Waits until {formatTime(approval.expiresAtMs)}
    </p>
  );
  const action = (decision: ApprovalDecision) => (
    <button
      key={decision}
      type="button"
      className={
        inline
          ? 'approval-choice'
          : decision === 'deny'
            ? 'studio-tool-button approval-card-deny'
            : 'studio-tool-button'
      }
      data-decision={decision}
      disabled={
        !onDecide || busy !== null || (isScoped(decision) && scopeBlocked)
      }
      aria-describedby={
        isScoped(decision) && approval.argumentsTruncated ? hintId : undefined
      }
      onClick={() => void decide(decision)}
    >
      {inline && decision === 'allow_once' && <CheckIcon size={16} />}
      {inline && decision === 'deny' && <XIcon size={15} />}
      {DECISION_LABELS[decision]}
    </button>
  );
  const agentNote = !canPersist && (
    <p className="approval-card-note">
      Rules for other agents are not managed here yet.
    </p>
  );
  const options = (
    <>
      <label className="approval-card-label" htmlFor={noteId}>
        Note (optional)
      </label>
      <textarea
        id={noteId}
        className="approval-card-input"
        rows={1}
        maxLength={MAX_APPROVAL_NOTE_CHARS}
        value={note}
        onChange={(event) => setNote(event.target.value)}
      />
      {inline && (
        <>
          <div className="approval-card-actions">
            {action('allow_once')}
            {action('deny')}
          </div>
          <h3>Longer access</h3>
        </>
      )}
      {editing ? (
        <MatcherEditor
          kinds={approval.matcherKinds}
          matcher={matcher}
          onChange={setMatcher}
          onDone={() => setEditing(false)}
        />
      ) : (
        <p className="approval-card-scope">
          For this session or always:{' '}
          {scopeEmpty
            ? 'choose what it covers'
            : describeMatcher(approval.tool, matcher)}{' '}
          <button
            type="button"
            className="studio-tool-button"
            onClick={() => setEditing(true)}
          >
            Edit
          </button>
        </p>
      )}
      {approval.argumentsTruncated && (
        <p id={hintId} className="approval-card-note">
          Arguments were cut; only Allow once or Deny.
        </p>
      )}
      {broad && (
        <p className="approval-card-warning">
          A rule this broad lets your companion run almost anything, including
          changing its own approval settings.
        </p>
      )}
      {agentNote}
      <div className="approval-card-actions">
        {DECISIONS.filter(
          (decision) =>
            (!inline || isScoped(decision)) &&
            (canPersist || decision !== 'allow_always'),
        ).map(action)}
      </div>
    </>
  );
  const failure = error && (
    <p className="approval-card-error" role="alert">
      {error}
    </p>
  );
  const more = (
    <button
      type="button"
      className="approval-choice"
      aria-label="More options"
      aria-haspopup="dialog"
      onClick={() => setPanel('options')}
    >
      <span>
        More<span className="approval-options-label"> options</span>
      </span>
      <ChevronIcon size={14} />
    </button>
  );
  const quickActions = (
    <div className="approval-quick-actions">
      {action('allow_once')}
      {action('deny')}
      {more}
    </div>
  );
  return (
    <section
      className={inline ? 'approval-inline' : 'approval-card'}
      aria-label={`Approval needed: ${approval.tool}`}
    >
      {command ? (
        <div className="approval-command">
          <TerminalIcon size={16} />
          <code>{command}</code>
          <button
            type="button"
            aria-haspopup="dialog"
            disabled={!!sent}
            onClick={() => setPanel('details')}
          >
            Details <ChevronIcon size={13} className="-rotate-90" />
          </button>
        </div>
      ) : (
        request
      )}
      {sent ? (
        <p className="approval-card-sent" role="status">
          {SENT[sent]}
        </p>
      ) : inline ? (
        <>
          {quickActions}
          {!panel && agentNote}
          {note.trim() && !panel && (
            <p className="approval-card-note">Note: {note.trim()}</p>
          )}
          {panel ? (
            <ApprovalDialog
              key={panel}
              title={
                panel === 'details' ? 'Command details' : 'Approval options'
              }
              onClose={() => setPanel(null)}
            >
              {request}
              {expiry}
              {panel === 'details' ? quickActions : options}
              {failure}
            </ApprovalDialog>
          ) : (
            failure
          )}
        </>
      ) : (
        <>
          {options}
          {failure}
        </>
      )}
      {!command && expiry}
    </section>
  );
}
