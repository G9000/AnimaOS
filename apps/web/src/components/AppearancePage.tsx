import { useId, type ReactNode } from 'react';
import {
  SegmentedControl,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import {
  APPEARANCE_ACCENT_HEX,
  APPEARANCE_ACCENTS,
  APPEARANCE_DENSITIES,
  APPEARANCE_TEXT_SIZES,
  APPEARANCE_THEMES,
  accentHex,
  useAppearancePreferences,
  type AppearanceAccent,
  type AppearanceDensity,
  type AppearanceTextSize,
  type AppearanceTheme,
} from '../lib/appearance-preferences';
import {
  SettingsCard,
  SettingsChoice,
  SettingsLine,
  SettingsMore,
  SettingsRow,
  SettingsSection,
} from './settings/SettingsKit';

const THEMES: Record<AppearanceTheme, string> = {
  dark: 'Dark',
  light: 'Light',
  system: 'Match system',
};

const ACCENTS: Record<AppearanceAccent, string> = {
  pink: 'Anima pink',
  lavender: 'Lavender',
  amber: 'Amber',
  sage: 'Sage',
  coral: 'Coral',
  paper: 'Paper',
};

const TEXT_SIZES: Record<AppearanceTextSize, string> = {
  small: 'Small',
  default: 'Default',
  large: 'Large',
};

const DENSITIES: Record<AppearanceDensity, string> = {
  comfortable: 'Comfortable',
  compact: 'Compact',
};

const choices = <T extends string>(
  values: readonly T[],
  names: Record<T, string>,
) => values.map((value) => ({ value, label: names[value] }));

const SWITCHES = [
  [
    'showWork',
    'Show each step while an agent works',
    'Steps, tools and timing',
  ],
  ['reduceMotion', 'Keep the orb still', 'And fewer animations'],
  [
    'advancedInput',
    'Show Do, Plan and the model in the message box',
    'For choosing how each message runs',
  ],
] as const;

/** How the app looks, for every agent in this browser. */
export function AppearancePage({
  children = null,
}: {
  /** The workspace's own name and picture. */
  children?: ReactNode;
}) {
  const id = useId();
  const [preferences, setPreferences] = useAppearancePreferences();
  const custom = preferences.accent === 'custom';
  return (
    <SettingsSection title="Look" part="look" note="For all agents">
      <SegmentedControl<AppearanceTheme>
        className="theme-cards"
        aria-label="Theme"
        value={preferences.theme}
        onValueChange={(theme) => {
          if (theme !== null) setPreferences({ theme });
        }}
      >
        {APPEARANCE_THEMES.map((theme) => (
          <SegmentedControlItem key={theme} value={theme}>
            <span
              className="theme-card-picture"
              data-look={theme}
              style={{ color: accentHex(preferences) }}
              aria-hidden
            >
              <i />
              <i />
              <b />
            </span>
            {THEMES[theme]}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
      <SettingsCard>
        <SettingsRow
          title="Accent"
          description={
            preferences.accent === 'custom'
              ? `Your own, ${preferences.customAccent}`
              : ACCENTS[preferences.accent]
          }
          control={
            <div className="accent-choices">
              <SegmentedControl<AppearanceAccent>
                aria-label="Accent"
                value={custom ? null : (preferences.accent as AppearanceAccent)}
                onValueChange={(accent) => {
                  if (accent !== null) setPreferences({ accent });
                }}
              >
                {APPEARANCE_ACCENTS.map((accent) => (
                  <SegmentedControlItem
                    key={accent}
                    value={accent}
                    title={ACCENTS[accent]}
                    style={{ color: APPEARANCE_ACCENT_HEX[accent] }}
                  >
                    <span className="sr-only">{ACCENTS[accent]}</span>
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
              <label
                title="Pick your own colour"
                data-selected={custom || undefined}
                style={{ color: preferences.customAccent }}
              >
                <input
                  type="color"
                  aria-label="Custom accent"
                  value={preferences.customAccent}
                  onClick={() => setPreferences({ accent: 'custom' })}
                  onChange={(event) =>
                    setPreferences({
                      accent: 'custom',
                      customAccent: event.target.value.toLowerCase(),
                    })
                  }
                />
              </label>
            </div>
          }
        />
        <SettingsRow
          title="Text size"
          control={
            <SettingsChoice
              label="Text size"
              options={choices(APPEARANCE_TEXT_SIZES, TEXT_SIZES)}
              value={preferences.textSize}
              onChange={(textSize) => setPreferences({ textSize })}
            />
          }
        />
        <SettingsRow
          title="Spacing"
          control={
            <SettingsChoice
              label="Spacing"
              options={choices(APPEARANCE_DENSITIES, DENSITIES)}
              value={preferences.density}
              onChange={(density) => setPreferences({ density })}
            />
          }
        />
        <SettingsMore title="More about the chat" part="chat" eager>
          {SWITCHES.map(([key, label, description]) => (
            <SettingsLine
              key={key}
              as="label"
              label={label}
              description={<span id={`${id}-${key}`}>{description}</span>}
            >
              <Switch
                aria-label={label}
                aria-describedby={`${id}-${key}`}
                checked={preferences[key]}
                onCheckedChange={(checked) =>
                  setPreferences({ [key]: checked })
                }
              >
                <SwitchThumb />
              </Switch>
            </SettingsLine>
          ))}
        </SettingsMore>
        {children}
      </SettingsCard>
    </SettingsSection>
  );
}
