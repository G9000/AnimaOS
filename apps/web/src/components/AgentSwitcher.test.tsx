import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { toolNamesForProfile } from '../lib/agent-access';
import type { AgentDetail } from '../lib/types';
import { sessionFixture } from '../test/sessions';
import { AgentSwitcher } from './AgentSwitcher';

function agent(id: string, name: string): AgentDetail {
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
  };
}

const nova = agent('a1', 'Nova');

function setup(
  props: Partial<React.ComponentProps<typeof AgentSwitcher>> = {},
  agents: AgentDetail[] = [nova],
) {
  const handlers = {
    onOpenMainChat: vi.fn(),
    onOpenChat: vi.fn(),
    onSeeAllChats: vi.fn(),
    onOpenProjects: vi.fn(),
    onOpenMemory: vi.fn(),
    onOpenSettings: vi.fn(),
    onSelect: vi.fn(),
    onNewAgent: vi.fn(),
  };
  render(
    <AgentSwitcher
      agent={nova}
      agents={agents}
      online
      status="Ready"
      busy={false}
      {...handlers}
      {...props}
    />,
  );
  const user = userEvent.setup();
  const trigger = screen.getByRole('button', {
    name:
      props.agent?.permissionMode === 'unrestricted'
        ? 'Nova, Unrestricted, menu'
        : 'Nova, menu',
  });
  return { user, trigger, open: () => user.click(trigger), ...handlers };
}

describe('the agent menu in the top bar', () => {
  it('keeps the active Unrestricted grant visible alongside activity', () => {
    const { trigger } = setup({
      agent: { ...nova, permissionMode: 'unrestricted' },
      status: 'Working',
      busy: true,
    });
    const status = within(trigger).getByRole('status');
    expect(status).toBeVisible();
    expect(status).toHaveTextContent('Unrestricted · Working');
    expect(status).toHaveAttribute(
      'title',
      expect.stringContaining('Settings'),
    );
  });
  it('names the agent with what it is doing, and marks it busy', () => {
    const { trigger } = setup({
      status: 'Working on restart recovery',
      busy: true,
    });
    expect(trigger).toHaveTextContent('Nova');
    const status = within(trigger).getByText('Working on restart recovery');
    expect(status).toHaveClass('is-busy');
  });

  it('gets anywhere from one menu, with each item doing its own thing', async () => {
    const plans = sessionFixture('chat:plans', { title: 'Weekend plans' });
    const { open, ...handlers } = setup({ chats: [plans] });
    await open();
    expect(
      within(screen.getByRole('menu', { name: 'Nova menu' }))
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual([
      'Main chat',
      'See all',
      'Weekend plans',
      'Projects',
      'Memory',
      'Settings',
      'New agent',
    ]);
    await userEvent.keyboard('{Escape}');
    for (const [name, handler] of [
      ['Main chat', handlers.onOpenMainChat],
      ['See all chats', handlers.onSeeAllChats],
      ['Weekend plans', handlers.onOpenChat],
      ['Projects', handlers.onOpenProjects],
      ['Memory', handlers.onOpenMemory],
      ['Settings', handlers.onOpenSettings],
      ['New agent', handlers.onNewAgent],
    ] as const) {
      await open();
      await userEvent.click(screen.getByRole('menuitem', { name }));
      expect(handler).toHaveBeenCalledOnce();
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    }
    expect(handlers.onOpenChat).toHaveBeenCalledWith(plans);
  });

  it('marks where the owner is', async () => {
    const { open } = setup({ place: 'memory' });
    await open();
    expect(
      screen
        .getAllByRole('menuitem')
        .filter((item) => item.hasAttribute('aria-current'))
        .map((item) => item.textContent),
    ).toEqual(['Memory']);
  });

  it('leaves out menu items that have nowhere to go', async () => {
    const { open } = setup({
      onSeeAllChats: undefined,
      onOpenProjects: undefined,
    });
    await open();
    expect(screen.queryByText('Chats')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('menuitem', { name: 'Projects' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Settings' })).toBeVisible();
  });

  it('switches agent, and says what another one is doing only when it matters', async () => {
    const { open, onSelect } = setup({ workspaceName: 'Studio' }, [
      nova,
      agent('a2', 'Scout'),
      { ...agent('a3', 'Writer'), status: 'Failed' },
    ]);
    await open();
    const list = screen.getByRole('group', { name: 'Agents in Studio' });
    expect(
      within(list)
        .getAllByRole('menuitemradio')
        .map((item) => item.textContent),
    ).toEqual(['Nova', 'Scout', 'WriterNeeds attention']);
    expect(
      within(list).getByRole('menuitemradio', { name: 'Nova' }),
    ).toBeChecked();
    await userEvent.click(
      within(list).getByRole('menuitemradio', { name: 'Scout' }),
    );
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('a2');
  });

  it('opens from either end with the keyboard and gives focus back', async () => {
    const { user, trigger, onOpenSettings } = setup();
    trigger.focus();
    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('menuitemradio', { name: 'Nova' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Main chat' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(trigger).toHaveFocus();
    await user.keyboard('{ArrowUp}{ArrowUp}{ArrowUp}{Enter}');
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });
});
