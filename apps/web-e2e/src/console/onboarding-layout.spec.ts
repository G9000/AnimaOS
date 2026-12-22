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
  const next = page.getByRole('button', { name: 'Continue', exact: true });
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

  await page.setViewportSize({ width: 901, height: 540 });
  await page.getByLabel('Model', { exact: true }).selectOption('__custom__');
  const customModel = page.getByLabel('Custom model');
  await customModel.fill('local-model');
  await expect(customModel).toHaveCSS('background-color', 'rgb(33, 25, 32)');
  await expect(customModel).toHaveCSS(
    'box-shadow',
    /rgb\(251, 134, 190\) 0px -2px/,
  );
  await expect(art).toBeInViewport({ ratio: 0.99 });
  await next.click();
  await page.getByLabel('Your name').fill('W'.repeat(80));
  await page.getByLabel('Agent name').fill('M'.repeat(80));
  await expect(art).toBeInViewport({ ratio: 0.99 });
  await expect(page.locator('.ob-preview')).toBeInViewport({ ratio: 0.99 });

  await page.setViewportSize({ width: 1024, height: 781 });
  await next.click();
  await expect(art).toBeInViewport({ ratio: 0.99 });
  const strict = page.getByRole('radio', { name: /Before every change/ });
  await expect(strict).toBeInViewport();
  await page.getByText('Before every change', { exact: true }).click();
  await expect(strict).toBeChecked();
  await page.setViewportSize({ width: 360, height: 640 });
  await expect(
    page.locator('.onboarding__panel').getByRole('radio', {
      name: /Before every change/,
    }),
  ).toBeChecked();
  await next.click();
  await expect(
    page.getByRole('button', { name: "Skip, I'll type" }),
  ).toBeInViewport({ ratio: 1 });
  await expect(art).toBeInViewport({ ratio: 0.99 });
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
  const folder = page.getByRole('textbox', { name: 'Home folder' });
  await folder.fill('/workspace/' + 'project'.repeat(12));
  await page.keyboard.press('Enter');
  const preview = page.getByRole('heading', { name: 'Resume your workspace' });
  await expect(preview).toBeFocused();
  await expect(preview).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Tab');
  await expect(button('Resume workspace')).toBeFocused();
  await expect(button('Resume workspace')).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Tab');
  await expect(button('Choose another folder')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(folder).toBeFocused();
  await expect(preview).toHaveCount(0);
  expect(fixture.state.agents).toHaveLength(0);
  fixture.assertClean();
});
