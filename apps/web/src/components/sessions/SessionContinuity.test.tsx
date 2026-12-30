import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createAgent } from '@ui-sdk/react/agent';
import { describe, expect, it } from 'vitest';
import { groupFixture, totalsFixture } from '../../test/usage';
import { ChatOptions } from './ChatOptions';
import { ChatUsage, getChatUsage } from './SessionContinuity';

const usage = {
  estimatedTokens: 200,
  budgetTokens: 1_000,
  replyReserveTokens: 500,
};

function Usage(props: Parameters<typeof getChatUsage>[0]) {
  const data = getChatUsage(props);
  return data && <ChatUsage data={data} />;
}

describe('chat token usage', () => {
  it('opens exact counts and the separate history estimate from the keyboard', async () => {
    const user = userEvent.setup();
    render(
      <Usage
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
    const trigger = screen.getByRole('button', { name: 'Usage' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await user.tab();
    expect(trigger).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const details = screen.getByRole('region', { name: 'Token usage details' });
    expect(details).toBeVisible();
    expect(details).not.toHaveTextContent('12.3k tokens');
    const meter = screen.getByRole('meter', { name: 'Context used' });
    expect(meter).toHaveTextContent('20%');
    expect(meter).toHaveAttribute(
      'aria-valuetext',
      expect.stringContaining('20%'),
    );
    expect(details).not.toHaveTextContent('$0.00');
    expect(screen.queryByText('Input')).toBeNull();
    await user.tab();
    const breakdown = screen.getByRole('button', { name: 'Token breakdown' });
    expect(breakdown).toHaveFocus();
    await user.keyboard(' ');
    expect(breakdown).toHaveAttribute('aria-expanded', 'true');
    for (const [label, count] of [
      ['Model requests', 2],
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
    expect(breakdown).toHaveFocus();
    await user.tab({ shift: true });
    await user.keyboard(' ');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();
  });

  it('keeps partial, missing, and over-budget reports honest', async () => {
    const user = userEvent.setup();
    const view = render(
      <Usage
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
    const trigger = screen.getByRole('button', { name: 'Usage' });
    await user.click(trigger);
    expect(
      screen.getByText('Reported tokens').nextElementSibling,
    ).toHaveTextContent('240');
    expect(screen.getByText(/incomplete/i)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Token breakdown' }));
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
    expect(screen.getByRole('meter')).toHaveTextContent('120%');
    expect(screen.getByRole('meter')).toHaveAttribute('aria-valuenow', '1000');
    view.rerender(
      <Usage
        usage={undefined}
        totals={totalsFixture({ calls: 1, usageStatus: 'unknown' })}
      />,
    );
    expect(screen.getByText(/did not report token counts/)).toBeVisible();
    expect(
      screen.getByText('Total tokens').nextElementSibling,
    ).toHaveTextContent('Not reported');
    expect(screen.queryByText(/0 tokens/)).not.toBeInTheDocument();
    expect(screen.queryByRole('meter')).not.toBeInTheDocument();
  });

  it('can show provider limits without inventing usage for a new chat', async () => {
    render(
      <Usage
        usage={undefined}
        model={{
          provider: 'openai',
          current: 'test-model',
          connection: 'limited',
          limits: [
            { observedAtMs: Date.now(), remainingTokens: 0, limitTokens: 1500 },
          ],
        }}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Usage' }));
    expect(screen.getByText('Usage limited')).toBeVisible();
    expect(
      screen.getByText('Last key’s rate limit').nextElementSibling,
    ).toHaveTextContent(`0 of ${(1500).toLocaleString()} tokens left`);
    expect(screen.queryByRole('meter')).toBeNull();
    expect(screen.queryByText('Total tokens')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Token breakdown' }),
    ).toBeNull();
  });

  it('lets an agent inspect usage even when the daemon has no history estimate', async () => {
    const agent = createAgent();
    render(
      <ChatOptions>
        <Usage
          usage={undefined}
          totals={totalsFixture({ calls: 1, totalTokens: 987 })}
        />
      </ChatOptions>,
    );
    await act(async () => {
      const result = await agent.act({
        steps: [{ ref: 'Chat options', action: 'press' }],
      });
      expect(result.ok, result.error?.message).toBe(true);
    });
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
    expect(labels).toContain('Chat options');
    expect(labels).toContain('Usage');
    await act(async () => {
      const result = await agent.act({
        steps: [{ ref: 'Usage', action: 'setOpen', args: [true] }],
      });
      expect(result.ok, result.error?.message).toBe(true);
    });
    expect(screen.getByText('Total tokens')).toBeVisible();
    expect(screen.queryByText(/Context estimate unavailable/)).toBeNull();
    await act(async () => {
      const result = await agent.act({
        steps: [{ ref: 'Token breakdown', action: 'setOpen', args: [true] }],
      });
      expect(result.ok, result.error?.message).toBe(true);
    });
    expect(screen.getByText('Input')).toBeVisible();
    expect(screen.getByText(/Context estimate unavailable/)).toBeVisible();
  });

  it('exposes estimates and omissions even when history usage is low', async () => {
    render(
      <Usage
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
    await userEvent.click(screen.getByRole('button', { name: 'Usage' }));
    expect(screen.getByRole('meter')).toHaveTextContent('<1%');
    expect(screen.queryByText('System instructions')).toBeNull();
    await userEvent.click(
      screen.getByRole('button', { name: 'Token breakdown' }),
    );
    expect(screen.getByText('System instructions')).toBeVisible();
    expect(screen.getAllByText('Unavailable')).toHaveLength(2);
    expect(screen.getByText(/dynamic provider context/)).toBeVisible();
    expect(screen.getByText('Source 1 · ready (shortened)')).toBeVisible();
    expect(
      screen.getByText('Shared project context').nextElementSibling,
    ).toHaveTextContent('~42');
    expect(screen.getByText('Chat history')).toBeVisible();
  });
});
