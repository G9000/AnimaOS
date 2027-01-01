import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DaemonHttpError,
  type UsageGroup,
  type UsageGroupBy,
  type UsageSummary,
  type UsageTotals,
} from '@animaos/sdk';

import { daemon } from '../lib/daemon-api';
import { useLatest } from './useLatest';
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

export function useUsage({
  enabled,
  days,
  agentId,
  allAgents = false,
  epoch,
  now = () => new Date(),
}: UsageOptions): UsageView {
  const clock = useLatest(now);
  const [range, setRange] = useState(() => rangeFor(days, now));
  const [dayList, setDayList] = useState<UsageGroup[]>(NO_GROUPS);
  const [models, setModels] = useState<UsageGroup[]>(NO_GROUPS);
  const [sources, setSources] = useState<UsageGroup[]>(NO_GROUPS);
  const [sessions, setSessions] = useState<UsageGroup[]>(NO_GROUPS);
  const [totals, setTotals] = useState<UsageTotals | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [readError, setReadError] = useState<{
    message: string;
    status: number | null;
  } | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const scope = useRenderScope(enabled, allAgents, agentId, days, epoch);
  const [previousScope, setPreviousScope] = useState(scope);
  if (previousScope !== scope) {
    setPreviousScope(scope);
    setExportError(null);
  }
  const sequence = useRef(0);
  const unmounted = useRef(false);
  const daysRef = useLatest(days);
  const agentRef = useLatest(agentId);

  const load = useCallback(async () => {
    if (!agentId && !allAgents) return;
    const mine = ++sequence.current;
    const next = rangeFor(days, clock.current);
    const query = {
      from: next.from,
      to: next.to,
      ...(allAgents ? {} : { agentId: agentId! }),
      tzOffsetMinutes: next.tzOffsetMinutes,
    };
    const settled = await Promise.allSettled(
      GROUPS.map((groupBy) => daemon.usageSummary({ ...query, groupBy })),
    );
    if (unmounted.current || mine !== sequence.current) return;

    const [day, model, source, session] = settled;
    const value = (result: PromiseSettledResult<UsageSummary>) =>
      result.status === 'fulfilled' ? result.value : null;
    const failure = settled.find((result) => result.status === 'rejected');

    setRange((previous) => keepSame(previous, next));
    const daySummary = value(day);
    if (daySummary) {
      setDayList((previous) =>
        keepSame(previous, fillDays(daySummary.groups, next)),
      );
      setTotals((previous) => keepSame(previous, daySummary.totals));
    }
    const modelSummary = value(model);
    if (modelSummary)
      setModels((previous) => keepSame(previous, modelSummary.groups));
    const sourceSummary = value(source);
    if (sourceSummary)
      setSources((previous) => keepSame(previous, sourceSummary.groups));
    const sessionSummary = value(session);
    if (sessionSummary)
      setSessions((previous) => keepSame(previous, sessionSummary.groups));
    const answered = [
      daySummary,
      modelSummary,
      sourceSummary,
      sessionSummary,
    ].filter((item): item is UsageSummary => item !== null);
    if (answered.length > 0)
      setTruncated(answered.some((item) => item.truncated));
    setReadError(
      failure && failure.status === 'rejected'
        ? usageErrorMessage(failure.reason)
        : null,
    );
    setLoaded(true);
  }, [agentId, allAgents, days, clock]);

  useEffect(() => {
    unmounted.current = false;
    return () => {
      unmounted.current = true;
    };
  }, []);

  useEffect(() => {
    if (!enabled || (!agentId && !allAgents)) return;
    // eslint-disable-next-line react/set-state-in-effect
    void load();
  }, [enabled, agentId, allAgents, days, epoch, load]);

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
      if (!unmounted.current)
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
