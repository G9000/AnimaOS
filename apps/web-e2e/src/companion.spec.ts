import { expect, test } from '@playwright/test';
import { installConsoleFixture } from './console/fixtures/api';
import { createState } from './console/fixtures/state';
import { about, openConsole, pickFromMenu, send } from './console/fixtures/journeys';

for (const viewport of [
  { width: 1280, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`companion session chat and settings at ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const fixture = await openConsole(page),
      run = await send(page, fixture);
    fixture.finish(run, 'What matters most today?');
    await fixture.emit({ type: 'run.completed', ...about(run), run });
    await expect(
      page.getByText('What matters most today?', { exact: true }),
    ).toBeVisible();
    await pickFromMenu(page, 'Settings');
    const settings = page.getByRole('region', { name: 'Settings', exact: true });
    await expect(settings).toBeVisible();
    // A phone starts from the list of pages.
    if (viewport.width < 768)
      await settings.getByRole('button', { name: /^You and Anima/ }).click();
    await expect(settings.getByRole('heading', { name: 'You and Anima', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Close settings' }).click();
    await expect(page.getByText('What matters most today?', { exact: true })).toBeInViewport();
    fixture.assertClean();
  });
}
test('first run creates one companion without a team wizard', async ({
  page,
}) => {
  const fixture = await installConsoleFixture(page, createState(true), { chatSuite: {} });
  await page.setViewportSize({ width: 320, height: 610 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Set up Anima' }).click();
  const next = page.getByRole('button', { name: 'Continue', exact: true });
  await next.click();
  const name = page.getByRole('textbox', { name: 'Agent name' });
  await expect(name).toHaveValue('Anima');
  await next.click();
  await next.click();
  await page.getByRole('button', { name: "Skip, I'll type" }).click();
  await expect(page.getByPlaceholder('Message Anima…')).toBeEditable();
  expect(fixture.state.agents).toHaveLength(1);
  expect(fixture.calls.filter(call => call.method === 'POST' && call.path === '/api/workspace/bootstrap')).toHaveLength(1);
  expect(fixture.state.runs).toHaveLength(0);
  fixture.assertClean();
});
