import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createAgent } from '@ui-sdk/react/agent';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_APPEARANCE_PREFERENCES,
  readAppearancePreferences,
  saveAppearancePreferences,
} from '../lib/appearance-preferences';
import { AppearancePage } from './AppearancePage';

beforeEach(() => saveAppearancePreferences(DEFAULT_APPEARANCE_PREFERENCES));
afterEach(() => localStorage.clear());

describe('appearance page', () => {
  it('offers the saved theme, accent, reading and motion controls', () => {
    render(<AppearancePage />);

    expect(screen.getByRole('radio', { name: /Dark/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /Light/ })).not.toBeChecked();
    expect(
      screen.getByRole('radio', { name: /Match system/ }),
    ).not.toBeChecked();
    expect(screen.getByRole('radio', { name: 'Anima pink' })).toBeChecked();
    expect(screen.getByRole('radio', { name: /Default/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /Comfortable/ })).toBeChecked();
    expect(
      screen.getByRole('switch', { name: 'Reduce motion' }),
    ).not.toBeChecked();
  });

  it('describes the system theme without guessing which theme the computer uses', async () => {
    render(<AppearancePage />);
    await userEvent.click(screen.getByRole('radio', { name: /Match system/ }));
    expect(screen.getByRole('radio', { name: /Match system/ })).toBeChecked();
    expect(screen.getByText('Follows your computer theme')).toBeVisible();
    expect(screen.queryByText(/now dark/)).toBeNull();
  });

  it('takes any colour as the accent and keeps it while a preset is chosen', async () => {
    const user = userEvent.setup();
    render(<AppearancePage />);

    fireEvent.change(screen.getByLabelText('Custom accent'), {
      target: { value: '#14B8A6' },
    });
    expect(readAppearancePreferences()).toMatchObject({
      accent: 'custom',
      customAccent: '#14b8a6',
    });
    expect(screen.getByText('Custom · #14b8a6')).toBeVisible();
    expect(screen.getByRole('radio', { name: 'Anima pink' })).not.toBeChecked();

    await user.click(screen.getByRole('radio', { name: 'Sage' }));
    expect(readAppearancePreferences()).toMatchObject({
      accent: 'sage',
      customAccent: '#14b8a6',
    });
    // Choosing the custom swatch again brings the owner's colour back.
    await user.click(screen.getByLabelText('Custom accent'));
    expect(readAppearancePreferences().accent).toBe('custom');
  });

  it('persists the selected appearance preferences', async () => {
    const user = userEvent.setup();
    render(<AppearancePage />);

    await user.click(screen.getByRole('radio', { name: /Light/ }));
    await user.click(screen.getByRole('radio', { name: 'Lavender' }));
    await user.click(screen.getByRole('radio', { name: /Large/ }));
    await user.click(screen.getByRole('radio', { name: /Compact/ }));
    await user.click(screen.getByRole('switch', { name: 'Reduce motion' }));
    await user.click(screen.getByRole('switch', { name: 'Advanced input' }));
    await user.click(screen.getByRole('switch', { name: 'Show work' }));

    expect(
      JSON.parse(localStorage.getItem('anima.appearance') ?? '{}'),
    ).toEqual({
      theme: 'light',
      accent: 'lavender',
      textSize: 'large',
      density: 'compact',
      reduceMotion: true,
      advancedInput: true,
      customAccent: '#e94dab',
      showWork: true,
    });
  });

  it('moves between options with arrows and toggles each setting with Space', async () => {
    const user = userEvent.setup();
    render(<AppearancePage />);

    for (const [initial, next] of [
      ['Dark', 'Light'],
      ['Anima pink', 'Lavender'],
      ['Default', 'Large'],
      ['Comfortable', 'Compact'],
    ]) {
      const from = screen.getByRole('radio', { name: initial });
      const to = screen.getByRole('radio', { name: next });
      from.focus();
      await user.keyboard('{ArrowRight}');
      expect(to).toHaveFocus();
      expect(to).toBeChecked();
      expect(from).toHaveAttribute('tabindex', '-1');
    }

    for (const name of ['Reduce motion', 'Advanced input', 'Show work']) {
      const option = screen.getByRole('switch', { name });
      option.focus();
      await user.keyboard(' ');
      expect(option).toBeChecked();
      await user.keyboard(' ');
      expect(option).not.toBeChecked();
    }
  });

  it('lets people toggle a setting by its description', async () => {
    const user = userEvent.setup();
    render(<AppearancePage />);
    const option = screen.getByRole('switch', { name: 'Advanced input' });
    const note = 'Show Do, Plan and the model picker in chat';
    expect(option).toHaveAccessibleDescription(note);
    await user.click(screen.getByText(note));
    expect(option).toBeChecked();
    await user.click(screen.getByText('Advanced input'));
    expect(option).not.toBeChecked();
  });

  it('exposes the appearance controls by name and accepts selected values', async () => {
    const agent = createAgent();
    render(<AppearancePage />);
    const controls = agent
      .snapshot()
      .filter(
        (entry) =>
          !entry.offPage &&
          entry.component !== 'more' &&
          entry.component !== 'closed',
      );
    for (const entry of controls) expect(entry.label).toBeTruthy();
    const values = [
      ['Theme', 'Match system'],
      ['Accent', 'Sage'],
      ['Text size', 'Small'],
      ['Density', 'Compact'],
    ].map(([ref, label]) => {
      const entry = controls.find((control) => control.label === ref);
      const item = entry?.items?.find((option) => option.label === label);
      expect(item, label).toBeDefined();
      return { ref, action: 'setValue', args: [item!.value] };
    });
    const switches = ['Reduce motion', 'Advanced input', 'Show work'].map(
      (ref) => {
        expect(controls.some((entry) => entry.label === ref)).toBe(true);
        return { ref, action: 'setChecked', args: [true] };
      },
    );
    await act(async () => {
      const result = await agent.act({ steps: [...values, ...switches] });
      expect(result.ok, result.error?.message).toBe(true);
    });
    expect(readAppearancePreferences()).toMatchObject({
      theme: 'system',
      accent: 'sage',
      textSize: 'small',
      density: 'compact',
      reduceMotion: true,
      advancedInput: true,
      showWork: true,
    });
  });

  it('has no chat background to choose: the chat sits on a plain field', () => {
    render(<AppearancePage />);
    expect(
      screen.queryByRole('group', { name: 'Chat background' }),
    ).not.toBeInTheDocument();
  });
});
