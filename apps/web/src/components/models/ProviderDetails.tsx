import { useEffect, useState } from 'react';
import { Button } from '@ui-sdk/react/button';
import type { ProviderTestResult, UsageSummary } from '@animaos/sdk';
import {
  daemon,
  isMockProvider,
  type DaemonProvider,
} from '../../lib/daemon-api';
import { connectionLabel, providerName } from '../../lib/model-catalog';
import { usageRange } from '../../lib/usage';
import { ProviderLimits } from './ProviderLimits';
import { useRenderScope } from '../../hooks/useRenderScope';

function usageToday(summary: UsageSummary, id: string) {
  const groups = summary.groups.filter(({ key }) => key.startsWith(id + '/'));
  const totals = groups.map((group) => group.totals);
  const partial =
    summary.truncated ||
    totals.some(
      (row) => row.usageStatus === 'partial' || row.usageStatus === 'unknown',
    );
  const tokens = totals.reduce((sum, row) => sum + row.totalTokens, 0);
  if (partial && !tokens) return 'Token count unavailable today';
  if (!groups.length) return 'No calls recorded today';
  const input = totals.reduce((sum, row) => sum + row.promptTokens, 0);
  const output = totals.reduce((sum, row) => sum + row.completionTokens, 0);
  const counts = [
    `${tokens.toLocaleString()} tokens${partial ? ' reported' : ''} today`,
    (!partial || input > 0) && input.toLocaleString() + ' in',
    (!partial || output > 0) && output.toLocaleString() + ' out',
  ];
  return counts.filter(Boolean).join(' · ');
}

function useTodayUsage(provider: string, source: object, enabled: boolean) {
  const [range, setRange] = useState(() => usageRange(1, new Date()));
  const scope = useRenderScope(provider, source, range, enabled);
  const [read, setRead] = useState<{
    scope: object;
    summary: UsageSummary | null;
  }>();
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const midnight = window.setTimeout(
      () => setRange(usageRange(1, new Date())),
      Math.max(1, range.to - Date.now()),
    );
    void daemon
      .usageSummary({ ...range, groupBy: 'model' })
      .then((summary) => {
        if (live)
          setRead({
            scope,
            summary: Array.isArray(summary?.groups) ? summary : null,
          });
      })
      .catch(() => {
        if (live) setRead({ scope, summary: null });
      });
    return () => {
      live = false;
      window.clearTimeout(midnight);
    };
  }, [enabled, scope, range]);
  return read?.scope === scope ? read.summary : undefined;
}

export function ProviderDetails({
  provider,
  model,
  disabled,
  accountRevision,
  keyScope,
}: {
  provider: DaemonProvider;
  model: string;
  disabled: boolean;
  accountRevision: number;
  keyScope: DaemonProvider[] | null;
}) {
  const { id, catalog } = provider;
  const source = useRenderScope(
    accountRevision,
    keyScope,
    catalog?.checkedAtMs,
  );
  const scope = useRenderScope(
    id,
    model,
    accountRevision,
    keyScope,
    catalog?.checkedAtMs,
    provider.configured,
  );
  const [test, setTest] = useState<{
    scope: object;
    result?: ProviderTestResult | null;
  } | null>(null);
  const current = test?.scope === scope ? test : null;
  const pending = current?.result === undefined && current !== null;
  const candidate =
    catalog?.models.find((entry) => entry.id === model) ??
    catalog?.suggestions.find((entry) => entry.id === model);
  const mock = isMockProvider(id);
  const usage = useTodayUsage(id, source, !mock && (!!catalog || !disabled));
  if (mock) return null;

  const check = async () => {
    if (pending) return;
    setTest({ scope });
    try {
      const result = await daemon.testProvider(id, model);
      setTest((previous) =>
        previous?.scope === scope ? { scope, result } : previous,
      );
    } catch {
      setTest((previous) =>
        previous?.scope === scope ? { scope, result: null } : previous,
      );
    }
  };

  const status = connectionLabel(id, catalog?.state, provider.configured);
  const failed = current && !pending && !current.result?.ok;
  const needsCredential =
    (provider.requiresKey || id === 'chatgpt') &&
    (catalog?.state === 'not_configured' || (!catalog && !provider.configured));
  return (
    <section
      className="model-connection"
      aria-label="Provider status and usage"
    >
      <div className="model-connection-heading">
        <strong>{providerName(id, provider.label)}</strong>
        <span
          data-connected={
            current?.result?.ok ||
            (!failed && catalog?.state === 'ready') ||
            undefined
          }
        >
          {current?.result?.ok
            ? 'Reply verified'
            : failed
              ? 'Test failed'
              : status}
        </span>
      </div>
      {candidate?.contextWindowTokens && (
        <p>
          {candidate.contextWindowTokens.toLocaleString()} tokens in the model
          context window
        </p>
      )}
      <p>
        {usage ? (
          <>
            In Anima · <span>{usageToday(usage, id)}</span>
          </>
        ) : usage === null ? (
          'Today’s token count is unavailable.'
        ) : (
          'Reading today’s usage…'
        )}
      </p>
      <ProviderLimits limits={catalog?.limits} />
      {provider.configured &&
        (provider.requiresKey || id === 'chatgpt') &&
        !catalog?.limits.length && <p>No recent provider limit reported.</p>}
      <div className="model-connection-actions">
        <Button
          type="button"
          className="ui-button"
          disabled={
            disabled ||
            pending ||
            needsCredential ||
            !model.trim() ||
            model.length > 200
          }
          data-agent-confirm="Sends one short model request, which may use plan allowance or incur a charge."
          onClick={check}
        >
          {pending ? 'Testing…' : 'Test reply'}
        </Button>
        <span>
          {id === 'chatgpt'
            ? 'Sends a short prompt using your ChatGPT plan.'
            : provider.requiresKey
              ? 'Sends a short prompt. API charges may apply.'
              : 'Sends a short prompt to the server.'}
        </span>
      </div>
      {current && !pending && (
        <p role="status" className={current.result?.ok ? '' : 'key-error'}>
          {current.result?.ok
            ? `${model} replied in ${current.result.latencyMs.toLocaleString()} ms.`
            : (current.result?.message ??
              'Could not confirm a reply. Check the connection before retrying.')}
        </p>
      )}
    </section>
  );
}
