import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentSummary } from '@animaos/sdk';
import { expect, type Page } from '@playwright/test';
import { digest, type Installation as App } from './install';

export type Files = Record<string, string>;

export async function readOwner(app: App) {
  const { agents } = await app.read<{ agents: AgentSummary[] }>(
    '/api/agents?view=summary',
  );
  const matches = agents.filter((agent) => agent.state.config.name === 'Nova');
  expect(matches).toHaveLength(1);
  return matches[0].state;
}

export async function setup(page: Page, app: App, model: string) {
  await page.goto(app.launch).catch(() => {
    throw new Error('Owner console could not open');
  });
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true });
  await button('Set up Anima').click();
  await page.getByLabel('Model', { exact: true }).selectOption('__custom__');
  await page.getByLabel('Custom model').fill(model);
  await button('Continue').click();
  await page.getByRole('textbox', { name: 'Agent name' }).fill('Nova');
  await button('Continue').click();
  await button('Continue').click();
  await button("Skip, I'll type").click();
  await expect(page).toHaveURL(/#\/s\//);
  await expect(
    page.getByRole('textbox', { name: 'Message Nova' }),
  ).toBeVisible();
}

export async function snapshot(root: string, prefix = '', files: Files = {}) {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const name = prefix + entry.name;
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      files[name + '/'] = 'directory';
      await snapshot(path, name + '/', files);
    } else {
      expect(entry.isFile()).toBe(true);
      files[name] = digest(await readFile(path));
    }
  }
  return files;
}
