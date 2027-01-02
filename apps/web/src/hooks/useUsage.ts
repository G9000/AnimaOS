import { useCallback, useMemo, useState } from 'react';
import {
  DaemonHttpError,
  type UsageGroup,
  type UsageGroupBy,
  type UsageSummary,
  type UsageTotals,
} from '@animaos/sdk';

import { daemon } from '../lib/daemon-api';
import { useLatest } from './useLatest';
import { useResourceData } from './useResource';
import { useRenderScope } from './useRenderScope';
import { downloadText } from '../lib/download';
import {
  USAGE_EXPORT_FAILED,
  fillDays,
  usageCsvFilename,
  usageErrorMessage,
  usageRange,
  type UsageRange,
  type UsageRangeDays,
} from '../lib/usage';

export interface UsageOptions {
  enabled: boolean;
  days: UsageRangeDays;
  agentId: string | null;
  allAgents?: boolean;
  epoch: number;
  now?: () => Date;
}

export interface UsageView {
  range: UsageRange;
  days: UsageGroup[];
  models: UsageGroup[];
  sources: UsageGroup[];
  sessions: UsageGroup[];
  totals: UsageTotals | null;
  today: UsageTotals | null;
  truncated: boolean;
  loaded: boolean;
  error: string | null;
  errorStatus: number | null;
  refresh: () => void;
  exportCsv: () => Promise<boolean>;
}

const GROUPS: readonly UsageGroupBy[] = ['day', 'model', 'source', 'session'];

function keepSame<T>(previous: T, next: T): T {
  return JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
}

function rangeFor(days: number, now: () => Date): UsageRange {
  return usageRange(days, now());
}

const NO_GROUPS: UsageGroup[] = [];

interface UsageRead extends Pick<
  UsageView,
  | 'range'
  | 'days'
  | 'models'
  | 'sources'
  | 'sessions'
  | 'totals'
  | 'truncated'
  | 'loaded'
> {
  readError: { message: string; status: number | null } | null;
}

interface UsageQuery {
  agentId: string | null;
  allAgents: boolean;
  days: number;
  epoch: number;
}

async function readUsage(
  { agentId, allAgents, days }: UsageQuery,
  now: () => Date,
  shown: UsageRead,
): Promise<UsageRead> {
  const range = rangeFor(days, now);
  const query = {
    from: range.from,
    to: range.to,
    ...(allAgents ? {} : { agentId: agentId! }),
    tzOffsetMinutes: range.tzOffsetMinutes,
  };
  const settled = await Promise.allSettled(
    GROUPS.map((groupBy) => daemon.usageSummary({ ...query, groupBy })),
  );
  const [day, model, source, session] = settled.map((result) =>
    result.status === 'fulfilled' ? result.value : null,
  );
  const answered = [day, model, source, session].filter(
    (item): item is UsageSummary => item !== null,
  );
  const failed = settled.find((result) => result.status === 'rejected');
  return keepSame(shown, {
    range: keepSame(shown.range, range),
    days: day ? keepSame(shown.days, fillDays(day.groups, range)) : shown.days,
    totals: day ? keepSame(shown.totals, day.totals) : shown.totals,
    models: model ? keepSame(shown.models, model.groups) : shown.models,
    sources: source ? keepSame(shown.sources, source.groups) : shown.sources,
    sessions: session
      ? keepSame(shown.sessions, session.groups)
      : shown.sessions,
    truncated:
      answered.length > 0
        ? answered.some((item) => item.truncated)
        : shown.truncated,
    loaded: true,
    readError: failed ? usageErrorMessage(failed.reason) : null,
  });
}

export function useUsage({
  enabled,
  days,
  agentId,
  allAgents = false,
  epoch,
  now = () => new Date(),
}: UsageOptions): UsageView {
  const clock = useLatest(now);
  const [exportError, setExportError] = useState<string | null>(null);
  const scope = useRenderScope(enabled, allAgents, agentId, days, epoch);
  const [previousScope, setPreviousScope] = useState(scope);
  if (previousScope !== scope) {
    setPreviousScope(scope);
    setExportError(null);
  }
  const daysRef = useLatest(days);
  const agentRef = useLatest(agentId);

  const [notRead] = useState<UsageRead>(() => ({
    range: rangeFor(days, now),
    days: NO_GROUPS,
    models: NO_GROUPS,
    sources: NO_GROUPS,
    sessions: NO_GROUPS,
    totals: null,
    truncated: false,
    loaded: false,
    readError: null,
  }));
  const read = useCallback(
    async (
      _signal: AbortSignal,
      current: () => UsageRead | undefined,
      asked: UsageQuery,
    ) => readUsage(asked, () => clock.current(), current() ?? notRead),
    [clock, notRead],
  );
  const query = useMemo<UsageQuery>(
    () => ({ agentId, allAgents, days, epoch }),
    [agentId, allAgents, days, epoch],
  );
  const {
    data: {
      range,
      days: dayList,
      models,
      sources,
      sessions,
      totals,
      truncated,
      loaded,
      readError,
    },
    refresh: load,
  } = useResourceData(read, notRead, {
    enabled: enabled && (allAgents || Boolean(agentId)),
    version: query,
  });

  const refresh = useCallback(() => {
    setExportError(null);
    void load();
  }, [load]);

  const exportCsv = useCallback(async () => {
    const owner = agentRef.current;
    if (!owner && !allAgents) return false;
    // Why: the last read may be older than the current selection or date.
    const { from, to } = usageRange(daysRef.current, clock.current());
    setExportError(null);
    try {
      const text = await daemon.exportUsageCsv({
        from,
        to,
        ...(allAgents ? {} : { agentId: owner! }),
      });
      downloadText(usageCsvFilename({ from, to }), text, 'text/csv');
      return true;
    } catch (error) {
      setExportError(
        error instanceof DaemonHttpError && error.status === 400
          ? error.message
          : USAGE_EXPORT_FAILED,
      );
      return false;
    }
  }, [clock, agentRef, daysRef, allAgents]);

  return {
    range,
    days: dayList,
    models,
    sources,
    sessions,
    totals,
    today: dayList.length > 0 ? dayList[dayList.length - 1].totals : null,
    truncated,
    loaded,
    error: exportError ?? readError?.message ?? null,
    errorStatus: exportError ? null : (readError?.status ?? null),
    refresh,
    exportCsv,
  };
}
