import { expect, type Page } from '@playwright/test';

/** Opens setup from the welcome screen, at its first step: the folder. */
export async function startSetup(page: Page) {
  await expect(
    page.getByRole('heading', { name: "I'm at your command" }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Set up Anima' }).click();
  await expect(
    page.getByRole('heading', { name: 'Where should I work?' }),
  ).toBeVisible();
}

/** Goes on to the second and last step. */
export async function chooseModel(page: Page) {
  await page.getByRole('button', { name: 'Choose model', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Choose a model' }),
  ).toBeVisible();
}
