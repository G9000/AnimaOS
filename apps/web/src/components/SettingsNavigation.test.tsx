import { useState } from 'react';
import { createAgent } from '@ui-sdk/react/agent';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import {
  PersonalSettings,
  SettingsIndex,
  SettingsNavigation,
} from './SettingsNavigation';

const defaults = {
  page: 'memory' as const,
  agentName: 'Nova',
  navigate: vi.fn(),
  locked: false,
};

describe('settings page list', () => {
  it('names eight pages, with the technical two under Advanced', () => {
    render(<SettingsNavigation {...defaults} />);
    const list = screen.getByRole('navigation', { name: 'Settings pages' });
    const advanced = within(list).getByRole('list', { name: 'Advanced' });
    expect(
      within(advanced)
        .getAllByRole('button')
        .map((item) => item.textContent),
    ).toEqual(['Model and skills', 'System']);
    expect(
      within(list)
        .getAllByRole('button')
        .map((item) => item.textContent),
    ).toEqual([
      'All settings',
      'You and Nova',
      'Memory',
      'Permissions',
      'Connections',
      'Automations',
      'Work',
      'Model and skills',
      'System',
    ]);
    expect(
      within(list).getByRole('button', { name: 'Memory' }),
    ).toHaveAttribute('aria-current', 'page');
  });

  it('keeps eight destinations in place as pages change', () => {
    const view = render(<SettingsNavigation {...defaults} />);
    const before = screen.getAllByRole('button');
    for (const page of ['you', 'system', 'models'] as const) {
      view.rerender(<SettingsNavigation {...defaults} page={page} />);
      expect(screen.getAllByRole('button')).toEqual(before);
    }
    expect(screen.getByRole('list', { name: 'Personal' })).toBeVisible();
    expect(screen.getByRole('list', { name: 'Workspace' })).toBeVisible();
  });

  it('opens a matching row with Enter and clears the search with Escape', async () => {
    const user = userEvent.setup();
    const navigate = vi.fn();
    render(<SettingsNavigation {...defaults} navigate={navigate} />);
    const search = screen.getByRole('searchbox', { name: 'Search settings' });
    await user.type(search, 'microphone{Enter}');
    expect(navigate).toHaveBeenCalledWith({
      kind: 'page',
      page: 'you',
      section: 'microphone',
    });
    expect(search).toHaveValue('');
    await user.type(search, 'workspace name');
    expect(screen.getByText('No matching settings')).toBeVisible();
    await user.keyboard('{Escape}');
    expect(search).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Memory' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('lets the keyboard choose a different result or escape back to search', async () => {
    const user = userEvent.setup();
    const navigate = vi.fn();
    render(<SettingsNavigation {...defaults} navigate={navigate} />);
    const search = screen.getByRole('searchbox', { name: 'Search settings' });
    await user.type(search, 'voice');
    const list = screen.getByRole('list', { name: 'Matching settings' });
    const choices = within(list).getAllByRole('button');
    await user.keyboard('{ArrowDown}');
    expect(choices[0]).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(search).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(choices.at(-1)).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(search).toHaveFocus();
    expect(search).toHaveValue('');
    expect(navigate).not.toHaveBeenCalled();
    await user.type(search, 'voice{ArrowDown}{ArrowDown}{Enter}');
    expect(navigate).toHaveBeenCalledWith({
      kind: 'page',
      page: 'you',
      section: 'engine',
    });
  });

  it('counts what waits on a page', () => {
    render(
      <SettingsNavigation
        {...defaults}
        waiting={{ permissions: 2, models: 3, work: 0 }}
      />,
    );
    expect(
      screen.getByRole('button', { name: 'Permissions, 2 waiting' }),
    ).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Model and skills, 3 waiting' }),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Work' })).toBeVisible();
  });

  it('stays on the page while a change is saving', () => {
    render(<SettingsNavigation {...defaults} locked />);
    for (const item of screen.getAllByRole('button'))
      expect(item).toBeDisabled();
  });
});

describe('all settings, on a phone', () => {
  it('shows how each page stands now, and opens it', async () => {
    const navigate = vi.fn();
    render(
      <SettingsIndex
        agentName="Nova"
        navigate={navigate}
        now={{ memory: '12 things remembered', permissions: 'Asks first' }}
        waiting={{ permissions: 1 }}
      />,
    );
    expect(screen.getAllByRole('listitem')).toHaveLength(8);
    expect(screen.getByText('12 things remembered')).toBeVisible();
    // Something waiting matters more than how the page is set.
    expect(screen.getByText('1 waiting for you')).toBeVisible();
    expect(screen.queryByText('Asks first')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /^Memory/ }));
    expect(navigate).toHaveBeenCalledWith({ kind: 'page', page: 'memory' });
  });
});

describe('personal settings', () => {
  const panels = {
    agent: <input aria-label="Profile draft" />,
    voice: <p>Voice settings</p>,
    look: <p>Appearance settings</p>,
    notifications: <p>Notification settings</p>,
  };
  it('switches tabs from the keyboard, keeps drafts, and respects the save lock', async () => {
    const user = userEvent.setup();
    const navigate = vi.fn();
    const tabs = (section?: string, locked = false) => (
      <PersonalSettings
        section={section}
        navigate={navigate}
        locked={locked}
        panels={panels}
      />
    );
    const view = render(tabs());
    const input = screen.getByRole('textbox', { name: 'Profile draft' });
    await user.type(input, 'Half typed');
    screen.getByRole('tab', { name: 'Profile' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(navigate).toHaveBeenCalledWith(
      { kind: 'page', page: 'you', section: 'voice' },
      { replace: true },
    );
    view.rerender(tabs('microphone'));
    expect(screen.getByRole('tabpanel', { name: 'Voice' })).toBeVisible();
    expect(input).not.toBeVisible();
    view.rerender(tabs('workspace'));
    expect(screen.getByRole('tabpanel', { name: 'Look' })).toBeVisible();
    view.rerender(tabs('rules', true));
    expect(input).toHaveValue('Half typed');
    for (const tab of screen.getAllByRole('tab'))
      expect(tab).toHaveAttribute('aria-disabled', 'true');
    await user.click(screen.getByRole('tab', { name: 'Notifications' }));
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  function Page() {
    const [part, setPart] = useState<string>();
    return (
      <PersonalSettings
        section={part}
        locked={false}
        panels={panels}
        navigate={(route) => {
          if (route.kind === 'page') setPart(route.section);
        }}
      />
    );
  }

  it('makes the same personal destinations available through ui-sdk', async () => {
    render(<Page />);
    const agent = createAgent();
    expect(agent.snapshot()).toContainEqual(
      expect.objectContaining({
        component: 'tabs',
        label: 'Personal settings',
        value: 'agent',
      }),
    );
    await act(async () => {
      await agent.act({
        steps: [
          {
            ref: 'Personal settings',
            action: 'setValue',
            args: ['notifications'],
          },
        ],
      });
    });
    expect(
      screen.getByRole('tabpanel', { name: 'Notifications' }),
    ).toHaveTextContent('Notification settings');
  });
});
