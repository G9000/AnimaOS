import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DaemonHttpError, type UsageQuery } from '@animaos/sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { COMPANION_UNREACHABLE } from '../../lib/approvals';
import { daemon } from '../../lib/daemon-api';
import * as download from '../../lib/download';
import {
  USAGE_EMPTY,
  USAGE_TOO_OLD,
  USAGE_TRUNCATED_NOTE,
} from '../../lib/usage';
import { render, renderClosed, row, toggleRow } from '../../test/render-open';
import { sessionFixture } from '../../test/sessions';
import { groupFixture, summaryFixture, totalsFixture } from '../../test/usage';
import { CostSection, monthForecast } from './CostSection';

const TOTALS = totalsFixture({
  calls: 4,
  promptTokens: 3_000,
  completionTokens: 1_200,
  totalTokens: 4_200,
  costMicros: 1_230_000,
});
const AGENTS = [{ id: 'agent-main', name: 'Nova' }];

function mockSummaries({
  totals = TOTALS,
  last = 2_460_000,
  truncated = false,
  model = 'openai/gpt-5.4',
} = {}) {
  vi.spyOn(daemon, 'usageSummary').mockImplementation(
    async (query: UsageQuery) => {
      const groupBy = query.groupBy ?? null;
      const groups = {
        day: [groupFixture('2026-01-01', { calls: 4, totalTokens: 4_200 })],
        model: [groupFixture(model, { calls: 4, costMicros: 500_000 })],
        source: [groupFixture('chat', { calls: 4, totalTokens: 4_200 })],
        session: [
          groupFixture('chat:1', { calls: 4, totalTokens: 4_200 }),
          groupFixture('', { calls: 1, totalTokens: 10 }),
        ],
      } as Record<string, ReturnType<typeof groupFixture>[]>;
      const now = new Date();
      const month = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
      return summaryFixture({
        groupBy,
        truncated,
        totals:
          !groupBy && query.to === month
            ? { ...totals, costMicros: last }
            : totals,
        groups: groupBy && totals.calls > 0 ? groups[groupBy] : [],
      });
    },
  );
}
const section = (online = true) => (
  <CostSection agents={AGENTS} online={online} epoch={1} />
);

beforeEach(() => {
  window.sessionStorage.clear();
  mockSummaries();
  vi.spyOn(daemon, 'monthlySpendLimit').mockResolvedValue({
    limitMicros: null,
  });
  vi.spyOn(daemon, 'setMonthlySpendLimit').mockImplementation(
    async (limitMicros) => ({ limitMicros }),
  );
  vi.spyOn(daemon, 'listSessions').mockResolvedValue({
    sessions: [sessionFixture('chat:1', { title: 'Launch plan' })],
    nextCursor: null,
  });
  vi.spyOn(daemon, 'exportUsageCsv').mockResolvedValue('id\n');
  vi.spyOn(download, 'downloadText').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  window.sessionStorage.clear();
});

describe('this month', () => {
  it('says what it cost, against last month', async () => {
    renderClosed(section());
    expect(await screen.findByText('$1.23')).toBeVisible();
    expect(screen.getByText(/↓ 50% vs last month/)).toBeVisible();
  });

  it('says so when it is the same as last month', async () => {
    mockSummaries({ last: TOTALS.costMicros });
    renderClosed(section());
    expect(await screen.findByText(/The same as last month/)).toBeVisible();
  });

  it('compares with nothing when last month has no cost', async () => {
    mockSummaries({ last: 0 });
    renderClosed(section());
    expect(await screen.findByText('$1.23')).toBeVisible();
    expect(screen.queryByText(/last month/)).toBeNull();
  });

  it('says which calls the amount leaves out', async () => {
    mockSummaries({
      totals: { ...TOTALS, unpricedCalls: 1, subscriptionCalls: 2 },
    });
    renderClosed(section());
    expect(
      await screen.findByText(
        /Some calls have no known price, so their cost is not counted\. 2 calls on your ChatGPT subscription have no per-token cost$/,
      ),
    ).toBeVisible();
  });

  it('forecasts only once there is enough of the month to tell', () => {
    expect(monthForecast(1_000_000, new Date(2026, 5, 2))).toBeNull();
    expect(monthForecast(0, new Date(2026, 5, 16))).toBeNull();
    expect(monthForecast(1_500_000, new Date(2026, 5, 16))).toBe(
      'About $3.00 by the end of it, at this pace',
    );
    expect(monthForecast(1_500_000, new Date(2026, 5, 30, 12))).toBeNull();
  });

  it('reads nothing while offline', () => {
    renderClosed(section(false));
    expect(screen.getByText(COMPANION_UNREACHABLE)).toBeVisible();
    expect(daemon.usageSummary).not.toHaveBeenCalled();
    expect(daemon.monthlySpendLimit).not.toHaveBeenCalled();
  });
});

describe('the limit', () => {
  const limit = () => screen.getByRole('combobox', { name: 'Monthly limit' });

  it('sets and removes one in one choice', async () => {
    const user = userEvent.setup();
    renderClosed(section());
    await waitFor(() => expect(limit()).toBeEnabled());
    expect(limit()).toHaveValue('none');
    await user.selectOptions(limit(), '$20 a month');
    expect(daemon.setMonthlySpendLimit).toHaveBeenLastCalledWith(20_000_000);
    expect(await screen.findByText(/^6% used\./)).toBeVisible();
    await user.selectOptions(limit(), 'No limit');
    expect(daemon.setMonthlySpendLimit).toHaveBeenLastCalledWith(null);
    await waitFor(() => expect(limit()).toHaveValue('none'));
  });

  it('takes another amount, and keeps it when saving fails', async () => {
    const user = userEvent.setup();
    vi.mocked(daemon.setMonthlySpendLimit).mockRejectedValueOnce(
      new Error('Not saved'),
    );
    renderClosed(section());
    await waitFor(() => expect(limit()).toBeEnabled());
    await user.selectOptions(limit(), 'Another amount');
    expect(daemon.setMonthlySpendLimit).not.toHaveBeenCalled();
    const amount = screen.getByLabelText('Dollars a month');
    await user.type(amount, '35.5');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Not saved');
    expect(amount).toHaveValue(35.5);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(daemon.setMonthlySpendLimit).toHaveBeenLastCalledWith(35_500_000);
    await waitFor(() => expect(limit()).toHaveDisplayValue('$35.50 a month'));
  });
});

describe('where it went', () => {
  it('shows the reported subtotal without ranking chats or forecasting unpriced calls', async () => {
    mockSummaries({
      totals: { ...TOTALS, usageStatus: 'partial', unpricedCalls: 1 },
    });
    render(section());
    expect(
      await screen.findByText('Some token counts are missing.'),
    ).toBeVisible();
    expect(screen.getAllByText('4,200 reported').length).toBeGreaterThan(0);
    expect(
      within(row('Where it went')).getByText('$1.23 + unpriced', {
        selector: '.sk-line > span',
      }),
    ).toBeVisible();
    expect(screen.queryByText('Busiest chat')).toBeNull();
    expect(screen.queryByText(/at this pace|vs last month/)).toBeNull();
  });

  it('distinguishes calls with no counts from an empty range', async () => {
    mockSummaries({
      totals: totalsFixture({
        calls: 1,
        usageStatus: 'unknown',
        unpricedCalls: 1,
      }),
    });
    render(section());
    expect(
      await screen.findByText('No model reported a token count.'),
    ).toBeVisible();
    expect(screen.getAllByText('Unavailable').length).toBeGreaterThan(0);
    expect(screen.queryByText('0 in, 0 out')).toBeNull();
    expect(screen.queryByText(USAGE_EMPTY)).toBeNull();
  });

  it('is read only once it is opened', async () => {
    renderClosed(section());
    await screen.findByText('$1.23');
    const reads = vi.mocked(daemon.usageSummary).mock.calls.length;
    expect(reads).toBe(2);
    expect(row('Where it went').open).toBe(false);
    toggleRow('Where it went');
    await waitFor(() =>
      expect(vi.mocked(daemon.usageSummary).mock.calls.length).toBeGreaterThan(
        reads,
      ),
    );
  });

  it('breaks it down by day, agent, chat, model and source, as text', async () => {
    mockSummaries({ model: '<img src=x onerror=alert(1)>/<b>gpt</b>' });
    const { container } = render(section());
    const table = (name: string) =>
      within(screen.getByRole('region', { name }));
    expect(
      await screen.findByText('<img src=x onerror=alert(1)>/<b>gpt</b>'),
    ).toBeVisible();
    expect(container.querySelector('img, b')).toBeNull();
    await screen.findByRole('region', { name: 'By agent' });
    expect(table('By agent').getByText('Nova')).toBeVisible();
    expect(await table('By chat').findByText('Launch plan')).toBeVisible();
    expect(table('By chat').getByText('No chat')).toBeVisible();
    expect(table('By source').getByText('Chat')).toBeVisible();
    expect(screen.getByRole('img', { name: /^Tokens per day/ })).toBeVisible();
  });

  it('remembers the time it shows, and works when storage is blocked', async () => {
    const user = userEvent.setup();
    const range = () => screen.getByRole('combobox', { name: 'Usage range' });
    const view = render(section());
    await waitFor(() => expect(range()).toHaveDisplayValue('Last 14 days'));
    await user.selectOptions(range(), 'Last 7 days');
    view.unmount();
    const again = render(section());
    await waitFor(() => expect(range()).toHaveDisplayValue('Last 7 days'));
    again.unmount();

    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    render(section());
    await waitFor(() => expect(range()).toBeVisible());
    await user.selectOptions(range(), 'Last 90 days');
    expect(range()).toHaveDisplayValue('Last 90 days');
  });

  it('saves a spreadsheet for every agent', async () => {
    render(section());
    const save = await screen.findByRole('button', {
      name: 'Save as a spreadsheet',
    });
    await waitFor(() => expect(save).toBeEnabled());
    await userEvent.click(save);
    await waitFor(() => expect(download.downloadText).toHaveBeenCalled());
    expect(
      vi.mocked(daemon.exportUsageCsv).mock.calls[0][0],
    ).not.toHaveProperty('agentId', 'agent-main');
    expect(vi.mocked(download.downloadText).mock.calls[0][0]).toMatch(
      /^anima-usage-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv$/,
    );
  });

  it('says when there is nothing, too much, or an old program', async () => {
    mockSummaries({ totals: totalsFixture() });
    const empty = render(section());
    expect(await screen.findByText(USAGE_EMPTY)).toBeVisible();
    expect(screen.queryByRole('table')).toBeNull();
    empty.unmount();

    mockSummaries({ truncated: true });
    const long = render(section());
    expect(await screen.findByText(USAGE_TRUNCATED_NOTE)).toBeVisible();
    long.unmount();

    vi.mocked(daemon.usageSummary).mockRejectedValue(
      new DaemonHttpError(404, { error: 'Not found' }),
    );
    render(section());
    expect(await screen.findByText(USAGE_TOO_OLD)).toBeVisible();
    expect(screen.getByText('Unavailable')).toBeVisible();
    expect(screen.queryByRole('table')).toBeNull();
  });
});
