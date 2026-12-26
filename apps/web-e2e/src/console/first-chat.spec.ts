import { expect, test, type Page } from '@playwright/test';
import type { Run, SupervisorStatusJson } from '@animaos/sdk';
import {
  installConsoleFixture,
  type ConsoleFixtureController,
} from './fixtures/api';
import { about, openRow, send } from './fixtures/journeys';
import { AGENT, createState } from './fixtures/state';

// Setup needs a secure origin, as in the onboarding journeys.
const origin = 'https://anima-console.test';
const HELLO =
  'Hi, I’m Anima. It’s good to meet you. What should I call you, and what would you like a hand with first?';
const WELCOME = `/api/agents/${AGENT}/welcome`;

const app: SupervisorStatusJson = {
  version: '0.9.1',
  state: { kind: 'running' },
  serverUrl: 'http://127.0.0.1:8787',
  workspace: '/workspace',
  workspaceProblem: null,
  dataDir: '/data',
  autostart: false,
  connectors: 0,
  pending: null,
  update: { available: null, lastError: null },
};

const offers = (page: Page) =>
  page.getByRole('list', { name: 'Optional next steps' });
const working = (page: Page) =>
  page.getByRole('region', { name: 'Anima is replying' });
const starters = (page: Page) =>
  page.getByRole('group', { name: 'Conversation starters' });
const asks = (fixture: ConsoleFixtureController) =>
  fixture.calls.filter((call) => call.path === WELCOME).length;

/** Leaves setup with a new agent through its own steps. */
async function finishSetup(page: Page) {
  await page.getByRole('button', { name: 'Set up Anima' }).click();
  await page.getByRole('button', { name: 'Choose model' }).click();
  await page.getByRole('button', { name: 'Create workspace' }).click();
}

async function newOwner(page: Page) {
  const state = createState(true);
  state.greets = true;
  state.system = { ...app };
  const fixture = await installConsoleFixture(page, state, {
    chatSuite: {},
    origin,
  });
  await page.goto(origin);
  return fixture;
}

async function greet(fixture: ConsoleFixtureController): Promise<Run> {
  await expect.poll(() => fixture.state.runs.length).toBe(1);
  await fixture.waitForStream();
  const run = fixture.state.runs[0];
  fixture.start(run);
  await fixture.emit({ type: 'run.started', ...about(run), run });
  return run;
}

async function finishGreeting(fixture: ConsoleFixtureController, run: Run) {
  fixture.finish(run, HELLO);
  await fixture.emit({ type: 'run.completed', ...about(run), run });
}

for (const [size, width, height] of [
  ['desktop', 1280, 900],
  ['phone', 390, 844],
] as const)
  test(`setup ends in a chat where the agent speaks first (${size})`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height });
    const fixture = await newOwner(page);
    await finishSetup(page);

    const run = await greet(fixture);
    await expect(working(page)).toBeVisible();
    await expect(starters(page)).toHaveCount(0);
    await expect(page.locator('.chat-greeting')).toHaveCount(0);
    await expect(page.locator('.chat-turn.is-user')).toHaveCount(0);
    await expect(page.getByPlaceholder('Message Anima…')).toBeEditable();
    await page.screenshot({ path: testInfo.outputPath('writing.png') });

    await finishGreeting(fixture, run);
    await expect(page.getByText(HELLO)).toBeVisible();
    await expect(page.getByText('Anima replied.')).toBeAttached();
    await expect(offers(page).getByRole('listitem')).toHaveCount(3);
    await expect(page.locator('.chat-turn.is-user')).toHaveCount(0);
    await expect(starters(page)).toHaveCount(0);
    await expect(offers(page).getByRole('listitem').last()).toBeInViewport({
      ratio: 1,
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    for (const button of await offers(page).getByRole('button').all()) {
      const box = (await button.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
    await page.waitForTimeout(400);
    await page.screenshot({ path: testInfo.outputPath('greeting.png') });
    expect(asks(fixture)).toBe(1);
    fixture.assertClean();
  });

test('a reload while the agent greets keeps the one greeting', async ({
  page,
}) => {
  const fixture = await newOwner(page);
  await finishSetup(page);
  const run = await greet(fixture);
  await expect(working(page)).toBeVisible();
  fixture.setSnapshot([
    { run, stepId: null, text: '', textOffset: 0, tools: [] },
  ]);
  await page.reload();
  await expect(working(page)).toBeVisible();
  await expect(starters(page)).toHaveCount(0);
  await finishGreeting(fixture, run);
  await expect(page.getByText(HELLO)).toHaveCount(1);
  await expect(offers(page)).toBeVisible();
  await page.reload();
  await expect(page.getByText(HELLO)).toHaveCount(1);
  await expect(offers(page)).toBeVisible();
  expect(asks(fixture)).toBe(1);
});

test('each offer acts, says what happened and stays away afterwards', async ({
  page,
}, testInfo) => {
  const fixture = await newOwner(page);
  await finishSetup(page);
  await finishGreeting(fixture, await greet(fixture));

  const autostart = '/api/system/autostart';
  fixture.expectHttpRefusal(autostart);
  fixture.failNext('PUT', autostart, 500, {
    error: 'Windows refused the login item.',
  });
  const turnOn = page.getByRole('button', { name: 'Turn on start at login' });
  await turnOn.click();
  await expect(offers(page).getByRole('alert')).toHaveText(
    'Windows refused the login item.',
  );
  await page.screenshot({ path: testInfo.outputPath('refused.png') });
  await turnOn.click();
  await expect(
    page.getByRole('button', { name: 'On: start at login' }),
  ).toBeVisible();
  await expect(offers(page).getByRole('alert')).toHaveCount(0);
  expect(fixture.state.system?.autostart).toBe(true);
  await page.waitForTimeout(300);
  await page.screenshot({ path: testInfo.outputPath('turned-on.png') });

  await page.getByRole('button', { name: 'Set up Telegram' }).click();
  await expect(page).toHaveURL(/#\/connections\/telegram$/);
  await expect(page.locator('#settings-telegram')).toBeInViewport();
  await page.getByRole('button', { name: 'Close settings' }).click();

  // By keyboard: dismissing moves on to the next offer's action.
  await page
    .getByRole('button', { name: 'Dismiss Reach me on Telegram' })
    .focus();
  await page.keyboard.press('Enter');
  const profile = page.getByRole('button', { name: 'Open profile settings' });
  await expect(profile).toBeFocused();
  await page.reload();
  await expect(offers(page).getByRole('listitem')).toHaveCount(1);
  await profile.click();
  await expect(page).toHaveURL(/#\/you$/);
  await page.getByRole('button', { name: 'Close settings' }).click();
  await expect(page.getByText(HELLO)).toBeVisible();
  await expect(offers(page)).toHaveCount(0);
});

test('an older daemon leaves the ordinary empty chat', async ({ page }) => {
  const fixture = await newOwner(page);
  fixture.expectHttpRefusal(WELCOME);
  fixture.setRouteFailure('POST', WELCOME, 404);
  await finishSetup(page);
  await expect(starters(page)).toBeVisible();
  await expect(page.locator('.chat-greeting')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(offers(page)).toHaveCount(0);
  await page.reload();
  await expect(starters(page)).toBeVisible();
  expect(asks(fixture)).toBe(1);
});

test('a failed greeting leaves the ordinary empty chat', async ({ page }) => {
  const fixture = await newOwner(page);
  await finishSetup(page);
  const run = await greet(fixture);
  Object.assign(run, {
    status: 'failed',
    finishedAtMs: 30,
    error: { code: 'model_error', message: 'The model did not answer' },
  });
  fixture.state.sessions[0].activeRuns = 0;
  await fixture.emit({ type: 'run.failed', ...about(run), run });
  await expect(starters(page)).toBeVisible();
  await expect(page.getByText('The model did not answer')).toHaveCount(0);
  await expect(page.locator('.chat-turn')).toHaveCount(0);
  expect(asks(fixture)).toBe(1);
  fixture.assertClean();
});

test('an owner who already has an agent is offered nothing', async ({
  page,
}) => {
  const state = createState();
  state.system = { ...app };
  const fixture = await installConsoleFixture(page, state, { chatSuite: {} });
  await page.goto('/');
  await expect(page.getByPlaceholder('Message Anima…')).toBeEditable();
  await fixture.waitForStream();
  await expect(starters(page)).toBeVisible();
  const run = await send(page, fixture);
  fixture.finish(run, 'Here is a plan.');
  await fixture.emit({ type: 'run.completed', ...about(run), run });
  await expect(page.getByText('Here is a plan.')).toBeVisible();
  await expect(offers(page)).toHaveCount(0);
  expect(asks(fixture)).toBe(0);
  fixture.assertClean();
});

for (const [size, width, height] of [
  ['desktop', 1280, 900],
  ['phone', 390, 844],
] as const)
  test(`Settings turns start at login on and off (${size})`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height });
    const state = createState();
    state.system = { ...app };
    const fixture = await installConsoleFixture(page, state, {
      chatSuite: {},
    });
    await page.goto('/#/system');
    const row = await openRow(page, 'The Anima app');
    const toggle = row.getByRole('switch', { name: 'Start at login' });
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expect.poll(() => fixture.state.system?.autostart).toBe(true);
    await expect(toggle).toBeChecked();
    await expect(toggle).toBeEnabled();
    await row.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await page.screenshot({ path: testInfo.outputPath('switch.png') });
    await toggle.focus();
    await page.keyboard.press('Space');
    await expect.poll(() => fixture.state.system?.autostart).toBe(false);
    await expect(toggle).not.toBeChecked();
  });
