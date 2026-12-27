import { createAgent } from '@ui-sdk/react/agent';
import { getConfig, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

import {
  AGENT_TALK_TOOL_ACCESS,
  toolNamesForProfile,
} from '../lib/agent-access';
import type { AgentDetail } from '../lib/types';
import { toAgentDetail } from '../lib/daemon-api';
import { snapshot } from '../test/view-harness';
import { AgentsView } from './AgentsView';

function agent(id: string, overrides: Partial<AgentDetail> = {}): AgentDetail {
  return {
    id,
    name: id,
    provider: 'openai',
    model: 'gpt-4.1',
    toolNames: toolNamesForProfile('collaborate'),
    created_at_ms: 1,
    status: 'Idle',
    token_usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    messages: [],
    ...overrides,
  };
}

function card(name: string) {
  return screen.getByRole('article', { name: `${name} agent` });
}

it('keeps missing counts, partial totals and reported zero distinct from the wire', () => {
  const agents = (
    [
      ['Local', 'unknown', 0],
      ['Mixed', 'partial', 1256],
      ['Free', 'known', 0],
      ['Legacy', undefined, 42],
      ['Old local', undefined, 0],
    ] as const
  ).map(([name, usageStatus, totalTokens]) => {
    const raw = snapshot(name, name, 1);
    raw.messageCount = 2;
    raw.state.tokenUsage = {
      ...raw.state.tokenUsage,
      totalTokens,
      usageStatus,
    };
    return toAgentDetail(raw);
  });
  render(<AgentsView activeAgentId="Local" agents={agents} />);
  for (const name of ['Local', 'Old local']) {
    expect(card(name)).toHaveTextContent('Token count unavailable');
    expect(card(name)).not.toHaveTextContent('0 tokens');
  }
  expect(card('Mixed')).toHaveTextContent('1,256 tokens reported');
  expect(card('Free')).toHaveTextContent('0 tokens');
  expect(card('Legacy')).toHaveTextContent('42 tokens');
});

it('shows each agent as an equal: solo, talking, or the steward', () => {
  render(
    <AgentsView
      activeAgentId="Ada"
      agents={[
        agent('Ada'),
        agent('Bo', {
          toolNames: [
            ...toolNamesForProfile('collaborate'),
            ...AGENT_TALK_TOOL_ACCESS.tools,
          ],
        }),
        agent('Steward', { isSteward: true }),
        agent('Operator', { isSteward: true }),
      ]}
    />,
  );
  expect(within(card('Ada')).getByText('Solo')).toBeInTheDocument();
  expect(within(card('Bo')).getByText('Talks with agents')).toBeInTheDocument();
  expect(within(card('Steward')).getByText('System agent')).toBeInTheDocument();
  expect(
    within(card('Operator')).getByText('Steward', { selector: 'span' }),
  ).toBeInTheDocument();
  expect(screen.queryByText('Main')).not.toBeInTheDocument();
  expect(screen.queryByText('Teammate')).not.toBeInTheDocument();
});

it('filters by model, restores search focus and opens the selected chat by name', async () => {
  const user = userEvent.setup();
  const onSelectAgent = vi.fn();
  render(
    <AgentsView
      activeAgentId="Ada"
      agents={[agent('Ada'), agent('Bo', { model: 'Local-123' })]}
      onSelectAgent={onSelectAgent}
    />,
  );
  const search = screen.getByRole('searchbox', { name: 'Search agents' });
  await user.type(search, 'local-123');
  expect(screen.getByRole('status')).toHaveTextContent('1 of 2');
  expect(screen.queryByRole('article', { name: 'Ada agent' })).toBeNull();
  await user.type(search, 'x');
  await user.click(screen.getByRole('button', { name: 'Clear search' }));
  expect(search).toHaveFocus();
  expect(screen.getByRole('article', { name: 'Ada agent' })).toHaveAttribute(
    'aria-current',
    'true',
  );
  const bridge = createAgent();
  const result = await getConfig().asyncWrapper(() =>
    bridge.act({ steps: [{ ref: 'Chat with Bo', action: 'press' }] }),
  );
  expect(result.ok, result.error?.message).toBe(true);
  expect(onSelectAgent).toHaveBeenCalledExactlyOnceWith('Bo');
});

it('keeps chat and setup unavailable during a settings save', () => {
  render(
    <AgentsView
      activeAgentId="Ada"
      agents={[agent('Ada')]}
      onSelectAgent={vi.fn()}
      onCreateAgent={vi.fn()}
      locked
    />,
  );
  expect(screen.getByRole('button', { name: 'Chat with Ada' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'New agent' })).toBeDisabled();
});
