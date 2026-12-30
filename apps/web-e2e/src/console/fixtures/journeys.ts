import { expect, type Locator, type Page } from '@playwright/test';
import type { Run } from '@animaos/sdk';
import { installConsoleFixture } from './api';
import { createState } from './state';

export async function openConsole(page: Page, state = createState()) {
  // Daily chat resolves the agent's persistent main conversation before send.
  const fixture = await installConsoleFixture(page, state, { chatSuite: {} });
  await page.goto('/');
  await expect(page.getByPlaceholder('Message Anima…')).toBeEditable();
  await fixture.waitForStream();
  return fixture;
}
export async function send(
  page: Page,
  fixture: Awaited<ReturnType<typeof installConsoleFixture>>,
  text = 'Plan my day',
) {
  await page.getByPlaceholder('Message Anima…').fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => fixture.state.runs.length).toBe(1);
  const run = fixture.state.runs[0];
  expect(run.status).toBe('queued');
  await expect(page.locator('.chat-turn.is-user').last()).toContainText(text);
  await expect(page.getByPlaceholder('Message Anima…')).toHaveValue('');
  fixture.start(run);
  await fixture.emit({ type: 'run.started', ...about(run), run });
  return run;
}
export function about(run: Run) {
  return {
    agentId: run.agentId,
    sessionId: run.sessionId,
    runId: run.id,
    seq: 0,
    at: 12,
  };
}

/** Goes somewhere through the agent's menu in the top bar. */
export async function pickFromMenu(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: /, menu$/ }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}

export async function openChatUsage(page: Page) {
  await page.getByRole('button', { name: 'Chat options' }).click();
  const options = page.getByRole('group', { name: 'Chat options' });
  await options.getByRole('button', { name: 'Usage', exact: true }).click();
  const details = options.getByRole('region', { name: 'Token usage details' });
  await expect(details).toBeVisible();
  await expect(options).toBeInViewport({ ratio: 1 });
  expect(await options.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  return details;
}

/** A Settings row by its title, opened as a click on it does. */
export async function openRow(
  scope: Page | Locator,
  title: string,
): Promise<Locator> {
  const text = `:text-is(${JSON.stringify(title)})`;
  const row = scope.locator(
    `.sk-more > details:has(> summary .sk-row-title${text}, > summary .sk-row-title ${text})`,
  );
  await expect(row).toHaveCount(1);
  if (!(await row.evaluate((item) => (item as HTMLDetailsElement).open)))
    await row.locator('> summary').click();
  await expect(row).toHaveAttribute('open', '');
  return row;
}
