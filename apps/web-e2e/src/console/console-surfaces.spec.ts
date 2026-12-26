import { expect, test } from '@playwright/test';
import { installConsoleFixture } from './fixtures/api';
import { AGENT, createState, session } from './fixtures/state';
import { openRow, pickFromMenu } from './fixtures/journeys';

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
  await expect(page.getByRole('button', { name: 'Choose model' })).toHaveCSS(
    'border-radius',
    '3px',
  );
  fixture.assertClean();
});

test('the empty chat greets its owner and marks focus with a neutral border when typing', async ({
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
  await expect(page.locator('.composer-bar')).toHaveCSS(
    'border-top-color',
    'rgb(168, 167, 177)',
  );
  fixture.assertClean();
});

test('Memory reads as one page and keeps the chosen filter across widths', async ({
  page,
}) => {
  await installConsoleFixture(page, createState(), { chatSuite: {} });
  const empty = { used: 0, limit: 1024, entries: [] };
  await page.route('**/api/agents/*/core-memory', (route) =>
    route.fulfill({ json: { user: empty, notes: empty } }),
  );
  const memory = (id: string, type: string, content: string) => ({
    id,
    agentId: AGENT,
    agentName: 'Anima',
    type,
    content,
    importance: 0.5,
    createdAt: Date.now(),
    tags: [],
    scope: 'shared',
  });
  await page.route('**/api/memories/**', (route) => {
    const kind = new URL(route.request().url()).pathname.split('/').at(-1)!;
    return route.fulfill({
      json:
        kind === 'recent'
          ? {
              memories: [
                memory('m1', 'fact', 'The workshop is on Tuesday.'),
                memory('m2', 'task_result', 'The brief was sent.'),
              ],
            }
          : { [kind]: [] },
    });
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await pickFromMenu(page, 'Memory');
  await expect(page).toHaveURL(/#\/memory$/);
  const current = page.locator('.settings-nav [aria-current="page"]');
  await expect(current).toHaveAccessibleName('Memory');
  await expect(page.getByRole('region', { name: 'About you' })).toBeVisible();
  await expect(page.getByText('The brief was sent.')).toBeVisible();
  const type = page.getByRole('combobox', { name: 'Filter memories by type' });
  const sort = page.getByRole('combobox', { name: 'Sort memories' });
  await type.selectOption({ label: 'Fact' });
  await expect(page.getByText('The brief was sent.')).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 650 });
  await expect(type).toHaveValue('fact');
  for (const control of [type, sort]) {
    await control.scrollIntoViewIfNeeded();
    await expect(control).toBeInViewport({ ratio: 1 });
  }
  await expect(page.getByText('The workshop is on Tuesday.')).toBeVisible();
});

for (const [theme, customAccent, fill] of [
  ['dark', '#000000', 'rgb(0, 0, 0)'],
  ['light', '#efe044', 'rgb(239, 224, 68)'],
] as const) {
  test(`a low-contrast ${theme} accent keeps the chosen fill and a visible outline`, async ({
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
    const line = await send.evaluate(
      (button) => getComputedStyle(button).borderTopColor,
    );
    expect(line).not.toBe(fill);
    await expect(send).toHaveCSS('height', '44px');
    await expect(send).toBeInViewport({ ratio: 1 });

    await pickFromMenu(page, 'Settings');
    await page.getByRole('button', { name: /^You and Anima/ }).click();
    await openRow(page, 'More about the chat');
    const motion = page.getByRole('switch', { name: 'Keep the orb still' });
    await motion.press('Space');
    await expect(motion).toBeChecked();
    await expect(motion).toHaveCSS('outline-color', line);
    await expect(motion).toHaveCSS('height', '44px');
    // The track fades to its checked colours.
    await expect
      .poll(() =>
        motion.evaluate((control) => {
          const style = getComputedStyle(control, '::before');
          return [style.backgroundColor, style.borderTopColor];
        }),
      )
      .toEqual([fill, line]);
  });
}
