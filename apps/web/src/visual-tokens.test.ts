import { readFileSync, readdirSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const sourceRoot = dirname(fileURLToPath(import.meta.url));

function productionSources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);

    if (entry.isDirectory()) return productionSources(path);
    if (!['.css', '.ts', '.tsx'].includes(extname(entry.name))) return [];
    if (entry.name.includes('.test.')) return [];

    return [path];
  });
}

function read(relativePath: string): string {
  return readFileSync(join(sourceRoot, relativePath), 'utf8');
}

function between(source: string, start: string, end: string): string {
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end, startIndex + start.length);

  expect(startIndex).toBeGreaterThanOrEqual(0);
  expect(endIndex).toBeGreaterThan(startIndex);

  return source.slice(startIndex, endIndex);
}

function cssRule(source: string, selector: string): string {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rule = source.match(new RegExp(`${escapedSelector}\\s*{([^}]*)}`))?.[1];
  expect(rule).toBeDefined();
  return rule ?? '';
}

function hexToken(source: string, token: string): string {
  const seen = new Set<string>();
  let name = token;
  while (!seen.has(name)) {
    seen.add(name);
    const value = source.match(new RegExp(`--${name}:\\s*([^;]+);`))?.[1];
    if (value && /^#[0-9a-f]{6}$/i.test(value)) return value;
    const alias = value?.match(/^var\(--([\w-]+)\)$/)?.[1];
    if (!alias) break;
    name = alias;
  }
  throw new Error(
    `Unresolved color --${token} through ${[...seen].join(' -> ')}`,
  );
}

function relativeLuminance(hex: string): number {
  const channels = hex
    .slice(1)
    .match(/.{2}/g)
    ?.map((channel) => Number.parseInt(channel, 16) / 255)
    .map((channel) =>
      channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
    );
  if (!channels) throw new Error(`Invalid hex color: ${hex}`);
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

function contrastRatio(foreground: string, background: string): number {
  const lighter = Math.max(
    relativeLuminance(foreground),
    relativeLuminance(background),
  );
  const darker = Math.min(
    relativeLuminance(foreground),
    relativeLuminance(background),
  );
  return (lighter + 0.05) / (darker + 0.05);
}

describe('Phosphor console visual contract', () => {
  const styles = read('styles.css');
  const studio = read('studio.css');
  const tokens = read('../../../design/phosphor/tokens.css');
  const theme = read('phosphor.css');
  const palette = [cssRule(styles, '@theme'), cssRule(tokens, '.ph-dark')].join(
    '\n',
  );
  const color = (name: string) => hexToken(palette, 'color-' + name);
  const productionPaths = [
    ...productionSources(sourceRoot),
    ...productionSources(resolve(sourceRoot, '../../../packages/ui/src')),
    resolve(sourceRoot, '../index.html'),
  ];
  const production = productionPaths
    .map((path) => `${path}\n${readFileSync(path, 'utf8')}`)
    .join('\n');

  it('uses the design library for Tailwind, shared controls and ui-sdk', () => {
    expect(styles).toContain("@import '../../../design/phosphor/tokens.css';");
    expect(styles).toContain("@import './phosphor.css';");
    expect(theme).toContain('--ui-primary: var(--ph-action);');
    expect(theme).toContain('--ui-ring: var(--ph-focus);');
    expect(theme).toContain('--ui-radius: var(--ph-radius);');
    const documented = between(read('../DESIGN.md'), 'colors:', 'typography:');
    for (const [name, value] of Object.entries({
      abyss: '#000000',
      panel: '#17171a',
      'panel-2': '#222226',
      line: '#2a2a30',
      ink: '#f4f3ef',
      'ink-2': '#ceccd3',
      'ink-3': '#a8a7b1',
      'accent-fg': '#180e16',
      accent: '#e94dab',
      action: '#ef67b1',
      mint: '#87d7a3',
    })) {
      expect(color(name)).toBe(value);
      expect(documented).toMatch(
        new RegExp(`^  ${name}: (['"])${value}\\1$`, 'm'),
      );
    }
    expect(hexToken(palette, 'ph-focus')).toBe('#fb86be');
  });

  it('keeps controls square-edged and surfaces solid', () => {
    expect(tokens).toContain('--ph-radius: 3px;');
    for (const part of ['chip', 'control', 'panel', 'window']) {
      expect(theme).toContain(`--${part}-radius: var(--ph-radius);`);
    }
    expect(production).not.toMatch(/(?:linear|radial|conic)-gradient\s*\(/i);
  });

  it('contains no legacy blue or purple accent tokens in production sources', () => {
    // The owner-picked orb palette may offer violet; it is a choice, not an
    // app accent.
    const accents = productionPaths
      .filter(
        (path) =>
          !path.replaceAll('\\', '/').endsWith('lib/orb-style-preferences.ts'),
      )
      .map((path) => readFileSync(path, 'utf8'))
      .join('\n');
    expect(production).not.toMatch(/\b(?:sky|purple|violet)-/i);
    expect(accents).not.toMatch(/#(?:38bdf8|a78bfa|7dd3fc|0ea5e9)/i);
    expect(accents).not.toMatch(
      /rgba?\(\s*(?:56\s*,\s*189\s*,\s*248|167\s*,\s*139\s*,\s*250|125\s*,\s*211\s*,\s*252)/i,
    );
  });

  it('keeps Phosphor text, focused fields, and action labels at AA contrast', () => {
    const abyss = color('abyss');
    const panel = color('panel');

    for (const [foreground, background] of [
      [color('ink'), abyss],
      [color('ink-2'), abyss],
      [color('ink-3'), abyss],
      [color('ink-3'), panel],
      [color('ink-3'), color('panel-2')],
      [color('accent-fg'), color('action')],
      [color('accent-fg'), hexToken(palette, 'ph-action-pressed')],
      [hexToken(palette, 'ph-focus'), hexToken(palette, 'ph-field-active')],
      [hexToken(palette, 'ph-placeholder'), hexToken(palette, 'ph-field')],
    ]) {
      expect(contrastRatio(foreground, background)).toBeGreaterThanOrEqual(4.5);
    }
    expect(production).not.toMatch(/bg-accent[^'"\r\n]*text-white/);
    expect(read('components/ui-bits.tsx')).toMatch(
      /primaryBtnCls = 'ui-button is-primary'/,
    );
    const primary = cssRule(styles, '.ui-button.is-primary');
    expect(primary).toMatch(/background:\s*var\(--ph-action\)/);
    expect(primary).toMatch(/color:\s*var\(--ph-on-action\)/);
  });

  it('binds every safe-area edge to active surfaces without double-padding', () => {
    const index = readFileSync(resolve(sourceRoot, '../index.html'), 'utf8');
    const appFrame = cssRule(styles, '.safe-app-frame');
    const composer = cssRule(styles, '.safe-composer');
    const dock = cssRule(styles, '.safe-bottom-dock');
    const workspace = cssRule(styles, '.workspace-mobile-safe');
    const orbPulse = between(styles, '@keyframes orb-pulse', '.animate-orb');

    expect(index).toContain('viewport-fit=cover');
    expect(read('app/app.tsx')).toContain('app-viewport safe-app-frame');
    expect(styles).toMatch(
      /\.app-viewport\s*{[^}]*height:\s*100vh;[^}]*height:\s*100dvh;/s,
    );
    expect(appFrame).toContain('padding-top: var(--safe-area-top)');
    expect(appFrame).toContain('padding-right: var(--safe-area-right)');
    expect(appFrame).toContain('padding-bottom: var(--safe-area-bottom)');
    expect(appFrame).toContain('padding-left: var(--safe-area-left)');
    expect(read('components/SettingsNavigation.tsx')).not.toContain(
      'safe-bottom-dock',
    );
    expect(
      cssRule(read('friendly.css'), '.friendly-shell .workspace-mobile-safe'),
    ).toContain('padding-bottom: 0');
    // Settings render inside the app frame, so they take no safe area of their own.
    expect(read('components/SettingsPanel.tsx')).not.toContain('--safe-area-');
    expect(read('components/SettingsPanel.tsx')).not.toContain('fixed inset-0');
    expect(styles.match(/env\(safe-area-inset-bottom/g)).toHaveLength(1);
    for (const workspaceBottomConsumer of [composer, dock, workspace]) {
      expect(workspaceBottomConsumer).not.toContain('--safe-area-bottom');
      expect(workspaceBottomConsumer).not.toContain('--safe-area-navigation');
    }
    expect(orbPulse).not.toContain('filter:');
  });

  it('keeps text on the dark sidebar and mobile header at AA contrast', () => {
    for (const selector of ['.studio-sidebar', '.studio-mobile-presence']) {
      const surface = cssRule(studio, selector);
      expect(surface).toContain('background: var(--ph-canvas);');
      expect(surface).not.toMatch(/--color-[\w-]+:/);
      for (const token of ['ink', 'ink-2', 'ink-3', 'accent']) {
        expect(
          contrastRatio(color(token), color('abyss')),
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('clips the workspace frame without clipping avatar feedback', () => {
    expect(cssRule(studio, '.studio-frame')).toContain('overflow: hidden');
    expect(studio).not.toContain('.studio-shell > .relative.flex');
    expect(cssRule(studio, '.studio-navigation')).toContain('overflow-y: auto');
    expect(read('components/WorkspaceShell.tsx')).toContain(
      'studio-frame relative flex',
    );
  });

  it('uses the shared pink RGB token for authored glow values', () => {
    expect(theme).toContain('--color-accent-rgb: 233 77 171;');
    expect(production).not.toMatch(
      /rgba?\(\s*255\s*,\s*57\s*,\s*127(?:\s*,|\s*\))/i,
    );
  });

  it('exposes focus, safe-area, responsive shell, and motion semantics', () => {
    expect(styles).toContain(':focus-visible');
    expect(styles).toContain('--safe-area-top');
    expect(styles).toContain('--safe-area-right');
    expect(styles).toContain('--safe-area-bottom');
    expect(styles).toContain('--safe-area-left');
    expect(styles).toContain('@media (prefers-reduced-motion: reduce)');
    expect(styles).toContain('.agent-orb');

    expect(read('components/SettingsNavigation.tsx')).toContain(
      'data-placement={placement}',
    );
    expect(read('components/SettingsNavigation.tsx')).toContain("'sidebar'");
    expect(read('components/SettingsNavigation.tsx')).toContain(
      'data-placement="mobile"',
    );
    expect(read('components/WorkspaceShell.tsx')).toContain(
      'aria-label="Settings"',
    );
    expect(production).toContain('data-motion="agent-orb"');
  });

  it('keeps unknown connection feedback neutral', () => {
    const connecting = between(
      read('ViewHarness.tsx'),
      'function ConnectingState()',
      'function OfflineRetry',
    );

    expect(connecting).toContain('bg-ink-3');
    expect(connecting).not.toMatch(
      /(?:bg|text|shadow)-accent|255,\s*57,\s*127/,
    );
    expect(connecting).not.toMatch(/(?:bg|text|shadow)-mint/);
  });

  it('keeps ordinary conversation surfaces and secondary hover neutral', () => {
    const chat = read('components/ChatScreen.tsx');
    const turn = between(
      chat,
      'function ChatTurn',
      'function ThinkingIndicator',
    );
    const suggestions = read('components/ConversationStarters.tsx');

    expect(turn).toContain('className="chat-body ');
    expect(turn).not.toMatch(/bg-panel|scenic-user-bubble|bg-accent/);
    expect(suggestions).toContain('studio-suggestion');
    expect(suggestions).toContain('aria-description={s.text}');
    expect(suggestions).toContain('{s.label}');
    expect(suggestions).toContain('onClick={() => onPick(s.text)}');
    expect(suggestions).not.toContain('accent');
    expect(suggestions).not.toMatch(/255,\s*57,\s*127/);
  });
});
