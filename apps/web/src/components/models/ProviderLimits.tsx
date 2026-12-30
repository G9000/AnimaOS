import type { ProviderUsageLimit } from '@animaos/sdk';

function validTime(value: number | undefined) {
  return value && Number.isFinite(new Date(value).getTime())
    ? new Date(value).toLocaleString()
    : null;
}

function windowLabel(minutes: number | undefined) {
  if (!minutes) return 'Plan window';
  if (minutes === 10080) return 'Weekly';
  if (minutes % 1440 === 0) return `${minutes / 1440}-day`;
  if (minutes % 60 === 0) return `${minutes / 60}-hour`;
  return `${minutes}-minute`;
}

function Limit({ limit }: { limit: ProviderUsageLimit }) {
  const reset = validTime(limit.resetsAtMs);
  const value =
    limit.usedPercent !== undefined
      ? `${windowLabel(limit.windowMinutes)} · ${limit.usedPercent.toLocaleString()}% used`
      : limit.remainingTokens !== undefined
        ? `Last key’s rate limit · ${limit.remainingTokens.toLocaleString()}${
            limit.limitTokens === undefined
              ? ''
              : ' of ' + limit.limitTokens.toLocaleString()
          } tokens left`
        : null;
  if (!value) return null;
  return (
    <p>
      {value}
      {reset && ` · Resets ${reset}`}
    </p>
  );
}

export function ProviderLimits({
  limits,
}: {
  limits?: readonly ProviderUsageLimit[];
}) {
  return limits?.map((limit) => (
    <Limit key={JSON.stringify(limit)} limit={limit} />
  ));
}
