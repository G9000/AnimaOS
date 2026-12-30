import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createAgent } from '@ui-sdk/react/agent';
import { describe, expect, it } from 'vitest';
import { groupFixture, totalsFixture } from '../../test/usage';
import { ContextNote } from './SessionContinuity';

const usage = {
  estimatedTokens: 200,
  budgetTokens: 1_000,
  replyReserveTokens: 500,
};

describe('chat token usage', () => {
  it('opens exact counts and the separate history estimate from the keyboard', async () => {
    const user = userEvent.setup();
    render(
      <ContextNote
        agentName="Nova"
        totals={{
          ...totalsFixture({
            calls: 2,
            promptTokens: 11_000,
            completionTokens: 1_345,
            totalTokens: 12_345,
            cachedPromptTokens: 800,
            reasoningTokens: 300,
            subscriptionCalls: 2,
          }),
          bySource: [
            groupFixture('chat', { calls: 1, totalTokens: 12_302 }),
            groupFixture('title', { calls: 1, totalTokens: 43 }),
          ],
        }}
        usage={usage}
      />,
    );
    const trigger = screen.getByRole('button', { name: /Token usage/ });
    expect(trigger).toHaveTextContent('12.3k tokens');
    expect(trigger).toHaveTextContent('20% history');
    expect(trigger).not.toHaveTextContent('$0.00');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await user.tab();
    expect(trigger).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(
      screen.getByRole('region', { name: 'Token usage details' }),
    ).toBeVisible();
    for (const [label, count] of [
      ['Total tokens', 12_345],
      ['Input', 11_000],
      ['Output', 1_345],
      ['Cached input', 800],
      ['Reasoning', 300],
      ['Chat', 12_302],
      ['Titles', 43],
    ] as const) {
      expect(screen.getByText(label).nextElementSibling).toHaveTextContent(
        count.toLocaleString(),
      );
    }
    expect(screen.getByText(/ChatGPT plan/)).toBeVisible();
    expect(screen.getByText(/800 tokens left/)).toBeVisible();
    expect(screen.getByText(/500 tokens reserved/)).toBeVisible();
    await user.keyboard(' ');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();
  });

  it('keeps partial, missing, and over-budget reports honest', async () => {
    const user = userEvent.setup();
    const view = render(
      <ContextNote
        agentName="Nova"
        usage={{ ...usage, estimatedTokens: 1_200 }}
        totals={{
          ...totalsFixture({
            calls: 2,
            usageStatus: 'partial',
            totalTokens: 240,
            promptTokens: 240,
          }),
          bySource: [
            groupFixture('chat', {
              calls: 1,
              totalTokens: 240,
              usageStatus: 'partial',
            }),
            groupFixture('compaction', { calls: 1, usageStatus: 'unknown' }),
          ],
        }}
      />,
    );
    const trigger = screen.getByRole('button', { name: /Token usage/ });
    expect(trigger).toHaveTextContent('240 tokens reported');
    await user.click(trigger);
    expect(screen.getByText(/incomplete/i)).toBeVisible();
    expect(screen.getByText('Output').nextElementSibling).toHaveTextContent(
      'Unavailable',
    );
    expect(screen.getByText('Chat').nextElementSibling).toHaveTextContent(
      '240 reported',
    );
    expect(screen.getByText('Compaction').nextElementSibling).toHaveTextContent(
      'Unavailable',
    );
    expect(screen.getByText(/0 tokens left/)).toBeVisible();
    expect(screen.getByText(/120% of Nova/)).toBeVisible();
    view.rerender(
      <ContextNote
        agentName="Nova"
        usage={undefined}
        totals={totalsFixture({ calls: 1, usageStatus: 'unknown' })}
      />,
    );
    expect(trigger).toHaveTextContent('Token count unavailable');
    expect(screen.queryByText('Total tokens')).not.toBeInTheDocument();
    expect(screen.queryByText(/0 tokens/)).not.toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });

  it('lets an agent inspect usage even when the daemon has no history estimate', async () => {
    const agent = createAgent();
    render(
      <ContextNote
        agentName="Nova"
        usage={undefined}
        totals={totalsFixture({ calls: 1, totalTokens: 987 })}
      />,
    );
    const labels = agent
      .snapshot()
      .filter(
        ({ offPage, component }) =>
          !offPage && component !== 'more' && component !== 'closed',
      )
      .map((entry) => {
        expect(entry.label).toBeTruthy();
        return entry.label;
      });
    expect(labels).toContainEqual(expect.stringContaining('Token usage'));
    await act(async () => {
      const result = await agent.act({
        steps: [{ ref: 'Token usage', action: 'setOpen', args: [true] }],
      });
      expect(result.ok, result.error?.message).toBe(true);
    });
    expect(screen.getByText('Total tokens')).toBeVisible();
    expect(screen.getByText(/History estimate unavailable/)).toBeVisible();
  });

  it('exposes estimates and omissions even when history usage is low', async () => {
    render(
      <ContextNote
        agentName="Nova"
        usage={{
          estimatedTokens: 5,
          budgetTokens: 10000,
          replyReserveTokens: 500,
          breakdown: {
            conversationTokens: 5,
            summaryTokens: 0,
            checkpointTokens: 2,
            systemInstructionsTokens: 70,
            toolSchemasTokens: 30,
            companionFilesTokens: null,
            memoryTokens: null,
            projectContextTokens: 42,
          },
          projectContext: {
            projectId: 'project',
            projectRevision: 1,
            accessEpoch: 1,
            memberGeneration: 1,
            estimatedTokens: 42,
            basis: 'current_preview',
            resources: [
              {
                resourceId: 'source',
                state: 'ready',
                includedChars: 120,
                shortened: true,
              },
            ],
          },
          coverage: {
            basis: 'preview estimate',
            omitted: ['dynamic provider context'],
          },
        }}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: /Token usage/ }));
    expect(screen.getByText('System instructions')).toBeVisible();
    expect(screen.getAllByText('Unavailable')).toHaveLength(2);
    expect(screen.getByText(/dynamic provider context/)).toBeVisible();
    expect(
      screen.getByText(/Selected source 1 · ready · shortened/),
    ).toBeVisible();
    expect(
      screen.getByText('Shared project context').nextElementSibling,
    ).toHaveTextContent('~42');
    expect(screen.getByText(/history budget/i)).toBeVisible();
    expect(screen.queryByText(/getting long/)).not.toBeInTheDocument();
  });
});
