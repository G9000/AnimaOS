import { useId } from 'react';
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from '@ui-sdk/react/collapsible';
import type { Session, SessionUsage, UsageTotals } from '@animaos/sdk';
import { usePublishHeaderSummary } from '../../lib/header-context';
import {
  formatTokens,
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

function ReportedUsage({ totals }: { totals: SessionUsage }) {
  const sources = totals.bySource ?? [];
  const partial = totals.usageStatus === 'partial';
  const known = (count: number) => (partial && count === 0 ? null : count);
  const rows: [string, number | null][] = [
    ['Total tokens', known(totals.totalTokens)],
    ['Input', known(totals.promptTokens)],
    ['Output', known(totals.completionTokens)],
  ];
  if (totals.cachedPromptTokens > 0)
    rows.push(['Cached input', totals.cachedPromptTokens]);
  if (totals.reasoningTokens > 0)
    rows.push(['Reasoning', totals.reasoningTokens]);
  return (
    <div>
      <strong>
        This chat · {totals.calls.toLocaleString()} model{' '}
        {totals.calls === 1 ? 'call' : 'calls'}
      </strong>
      {totals.usageStatus === 'unknown' ? (
        <p>The provider did not report token counts.</p>
      ) : (
        <>
          {partial && <p>Token counts are incomplete.</p>}
          <TokenRows rows={rows} />
          {sources.some(({ key }) => key !== 'chat') && (
            <>
              <p>Tokens by purpose</p>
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
          )}
        </>
      )}
      {totals.subscriptionCalls > 0 && (
        <p>
          {totals.subscriptionCalls.toLocaleString()}{' '}
          {totals.subscriptionCalls === 1 ? 'call used' : 'calls used'} your
          ChatGPT plan.
        </p>
      )}
      {totals.unpricedCalls > 0 && (
        <p>Pricing is unavailable for some calls.</p>
      )}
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
      <strong>Estimated history budget</strong>
      <p>
        ~{estimatedTokens.toLocaleString()} of {budgetTokens.toLocaleString()}{' '}
        tokens used · ~{remaining.toLocaleString()} tokens left.
      </p>
      <p>
        This covers selected messages, summary and checkpoint. The{' '}
        {replyReserveTokens.toLocaleString()} tokens reserved for the reply are
        separate.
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
          <p>
            <strong>Other prompt estimates</strong>
          </p>
          <TokenRows
            estimated
            rows={[
              ['System instructions', breakdown.systemInstructionsTokens],
              ['Tool schemas', breakdown.toolSchemasTokens],
              ['Companion files', breakdown.companionFilesTokens],
              ['Memory', breakdown.memoryTokens],
              ['Shared project context', breakdown.projectContextTokens],
            ]}
          />
        </>
      ) : (
        <p>Detailed prompt contributions are unavailable from this daemon.</p>
      )}
      {coverage && (
        <>
          <p>{coverage.basis}</p>
          {coverage.omitted.length > 0 && (
            <p>Excluded from the preview · {coverage.omitted.join(' · ')}</p>
          )}
        </>
      )}
      {projectContext && (
        <div aria-label="Shared project context coverage">
          <p>
            Project sources · current preview · about{' '}
            {projectContext.estimatedTokens.toLocaleString()} tokens.
          </p>
          <p>
            The next turn rechecks these sources and records its own admitted
            selection.
          </p>
          {projectContext.resources.map((source, index) => (
            <p key={source.resourceId}>
              Selected source {index + 1} · {source.state.replaceAll('_', ' ')}
              {source.shortened ? ' · shortened' : ''}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

export function sessionTokenLine(totals: UsageTotals | null) {
  if (!totals || totals.calls === 0) return null;
  if (
    totals.subscriptionCalls === totals.calls ||
    totals.usageStatus === 'unknown' ||
    (totals.unpricedCalls > 0 && totals.costMicros === 0)
  )
    return tokenLabel(totals.totalTokens, totals.usageStatus);
  return sessionUsageLine(totals);
}

export function ContextNote({
  usage,
  totals,
  stale = false,
  model,
  agentName,
}: {
  usage: Session['contextUsage'];
  totals?: SessionUsage | null;
  stale?: boolean;
  model?: Pick<ComposerModelState, 'provider' | 'current' | 'connection' | 'limits'>;
  agentName: string;
}) {
  const context = validUsage(usage) ? usage : null;
  const reported = totals && totals.calls > 0 ? totals : null;
  const active = model?.connection ? model : null;
  if (!context && !reported && !active) return null;
  const line = sessionTokenLine(reported);
  const ratio = context ? context.estimatedTokens / context.budgetTokens : 0;
  const percent = Math.round(ratio * 100);
  return (
    <>
      <Collapsible className="session-tokens">
        <CollapsibleTrigger className="session-tokens-trigger">
          <span className="sr-only">Token usage </span>
          {active && (
            <span>{providerName(active.provider)} · {line || context ? '' : 'Usage'}</span>
          )}
          {line && (
            <span>
              {stale ? 'Last known · ' : ''}
              {line}
            </span>
          )}
          {context && (
            <span>
              {line ? ' · ' : ''}
              {ratio > 0 && ratio < 0.01 ? '<1' : '~' + percent}% history
              {!line && <> · ~{formatTokens(context.estimatedTokens)} tokens</>}
            </span>
          )}
          <PhosphorIcon name="down" />
        </CollapsibleTrigger>
        <CollapsiblePanel
          className="session-tokens-panel"
          render={<section aria-label="Token usage details" />}
          tabIndex={0}
        >
          {active && (
            <div className="session-token-provider">
              <strong>Next reply · {providerName(active.provider)} · {active.current}</strong>
              <span>{stale ? 'Last known status · ' : ''}{connectionLabel(active.provider, active.connection)}</span>
              <ProviderLimits limits={active.limits} />
            </div>
          )}
          {reported && <ReportedUsage totals={reported} />}
          {context ? (
            <HistoryEstimate usage={context} />
          ) : (
            <p>History estimate unavailable.</p>
          )}
        </CollapsiblePanel>
      </Collapsible>
      {context && ratio >= CONTEXT_NOTE_AT && (
        <ContextWarning
          usage={context}
          agentName={agentName}
          percent={percent}
        />
      )}
    </>
  );
}

function ContextWarning({
  usage,
  agentName,
  percent,
}: {
  usage: ContextUsage;
  agentName: string;
  percent: number;
}) {
  const descriptionId = useId();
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
        This chat is getting long · {percent}% of {agentName}’s working memory ·
        older messages get summarized on their own
      </span>
      <span className="sr-only" id={descriptionId}>
        {explanation}
      </span>
    </div>
  );
}
