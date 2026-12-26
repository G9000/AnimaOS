import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentSummary, Session } from '@animaos/sdk';
import { expect, type Page } from '@playwright/test';
import { digest, type Installation as App } from './install';

export type Files = Record<string, string>;

export async function readOwner(app: App) {
  const { agents } = await app.read<{ agents: AgentSummary[] }>(
    '/api/agents?view=summary',
  );
  const matches = agents.filter((agent) => agent.state.config.name === 'Anima');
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
  await button('Choose model').click();
  await page.getByLabel('Model', { exact: true }).selectOption('__custom__');
  await page.getByLabel('Custom model').fill(model);
  await button('Create workspace').click();
  await expect(page).toHaveURL(/#\/s\//);
  await expect(
    page.getByRole('textbox', { name: 'Message Anima' }),
  ).toBeVisible();
  // The agent speaks first. Tasks start once its greeting is in.
  const { id } = await readOwner(app);
  await expect
    .poll(
      async () => {
        const { sessions } = await app.read<{ sessions: Session[] }>(
          '/api/agents/' + encodeURIComponent(id) + '/sessions',
        );
        const main = sessions.find((session) => session.mainChat);
        return main?.activeRuns === 0 && main.messageCount > 0;
      },
      { timeout: 120_000, message: 'The greeting did not arrive' },
    )
    .toBe(true);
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
