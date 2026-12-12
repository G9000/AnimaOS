import { expect, type Page } from '@playwright/test';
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
