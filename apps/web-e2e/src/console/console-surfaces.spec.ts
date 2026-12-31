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

test('mobile history keeps all actions visible and Escape dismisses one layer at a time', async ({
  page,
}) => {
  const state = createState();
  state.sessions = [
    { ...session('chat:notes', 'Trip notes'), messageCount: 1 },
  ];
  const fixture = await installConsoleFixture(page, state, { chatSuite: {} });
  await page.setViewportSize({ width: 320, height: 480 });
  await page.goto('/');
  await pickFromMenu(page, 'See all chats');
  const history = page.getByRole('navigation', { name: 'Sessions' });
  const search = history.getByRole('searchbox', { name: 'Search sessions' });
  await search.fill('Trip');
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(search).not.toHaveAttribute('aria-busy', 'true');
  await search.press('ArrowDown');
  await expect(
    history.getByRole('button', { name: 'Trip notes', exact: true }),
  ).toBeFocused();
  const actions = history.getByRole('button', {
    name: 'Actions for Trip notes',
  });
  await page.keyboard.press('Tab');
  await expect(actions).toBeFocused();
  await actions.press('Enter');
  const menu = history.getByRole('menu');
  await expect(menu).toBeInViewport({ ratio: 1 });
  const rename = history.getByRole('menuitem', { name: 'Rename' });
  await expect(rename).toBeInViewport({ ratio: 1 });
  await rename.click();
  const editor = history.getByRole('textbox', { name: 'Rename Trip notes' });
  await editor.fill('Unsaved changes');
  await editor.press('Escape');
  await expect(actions).toBeFocused();
  await actions.press('Enter');
  await history.getByRole('menuitem', { name: 'Move to project' }).click();
  const move = page.getByRole('dialog', { name: 'Move chat to project' });
  await expect(
    move.getByRole('button', { name: 'Open projects' }),
  ).toBeInViewport();
  await expect(move.getByRole('combobox')).toHaveCount(0);
  await expect(move).not.toContainText(/pins/i);
  await page.keyboard.press('Escape');
  await expect(move).toBeHidden();
  await expect(actions).toBeFocused();
  await page.setViewportSize({ width: 568, height: 320 });
  await actions.press('Enter');
  await expect(menu).toBeInViewport({ ratio: 1 });
  await history.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await expect(history.getByRole('menuitem', { name: 'Cancel' })).toBeFocused();
  const remove = history.getByRole('menuitem', { name: 'Delete chat' });
  await expect(remove).toHaveAccessibleDescription(/memories are kept/i);
  await expect(remove).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expect(actions).toBeFocused();
  await actions.press('Escape');
  await expect(history).toBeHidden();
  await expect(page.getByRole('button', { name: 'Anima, menu' })).toBeFocused();
  fixture.assertClean();
});

test('chat options keep renaming separate and preview which project changes', async ({
  page,
}) => {
  const state = createState();
  const chat = {
    ...session(
      'chat:notes',
      'Trip notes for the upcoming research presentation',
    ),
    messageCount: 1,
  };
  state.sessions = [chat];
  const fixture = await installConsoleFixture(page, state, { chatSuite: {} });
  await page.setViewportSize({ width: 320, height: 550 });
  await page.goto('/#/s/' + encodeURIComponent(chat.id));
  const trigger = page.getByRole('button', { name: 'Chat options' });
  const options = page.getByRole('group', { name: 'Chat options' });
  await trigger.click();
  await options.getByRole('button', { name: 'Rename' }).click();
  const title = options.getByRole('textbox', { name: 'Chat title' });
  await expect(title).toBeFocused();
  await expect(title).toHaveJSProperty('scrollLeft', 0);
  await expect(options.getByRole('button', { name: 'Archive' })).toHaveCount(0);
  await title.press('T');
  await expect(title).toHaveValue('T');
  await title.press('Escape');
  const move = options.getByRole('button', { name: 'Move to project' });
  await move.click();
  const dialog = page.getByRole('dialog', { name: 'Move chat to project' });
  await dialog.getByRole('button', { name: 'Open projects' }).click();
  await expect(page).toHaveURL(/#\/projects$/);
  await expect(dialog).toBeHidden();

  const destination = {
    id: 'project_trip',
    title: 'Itinerary'.repeat(12),
    revision: 7,
  };
  await page.route('**/api/projects?**', (route) =>
    route.fulfill({ json: { projects: [destination] } }),
  );
  await page.goBack();
  await trigger.click();
  await move.click();
  const project = dialog.getByRole('combobox', { name: 'Project' });
  await expect(project).toBeFocused();
  const submit = dialog.getByRole('button', { name: 'Move chat' });
  await expect(submit).toBeDisabled();
  await project.selectOption(destination.id);
  await expect(dialog).not.toContainText(/pins/i);
  await expect(submit).toBeInViewport({ ratio: 1 });
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
    0,
  );
  const requests: unknown[] = [];
  await page.route('**/sessions/*/project', (route) => {
    requests.push(route.request().postDataJSON());
    Object.assign(chat, {
      projectId: destination.id,
      projectBindingRevision: 1,
    });
    return route.fulfill({ json: { session: chat } });
  });
  await submit.click();
  await expect(dialog).toBeHidden();
  expect(requests).toEqual([
    {
      projectId: destination.id,
      expectedBindingRevision: 0,
      expectedProjectRevision: 7,
    },
  ]);
  await trigger.click();
  await move.click();
  await expect(dialog).toContainText(/pins/i);
  await expect(submit).toBeDisabled();
  await project.selectOption('');
  await expect(submit).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  expect(requests).toHaveLength(1);
  fixture.assertClean();
});

test('workspace search opens the selected memory and leaves the chat draft alone', async ({
  page,
}) => {
  const fixture = await installConsoleFixture(page, createState(), {
    chatSuite: {},
  });
  await page.route('**/api/agents/*/message-search?*', (route) =>
    route.fulfill({ json: { results: [], hasMore: false } }),
  );
  const results = ['Workshop supplies', 'Workshop location'].map(
    (content, index) => ({
      id: 'm' + index,
      agentId: AGENT,
      agentName: 'Anima',
      type: 'fact',
      content,
      createdAt: Date.now(),
      scope: 'shared',
      score: 1 - index / 10,
      importance: 0.4,
      tags: [],
    }),
  );
  await page.route('**/api/memories/search?*', (route) =>
    route.fulfill({ json: { results } }),
  );
  await page.setViewportSize({ width: 320, height: 610 });
  await page.goto('/');
  const draft = page.locator('[data-workspace-composer]');
  await draft.fill('Finish this later');
  for (const index of [1, 0]) {
    await page.keyboard.press('Control+k');
    const query = page.getByRole('combobox', { name: 'Search commands' });
    await query.fill('workshop');
    const result = page.getByRole('option', {
      name: new RegExp(results[index].content),
    });
    await expect(result).toBeVisible();
    await result.click();
    await expect(page).toHaveURL(/#\/memory$/);
    await expect(
      page.getByRole('searchbox', { name: 'Find a memory' }),
    ).toHaveValue('workshop');
    const summary = page
      .locator('.memory-page summary')
      .filter({ hasText: results[index].content });
    await expect(summary).toBeFocused();
    await expect(summary).toBeInViewport({ ratio: 1 });
    await expect(summary.locator('..')).toHaveAttribute('open', '');
  }
  await page.getByRole('button', { name: 'Close settings' }).click();
  await expect(draft).toHaveValue('Finish this later');
  await pickFromMenu(page, 'Memory');
  await expect(
    page.getByRole('searchbox', { name: 'Find a memory' }),
  ).toHaveValue('');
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
    await page.getByRole('tab', { name: 'Look' }).click();
    await openRow(page, 'More about the chat');
    const motion = page.getByRole('switch', { name: 'Keep characters still' });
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
