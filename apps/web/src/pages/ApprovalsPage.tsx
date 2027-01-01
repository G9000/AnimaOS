import { useState, type FormEvent, type ReactNode } from 'react';
import {
  POLICY_CLASSES,
  supportsApprovalRules,
  type Approval,
  type ApprovalMatcherKind,
  type ApprovalPolicy,
  type PolicyClass,
  type Session,
} from '@animaos/sdk';

import {
  SmartCheck,
  denyPatternProblem,
  useAutonomy,
  type AutonomyView,
} from '../components/autonomy/AutonomyCard';
import { ACTION_LABELS } from '../components/settings/CustomPermissions';
import { ApprovalCard } from '../components/sessions/ApprovalCard';
import {
  SettingsCard,
  SettingsChoice,
  SettingsEmpty,
  SettingsLine,
  SettingsRow,
  SettingsRows,
  SettingsSection,
} from '../components/settings/SettingsKit';
import { useApprovals, type ApprovalsView } from '../hooks/useApprovals';
import {
  MATCHER_KIND_LABELS,
  MAX_MATCHER_VALUE_CHARS,
  approvalOutcome,
  decideApproval,
  describeMatcher,
  formatWhen,
  isBroadExecMatcher,
  resolvedAt,
  type ApprovalDecide,
} from '../lib/approvals';
import { MAX_DENY_PATTERN_CHARS } from '../lib/daemon-api';
import { targetLabel } from '../lib/needs-you';
import type { LiveState } from '../lib/session-events';
import { sessionKey } from '../lib/session-groups';

const CLASS_ROWS: Record<PolicyClass, { title: string; description: string }> =
  {
    write: {
      title: 'Change files',
      description: 'Create, edit and move files in your folder',
    },
    exec: {
      title: 'Run commands',
      description: 'Dangerous ones still ask, or are blocked',
    },
    network: {
      title: 'Use the web',
      description: 'Search, read and click through pages',
    },
    delegate: {
      title: 'Work with other agents',
      description: 'Hand over a task and read the answer',
    },
  };

/** Recent decisions show this many at a time. */
const HISTORY_PAGE = 5;

/** One place to add what is always allowed, or never. */
function AddException({
  view,
  autonomy,
  onAdded,
}: {
  view: ApprovalsView;
  autonomy: AutonomyView;
  onAdded: () => void;
}) {
  const [never, setNever] = useState(false);
  const [toolName, setToolName] = useState('');
  const [kind, setKind] = useState<ApprovalMatcherKind | null>(null);
  const [value, setValue] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const eligibleTools = view.tools.filter(
    (item) => item.matcherKinds.length && supportsApprovalRules(item.name),
  );
  const tool =
    eligibleTools.find((item) => item.name === toolName) ?? eligibleTools[0];
  const matcherKind =
    tool && kind && tool.matcherKinds.includes(kind)
      ? kind
      : tool?.matcherKinds[0];
  const matcher = matcherKind && {
    kind: matcherKind,
    value: matcherKind === 'any' ? '' : value.trim(),
  };
  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (never) {
      const patterns = autonomy.autonomy?.denyPatterns ?? [];
      const reason = denyPatternProblem(value, patterns);
      setProblem(reason);
      if (reason) return;
      if (await autonomy.save({ denyPatterns: [...patterns, value.trim()] }))
        onAdded();
    } else if (tool && matcher) {
      if (await view.addRule(tool.name, matcher)) onAdded();
    }
  };
  return (
    <form
      className="sk-row approvals-add"
      aria-label="Add an exception"
      onSubmit={(event) => void add(event)}
    >
      <SettingsChoice
        label="Kind of exception"
        ownerOnly
        options={[
          { value: 'always', label: 'Always allow' },
          { value: 'never', label: 'Never run' },
        ]}
        value={never ? 'never' : 'always'}
        onChange={(next) => {
          setNever(next === 'never');
          setProblem(null);
        }}
      />
      <div className="approvals-add-fields">
        {never ? (
          <input
            className="field"
            aria-label="Command to block"
            value={value}
            placeholder="npm publish*"
            maxLength={MAX_DENY_PATTERN_CHARS + 1}
            aria-invalid={problem ? true : undefined}
            onChange={(event) => {
              setValue(event.target.value);
              setProblem(null);
            }}
          />
        ) : (
          tool &&
          matcherKind && (
            <>
              <select
                aria-label="Tool"
                className="field"
                value={tool.name}
                onChange={(event) => setToolName(event.target.value)}
              >
                {POLICY_CLASSES.map((klass) => {
                  const tools = eligibleTools.filter(
                    (item) => item.class === klass,
                  );
                  return (
                    tools.length > 0 && (
                      <optgroup key={klass} label={CLASS_ROWS[klass].title}>
                        {tools.map((item) => (
                          <option key={item.name} value={item.name}>
                            {item.name}
                          </option>
                        ))}
                      </optgroup>
                    )
                  );
                })}
              </select>
              <select
                aria-label="Match by"
                className="field"
                value={matcherKind}
                onChange={(event) =>
                  setKind(event.target.value as ApprovalMatcherKind)
                }
              >
                {tool.matcherKinds.map((item) => (
                  <option key={item} value={item}>
                    {MATCHER_KIND_LABELS[item]}
                  </option>
                ))}
              </select>
              {matcherKind !== 'any' && (
                <input
                  aria-label="Match value"
                  className="field"
                  value={value}
                  maxLength={MAX_MATCHER_VALUE_CHARS}
                  onChange={(event) => setValue(event.target.value)}
                />
              )}
            </>
          )
        )}
        <button
          type="submit"
          className="ui-button is-primary"
          disabled={
            never
              ? !autonomy.autonomy || autonomy.saving
              : !matcher || (matcherKind !== 'any' && !value.trim())
          }
        >
          Add
        </button>
      </div>
      {never ? (
        <p className="sk-note">
          Use * and ? as wildcards. Deleting system folders, formatting disks
          and similar are always blocked too.
        </p>
      ) : (
        tool &&
        matcher &&
        isBroadExecMatcher(tool.class, matcher) && (
          <p className="approval-card-warning">
            A rule this broad lets your companion run almost anything, including
            changing its own approval settings.
          </p>
        )
      )}
      {problem && (
        <p className="approvals-error" role="alert">
          {problem}
        </p>
      )}
    </form>
  );
}

export interface ApprovalsPageProps {
  agentId: string;
  /** The companion's live stream state. */
  live: LiveState;
  streamOpen: boolean;
  /** The sessions list, for each card's "Open" button. */
  sessions: readonly Session[];
  onOpenSession: (approval: Approval) => void;
  /** The permission mode and tools, saved with the class rules in one go. */
  access?: (policy: ApprovalPolicy | null) => ReactNode;
  /** Further opening rows about what the companion can use. */
  more?: ReactNode;
  /** Bumped when the policy changed elsewhere: read it again. */
  policyRevision?: number;
}

/** Spec §15.4: pending cards, rules and policy per class, and the 30-day
 *  decided history. */
export function ApprovalsPage({
  agentId,
  live,
  streamOpen,
  sessions,
  onOpenSession,
  access,
  more = null,
  policyRevision = 0,
}: ApprovalsPageProps) {
  const [adding, setAdding] = useState(false);
  const [historyShown, setHistoryShown] = useState(HISTORY_PAGE);
  const view = useApprovals({
    agentId,
    streamApprovals: live.approvals,
    streamOpen,
    epoch: live.epoch,
    policyRevision,
  });
  const titles = new Map(
    sessions.map((session) => [sessionKey(session), session.title]),
  );
  const decide: ApprovalDecide = async (approval, input) => {
    const failure = await decideApproval(approval, input);
    // Without the stream nothing else tells this page what became of the
    // approval: a 404 or 409 means it was settled elsewhere.
    if (!streamOpen) view.refresh();
    return failure;
  };

  const autonomy = useAutonomy(agentId, policyRevision);
  const denied = autonomy.autonomy?.denyPatterns ?? [];
  const askCount = POLICY_CLASSES.filter(
    (key) => view.policy?.[key] === 'ask',
  ).length;
  const ruleSummary = !view.policy
    ? view.error
      ? 'Unavailable'
      : 'Checking…'
    : askCount === 1
      ? '1 needs approval'
      : `${askCount} need approval`;

  return (
    <div className="sk-page approvals-page">
      {autonomy.error && (
        <p className="approvals-error" role="alert">
          {autonomy.error}
        </p>
      )}
      {view.error && (
        <p className="approvals-error" role="alert">
          {view.error}
        </p>
      )}
      {view.pending.length > 0 && (
        <section className="sk-need approvals-notice" aria-live="polite">
          <strong>
            {view.pending.length === 1
              ? '1 request is waiting in your chats'
              : `${view.pending.length} requests are waiting in your chats`}
          </strong>
          <button
            type="button"
            className="ui-button is-primary"
            onClick={() => onOpenSession(view.pending[0])}
          >
            Review
          </button>
        </section>
      )}
      {view.pending.length > 0 && (
        <details className="approvals-pending-details">
          <summary>Review requests here</summary>
          <div className="approvals-cards">
            {view.pending.map((approval) => (
              <ApprovalCard
                key={approval.id}
                approval={approval}
                onDecide={decide}
                canPersist={approval.agentId === agentId}
                context={
                  <button
                    type="button"
                    className="studio-tool-button"
                    onClick={() => onOpenSession(approval)}
                  >
                    Open{' '}
                    {titles.get(
                      sessionKey({
                        agentId: approval.agentId,
                        id: approval.sessionId,
                      }),
                    ) ?? 'chat'}
                  </button>
                }
              />
            ))}
          </div>
        </details>
      )}
      {access?.(view.policy)}
      <SettingsSection title="Approvals">
        <SettingsRows>
          <SettingsSection
            id="approvals-rules"
            part="rules"
            now={ruleSummary}
            title="What it may do"
            description="These rules apply now. The permission mode sets them; choose Custom to change one."
          >
            <SettingsCard className="approvals-rules">
              {POLICY_CLASSES.map((klass) => {
                const decision = view.policy?.[klass];
                return (
                  <SettingsRow
                    key={klass}
                    title={CLASS_ROWS[klass].title}
                    description={CLASS_ROWS[klass].description}
                    control={
                      decision && (
                        <span className="sk-badge">
                          {ACTION_LABELS[decision]}
                        </span>
                      )
                    }
                  />
                );
              })}
            </SettingsCard>
          </SettingsSection>
          <SettingsSection
            id="approvals-exceptions"
            title="Your exceptions"
            now={view.rules.length + denied.length || 'None'}
            part="exceptions"
            action={
              <button
                type="button"
                className="ui-button is-quiet"
                aria-expanded={adding}
                onClick={() => setAdding((open) => !open)}
              >
                {adding ? 'Cancel' : 'Add'}
              </button>
            }
          >
            <SettingsCard>
              {adding && (
                <AddException
                  view={view}
                  autonomy={autonomy}
                  onAdded={() => setAdding(false)}
                />
              )}
              {view.rules.map((rule) => {
                const covers = describeMatcher(rule.tool, rule.matcher);
                // Blocking a kind of action overrides its exceptions.
                const klass = view.tools.find(
                  (item) => item.name === rule.tool,
                )?.class;
                const inactive =
                  klass !== undefined && view.policy?.[klass] === 'deny';
                return (
                  <SettingsRow
                    key={rule.id}
                    title={covers}
                    description={
                      inactive
                        ? 'Saved, but this kind of action is blocked now'
                        : 'Always allowed, without asking'
                    }
                    control={
                      <button
                        type="button"
                        className="ui-button"
                        aria-label={`Remove rule: ${covers}`}
                        onClick={() => void view.removeRule(rule)}
                      >
                        Remove
                      </button>
                    }
                  />
                );
              })}
              {denied.map((pattern) => (
                <SettingsRow
                  key={`deny:${pattern}`}
                  title={<code>{pattern}</code>}
                  description="Never allowed, even if you say yes in a chat"
                  control={
                    <button
                      type="button"
                      className="ui-button"
                      aria-label={`Unblock ${pattern}`}
                      disabled={autonomy.saving}
                      onClick={() =>
                        void autonomy.save({
                          denyPatterns: denied.filter(
                            (item) => item !== pattern,
                          ),
                        })
                      }
                    >
                      Remove
                    </button>
                  }
                />
              ))}
              {!adding && view.rules.length + denied.length === 0 && (
                <SettingsEmpty>
                  None yet. “Always allow” in a chat adds one here.
                </SettingsEmpty>
              )}
            </SettingsCard>
          </SettingsSection>
          <SmartCheck key={agentId} {...autonomy} />
          <SettingsSection
            id="approvals-history"
            className="approvals-history"
            title="Recent decisions"
            part="decisions"
            now={`${view.decided.length}${view.hasMoreDecided ? '+' : ''} in 30 days`}
          >
            <ul className="sk-lines approvals-decided">
              {view.decided.length === 0 ? (
                <li>
                  <SettingsEmpty>
                    No decisions in the last 30 days.
                  </SettingsEmpty>
                </li>
              ) : (
                view.decided.slice(0, historyShown).map((approval) => (
                  <SettingsLine
                    as="li"
                    key={approval.id}
                    label={<code>{approval.tool}</code>}
                    description={
                      <>
                        {approvalOutcome(approval)}
                        {approval.tool === 'execution_run' && (
                          <span className="approvals-note">
                            {' '}
                            {targetLabel(approval)}
                          </span>
                        )}
                        {approval.resolution?.note && (
                          <span className="approvals-note">
                            {' '}
                            “{approval.resolution.note}”
                          </span>
                        )}
                      </>
                    }
                  >
                    <time
                      className="sk-meta"
                      dateTime={new Date(resolvedAt(approval)).toISOString()}
                    >
                      {formatWhen(resolvedAt(approval))}
                    </time>
                  </SettingsLine>
                ))
              )}
            </ul>
            {(view.decided.length > historyShown || view.hasMoreDecided) && (
              <button
                type="button"
                className="ui-button is-quiet approvals-history-more"
                onClick={() => {
                  if (view.decided.length > historyShown)
                    setHistoryShown((shown) => shown + HISTORY_PAGE);
                  else view.loadMoreDecided();
                }}
              >
                Show older
              </button>
            )}
          </SettingsSection>
        </SettingsRows>
      </SettingsSection>
      {more && (
        <SettingsSection title="Tool details">
          <SettingsRows>{more}</SettingsRows>
        </SettingsSection>
      )}
    </div>
  );
}
