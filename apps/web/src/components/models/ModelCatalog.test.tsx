import {
  act,
  getConfig,
  render,
  renderHook,
  screen,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createAgent } from '@ui-sdk/react/agent';
import type { ProviderCatalog } from '@animaos/sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useProviderCatalog } from '../../hooks/useProviderCatalog';
import { daemon, type DaemonProvider } from '../../lib/daemon-api';
import { connectionLabel, modelIds } from '../../lib/model-catalog';
import { groupFixture, summaryFixture } from '../../test/usage';
import { CatalogModelSelect } from './CatalogModelSelect';
import { ProviderDetails } from './ProviderDetails';

const openai: DaemonProvider = {
  id: 'openai',
  label: 'OpenAI',
  configured: true,
  requiresKey: true,
  apiKeyEnvs: [],
};
const providers = [openai];
const served = {
  id: 'tenant/alias',
  contextWindowTokens: 8192,
  reasoningEfforts: [],
};
function listing(override: Partial<ProviderCatalog> = {}): ProviderCatalog {
  return {
    id: 'openai',
    state: 'ready',
    models: [served],
    suggestions: [],
    checkedAtMs: Date.now(),
    expiresAtMs: Date.now() + 5000,
    limits: [],
    retryAtMs: null,
    ...override,
  };
}

function Fields({ owner }: { owner: string }) {
  const catalog = useProviderCatalog(providers, true, owner);
  return (
    <CatalogModelSelect
      provider="openai"
      model="saved/alias"
      customModel=""
      onCustomModelChange={vi.fn()}
      onModelChange={vi.fn()}
      catalog={catalog}
    />
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('provider model discovery', () => {
  it('refreshes through the agent bridge without generating, replacing a saved ID or trusting suggestions', async () => {
    const row = listing({
      state: 'configured',
      models: [],
      suggestions: [served],
    });
    vi.spyOn(daemon.providerCatalog, 'list').mockResolvedValue({
      providers: [row],
    });
    const refresh = vi
      .spyOn(daemon.providerCatalog, 'refresh')
      .mockResolvedValue(listing());
    const reply = vi.spyOn(daemon, 'testProvider');
    render(<Fields owner="one" />);
    expect(await screen.findByText(/unverified suggestions/)).toBeVisible();
    expect(refresh).not.toHaveBeenCalled();
    const agent = createAgent({ allow: (step) => !step.confirm });
    expect(
      agent.snapshot().some((entry) => entry.label === 'Refresh models'),
    ).toBe(true);
    const action = await getConfig().asyncWrapper(() =>
      agent.act({ steps: [{ ref: 'Refresh models', action: 'press' }] }),
    );
    expect(action.ok).toBe(true);
    expect(refresh).toHaveBeenCalledExactlyOnceWith('openai', {
      signal: expect.any(AbortSignal),
    });
    expect(await screen.findByText(/no longer listed/)).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveValue(
      'saved/alias',
    );
    expect(reply).not.toHaveBeenCalled();
  });

  it('discards a late refresh after the owner changes and keeps vLLM free of guessed models', async () => {
    vi.spyOn(daemon.providerCatalog, 'list').mockResolvedValue({
      providers: [listing({ models: [], state: 'empty' })],
    });
    let reply!: (row: ProviderCatalog) => void;
    const refresh = vi.spyOn(daemon.providerCatalog, 'refresh').mockReturnValue(
      new Promise((resolve) => {
        reply = resolve;
      }),
    );
    const view = render(<Fields owner="first" />);
    await screen.findByText(/without any chat models/);
    await userEvent.click(
      screen.getByRole('button', { name: 'Refresh models' }),
    );
    view.rerender(<Fields owner="second" />);
    await screen.findByText(/without any chat models/);
    expect(refresh.mock.calls[0][1]?.signal?.aborted).toBe(true);
    await act(async () => reply(listing()));
    expect(screen.queryByRole('option', { name: 'tenant/alias' })).toBeNull();
    expect(modelIds(null, 'vllm')).toEqual([]);
    expect(modelIds(null, 'ollama')).toEqual([]);
    expect(connectionLabel('vllm', undefined, true)).toBe('Unchecked');
    expect(connectionLabel('chatgpt', 'not_configured')).toBe('Signed out');
    expect(connectionLabel('openai', 'configured')).toBe('Key saved');
  });

  it('allows another list check after a key pause, without contacting the provider on a timer', async () => {
    vi.useFakeTimers();
    const retry = Date.now() + 1000;
    vi.spyOn(daemon.providerCatalog, 'list').mockResolvedValue({
      providers: [
        listing({
          state: 'resting',
          models: [],
          retryAtMs: retry,
          expiresAtMs: retry,
        }),
      ],
    });
    const refresh = vi
      .spyOn(daemon.providerCatalog, 'refresh')
      .mockResolvedValue(listing());
    render(<Fields owner="one" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText(/Keys paused until/)).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.queryByText(/Keys paused until/)).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
    await act(async () =>
      screen.getByRole('button', { name: 'Refresh models' }).click(),
    );
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole('option', { name: 'tenant/alias' }),
    ).toBeInTheDocument();
  });

  it('expires each limit at reset and then the metadata without polling or hiding the saved model', async () => {
    vi.useFakeTimers();
    const now = Date.now();
    const list = vi.spyOn(daemon.providerCatalog, 'list').mockResolvedValue({
      providers: [
        listing({
          limits: [
            {
              observedAtMs: now,
              remainingTokens: 1234,
              resetsAtMs: now + 1000,
            },
          ],
        }),
      ],
    });
    const { result } = renderHook(() =>
      useProviderCatalog(providers, true, 'one'),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.providers?.[0].catalog?.limits).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(result.current.providers?.[0].catalog?.limits).toEqual([]);
    expect(modelIds(result.current.providers, 'openai')).toEqual([
      'tenant/alias',
    ]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(result.current.providers?.[0].catalog?.state).toBe('stale');
    expect(modelIds(result.current.providers, 'openai')).toEqual([]);
    expect(list).toHaveBeenCalledOnce();
  });

  it('keeps partial counts provider-specific and requires agent approval before a reply test', async () => {
    vi.spyOn(daemon, 'usageSummary').mockResolvedValue(
      summaryFixture({
        groups: [
          groupFixture('openai/tenant/alias', {
            calls: 1,
            totalTokens: 570,
            promptTokens: 570,
            usageStatus: 'partial',
          }),
          groupFixture('openai/another', {
            calls: 1,
            totalTokens: 30,
            promptTokens: 30,
          }),
          groupFixture('chatgpt/tenant/alias', { calls: 1, totalTokens: 720 }),
        ],
      }),
    );
    const test = vi
      .spyOn(daemon, 'testProvider')
      .mockResolvedValue({ ok: true, latencyMs: 123 });
    const row = listing({
      limits: [
        { observedAtMs: Date.now(), remainingTokens: 0, limitTokens: 1500 },
      ],
    });
    const details = (source: DaemonProvider[]) => (
      <ProviderDetails
        provider={{ ...openai, catalog: row }}
        model={served.id}
        disabled={false}
        accountRevision={0}
        keyScope={source}
      />
    );
    const view = render(details(providers));
    expect(
      await screen.findByText('600 tokens reported today · 600 in'),
    ).toBeVisible();
    expect(screen.getByText(/0 of 1,500 tokens left/)).toBeVisible();
    expect(
      screen.getByText(/8,192 tokens in the model context window/),
    ).toBeVisible();
    const agent = createAgent({ allow: (step) => !step.confirm });
    const blocked = await getConfig().asyncWrapper(() =>
      agent.act({ steps: [{ ref: 'Test reply', action: 'press' }] }),
    );
    expect(blocked.ok).toBe(false);
    expect(test).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Test reply' }));
    expect(await screen.findByText('Reply verified')).toBeVisible();
    expect(test).toHaveBeenCalledExactlyOnceWith('openai', 'tenant/alias');
    view.rerender(details([...providers]));
    expect(screen.queryByText('Reply verified')).toBeNull();
  });

  it('updates the local total after a model check and at midnight, ignoring late reads', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 3, 10, 23, 59, 59));
    let resolveOld!: (value: ReturnType<typeof summaryFixture>) => void;
    const summary = (totalTokens: number) =>
      summaryFixture({
        groups: [
          groupFixture('openai/tenant/alias', {
            calls: 1,
            totalTokens,
            promptTokens: totalTokens,
          }),
        ],
      });
    const usage = vi
      .spyOn(daemon, 'usageSummary')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOld = resolve;
          }),
      )
      .mockResolvedValueOnce(summary(75))
      .mockResolvedValueOnce(summaryFixture());
    const view = (checkedAtMs: number) => (
      <ProviderDetails
        provider={{ ...openai, catalog: listing({ checkedAtMs }) }}
        model={served.id}
        disabled={false}
        accountRevision={0}
        keyScope={providers}
      />
    );
    const panel = render(view(Date.now() - 5000));
    panel.rerender(view(Date.now()));
    await act(async () => resolveOld(summary(34)));
    expect(screen.getByText(/75 tokens today/).parentElement).toHaveTextContent(
      'In Anima',
    );
    expect(screen.queryByText(/34 tokens today/)).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.getByText('No calls recorded today')).toBeVisible();
    expect(usage).toHaveBeenCalledTimes(3);
    expect(usage.mock.calls[2][0].from).toBe(usage.mock.calls[1][0].to);
  });

  it('never presents a failed or incomplete usage read as zero available credit', async () => {
    vi.spyOn(daemon, 'usageSummary').mockResolvedValue(
      summaryFixture({ truncated: true }),
    );
    render(
      <ProviderDetails
        provider={{
          ...openai,
          configured: false,
          catalog: listing({ state: 'not_configured', models: [] }),
        }}
        model={served.id}
        disabled={false}
        accountRevision={0}
        keyScope={providers}
      />,
    );
    expect(
      await screen.findByText('Token count unavailable today'),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Test reply' })).toBeDisabled();
    expect(screen.queryByText(/0 tokens|0 calls/)).toBeNull();
  });
});
