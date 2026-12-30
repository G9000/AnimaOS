import type { ProviderUsageLimit } from '@animaos/sdk';

function validTime(value: number | undefined) {
  return value && Number.isFinite(new Date(value).getTime())
    ? new Date(value).toLocaleString()
    : null;
}

function windowLabel(minutes: number | undefined) {
  if (!minutes) return null;
  if (minutes === 10080) return 'Weekly';
  if (minutes % 1440 === 0) return `${minutes / 1440}-day`;
  if (minutes % 60 === 0) return `${minutes / 60}-hour`;
  return `${minutes}-minute`;
}

function Limit({
  limit,
  compact,
}: {
  limit: ProviderUsageLimit;
  compact: boolean;
}) {
  const reset = validTime(limit.resetsAtMs);
  const period = windowLabel(limit.windowMinutes);
  const label =
    limit.usedPercent === undefined
      ? 'Last key’s rate limit'
      : compact
        ? `${period ?? 'Plan'} limit`
        : (period ?? 'Plan window');
  const value =
    limit.usedPercent !== undefined
      ? `${limit.usedPercent.toLocaleString()}% used`
      : limit.remainingTokens !== undefined
        ? `${limit.remainingTokens.toLocaleString()}${
            limit.limitTokens === undefined
              ? ''
              : ' of ' + limit.limitTokens.toLocaleString()
          } tokens left`
        : null;
  if (!value) return null;
  if (compact) {
    return (
      <div>
        <dl>
          <div>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        </dl>
        {reset && <p>Resets {reset}</p>}
      </div>
    );
  }
  return (
    <p>
      {label} · {value}
      {reset && ` · Resets ${reset}`}
    </p>
  );
}

export function ProviderLimits({
  limits,
  compact = false,
}: {
  limits?: readonly ProviderUsageLimit[];
  compact?: boolean;
}) {
  return limits?.map((limit) => (
    <Limit key={JSON.stringify(limit)} limit={limit} compact={compact} />
  ));
}
