import { createAgent } from '@ui-sdk/react/agent';
import { getConfig, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { toolNamesForProfile } from '../lib/agent-access';
import type { AgentDetail } from '../lib/types';
import { SettingsAgentPicker } from './SettingsAgentPicker';

function agent(
  id: string,
  name: string,
  workspaceRole?: AgentDetail['workspaceRole'],
): AgentDetail {
  return {
    id,
    name,
    provider: 'openai',
    model: 'gpt-4.1',
    toolNames: toolNamesForProfile('collaborate'),
    created_at_ms: 1,
    status: 'Idle',
    token_usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    messages: [],
    ...(workspaceRole ? { workspaceRole } : {}),
  };
}

describe('settings agent picker', () => {
  it('lists companions, omits helpers, and switches the settings agent', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <SettingsAgentPicker
        locked={false}
        agent={agent('main', 'Nova')}
        agents={[
          agent('main', 'Nova'),
          agent('scout', 'Scout'),
          agent('helper', 'Background helper', 'helper'),
        ]}
        onSelect={onSelect}
      />,
    );

    const trigger = screen.getByRole('button', { name: 'Settings agent: Nova' });
    await user.click(trigger);

    const menu = screen.getByRole('menu', { name: 'Choose an agent for settings' });
    expect(menu).toBeVisible();
    expect(
      within(menu).getByRole('menuitemradio', { name: 'Nova' }),
    ).toHaveAttribute('aria-checked', 'true');
    expect(
      within(menu).getByRole('menuitemradio', { name: 'Scout' }),
    ).toBeVisible();
    expect(
      within(menu).queryByRole('menuitemradio', { name: 'Background helper' }),
    ).toBeNull();

    await user.click(screen.getByRole('menuitemradio', { name: 'Scout' }));

    expect(onSelect).toHaveBeenCalledExactlyOnceWith('scout');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('selects a keyboard match only after confirmation and returns focus', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <SettingsAgentPicker
        locked={false}
        agent={agent('main', 'Nova')}
        agents={[agent('main', 'Nova'), agent('scout', 'Scout')]}
        onSelect={onSelect}
      />,
    );
    const trigger = screen.getByRole('button', { name: 'Settings agent: Nova' });
    trigger.focus();
    await user.keyboard('{ArrowDown}s');
    expect(screen.getByRole('menuitemradio', { name: 'Scout' })).toHaveFocus();
    expect(onSelect).not.toHaveBeenCalled();
    await user.keyboard('{Enter}');
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('scout');
    expect(trigger).toHaveFocus();
  });

  it('exposes the named menu and its actions to the SDK', async () => {
    const onCreateAgent = vi.fn();
    render(
      <SettingsAgentPicker
        locked={false}
        agent={agent('main', 'Nova')}
        agents={[agent('main', 'Nova')]}
        onCreateAgent={onCreateAgent}
      />,
    );
    const bridge = createAgent();
    const result = await getConfig().asyncWrapper(() =>
      bridge.act({
        steps: [{ ref: 'Settings agent: Nova', action: 'press', args: ['New agent…'] }],
      }),
    );
    expect(result.ok, result.error?.message).toBe(true);
    expect(onCreateAgent).toHaveBeenCalledOnce();
  });

  it('closes with Escape and restores focus to the picker', async () => {
    const user = userEvent.setup();
    render(
      <SettingsAgentPicker
        locked={false}
        agent={agent('main', 'Nova')}
        agents={[agent('main', 'Nova'), agent('scout', 'Scout')]}
        onSelect={vi.fn()}
      />,
    );

    const trigger = screen.getByRole('button', { name: 'Settings agent: Nova' });
    await user.click(trigger);
    await user.keyboard('{Escape}');

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
});
