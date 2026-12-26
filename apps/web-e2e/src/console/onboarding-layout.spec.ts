import { expect, test } from '@playwright/test';
import { installConsoleFixture } from './fixtures/api';
import { createState } from './fixtures/state';

test('the Phosphor artwork fits beside setup and below the welcome on phones', async ({
  page,
}) => {
  const origin = 'https://anima-console.test';
  const fixture = await installConsoleFixture(page, createState(true), {
    chatSuite: {},
    origin,
  });
  await page.goto(origin);
  const art = page.locator('.onboarding__scene > .ob-art');
  await expect(art).toHaveCount(1);
  await expect(art).toBeInViewport({ ratio: 0.99 });

  for (const viewport of [
    { width: 320, height: 568 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(art).toBeInViewport({ ratio: 0.99 });
    const footer = await page.locator('.onboarding__footer').boundingBox();
    expect((await art.boundingBox())!.y).toBeGreaterThanOrEqual(
      footer!.y + footer!.height,
    );
    await expect(
      page.getByRole('button', { name: 'Open workspace' }),
    ).toBeInViewport({ ratio: 1 });
  }
  await page.getByRole('button', { name: 'Set up Anima' }).click();
  const next = page.getByRole('button', { name: 'Choose model', exact: true });
  await expect(next).toBeInViewport({ ratio: 1 });

  // Phones keep a small orb beside the name; the picture returns with room.
  await expect(art).toBeHidden();
  await expect(page.locator('.ob-emblem')).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 1024, height: 781 });
  await expect(art).toBeInViewport({ ratio: 0.99 });
  const folder = page.getByLabel('Workspace folder');
  await folder.fill('/workspace/' + 'project'.repeat(12));
  await expect(art).toBeInViewport({ ratio: 0.99 });
  await page.getByRole('button', { name: /^Permissions/ }).click();
  const readOnly = page.getByRole('radio', { name: /Read only/ });
  await page.getByText('Read only', { exact: true }).click();
  await expect(readOnly).toBeChecked();
  await page.setViewportSize({ width: 360, height: 640 });
  await expect(readOnly).toBeChecked();
  await expect(next).toBeInViewport({ ratio: 1 });
  await next.click();

  await page.setViewportSize({ width: 901, height: 540 });
  await expect(art).toBeInViewport({ ratio: 0.99 });
  await page.getByText('Use an API key', { exact: true }).click();
  await page.getByLabel('Model', { exact: true }).selectOption('__custom__');
  const customModel = page.getByLabel('Custom model', { exact: true });
  await customModel.fill('local-model');
  await expect(customModel).toHaveCSS('background-color', 'rgb(33, 25, 32)');
  await expect(customModel).toHaveCSS(
    'box-shadow',
    /rgb\(251, 134, 190\) 0px -2px/,
  );
  fixture.assertClean();
});

test('a failed model test stays in view on a phone and creates nothing', async ({
  page,
}) => {
  const fixture = await installConsoleFixture(page, createState(true));
  const message = 'Anima could not reach Ollama. Check that it is running.';
  let answer = () => {};
  await page.route('**/api/providers/*/test', async (route) => {
    await new Promise<void>((resolve) => (answer = resolve));
    await route.fulfill({
      json: { ok: false, latencyMs: 9, reason: 'unreachable', message },
    });
  });
  await page.setViewportSize({ width: 390, height: 640 });
  await page.goto('/');
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true });
  await button('Set up Anima').click();
  await button('Choose model').click();
  await page.getByText('Run locally', { exact: true }).click();
  const model = page.getByLabel('Model', { exact: true });
  await model.selectOption({ label: 'Ollama · gemma3:4b' });
  await button('Create workspace').click();
  await expect(button('Cancel')).toBeFocused();
  await expect(page.getByText(/^Asking gemma3:4b to reply/)).toBeInViewport({
    ratio: 1,
  });
  answer();
  await expect(page.getByRole('alert')).toHaveText(message);
  await expect(page.getByRole('alert')).toBeInViewport({ ratio: 1 });
  await expect(model).toBeInViewport({ ratio: 1 });
  await expect(model.locator('option:checked')).toHaveText(
    'Ollama · gemma3:4b',
  );
  await expect(button('Try again')).toBeInViewport({ ratio: 1 });
  expect(fixture.state.agents).toHaveLength(0);
  fixture.assertClean();
});

test('the saved workspace and its actions stay reachable by keyboard on a phone', async ({
  page,
}) => {
  const fixture = await installConsoleFixture(page, createState(true));
  await page.route('**/api/workspace/inspect?*', (route) =>
    route.fulfill({
      json: {
        found: true,
        companyName: 'Studio',
        agents: [{ name: 'Ari', provider: 'openai', model: 'local-model' }],
        providerAvailable: false,
      },
    }),
  );
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/');
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true });
  await button('Open workspace').click();
  const folder = page.getByRole('textbox', { name: 'Workspace folder' });
  await folder.fill('/workspace/' + 'project'.repeat(12));
  await page.keyboard.press('Enter');
  const preview = page.getByRole('heading', { name: 'Studio' });
  await expect(preview).toBeFocused();
  await expect(preview).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Tab');
  await expect(button('Back')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(button('Resume workspace')).toBeFocused();
  await expect(button('Resume workspace')).toBeInViewport({ ratio: 1 });
  // Another folder drops the preview.
  await folder.fill('/workspace/other');
  await expect(preview).toHaveCount(0);
  await expect(button('Resume workspace')).toHaveCount(0);
  expect(fixture.state.agents).toHaveLength(0);
  fixture.assertClean();
});
