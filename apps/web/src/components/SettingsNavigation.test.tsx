import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { SettingsIndex, SettingsNavigation } from './SettingsNavigation';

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

  it('names the parts of the open page only, and goes straight to one', async () => {
    const navigate = vi.fn();
    const view = render(
      <SettingsNavigation {...defaults} navigate={navigate} />,
    );
    expect(screen.queryByRole('button', { name: 'Voice' })).toBeNull();
    view.rerender(
      <SettingsNavigation {...defaults} navigate={navigate} page="you" />,
    );
    const parts = screen.getByRole('list', { name: 'In You and Nova' });
    await userEvent.click(within(parts).getByRole('button', { name: 'Voice' }));
    // Jumping within a page leaves Back pointing at the page before it.
    expect(navigate).toHaveBeenCalledWith(
      { kind: 'page', page: 'you', section: 'voice' },
      { replace: true },
    );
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
