import {
  APPEARANCE_ACCENTS,
  APPEARANCE_DENSITIES,
  APPEARANCE_TEXT_SIZES,
  APPEARANCE_THEMES,
  isHexColour,
  readAppearancePreferences,
  saveAppearancePreferences,
  type AccentChoice,
  type AppearanceDensity,
  type AppearanceTextSize,
  type AppearanceTheme,
} from './appearance-preferences';
import { daemon } from './daemon-api';

export interface OwnerLook {
  theme: AppearanceTheme;
  accent: AccentChoice;
  customAccent: string;
  textSize: AppearanceTextSize;
  density: AppearanceDensity;
  reduceMotion: boolean;
  advancedInput: boolean;
  showWork: boolean;
}

export const LOOK_KEYS = [
  'theme',
  'accent',
  'customAccent',
  'textSize',
  'density',
  'reduceMotion',
  'advancedInput',
  'showWork',
] as const satisfies readonly (keyof OwnerLook)[];

export function localLook(): OwnerLook {
  return readAppearancePreferences();
}

export function sameLook(a: OwnerLook, b: OwnerLook): boolean {
  return LOOK_KEYS.every((key) => a[key] === b[key]);
}

function isOneOf<T extends string>(value: unknown, values: readonly T[]): value is T {
  return typeof value === 'string' && values.includes(value as T);
}

export function parseLook(value: unknown): OwnerLook | null {
  if (typeof value !== 'object' || value === null) return null;
  const look = value as Record<string, unknown>;
  if (
    !isOneOf(look.theme, APPEARANCE_THEMES) ||
    !(look.accent === 'custom' || isOneOf(look.accent, APPEARANCE_ACCENTS)) ||
    !isHexColour(look.customAccent) ||
    !isOneOf(look.textSize, APPEARANCE_TEXT_SIZES) ||
    !isOneOf(look.density, APPEARANCE_DENSITIES) ||
    typeof look.reduceMotion !== 'boolean' ||
    typeof look.advancedInput !== 'boolean' ||
    typeof look.showWork !== 'boolean'
  )
    return null;
  return {
    theme: look.theme,
    accent: look.accent,
    customAccent: look.customAccent.toLowerCase(),
    textSize: look.textSize,
    density: look.density,
    reduceMotion: look.reduceMotion,
    advancedInput: look.advancedInput,
    showWork: look.showWork,
  };
}

let applying = false;

// Why: the page uses a saved copy to draw
// at once, but the daemon's record wins.
export function applyingDaemonLook(): boolean {
  return applying;
}

export function applyLook(look: OwnerLook): void {
  if (sameLook(look, localLook())) return;
  applying = true;
  try {
    saveAppearancePreferences(look);
  } finally {
    applying = false;
  }
}

export async function changeLook(look: OwnerLook): Promise<void> {
  applyLook(look);
  await daemon.setLook(look);
}

export async function syncLookFromDaemon(): Promise<void> {
  const saved = parseLook(await daemon.look());
  if (saved) applyLook(saved);
  else await daemon.setLook(localLook());
}

export interface LookChange {
  look: OwnerLook;
  previous: OwnerLook;
  changed: (keyof OwnerLook)[];
}

export function lookChangeResult(
  name: string,
  status: string,
  result: string | null,
): LookChange | null {
  if (name !== 'change_look' || status !== 'success' || !result) return null;
  try {
    const parsed = JSON.parse(result) as Record<string, unknown>;
    const look = parseLook(parsed.look);
    const previous = parseLook(parsed.previous);
    const changed = Array.isArray(parsed.changed)
      ? parsed.changed.filter((key): key is keyof OwnerLook =>
          (LOOK_KEYS as readonly unknown[]).includes(key),
        )
      : [];
    return look && previous && changed.length > 0
      ? { look, previous, changed }
      : null;
  } catch {
    return null;
  }
}

const THEME_NAMES: Record<AppearanceTheme, string> = {
  dark: 'Dark theme',
  light: 'Light theme',
  system: 'Theme matches your computer',
};

function capitalized(value: string): string {
  return value[0].toUpperCase() + value.slice(1);
}

export function describeLookChange({ look, changed }: LookChange): string {
  const parts: string[] = [];
  const view =
    changed.includes('showWork') &&
    changed.includes('advancedInput') &&
    look.showWork === look.advancedInput;
  if (view) parts.push(look.showWork ? 'Advanced view' : 'Simple view');
  for (const key of changed) {
    if (view && (key === 'showWork' || key === 'advancedInput')) continue;
    if (key === 'theme') parts.push(THEME_NAMES[look.theme]);
    if (key === 'accent' || key === 'customAccent') {
      if (key === 'customAccent' && changed.includes('accent')) continue;
      if (key === 'customAccent' && look.accent !== 'custom') continue;
      parts.push(
        look.accent === 'custom'
          ? `Accent ${look.customAccent}`
          : `${capitalized(look.accent)} accent`,
      );
    }
    if (key === 'textSize')
      parts.push(look.textSize === 'default' ? 'Default text size' : `${capitalized(look.textSize)} text`);
    if (key === 'density') parts.push(`${capitalized(look.density)} spacing`);
    if (key === 'reduceMotion')
      parts.push(look.reduceMotion ? 'Reduced motion' : 'Full motion');
    if (key === 'showWork')
      parts.push(look.showWork ? 'Showing work' : 'Work hidden');
    if (key === 'advancedInput')
      parts.push(look.advancedInput ? 'Advanced input on' : 'Advanced input off');
  }
  return parts.join(' · ');
}
