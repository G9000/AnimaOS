import { expect, test } from '@playwright/test';
import { installConsoleFixture } from './fixtures/api';
import { createState, session } from './fixtures/state';

test('browser controls open only on request and fit a narrow chat', async ({
  page,
}) => {
  const state = createState();
  const chat = { ...session('chat:browser', 'Browser access'), mainChat: true };
  state.sessions = [chat];
  state.messages[chat.id] = [];
  await installConsoleFixture(page, state, { chatSuite: {} });
  let reads = 0;
  await page.route('**/browser-policies', (route) => {
    reads++;
    return route.fulfill({ json: { policies: [] } });
  });
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto('/');
  const add = page.getByRole('button', { name: 'Add', exact: true });
  await add.click();
  const browser = page.getByRole('menuitem', { name: 'Use a browser' });
  await expect(browser).toBeVisible();
  expect(reads).toBe(0);
  await browser.click();
  const summary = page.getByText('Browser task', { exact: true });
  await expect(summary).toBeFocused();
  await expect(page.getByLabel('Browser policy for next message')).toHaveValue(
    '',
  );
  await expect(page.getByText('Websites and sign-in')).toBeVisible();
  expect(reads).toBe(1);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375);
  await summary.press('Enter');
  await expect(summary).toHaveCount(0);
  await expect(add).toBeVisible();

  const draft = page.getByRole('textbox', { name: /^Message / });
  await draft.fill('/browser');
  await expect(
    page.getByRole('option', { name: /Use a browser/ }),
  ).toBeVisible();
  await draft.press('Enter');
  await expect(summary).toBeFocused();
  await expect(draft).toHaveValue('');
  await expect.poll(() => reads).toBe(2);
});
