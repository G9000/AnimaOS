import { expect, test } from '@playwright/test';
import { installConsoleFixture } from './fixtures/api';

test('mobile model settings keep the first control next to its description', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const origin = 'https://anima-console.test';
  await installConsoleFixture(page, undefined, { origin });
  await page.goto(origin + '/#/model');

  const heading = page.getByRole('heading', { name: 'Main model', exact: true });
  const section = page.locator('section.sk-section').filter({ has: heading });
  await expect(section.locator('.settings-model-summary')).toBeVisible();
  const gap = await section.evaluate((element) => {
    const description = element.querySelector('.sk-section-desc')!;
    const summary = element.querySelector('.settings-model-summary')!;
    return summary.getBoundingClientRect().top - description.getBoundingClientRect().bottom;
  });
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThan(24);
});
