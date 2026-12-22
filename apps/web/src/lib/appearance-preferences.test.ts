import { afterEach, describe, expect, it } from 'vitest';

import {
  accentHex,
  customAccentVariables,
  DEFAULT_APPEARANCE_PREFERENCES,
  readAppearancePreferences,
  saveAppearancePreferences,
} from './appearance-preferences';

afterEach(() => saveAppearancePreferences(DEFAULT_APPEARANCE_PREFERENCES));

describe('a custom accent', () => {
  it('keeps the chosen action fill and selects contrasting text and icons', () => {
    expect(customAccentVariables('#14b8a6')).toEqual({
      '--color-accent': '#14b8a6',
      '--ph-action': '#14b8a6',
      '--ph-focus': '#14b8a6',
      '--ph-action-icon': 'brightness(0)',
      '--ph-on-action': '#171614',
      '--accent-hover-toward': 'white',
      '--color-accent-rgb': '20 184 166',
      '--appearance-orb-accent': '#14b8a6',
    });
    expect(customAccentVariables('#f5e6a3')['--ph-on-action']).toBe(
      '#171614',
    );
  });

  it('chooses readable labels and hover colours for dark and mid-tone accents', () => {
    expect(customAccentVariables('#121215')).toMatchObject({
      '--ph-on-action': '#ffffff',
      '--accent-hover-toward': 'black',
    });
    expect(customAccentVariables('#787878')).toMatchObject({
      '--ph-on-action': '#000000',
      '--accent-hover-toward': 'white',
    });
  });

  it('keeps focus visible for very dark and very light custom colours', () => {
    const yellow = customAccentVariables('#efe044', 'light');
    expect(yellow['--ph-on-action']).toBe('#171614');
    expect(yellow['--ph-action-icon']).toBe('brightness(0)');
    expect(yellow['--ph-focus']).not.toBe(yellow['--ph-action']);
    expect(customAccentVariables('#efe044', 'dark')['--ph-focus']).toBe('#efe044');
    const black = customAccentVariables('#000000', 'dark');
    expect(black['--ph-on-action']).toBe('#ffffff');
    expect(black['--ph-action-icon']).toBe('brightness(0) invert(1)');
    expect(black['--ph-focus']).not.toBe(black['--ph-action']);
    expect(customAccentVariables('#000000', 'light')['--ph-focus']).toBe('#000000');
  });

  it('is the accent in effect only while custom is chosen', () => {
    expect(accentHex({ accent: 'custom', customAccent: '#14b8a6' })).toBe(
      '#14b8a6',
    );
    expect(accentHex({ accent: 'sage', customAccent: '#14b8a6' })).toBe(
      '#7FCB8A',
    );
  });

  it('falls back to the default when a stored colour is not one', () => {
    localStorage.setItem(
      'anima.appearance',
      JSON.stringify({ accent: 'custom', customAccent: 'teal' }),
    );
    expect(readAppearancePreferences()).toMatchObject({
      accent: 'custom',
      customAccent: '#e94dab',
    });
    localStorage.clear();
  });
});
