import {
  createContext,
  useContext,
  useEffect,
  useId,
  useState,
  type ReactNode,
} from 'react';
import {
  approvalDecisions,
  MAX_APPROVAL_NOTE_CHARS,
  type Approval,
  type ApprovalDecision,
  type ApprovalMatcher,
  type ApprovalMatcherKind,
} from '@animaos/sdk';
import { Button } from '@ui-sdk/react/button';

import {
  CLASS_LABELS,
  DECISION_LABELS,
  MATCHER_KIND_LABELS,
  MAX_MATCHER_VALUE_CHARS,
  REPEAT_ACCESS_EXPIRED,
  describeMatcher,
  isBroadExecMatcher,
  revealHiddenCharacters,
  type ApprovalDecide,
} from '../../lib/approvals';
import {
  codingAgentDetails,
  codingAgentHeadline,
  targetLabel,
} from '../../lib/needs-you';
import { PLAN_TOOL, parsePlan } from '../../lib/plan';
import { formatTime } from '../ui-bits';
import { PlanCard } from './PlanCard';
import { ImageApprovalCard } from '../images/ImageApprovalCard';
import {
  coverage,
  matcherReady,
  requestContent,
  requestWords,
} from '../../lib/approval-request';
import { setPresenceAsking } from '../../lib/presence';
import { ChevronIcon, SendIcon } from '../icons';

/** The approval the message box is asking about. The box shows all of it, so
 *  the conversation does not repeat it. */
export const ComposerApprovalId = createContext<string | null>(null);

/** Images and plans are reviewed on their own cards. */
export function decidedInComposer(approval: Approval): boolean {
  return (
    !['generate_image', 'edit_image'].includes(approval.tool) &&
    approval.tool !== PLAN_TOOL
  );
}

const RUN_SCOPE =
  'Same command, arguments and folder. Ends when you steer, deny a request or end this run.';

const SENT: Record<ApprovalDecision, string> = {
  allow_once: 'Allowed. Continuing…',
  allow_run: 'Allowed. Exact repeats can continue during this run.',
  allow_session: 'Allowed. I won’t ask about this again in this chat.',
  allow_always: 'Allowed. I won’t ask about this again.',
  deny: 'Not allowed. I’ll carry on without it.',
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
      <legend className="approval-card-label">What this covers</legend>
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
 * shown as plain text, and the available decisions with an optional note and an
 * editable scope for "for this session" and "always".
 */
export function ApprovalCard(props: ApprovalCardProps) {
  if (
    props.approval.tool === 'generate_image' ||
    props.approval.tool === 'edit_image'
  ) {
    return (
      <ImageApprovalCard approval={props.approval} onDecide={props.onDecide} />
    );
  }
  if (props.approval.tool === PLAN_TOOL)
    return (
      <PlanCard
        approval={props.approval}
        plan={
          props.approval.argumentsTruncated
            ? null
            : parsePlan(props.approval.arguments)
        }
        onDecide={props.onDecide}
        context={props.context}
      />
    );
  return props.inline ? (
    <ChatRequest {...props} />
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
  /** Limit inbox decisions to this request or exact repeats in the current run. */
  currentRunOnly?: boolean;
}

/** The request itself, all of it, as text and never as markup (spec §14). */
export function RequestDetails({ approval }: { approval: Approval }) {
  const content = requestContent(approval);
  const raw = (
    <pre
      className="approval-request-raw"
      aria-label="Full request"
      tabIndex={0}
    >
      {revealHiddenCharacters(approval.arguments)}
    </pre>
  );
  return (
    <div className="approval-request">
      {content.kind === 'command' ? (
        <pre aria-label="Command" tabIndex={0}>
          <code>{content.text}</code>
        </pre>
      ) : content.kind === 'rows' ? (
        <>
          <dl tabIndex={0} aria-label="Request">
            {content.rows.map((row, index) => (
              <div key={index}>
                <dt>{row.label}</dt>
                <dd>{row.value}</dd>
              </div>
            ))}
          </dl>
          {content.partial && (
            <details>
              <summary>Full request</summary>
              {raw}
            </details>
          )}
        </>
      ) : (
        raw
      )}
    </div>
  );
}

function reasonText(approval: Approval): string | null {
  const reason = approval.reasonDetail || approval.reason;
  if (!reason) return null;
  if (approval.reason !== 'dangerous_command')
    return revealHiddenCharacters(reason);
  return approval.reasonDetail
    ? `This command ${revealHiddenCharacters(approval.reasonDetail)}.`
    : 'This command is hard to undo.';
}

function useDecision(approval: Approval, onDecide?: ApprovalDecide) {
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<ApprovalDecision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revoked, setRevoked] = useState<string | null>(null);
  const decisions = approvalDecisions(
    revoked === approval.id ? { ...approval, canAllowRun: false } : approval,
  );
  const decide = async (
    decision: ApprovalDecision,
    { note = '', matcher }: { note?: string; matcher?: ApprovalMatcher } = {},
  ) => {
    if (!onDecide || busy || !decisions.includes(decision)) return;
    setBusy(true);
    setError(null);
    const trimmed = note.trim();
    const failure = await onDecide(approval, {
      decision,
      ...(trimmed ? { note: trimmed } : {}),
      ...(isScoped(decision) && matcher ? { matcher } : {}),
    });
    setBusy(false);
    if (decision === 'allow_run' && failure === REPEAT_ACCESS_EXPIRED)
      setRevoked(approval.id);
    if (failure) setError(failure);
    else setSent(decision);
  };
  return { decide, sent, error, decisions, held: !onDecide || busy };
}

/** A request in the chat: what it is, all of it, and answers named by what
 *  they do. The message box shows the oldest one; any others wait in the
 *  conversation. */
function ChatRequest({
  approval,
  onDecide,
  canPersist = false,
  context,
  box,
}: ApprovalCardProps & { box?: { onStop?: () => void; words: boolean } }) {
  const inBox = useContext(ComposerApprovalId) === approval.id && !box;
  const { decide, sent, error, decisions, held } = useDecision(
    approval,
    onDecide,
  );
  const [change, setChange] = useState('');
  const [told, setTold] = useState(false);
  const [less, setLess] = useState(false);
  const [editing, setEditing] = useState(false);
  const [matcher, setMatcher] = useState(approval.suggestedMatcher);
  const headingId = useId();
  const lessId = useId();
  if (inBox) return null;

  const words = requestWords(approval);
  const canScope =
    decisions.includes('allow_session') && !approval.argumentsTruncated;
  const reason = reasonText(approval);
  const ready = matcherReady(matcher);
  const covers = ready
    ? coverage(approval.tool, matcher)
    : 'Choose what it covers first';
  // Words sent with a no reach the agent, which can try again.
  const tell = async () => {
    if (!change.trim()) return;
    setTold(true);
    await decide('deny', { note: change });
  };
  return (
    <section
      className="approval-ask"
      data-agent-hidden
      aria-label={`Approval needed: ${revealHiddenCharacters(approval.tool)}`}
    >
      <div className="approval-ask-head">
        <h2 id={headingId}>{words.question}</h2>
        {context}
        {reason && <p className="approval-ask-reason">{reason}</p>}
        <p>
          {!reason && !words.specific && `${CLASS_LABELS[approval.class]}. `}
          Waits until {formatTime(approval.expiresAtMs)}.
        </p>
      </div>
      <RequestDetails approval={approval} />
      {approval.argumentsTruncated && (
        <p className="approval-ask-note">
          This request was cut at 16 KiB, so I will always ask about it.
        </p>
      )}
      {sent ? (
        <p className="approval-ask-note" role="status">
          {told && sent === 'deny'
            ? 'Not allowed. Passing on your change…'
            : SENT[sent]}
        </p>
      ) : (
        <>
          <div
            className="approval-ask-actions"
            role="group"
            aria-labelledby={headingId}
          >
            <button
              type="button"
              data-decision="allow_once"
              disabled={held || !decisions.includes('allow_once')}
              onClick={() => void decide('allow_once')}
            >
              {words.yes}
            </button>
            <button
              type="button"
              data-decision="deny"
              disabled={held}
              onClick={() => void decide('deny')}
            >
              {words.no}
            </button>
            <span />
            {box?.onStop && (
              <button
                type="button"
                data-quiet
                title="Stop this reply"
                onClick={box.onStop}
              >
                Stop everything
              </button>
            )}
            {canScope && (
              <button
                type="button"
                data-quiet
                aria-expanded={less}
                aria-controls={less ? lessId : undefined}
                onClick={() => setLess((open) => !open)}
              >
                Ask less often
                <ChevronIcon size={12} />
              </button>
            )}
          </div>
          {less && canScope && (
            <div className="approval-ask-less" id={lessId}>
              {decisions.includes('allow_run') && (
                <Button
                  data-decision="allow_run"
                  disabled={held}
                  onClick={() => decide('allow_run')}
                >
                  {DECISION_LABELS.allow_run}
                  <small>{RUN_SCOPE}</small>
                </Button>
              )}
              <button
                type="button"
                disabled={held || !ready}
                onClick={() => void decide('allow_session', { matcher })}
              >
                Don’t ask again in this chat
                <small>{covers}</small>
              </button>
              {canPersist && (
                <button
                  type="button"
                  disabled={held || !ready}
                  onClick={() => void decide('allow_always', { matcher })}
                >
                  Always allow this
                  <small>
                    {covers}
                    {ready && '. You can undo this in Permissions'}
                  </small>
                </button>
              )}
              {isBroadExecMatcher(approval.class, matcher) && (
                <p className="approval-ask-warning">
                  This could let almost anything run, even a change to what
                  needs your OK.
                </p>
              )}
              {editing ? (
                <MatcherEditor
                  kinds={approval.matcherKinds}
                  matcher={matcher}
                  onChange={setMatcher}
                  onDone={() => setEditing(false)}
                />
              ) : (
                <button
                  type="button"
                  data-quiet
                  onClick={() => setEditing(true)}
                >
                  {decisions.includes('allow_run')
                    ? 'Change what the broader rules cover'
                    : 'Change what this covers'}
                </button>
              )}
              {!canPersist && (
                <p className="approval-ask-note">
                  “Always allow” works only for the agent you are talking with.
                </p>
              )}
            </div>
          )}
          {box?.words && (
            <form
              className="approval-ask-words"
              onSubmit={(event) => {
                event.preventDefault();
                void tell();
              }}
            >
              <input
                data-approval-words
                aria-label="Say what to change"
                placeholder="Or say what to change"
                autoComplete="off"
                maxLength={MAX_APPROVAL_NOTE_CHARS}
                value={change}
                disabled={held}
                onChange={(event) => setChange(event.target.value)}
              />
              <button
                type="submit"
                className="composer-send"
                aria-label="Send change"
                disabled={held || !change.trim()}
              >
                <SendIcon size={20} />
              </button>
            </form>
          )}
        </>
      )}
      {error && (
        <p className="approval-ask-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** The decision itself, in the message box: allow, refuse, or say what
 *  should be different. */
export function ComposerApproval(
  props: Pick<ApprovalCardProps, 'approval' | 'onDecide' | 'canPersist'> & {
    /** Offered here only while the message field's own Stop is hidden. */
    onStop?: () => void;
    /** Hidden while the owner has a message of their own in the box. */
    words: boolean;
  },
) {
  const { onStop, words, ...card } = props;
  const { id } = card.approval;
  // The top bar counts what waits off screen, so it leaves this one out.
  useEffect(() => {
    setPresenceAsking(id);
    return () => setPresenceAsking(null);
  }, [id]);
  return <ChatRequest {...card} box={{ onStop, words }} />;
}

/** The Permissions page's card, with every option in view. */
function ToolApprovalCard({
  approval,
  onDecide,
  context,
  canPersist = false,
  currentRunOnly = false,
}: ApprovalCardProps) {
  const {
    decide,
    sent,
    error,
    decisions: available,
    held,
  } = useDecision(approval, onDecide);
  const decisions = currentRunOnly
    ? available.filter((decision) => !isScoped(decision))
    : available;
  const [note, setNote] = useState('');
  const [matcher, setMatcher] = useState<ApprovalMatcher>(
    approval.suggestedMatcher,
  );
  const [editing, setEditing] = useState(false);
  const noteId = useId();
  const hintId = useId();
  const runHintId = useId();
  const canScope = decisions.includes('allow_session');

  // The owner cannot scope a rule on arguments they cannot fully see, and
  // the daemon rejects a scope with no value.
  const scopeEmpty = matcher.kind !== 'any' && matcher.value.trim() === '';
  const scopeBlocked = approval.argumentsTruncated || scopeEmpty;
  const broad = isBroadExecMatcher(approval.class, matcher);
  const coding = codingAgentHeadline(approval);
  const codingRows = codingAgentDetails(approval);
  const reason = reasonText(approval);
  return (
    <section
      className="approval-card"
      data-agent-hidden
      aria-label={`Approval needed: ${approval.tool}`}
    >
      <header className="approval-card-header">
        <strong className="approval-card-tool">
          {revealHiddenCharacters(approval.tool)}
        </strong>
        <span className="approval-card-class">
          {CLASS_LABELS[approval.class]}
        </span>
        {approval.tool === 'execution_run' && (
          <span>{targetLabel(approval)}</span>
        )}
        {context}
      </header>
      {reason && (
        <p className="approval-card-lead approval-card-reason">{reason}</p>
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
      {sent ? (
        <p className="approval-card-sent" role="status">
          {SENT[sent]}
        </p>
      ) : (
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
          {decisions.includes('allow_run') && (
            <p className="approval-card-note" id={runHintId}>
              {RUN_SCOPE}
            </p>
          )}
          {canScope &&
            (editing ? (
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
            ))}
          {approval.argumentsTruncated && (
            <p id={hintId} className="approval-card-note">
              Arguments were cut; only Allow once or Deny.
            </p>
          )}
          {canScope && broad && (
            <p className="approval-card-warning">
              A rule this broad lets your companion run almost anything,
              including changing its own approval settings.
            </p>
          )}
          {canScope && !canPersist && (
            <p className="approval-card-note">
              Rules for other agents are not managed here yet.
            </p>
          )}
          <div className="approval-card-actions">
            {decisions
              .filter((decision) => canPersist || decision !== 'allow_always')
              .map((decision) => (
                <button
                  key={decision}
                  type="button"
                  className={
                    decision === 'deny'
                      ? 'studio-tool-button approval-card-deny'
                      : 'studio-tool-button'
                  }
                  data-decision={decision}
                  disabled={held || (isScoped(decision) && scopeBlocked)}
                  aria-describedby={
                    decision === 'allow_run'
                      ? runHintId
                      : isScoped(decision) && approval.argumentsTruncated
                        ? hintId
                        : undefined
                  }
                  onClick={() => void decide(decision, { note, matcher })}
                >
                  {DECISION_LABELS[decision]}
                </button>
              ))}
          </div>
          {error && (
            <p className="approval-card-error" role="alert">
              {error}
            </p>
          )}
        </>
      )}
      <p className="approval-card-expiry">
        Waits until {formatTime(approval.expiresAtMs)}
      </p>
    </section>
  );
}
