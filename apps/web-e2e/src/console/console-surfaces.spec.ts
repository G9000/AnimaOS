import { expect, test } from '@playwright/test';
import { installConsoleFixture } from './fixtures/api';
import { createState, session } from './fixtures/state';

test('onboarding pairs the Phosphor eye plate with two workspace actions', async ({
  page,
}) => {
  const fixture = await installConsoleFixture(page, createState(true));
  await page.goto('/');
  const welcome = page.locator('.onboarding[data-step="welcome"]');
  await expect(welcome).toHaveCSS('background-color', 'rgb(0, 0, 0)');
  const setup = welcome.getByRole('button', { name: 'Set up Anima' });
  const open = welcome.getByRole('button', { name: 'Open workspace' });
  await expect(welcome.getByRole('button')).toHaveCount(2);
  await expect(welcome.getByRole('img', { name: 'Anima' })).toBeInViewport();
  const portrait = welcome.locator('.onboarding__scene > img.ob-art');
  await expect(portrait).toHaveJSProperty('naturalWidth', 648);
  await expect(portrait).toHaveJSProperty('naturalHeight', 620);
  for (const action of [setup, open]) {
    await expect(action).toHaveCSS('border-bottom-width', '1px');
    await expect(action).toHaveCSS('background-image', 'none');
    await expect(action).toBeInViewport({ ratio: 1 });
  }
  const primary = await setup.boundingBox();
  const secondary = await open.boundingBox();
  const art = await portrait.boundingBox();
  expect(primary!.width).toBeCloseTo(secondary!.width, 0);
  expect(primary!.y + primary!.height).toBeCloseTo(secondary!.y, 0);
  expect(art!.x).toBeGreaterThan(secondary!.x + secondary!.width);
  await setup.click();
  await expect(page.getByRole('button', { name: 'Continue' })).toHaveCSS(
    'border-radius',
    '3px',
  );
  fixture.assertClean();
});

test('the empty chat greets its owner and keeps the solid focus line when typing', async ({
  page,
}) => {
  const state = createState();
  state.agents[0].state.config.system =
    "The owner's name is Mina.\n\nPrivate agent instructions.";
  const main = { ...session('chat:home'), mainChat: true };
  state.sessions = [main];
  state.messages[main.id] = [];
  const fixture = await installConsoleFixture(page, state, { chatSuite: {} });
  await page.setViewportSize({ width: 390, height: 740 });
  await page.goto('/');
  const welcome = page.locator('.chat-greeting');
  await expect(welcome).toHaveText(
    /^Good (morning|afternoon|evening), Mina\.$/,
  );
  const input = page.locator('[data-workspace-composer]');
  await input.fill('Draft');
  await expect(welcome).toHaveCount(0);
  const send = page.getByRole('button', { name: 'Send', exact: true });
  await expect(send).toBeEnabled();
  await expect(send).toHaveCSS('border-radius', '3px');
  await expect(send).toHaveCSS('background-color', 'rgb(239, 103, 177)');
  for (const name of ['Add', 'Dictate message', 'Send']) {
    const button = page.getByRole('button', { name, exact: true });
    await expect(button).toBeInViewport({ ratio: 1 });
    const bounds = await button.boundingBox();
    expect(bounds!.width).toBeGreaterThanOrEqual(44);
    expect(bounds!.height).toBeGreaterThanOrEqual(44);
  }
  const line = await page.locator('.composer-bar').evaluate((bar) => {
    const style = getComputedStyle(bar, '::after');
    return [style.backgroundImage, style.backgroundColor];
  });
  expect(line).toEqual(['none', 'rgb(251, 134, 190)']);
  fixture.assertClean();
});

test('Memory keeps every tab visible and preserves the selected filter across widths', async ({
  page,
}) => {
  await installConsoleFixture(page, createState(), { chatSuite: {} });
  const empty = { used: 0, limit: 1024, entries: [] };
  await page.route('**/api/agents/*/core-memory', (route) =>
    route.fulfill({ json: { user: empty, notes: empty } }),
  );
  await page.route('**/api/memories/**', (route) => {
    const kind = new URL(route.request().url()).pathname.split('/').at(-1)!;
    return route.fulfill({
      json: { [kind === 'recent' ? 'memories' : kind]: [] },
    });
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open memory' }).click();
  await expect(page).toHaveURL(/#\/memory$/);
  await page.setViewportSize({ width: 320, height: 650 });
  const tabs = page.getByRole('tablist', { name: 'Memory' }).getByRole('tab');
  await expect(tabs).toHaveCount(4);
  for (const tab of await tabs.all()) {
    await expect(tab).toBeInViewport({ ratio: 1 });
  }
  await tabs.first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(tabs.nth(1)).toBeFocused();
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowLeft');
  await expect(tabs.first()).toBeFocused();
  const type = page.getByRole('combobox', { name: 'Filter memories by type' });
  const sort = page.getByRole('combobox', { name: 'Sort memories' });
  await expect(type).toBeVisible();
  await expect(sort).toBeVisible();
  expect((await type.boundingBox())!.y).toBeCloseTo(
    (await sort.boundingBox())!.y,
    0,
  );
  await type.selectOption({ label: 'Fact' });
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(type).toHaveValue('fact');
  await expect(page.locator('.settings-artwork')).toBeVisible();
  const current = page.locator('.settings-window-nav [aria-current="page"]');
  await expect(current).toHaveAccessibleName('Memory');
  await expect(current).toHaveCSS('color', 'rgb(251, 134, 190)');
  const picker = page.getByRole('button', { name: 'Settings agent: Anima' });
  await picker.press('Enter');
  const menu = page.getByRole('menu', { name: 'Choose an agent for settings' });
  await expect(menu).toBeInViewport({ ratio: 1 });
  await expect(menu.getByRole('menuitemradio', { name: 'Anima' })).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(picker).toBeFocused();
  await expect(type).toHaveValue('fact');
});

for (const [theme, customAccent, fill] of [
  ['dark', '#000000', 'rgb(0, 0, 0)'],
  ['light', '#efe044', 'rgb(239, 224, 68)'],
] as const) {
  test(`a low-contrast ${theme} accent keeps the chosen fill and a visible focus line`, async ({
    page,
  }) => {
    await installConsoleFixture(page, createState(), { chatSuite: {} });
    await page.addInitScript(
      (preferences) =>
        localStorage.setItem('anima.appearance', JSON.stringify(preferences)),
      { theme, accent: 'custom', customAccent, density: 'compact' },
    );
    await page.setViewportSize({ width: 320, height: 610 });
    await page.goto('/');
    await page.locator('[data-workspace-composer]').fill('Draft');
    const send = page.getByRole('button', { name: 'Send', exact: true });
    await expect(send).toHaveCSS('background-color', fill);
    const line = await page.locator('.composer-bar').evaluate((bar) =>
      getComputedStyle(bar, '::after').backgroundColor,
    );
    expect(line).not.toBe(fill);
    await expect(send).toHaveCSS('border-top-color', line);
    await expect(send).toHaveCSS('height', '44px');
    await expect(send).toBeInViewport({ ratio: 1 });

    await page.getByRole('button', { name: 'Open settings' }).click();
    await page.getByRole('combobox', { name: 'Settings section' }).selectOption('appearance');
    const motion = page.getByRole('switch', { name: 'Reduce motion' });
    await motion.press('Space');
    await expect(motion).toBeChecked();
    await expect(motion).toHaveCSS('outline-color', line);
    await expect(motion).toHaveCSS('height', '44px');
    const track = await motion.evaluate((control) => {
      const style = getComputedStyle(control, '::before');
      return [style.backgroundColor, style.borderTopColor];
    });
    expect(track).toEqual([fill, line]);
  });
}
