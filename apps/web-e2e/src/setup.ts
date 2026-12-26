import { expect, type Page } from '@playwright/test';

/** The steps of companion setup, in the order the console asks for them. */
export async function startSetup(page: Page) {
  await expect(
    page.getByRole('heading', { name: "I'm at your command" }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Set up Anima' }).click();
  await expect(
    page.getByRole('heading', { name: 'Choose a model' }),
  ).toBeVisible();
}

export async function continueSetup(page: Page, heading: string) {
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByRole('heading', { name: heading })).toBeVisible();
}
