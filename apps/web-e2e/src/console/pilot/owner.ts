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

export async function setup(
  page: Page,
  app: App,
  model: string,
  build: 'current' | 'upgrade-source' = 'current',
) {
  await page.goto(app.launch).catch(() => {
    throw new Error('Owner console could not open');
  });
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true });
  await button('Set up Anima').click();
  const choose = button('Choose model');
  const select = page.getByLabel('Model', { exact: true });
  if (build === 'upgrade-source')
    await expect(choose.or(select).first()).toBeVisible();
  const legacy = build === 'upgrade-source' && !(await choose.isVisible());
  if (!legacy) await choose.click();
  await select.selectOption('__custom__');
  await page.getByLabel('Custom model').fill(model);
  if (legacy) {
    await button('Continue').click();
    await page.getByRole('textbox', { name: 'Agent name' }).fill('Anima');
    await button('Continue').click();
    await button('Continue').click();
    await button("Skip, I'll type").click();
  } else {
    await button('Create workspace').click();
  }
  await expect(page).toHaveURL(/#\/s\//);
  await expect(
    page.getByRole('textbox', { name: 'Message Anima' }),
  ).toBeVisible();
  if (legacy) return 'legacy' as const;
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
  return 'current' as const;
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
