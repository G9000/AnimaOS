import { expect, test } from '@playwright/test';
import { installConsoleFixture } from './fixtures/api';
import { about } from './fixtures/journeys';
import { createState } from './fixtures/state';

test('daemon and provider recovery produce one persisted first reply', async ({
  page,
}) => {
  const origin = 'https://anima-console.test';
  const fixture = await installConsoleFixture(page, createState(true), {
    chatSuite: {},
    origin,
  });
  fixture.setRouteFailure('GET', '/api/health', 503);
  fixture.setRouteFailure('GET', '/api/agents', 503);
  fixture.setRouteFailure('GET', '/api/providers', 503);

  await page.goto(origin);
  const retryConnection = page.getByRole('button', {
    name: 'Retry connection',
  });
  await expect(retryConnection).toBeVisible();
  fixture.setRouteFailure('GET', '/api/health', null);
  fixture.setRouteFailure('GET', '/api/agents', null);
  await retryConnection.click();

  await page.getByRole('button', { name: 'Set up Anima' }).click();
  const retryProviders = page.getByRole('button', { name: 'Retry providers' });
  await expect(retryProviders).toBeVisible();
  const healthChecks = fixture.calls.filter(
    ({ path }) => path === '/api/health',
  ).length;
  fixture.setRouteFailure('GET', '/api/providers', null);
  await retryProviders.click();
  await page.getByLabel('Model', { exact: true }).selectOption('__custom__');
  expect(
    fixture.calls.filter(({ path }) => path === '/api/health'),
  ).toHaveLength(healthChecks);
  await page.getByLabel('Custom model').fill('recovery-test-model');
  const next = page.getByRole('button', { name: 'Continue', exact: true });
  await next.click();
  await page.getByRole('textbox', { name: 'Agent name' }).fill('Nova');
  await next.click();
  await next.click();
  await page.getByRole('button', { name: "Skip, I'll type" }).click();

  const composer = page.getByRole('textbox', { name: 'Message Nova' });
  const prompt = 'Hello, Nova.';
  const reply = 'Hello from your recovered setup.';
  await composer.fill(prompt);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => fixture.state.runs.length).toBe(1);
  const [run] = fixture.state.runs;
  expect(run.input.text).toBe(prompt);
  expect(fixture.state.agents[0].state.config).toMatchObject({
    name: 'Nova',
    model: 'recovery-test-model',
  });
  await fixture.waitForStream();
  fixture.start(run);
  await fixture.emit({ type: 'run.started', ...about(run), run });
  fixture.finish(run, reply);
  await fixture.emit({ type: 'run.completed', ...about(run), run });

  const firstReply = page.getByText(reply, { exact: true });
  await expect(firstReply).toHaveCount(1);
  await expect(firstReply).toBeVisible();
  const messagesPath = `/api/agents/${run.agentId}/sessions/${encodeURIComponent(run.sessionId)}/messages`;
  const reopenedMessages = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === messagesPath && response.ok(),
  );
  await page.reload();
  await reopenedMessages;
  await expect(firstReply).toHaveCount(1);
  await expect(firstReply).toBeVisible();
  expect(
    fixture.calls.filter(
      ({ method, path }) => method === 'POST' && path.endsWith('/runs'),
    ),
  ).toHaveLength(1);
  fixture.assertClean();
});
