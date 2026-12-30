import { useId } from 'react';
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from '@ui-sdk/react/collapsible';
import {
  Meter,
  MeterIndicator,
  MeterLabel,
  MeterTrack,
  MeterValue,
} from '@ui-sdk/react/meter';
import type { Session, SessionUsage, UsageTotals } from '@animaos/sdk';
import { usePublishHeaderSummary } from '../../lib/header-context';
import {
  costCell,
  incompleteUsage,
  sessionUsageLine,
  sourceLabel,
  tokenLabel,
} from '../../lib/usage';
import { providerName, connectionLabel } from '../../lib/model-catalog';
import { ProviderLimits } from '../models/ProviderLimits';
import type { ComposerModelState } from '../ComposerMode';
import { PhosphorIcon } from '../PhosphorIcon';
import { KeptSummary } from './TranscriptNotes';
import './session-continuity.css';

export const CONTEXT_NOTE_AT = 0.75;

type ContextUsage = NonNullable<Session['contextUsage']>;

function validUsage(usage: Session['contextUsage']): usage is ContextUsage {
  return (
    usage != null &&
    Number.isSafeInteger(usage.estimatedTokens) &&
    usage.estimatedTokens >= 0 &&
    Number.isSafeInteger(usage.budgetTokens) &&
    usage.budgetTokens > 0 &&
    Number.isSafeInteger(usage.replyReserveTokens) &&
    usage.replyReserveTokens >= 0
  );
}

export function SessionContinuity({ session }: { session: Session }) {
  const inHeader = usePublishHeaderSummary(
    session.summary ?? null,
    session.mainChat === true,
  );
  return session.summary && !inHeader && !session.mainChat ? (
    <div className="session-continuity">
      <KeptSummary summary={session.summary} />
    </div>
  ) : null;
}

function TokenRows({
  rows,
  estimated = false,
}: {
  rows: [string, number | null | undefined][];
  estimated?: boolean;
}) {
  return (
    <dl>
      {rows.map(
        ([label, count]) =>
          count !== undefined && (
            <div key={label}>
              <dt>{label}</dt>
              <dd>
                {count === null || !Number.isSafeInteger(count) || count < 0
                  ? 'Unavailable'
                  : (estimated ? '~' : '') + count.toLocaleString()}
              </dd>
            </div>
          ),
      )}
    </dl>
  );
}

function showCost(totals: UsageTotals) {
  return (
    totals.subscriptionCalls !== totals.calls &&
    totals.usageStatus !== 'unknown' &&
    (totals.unpricedCalls === 0 || totals.costMicros > 0)
  );
}

function UsageSummary({ totals }: { totals: SessionUsage }) {
  const partial = totals.usageStatus === 'partial';
  const unavailable =
    totals.usageStatus === 'unknown' ||
    (partial && !totals.totalTokens) ||
    !Number.isSafeInteger(totals.totalTokens) ||
    totals.totalTokens < 0;
  return (
    <dl>
      <div>
        <dt>{partial ? 'Reported tokens' : 'Total tokens'}</dt>
        <dd>
          {unavailable ? 'Not reported' : totals.totalTokens.toLocaleString()}
        </dd>
      </div>
      {showCost(totals) && (
        <div>
          <dt>Cost</dt>
          <dd>{costCell(totals)}</dd>
        </div>
      )}
    </dl>
  );
}

function ReportedUsage({ totals }: { totals: SessionUsage }) {
  const sources = totals.bySource ?? [];
  const partial = totals.usageStatus === 'partial';
  const known = (count: number) => (partial && count === 0 ? null : count);
  const rows: [string, number | null][] = [['Model requests', totals.calls]];
  if (totals.usageStatus !== 'unknown') {
    rows.push(
      ['Input', known(totals.promptTokens)],
      ['Output', known(totals.completionTokens)],
    );
    if (totals.cachedPromptTokens > 0)
      rows.push(['Cached input', totals.cachedPromptTokens]);
    if (totals.reasoningTokens > 0)
      rows.push(['Reasoning', totals.reasoningTokens]);
  }
  return (
    <div>
      <strong>This chat</strong>
      <TokenRows rows={rows} />
      {totals.usageStatus === 'unknown' ? (
        <p>The provider did not report token counts.</p>
      ) : (
        sources.some(({ key }) => key !== 'chat') && (
          <>
            <strong>Tokens by purpose</strong>
            <dl>
              {sources.map(({ key, totals: group }) => (
                <div key={key}>
                  <dt>{sourceLabel(key)}</dt>
                  <dd>
                    {incompleteUsage(group.usageStatus)
                      ? tokenLabel(group.totalTokens, group.usageStatus, 'cell')
                      : group.totalTokens.toLocaleString()}
                  </dd>
                </div>
              ))}
            </dl>
          </>
        )
      )}
      {totals.subscriptionCalls > 0 && (
        <p>
          {totals.subscriptionCalls.toLocaleString()}{' '}
          {totals.subscriptionCalls === 1 ? 'request used' : 'requests used'}{' '}
          your ChatGPT plan.
        </p>
      )}
      {totals.unpricedCalls > 0 && (
        <p>Some requests have no price available.</p>
      )}
    </div>
  );
}

function ContextMeter({ usage }: { usage: ContextUsage }) {
  const { estimatedTokens, budgetTokens } = usage;
  const ratio = estimatedTokens / budgetTokens;
  const percent = ratio > 0 && ratio < 0.01 ? '<1' : Math.round(ratio * 100);
  const estimate = `About ${estimatedTokens.toLocaleString()} of ${budgetTokens.toLocaleString()} tokens for chat history`;
  return (
    <div className="session-context-meter">
      <Meter
        value={estimatedTokens}
        max={budgetTokens}
        format={() => `${percent}%`}
        getValueLabel={(_, { formatted }) => `${formatted}. ${estimate}`}
        data-warning={ratio >= CONTEXT_NOTE_AT || undefined}
      >
        <MeterLabel>Context used</MeterLabel>
        <MeterValue />
        <MeterTrack>
          <MeterIndicator />
        </MeterTrack>
      </Meter>
      <p>{estimate}</p>
    </div>
  );
}

function HistoryEstimate({ usage }: { usage: ContextUsage }) {
  const {
    estimatedTokens,
    budgetTokens,
    replyReserveTokens,
    breakdown,
    coverage,
    projectContext,
  } = usage;
  const remaining = Math.max(0, budgetTokens - estimatedTokens);
  return (
    <div>
      <strong>Chat history</strong>
      <p>
        About {remaining.toLocaleString()} tokens left for messages, summaries
        and checkpoints. There are {replyReserveTokens.toLocaleString()} tokens
        reserved separately for the reply.
      </p>
      {breakdown ? (
        <>
          <TokenRows
            estimated
            rows={[
              ['Conversation', breakdown.conversationTokens],
              ['Saved summary', breakdown.summaryTokens],
              ['Checkpoint', breakdown.checkpointTokens],
            ]}
          />
          <strong>Other input estimates</strong>
          <TokenRows
            estimated
            rows={[
              ['System instructions', breakdown.systemInstructionsTokens],
              ['Tool definitions', breakdown.toolSchemasTokens],
              ['Agent files', breakdown.companionFilesTokens],
              ['Memory', breakdown.memoryTokens],
              ['Shared project context', breakdown.projectContextTokens],
            ]}
          />
        </>
      ) : (
        <p>A detailed context estimate is unavailable.</p>
      )}
      {coverage && (
        <>
          <p>{coverage.basis}</p>
          {coverage.omitted.length > 0 && (
            <p>This estimate excludes {coverage.omitted.join(', ')}.</p>
          )}
        </>
      )}
      {projectContext && (
        <div aria-label="Shared project context coverage">
          <strong>Project sources</strong>
          <p>
            About {projectContext.estimatedTokens.toLocaleString()} tokens.
            Sources are checked again before the next reply.
          </p>
          {projectContext.resources.map((source, index) => (
            <p key={source.resourceId}>
              Source {index + 1} · {source.state.replaceAll('_', ' ')}
              {source.shortened ? ' (shortened)' : ''}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

export function sessionTokenLine(totals: UsageTotals | null) {
  if (!totals || totals.calls === 0) return null;
  return showCost(totals)
    ? sessionUsageLine(totals)
    : tokenLabel(totals.totalTokens, totals.usageStatus);
}

export function getChatUsage({
  usage,
  totals,
  model,
}: {
  usage: Session['contextUsage'];
  totals?: SessionUsage | null;
  model?: Pick<
    ComposerModelState,
    'provider' | 'current' | 'connection' | 'limits'
  >;
}) {
  const context = validUsage(usage) ? usage : null;
  const reported = totals && totals.calls > 0 ? totals : null;
  const active = model?.connection ? model : null;
  return context || reported || active ? { context, reported, active } : null;
}

export function ChatUsage({
  data: { context, reported, active },
  stale = false,
}: {
  data: NonNullable<ReturnType<typeof getChatUsage>>;
  stale?: boolean;
}) {
  return (
    <Collapsible className="session-tokens">
      <CollapsibleTrigger className="session-tokens-trigger" data-stays="">
        <PhosphorIcon name="chart" />
        Usage
        <PhosphorIcon name="down" className="chat-options-chevron" />
      </CollapsibleTrigger>
      <CollapsiblePanel
        className="session-tokens-panel"
        render={<section aria-label="Token usage details" />}
      >
        {stale && <p>Showing last known usage.</p>}
        {active && (
          <div className="session-token-provider">
            <div className="session-token-model">
              <div>
                <strong title="Model for the next reply">
                  {active.current || providerName(active.provider)}
                </strong>
                {active.current && <p>{providerName(active.provider)}</p>}
              </div>
              <span
                data-connected={
                  (!stale && active.connection === 'ready') || undefined
                }
              >
                {connectionLabel(active.provider, active.connection)}
              </span>
            </div>
            <ProviderLimits limits={active.limits} compact />
          </div>
        )}
        {(reported || context) && (
          <>
            <div className="session-token-summary">
              {reported && <UsageSummary totals={reported} />}
              {reported?.usageStatus === 'partial' && (
                <p>Token counts are incomplete.</p>
              )}
              {context && <ContextMeter usage={context} />}
            </div>
            <Collapsible className="session-token-breakdown">
              <CollapsibleTrigger
                className="session-tokens-trigger"
                data-stays=""
              >
                Token breakdown
                <PhosphorIcon name="down" className="chat-options-chevron" />
              </CollapsibleTrigger>
              <CollapsiblePanel
                className="session-token-breakdown-content"
                tabIndex={0}
              >
                {reported && <ReportedUsage totals={reported} />}
                {context ? (
                  <HistoryEstimate usage={context} />
                ) : (
                  <p>Context estimate unavailable.</p>
                )}
              </CollapsiblePanel>
            </Collapsible>
          </>
        )}
      </CollapsiblePanel>
    </Collapsible>
  );
}

export function ContextWarning({
  usage,
  agentName,
}: {
  usage: ContextUsage;
  agentName: string;
}) {
  const descriptionId = useId();
  const ratio = usage.estimatedTokens / usage.budgetTokens;
  if (ratio < CONTEXT_NOTE_AT) return null;
  const percent = Math.round(ratio * 100);
  const explanation = `Estimate of selected conversation history, saved summary and checkpoint · ~${usage.estimatedTokens.toLocaleString()} of ${usage.budgetTokens.toLocaleString()} tokens. Excludes system instructions and provider context, tool schemas, files, the current draft, and the reply (${usage.replyReserveTokens.toLocaleString()} tokens reserved).`;
  return (
    <div className="session-context-note">
      <progress
        aria-label="Estimated conversation context"
        aria-describedby={descriptionId}
        aria-valuetext={`Approximately ${usage.estimatedTokens.toLocaleString()} of ${usage.budgetTokens.toLocaleString()} conversation tokens, ${percent} percent of the conversation budget`}
        title={explanation}
        max={usage.budgetTokens}
        value={Math.min(usage.estimatedTokens, usage.budgetTokens)}
      />
      <span>
        This chat is using {percent}% of {agentName}’s working memory. Older
        messages are summarized automatically.
      </span>
      <span className="sr-only" id={descriptionId}>
        {explanation}
      </span>
    </div>
  );
}
