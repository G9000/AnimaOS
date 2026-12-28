import { useEffect, useState, type FormEvent } from 'react';
import type { UsageGroup, UsageTotals } from '@animaos/sdk';

import { useUsage } from '../../hooks/useUsage';
import { COMPANION_UNREACHABLE } from '../../lib/approvals';
import { daemon } from '../../lib/daemon-api';
import {
  USAGE_EMPTY,
  USAGE_RANGES_DAYS,
  USAGE_TRUNCATED_NOTE,
  costCell,
  costNote,
  formatCost,
  formatTokens,
  incompleteUsage,
  sourceLabel,
  subscriptionNote,
  tokenLabel,
  type UsageRangeDays,
} from '../../lib/usage';
import {
  SettingsCard,
  SettingsEmpty,
  SettingsLine,
  SettingsMore,
  SettingsRow,
  SettingsSection,
} from '../settings/SettingsKit';
import { UsageChart } from './UsageChart';
import { UsageTable } from './UsageTable';

const ALL_AGENTS_RANGE_STORAGE_KEY = 'anima.usage.all-agents.range';
const LOADING_TEXT = 'Loading usage…';
const NO_SESSION_LABEL = 'No chat';
/** The monthly limits one click sets, in dollars. */
const LIMITS = [10, 20, 50];
const MICROS = 1_000_000;

function calendarMonthRanges(now: Date) {
  const currentStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const previousStart = new Date(
    now.getFullYear(),
    now.getMonth() - 1,
    1,
  ).getTime();
  return {
    current: { from: currentStart, to: now.getTime() + 1 },
    previous: { from: previousStart, to: currentStart },
    tzOffsetMinutes: -now.getTimezoneOffset(),
  };
}

function monthComparison(current: number, previous: number): string | null {
  // Nothing priced last month leaves nothing to compare with.
  if (previous <= 0) return null;
  const change = Math.round(((current - previous) / previous) * 100);
  if (change === 0) return 'The same as last month';
  const direction = change < 0 ? '↓' : '↑';
  return `${direction} ${Math.abs(change)}% vs last month`;
}

/** What the month comes to at this pace, once there is enough of it to tell. */
export function monthForecast(costMicros: number, now: Date): string | null {
  const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const start = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const passed = (now.getTime() - start) / 86_400_000;
  if (costMicros <= 0 || passed < 3 || passed > days - 1) return null;
  return `About ${formatCost((costMicros / passed) * days)} by the end of it, at this pace`;
}

function readAllAgentsRange(): UsageRangeDays {
  try {
    const stored = Number(sessionStorage.getItem(ALL_AGENTS_RANGE_STORAGE_KEY));
    const found = USAGE_RANGES_DAYS.find((days) => days === stored);
    if (found) return found;
  } catch {
    // Storage can be blocked; the page works without it.
  }
  return 14;
}

function rememberAllAgentsRange(days: UsageRangeDays) {
  try {
    sessionStorage.setItem(ALL_AGENTS_RANGE_STORAGE_KEY, String(days));
  } catch {
    // Not remembered; nothing else depends on it.
  }
}

/** What everything costs, for all agents together: this month, the limit, and
 *  where it went. */
export function CostSection({
  agents,
  online,
  epoch,
}: {
  agents: readonly { id: string; name: string }[];
  online: boolean;
  /** `LiveState.epoch`: bumped by every snapshot and resync. */
  epoch: number;
}) {
  const [monthSummary, setMonthSummary] = useState<{
    epoch: number;
    /** When the totals were asked for, which is what the forecast is from. */
    at: Date;
    current: UsageTotals | null;
    previous: UsageTotals | null;
  } | null>(null);
  const [monthlyLimitState, setMonthlyLimitState] = useState<{
    epoch: number;
    limitMicros: number | null;
    error: string | null;
  } | null>(null);
  const [editingLimit, setEditingLimit] = useState(false);
  const [limitDraft, setLimitDraft] = useState('');
  const [savingLimit, setSavingLimit] = useState(false);
  const [limitError, setLimitError] = useState<string | null>(null);
  const monthLoaded = monthSummary?.epoch === epoch;
  const monthTotals = monthLoaded ? (monthSummary?.current ?? null) : null;
  const previousMonthTotals = monthLoaded
    ? (monthSummary?.previous ?? null)
    : null;
  const limitLoaded = monthlyLimitState?.epoch === epoch;
  const monthlyLimit = limitLoaded
    ? (monthlyLimitState?.limitMicros ?? null)
    : null;

  useEffect(() => {
    if (!online) return;
    let cancelled = false;
    const at = new Date();
    const ranges = calendarMonthRanges(at);
    void Promise.allSettled([
      daemon.usageSummary({
        ...ranges.current,
        tzOffsetMinutes: ranges.tzOffsetMinutes,
      }),
      daemon.usageSummary({
        ...ranges.previous,
        tzOffsetMinutes: ranges.tzOffsetMinutes,
      }),
    ]).then(([current, previous]) => {
      if (cancelled) return;
      setMonthSummary({
        epoch,
        at,
        current: current.status === 'fulfilled' ? current.value.totals : null,
        previous:
          previous.status === 'fulfilled' ? previous.value.totals : null,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [online, epoch]);

  useEffect(() => {
    if (!online) return;
    let cancelled = false;
    void daemon.monthlySpendLimit().then(
      (response) => {
        if (cancelled) return;
        setMonthlyLimitState({
          epoch,
          limitMicros: response.limitMicros,
          error: null,
        });
      },
      (error: unknown) => {
        if (cancelled) return;
        setMonthlyLimitState({
          epoch,
          limitMicros: null,
          error:
            error instanceof Error
              ? error.message
              : 'Could not load the monthly limit.',
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [online, epoch]);

  const saveMonthlyLimit = async (amount: number) => {
    if (!Number.isFinite(amount) || amount < 0.01 || amount > 1_000_000) {
      setLimitError('Enter an amount from $0.01 to $1,000,000.');
      return;
    }
    setSavingLimit(true);
    setLimitError(null);
    try {
      const response = await daemon.setMonthlySpendLimit(
        Math.round(amount * 1_000_000),
      );
      setMonthlyLimitState({
        epoch,
        limitMicros: response.limitMicros,
        error: null,
      });
      setEditingLimit(false);
    } catch (error) {
      setLimitError(
        error instanceof Error
          ? error.message
          : 'Could not save the monthly limit.',
      );
    } finally {
      setSavingLimit(false);
    }
  };

  const clearMonthlyLimit = async () => {
    setSavingLimit(true);
    setLimitError(null);
    try {
      const response = await daemon.setMonthlySpendLimit(null);
      setMonthlyLimitState({
        epoch,
        limitMicros: response.limitMicros,
        error: null,
      });
      setEditingLimit(false);
    } catch (error) {
      setLimitError(
        error instanceof Error
          ? error.message
          : 'Could not remove the monthly limit.',
      );
    } finally {
      setSavingLimit(false);
    }
  };

  const forecast =
    monthSummary &&
    monthTotals &&
    monthTotals.unpricedCalls === 0 &&
    monthForecast(monthTotals.costMicros, monthSummary.at);
  const preset = LIMITS.find((amount) => amount * MICROS === monthlyLimit);
  const chooseLimit = (value: string) => {
    if (value === 'other') {
      setLimitDraft(
        monthlyLimit === null ? '' : (monthlyLimit / MICROS).toFixed(2),
      );
      setLimitError(null);
      setEditingLimit(true);
      return;
    }
    setEditingLimit(false);
    void (value === 'none'
      ? clearMonthlyLimit()
      : saveMonthlyLimit(Number(value)));
  };

  return (
    <SettingsSection title="Cost" part="cost" note="For all agents">
      <SettingsCard>
        {!online ? (
          <SettingsEmpty>
            <span role="status">{COMPANION_UNREACHABLE}</span>
          </SettingsEmpty>
        ) : (
          <>
            <SettingsRow
              title={
                monthTotals
                  ? `${costCell(monthTotals)} this month`
                  : monthLoaded
                    ? 'This month is not available'
                    : LOADING_TEXT
              }
              description={
                monthTotals &&
                ([
                  forecast,
                  previousMonthTotals &&
                    previousMonthTotals.unpricedCalls === 0 &&
                    monthTotals.unpricedCalls === 0 &&
                    monthComparison(
                      monthTotals.costMicros,
                      previousMonthTotals.costMicros,
                    ),
                  costNote(monthTotals)?.replace(/\.$/, ''),
                  subscriptionNote(monthTotals)?.replace(/\.$/, ''),
                ]
                  .filter(Boolean)
                  .join('. ') ||
                  undefined)
              }
            />
            <SettingsRow
              title="Limit"
              description={
                monthlyLimitState?.error && limitLoaded
                  ? monthlyLimitState.error
                  : monthlyLimit !== null &&
                      monthTotals &&
                      monthTotals.unpricedCalls === 0
                    ? `${Math.floor((monthTotals.costMicros / monthlyLimit) * 100)}% used. Everything pauses and asks you at 90%`
                    : 'Everything pauses and asks you when 90% of it is used'
              }
              control={
                <select
                  className="field"
                  aria-label="Monthly limit"
                  disabled={!limitLoaded || savingLimit}
                  value={
                    editingLimit
                      ? 'other'
                      : monthlyLimit === null
                        ? 'none'
                        : (preset ?? 'set')
                  }
                  onChange={(event) => chooseLimit(event.target.value)}
                >
                  <option value="none">No limit</option>
                  {LIMITS.map((amount) => (
                    <option key={amount} value={amount}>
                      ${amount} a month
                    </option>
                  ))}
                  {monthlyLimit !== null && !preset && (
                    <option value="set">
                      {formatCost(monthlyLimit)} a month
                    </option>
                  )}
                  <option value="other">Another amount</option>
                </select>
              }
            >
              {(editingLimit || limitError) && (
                <form
                  className="sk-inline-form"
                  onSubmit={(event: FormEvent<HTMLFormElement>) => {
                    event.preventDefault();
                    void saveMonthlyLimit(Number(limitDraft));
                  }}
                >
                  {editingLimit && (
                    <>
                      <label className="sk-field">
                        Dollars a month
                        <input
                          className="field"
                          type="number"
                          min="0.01"
                          max="1000000"
                          step="0.01"
                          required
                          autoFocus
                          value={limitDraft}
                          onChange={(event) =>
                            setLimitDraft(event.target.value)
                          }
                          disabled={savingLimit}
                        />
                      </label>
                      <button
                        type="submit"
                        className="ui-button is-primary"
                        disabled={savingLimit}
                      >
                        {savingLimit ? 'Saving…' : 'Save'}
                      </button>
                      <button
                        type="button"
                        className="ui-button"
                        onClick={() => {
                          setEditingLimit(false);
                          setLimitError(null);
                        }}
                      >
                        Cancel
                      </button>
                    </>
                  )}
                  {limitError && (
                    <p role="alert" className="inline-error">
                      {limitError}
                    </p>
                  )}
                </form>
              )}
            </SettingsRow>
            <SettingsMore
              title="Where it went"
              description="By day, agent and chat"
            >
              <CostDetails agents={agents} online={online} epoch={epoch} />
            </SettingsMore>
          </>
        )}
      </SettingsCard>
    </SettingsSection>
  );
}

function CostDetails({
  agents,
  online,
  epoch,
}: {
  agents: readonly { id: string; name: string }[];
  online: boolean;
  epoch: number;
}) {
  const [days, setDays] = useState<UsageRangeDays>(readAllAgentsRange);
  const [exporting, setExporting] = useState(false);
  const [agentRows, setAgentRows] = useState<UsageGroup[]>([]);
  const [sessionTitles, setSessionTitles] = useState<Record<string, string>>(
    {},
  );
  const [sessionAgentCounts, setSessionAgentCounts] = useState<
    Record<string, number>
  >({});
  const view = useUsage({
    enabled: online,
    days,
    agentId: null,
    allAgents: true,
    epoch,
  });
  const { from, to, tzOffsetMinutes } = view.range;

  useEffect(() => {
    if (!online || !view.loaded) return;
    let cancelled = false;
    void Promise.allSettled(
      agents.map(async (agent) => {
        const [summary, active, archived] = await Promise.all([
          daemon.usageSummary({
            from,
            to,
            agentId: agent.id,
            groupBy: 'session',
            tzOffsetMinutes,
          }),
          daemon.listSessions(agent.id, { limit: 200 }),
          daemon.listSessions(agent.id, { limit: 200, archived: true }),
        ]);
        return {
          agent,
          summary,
          sessions: [...active.sessions, ...archived.sessions],
        };
      }),
    ).then((results) => {
      if (cancelled) return;
      const rows: UsageGroup[] = [];
      const titles = new Map<string, string>();
      const contributors = new Map<string, Set<string>>();
      for (const result of results) {
        if (result.status !== 'fulfilled') continue;
        const { agent, summary, sessions } = result.value;
        if (summary.totals.calls > 0)
          rows.push({ key: agent.name, totals: summary.totals });
        for (const group of summary.groups) {
          if (!group.key) continue;
          const ids = contributors.get(group.key) ?? new Set<string>();
          ids.add(agent.id);
          contributors.set(group.key, ids);
        }
        for (const session of sessions) {
          const title = session.title?.trim();
          if (title) titles.set(session.id, title);
        }
      }
      rows.sort(
        (left, right) => right.totals.costMicros - left.totals.costMicros,
      );
      setAgentRows(rows);
      setSessionTitles(Object.fromEntries(titles));
      setSessionAgentCounts(
        Object.fromEntries(
          [...contributors].map(([id, owners]) => [id, owners.size]),
        ),
      );
    });
    return () => {
      cancelled = true;
    };
  }, [agents, online, view.loaded, from, to, tzOffsetMinutes]);

  const exportCsv = async () => {
    setExporting(true);
    try {
      await view.exportCsv();
    } finally {
      setExporting(false);
    }
  };
  const { totals } = view;
  const busiestChat =
    !incompleteUsage(totals?.usageStatus) &&
    [...view.sessions].sort(
      (left, right) => right.totals.totalTokens - left.totals.totalTokens,
    )[0];
  const chatName = (key: string) =>
    key === '' ? NO_SESSION_LABEL : sessionTitles[key] || key;
  const gone = view.errorStatus === 404;

  return (
    <div className="usage-page">
      <SettingsLine label="Time">
        <select
          className="field"
          aria-label="Usage range"
          value={days}
          onChange={(event) => {
            const next = Number(event.target.value) as UsageRangeDays;
            setDays(next);
            rememberAllAgentsRange(next);
          }}
        >
          {USAGE_RANGES_DAYS.map((option) => (
            <option key={option} value={option}>
              Last {option} days
            </option>
          ))}
        </select>
      </SettingsLine>
      {view.error && (
        <>
          <p className="inline-error" role="alert">
            {view.error}
          </p>
          <div className="sk-actions">
            <button type="button" className="ui-button" onClick={view.refresh}>
              Try again
            </button>
          </div>
        </>
      )}
      {!view.loaded && !view.error && <p role="status">{LOADING_TEXT}</p>}
      {!gone && totals && (
        <>
          <SettingsLine label="Cost">
            <span>{costCell(totals)}</span>
          </SettingsLine>
          <SettingsLine
            label="Tokens"
            description={
              totals.usageStatus === 'unknown'
                ? 'No model reported a token count.'
                : totals.usageStatus === 'partial'
                  ? 'Some token counts are missing.'
                  : `${formatTokens(totals.promptTokens)} in, ${formatTokens(totals.completionTokens)} out`
            }
          >
            <span>
              {tokenLabel(totals.totalTokens, totals.usageStatus, 'cell')}
            </span>
          </SettingsLine>
          {busiestChat && (
            <SettingsLine
              label="Busiest chat"
              description={chatName(busiestChat.key)}
            >
              <span>{costCell(busiestChat.totals)}</span>
            </SettingsLine>
          )}
          {view.truncated && <p role="status">{USAGE_TRUNCATED_NOTE}</p>}
          {totals.calls === 0 ? (
            <p>{USAGE_EMPTY}</p>
          ) : (
            <>
              <section className="usage-chart-section" aria-label="Per day">
                <h3>Per day</h3>
                <UsageChart days={view.days} rangeDays={days} />
              </section>
              <UsageTable
                title="By agent"
                keyHeading="Agent"
                rows={agentRows}
              />
              <UsageTable
                title="By chat"
                keyHeading="Chat"
                rows={view.sessions}
                renderKey={(key) =>
                  `${chatName(key)}${key && sessionAgentCounts[key] > 1 ? ` · ${sessionAgentCounts[key]} agents` : ''}`
                }
              />
              <UsageTable
                title="By model"
                keyHeading="Model"
                rows={view.models}
              />
              <UsageTable
                title="By source"
                keyHeading="Source"
                rows={view.sources}
                renderKey={sourceLabel}
              />
            </>
          )}
          <div className="sk-actions">
            <button
              type="button"
              className="ui-button"
              disabled={exporting || !view.loaded}
              onClick={() => void exportCsv()}
            >
              Save as a spreadsheet
            </button>
          </div>
        </>
      )}
    </div>
  );
}
