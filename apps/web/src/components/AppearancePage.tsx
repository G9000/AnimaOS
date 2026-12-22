import { useId } from 'react';
import {
  SegmentedControl,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import { PhosphorIcon, type PhosphorIconName } from './PhosphorIcon';
import {
  APPEARANCE_ACCENT_HEX,
  APPEARANCE_ACCENTS,
  APPEARANCE_DENSITIES,
  APPEARANCE_TEXT_SIZES,
  APPEARANCE_THEMES,
  useAppearancePreferences,
  type AppearanceAccent,
  type AppearanceDensity,
  type AppearanceTextSize,
  type AppearanceTheme,
} from '../lib/appearance-preferences';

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

function ReadingChoice<T extends string>({
  icon,
  label,
  description,
  options,
  names,
  value,
  onChange,
}: {
  icon: PhosphorIconName;
  label: string;
  description?: string;
  options: readonly T[];
  names: Record<T, string>;
  value: T;
  onChange: (value: T) => void;
}) {
  const descriptionId = useId();
  return (
    <div className="appearance-row">
      <div className="appearance-copy">
        <PhosphorIcon name={icon} />
        <strong>{label}</strong>
        {description && <small id={descriptionId}>{description}</small>}
      </div>
      <SegmentedControl
        className="ph-segments"
        aria-label={label}
        aria-describedby={description ? descriptionId : undefined}
        value={value}
        onValueChange={(next) => {
          if (next !== null) onChange(next);
        }}
      >
        {options.map((option) => (
          <SegmentedControlItem key={option} value={option}>
            {names[option]}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    </div>
  );
}

const SWITCHES = [
  ['reduceMotion', 'pause', 'Reduce motion', 'Calmer orb and fewer animations'],
  [
    'advancedInput',
    'terminal',
    'Advanced input',
    'Show Do, Plan and the model picker in chat',
  ],
  [
    'showWork',
    'list',
    'Show work',
    'Show steps, tools and timing while your agent works',
  ],
] as const;

export function AppearancePage() {
  const id = useId();
  const [preferences, setPreferences] = useAppearancePreferences();
  const customAccent = preferences.accent === 'custom';
  return (
    <section className="appearance-settings" aria-label="Display">
      <ReadingChoice
        icon="moon"
        label="Theme"
        description={
          preferences.theme === 'system'
            ? 'Follows your computer theme'
            : undefined
        }
        options={APPEARANCE_THEMES}
        names={THEMES}
        value={preferences.theme}
        onChange={(theme) => setPreferences({ theme })}
      />
      <div className="appearance-row">
        <div className="appearance-copy">
          <PhosphorIcon name="palette" />
          <strong>Accent</strong>
          <small id={`${id}-accent`}>
            {preferences.accent === 'custom'
              ? `Custom · ${preferences.customAccent}`
              : ACCENTS[preferences.accent]}
          </small>
        </div>
        <div className="appearance-accent-options">
          <SegmentedControl<AppearanceAccent>
            className="appearance-presets"
            aria-label="Accent"
            aria-describedby={`${id}-accent`}
            value={preferences.accent === 'custom' ? null : preferences.accent}
            onValueChange={(accent) => {
              if (accent !== null) setPreferences({ accent });
            }}
          >
            {APPEARANCE_ACCENTS.map((accent) => (
              <SegmentedControlItem
                key={accent}
                value={accent}
                title={ACCENTS[accent]}
                className="appearance-accent-choice"
              >
                <span
                  aria-hidden="true"
                  data-accent={accent}
                  style={{ backgroundColor: APPEARANCE_ACCENT_HEX[accent] }}
                />
                <span className="sr-only">{ACCENTS[accent]}</span>
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
          <label
            className="appearance-accent-choice"
            data-selected={customAccent || undefined}
            title="Pick your own colour"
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
            <span data-accent="custom" aria-hidden="true">
              {!customAccent && <PhosphorIcon name="plus" />}
            </span>
          </label>
        </div>
      </div>
      <ReadingChoice
        icon="book"
        label="Text size"
        description="Chat and settings text"
        options={APPEARANCE_TEXT_SIZES}
        names={TEXT_SIZES}
        value={preferences.textSize}
        onChange={(textSize) => setPreferences({ textSize })}
      />
      <ReadingChoice
        icon="sliders"
        label="Density"
        description="Space between messages and rows"
        options={APPEARANCE_DENSITIES}
        names={DENSITIES}
        value={preferences.density}
        onChange={(density) => setPreferences({ density })}
      />
      {SWITCHES.map(([key, icon, label, description]) => (
        <label key={key} className="appearance-row appearance-switch">
          <span className="appearance-copy">
            <PhosphorIcon name={icon} />
            <strong>{label}</strong>
            <small id={`${id}-${key}`}>{description}</small>
          </span>
          <Switch
            aria-label={label}
            aria-describedby={`${id}-${key}`}
            checked={preferences[key]}
            onCheckedChange={(checked) => setPreferences({ [key]: checked })}
          >
            <SwitchThumb />
          </Switch>
        </label>
      ))}
    </section>
  );
}
