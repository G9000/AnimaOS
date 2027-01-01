import { expect, test, type Page } from '@playwright/test';
import type { ChatResult } from '@animaos/sdk';
import { installConsoleFixture } from './fixtures/api';
import { openRow } from './fixtures/journeys';
import { AGENT, ORIGIN, createState, session } from './fixtures/state';

const OWNER_KEY = 'fixture-owner-key-only';
const viewer = {
  shareId: 'share-11111111-2222-4333-8444-555555555555',
  viewerId: 'viewer-fixture', secret: 'fixture-viewer-secret-only', revoked: false,
};
const sharedPath = `/#/shared/${viewer.shareId}`;

function ownerState() {
  const state = createState();
  state.agents = state.agents.slice(0, 1);
  const chat = { ...session('chat:suite', 'Planning conversation'), mainChat: true, clearGeneration: 0, messageCount: 2 };
  state.sessions = [chat];
  state.messages[chat.id] = [
    { id: 'prompt-1', role: 'user', text: 'Help me prepare for the meeting.', attachments: [], metadata: {}, createdAtMs: 1 },
    // The agent marked this answer as worth checking before it wrote it.
    { id: 'offer-1', role: 'assistant', text: '', attachments: [], metadata: { runId: 'run-answer', stepId: 'step-1', toolCalls: [{ id: 'offer', name: 'offer_second_opinion', args: {} }] }, createdAtMs: 2 },
    { id: 'answer-1', role: 'assistant', text: 'Bring the agenda and a notebook.', attachments: [], metadata: { runId: 'run-answer', stepId: 'step-2' }, createdAtMs: 2 },
  ];
  const result: ChatResult = {
    id: 'result-planning', revision: 1, agentId: AGENT, sessionId: chat.id, clearGeneration: 0,
    title: 'Meeting preparation', pinned: false, createdAtMs: 3, updatedAtMs: 3,
    sourceRunId: 'run-answer', sourceToolCallId: 'tool-save', requestKey: 'save-planning',
    payload: { kind: 'comparison', columns: ['Item', 'Ready'], rows: [['Agenda', 'Yes'], ['Notebook', 'Yes']] },
  };
  return { state, result };
}

async function screenshot(page: Page, name: string) {
  await page.screenshot({ path: test.info().outputPath(`chat-suite-${name}.png`), fullPage: true, animations: 'disabled' });
}

for (const [name, viewport] of [
  ['desktop', { width: 1440, height: 1000 }],
  ['mobile', { width: 390, height: 844 }],
] as const) {
  test(`chat-suite owner controls and draft-safe sharing at ${name}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const { state, result } = ownerState();
    const fixture = await installConsoleFixture(page, state, { chatSuite: { ownerApiKey: OWNER_KEY, results: [result], viewer: { ...viewer } } });
    await page.addInitScript(() => {
      localStorage.setItem('anima.appearance', JSON.stringify({ advancedInput: true }));
    });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Open your Anima console' })).toBeVisible();
    expect(fixture.calls.every(call => call.path === '/api/capabilities')).toBe(true);
    await page.getByLabel('Owner API key').fill(OWNER_KEY);
    await page.getByRole('button', { name: 'Unlock owner console' }).click();
    const controls = page.getByRole('navigation', { name: 'Console' });
    await expect(controls).toBeVisible();
    await expect(page.getByText('Bring the agenda and a notebook.', { exact: true })).toBeVisible();

    const picker = page.getByRole('button', { name: /Change how it works/ });
    await picker.click();
    await expect(page.getByRole('menuitemradio', { name: 'test-model', exact: true })).toBeChecked();
    await page.getByRole('menuitemradio', { name: 'alternate-model' }).click();
    await expect(picker).toHaveAccessibleName(/alternate-model/);
    await picker.click();
    await page.getByRole('radio', { name: 'High' }).click();
    await expect(page.getByRole('radio', { name: 'High' })).toBeChecked();
    const updates = fixture.calls.filter(call => call.method === 'PATCH' && call.path.endsWith('/model-preferences'));
    expect(updates.map(update => update.body)).toEqual([
      { primary: { mode: 'override', provider: 'openai', model: 'alternate-model' }, clearGeneration: 0 },
      { primary: { mode: 'override', provider: 'openai', model: 'alternate-model', reasoningEffort: 'high' }, clearGeneration: 0 },
    ]);
    await page.keyboard.press('Escape');
    await expect(picker).toBeFocused();

    // The tools command now opens the agent's settings and the daemon inventory.
    await page.route('**/api/capabilities', route => {
      expect(route.request().headers()['x-api-key']).toBe(OWNER_KEY);
      return route.fulfill({ json: {
        schemaVersion: 1, tools: [{ name: 'read_file', description: 'Read workspace files', category: 'workspace', requirements: [] }],
        extensions: [], limitations: [], persistence: { controlPlane: 'durable', memory: 'durable', executionJournal: true },
      } });
    });
    const field = page.getByPlaceholder('Message Anima…');
    await field.fill('/tools');
    await field.press('Enter');
    await openRow(page, 'Every tool');
    await expect(page.getByText('read_file', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Close settings' }).click();

    // Off until the owner turns it on, and then only on the marked answer.
    const opinion = page.getByRole('button', { name: 'Second opinion', includeHidden: true });
    await expect(opinion).toHaveCount(0);
    await page.goto('/#/models/second-opinion');
    const offer = page.getByRole('switch', { name: 'Offer it when it matters' });
    await expect(offer).not.toBeChecked();
    await expect(page.getByLabel('Who gives it')).toHaveValue('same_model');
    await offer.click();
    await expect(offer).toBeChecked();
    await screenshot(page, `second-opinion-${name}`);
    await page.getByRole('button', { name: 'Close settings' }).click();
    await expect(opinion).toHaveCount(1);
    if (name === 'mobile') {
      const reply = page.locator('.chat-turn.is-agent');
      const actions = reply.getByRole('button', { name: 'Message actions' });
      await expect(opinion).toBeHidden();
      await actions.press('Enter');
      await page.keyboard.press('Tab');
      await expect(reply.getByRole('button', { name: 'Copy message' })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(actions).toBeFocused();
      await expect(opinion).toBeHidden();
      await actions.click();
    }
    await opinion.click();
    await expect(page.getByRole('region', { name: 'Second opinion' })).toContainText('Repository and live state were not inspected.');
    const reviews = () => fixture.calls
      .filter(call => call.method === 'POST' && call.path.endsWith('/reviews'))
      .map(call => call.body);
    expect(reviews()).toMatchObject([{ messageId: 'answer-1', clearGeneration: 0 }]);
    await field.fill('/review Check the preparation advice.');
    await field.press('Enter');
    await expect.poll(reviews).toMatchObject([
      { messageId: 'answer-1', clearGeneration: 0 },
      { focus: 'Check the preparation advice.', clearGeneration: 0 },
    ]);

    await field.fill('A note for later');
    await controls.getByRole('button', { name: 'Search' }).click();
    await page.getByLabel('Search commands').fill('share');
    await page.getByRole('option', { name: /Share this conversation/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Share conversation' });
    await dialog.getByLabel('Viewer name').fill('Guest reviewer');
    await dialog.getByRole('button', { name: 'Create viewer access' }).click();
    await expect(dialog.getByLabel('Share link', { exact: true })).toHaveValue(`${ORIGIN}${sharedPath}`);
    expect(await dialog.getByLabel('Share link', { exact: true }).inputValue()).not.toContain(viewer.secret);
    await expect(dialog.getByLabel('Viewer secret', { exact: true })).toHaveValue(viewer.secret);
    await expect(dialog.getByRole('region', { name: 'New viewer access' })).toBeFocused();
    await expect(dialog.getByLabel('Viewer secret', { exact: true })).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(field).toBeInViewport();
    await expect(field).toHaveValue('A note for later');
    // Only a file opened by the owner should take space beside the chat.
    await expect(page.getByRole('region', { name: 'Conversation results' })).toHaveCount(0);
    await expect(page.getByRole('complementary', { name: 'Pinned reports' })).toHaveCount(0);
    expect(fixture.calls.some(call => call.path.endsWith('/results'))).toBe(false);
    expect(state.runs).toHaveLength(0);
    await screenshot(page, name);
    expect(fixture.calls.filter(call => call.path !== '/api/capabilities').every(call => call.headers['x-api-key'] === OWNER_KEY)).toBe(true);
    fixture.assertClean();
  });
}

test('chat-suite standalone viewer uses credentials without mounting owner controls', async ({ page, context }) => {
  await page.setViewportSize({ width: 320, height: 360 });
  await page.addInitScript(() => {
    localStorage.setItem('anima.appearance', JSON.stringify({ theme: 'light', reduceMotion: true }));
  });
  const grant = { ...viewer };
  const fixture = await installConsoleFixture(page, createState(), { chatSuite: { ownerApiKey: OWNER_KEY, viewer: grant } });
  await context.addCookies([{ name: 'owner-cookie-fixture', value: 'must-not-be-sent', url: ORIGIN }]);
  await page.goto(sharedPath);
  await expect(page.getByRole('button', { name: 'Open conversation' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-appearance-theme', 'light');
  await expect(page.locator('html')).toHaveAttribute('data-appearance-reduce-motion', 'true');
  expect(fixture.calls).toEqual([]);
  await page.getByLabel('Viewer ID', { exact: true }).fill(viewer.viewerId);
  await page.getByLabel('Viewer secret', { exact: true }).fill('incorrect-fixture-secret');
  await page.getByRole('button', { name: 'Open conversation' }).click();
  await expect(page.getByRole('alert')).toContainText('Viewer access is unavailable.');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByLabel('Viewer ID', { exact: true }).fill(viewer.viewerId);
  await page.getByLabel('Viewer secret', { exact: true }).fill(viewer.secret);
  await page.getByRole('button', { name: 'Open conversation' }).click();
  await expect(page.getByRole('region', { name: 'Shared transcript' })).toContainText('Bring the agenda and a notebook.');
  const reply = page.getByText('Bring the agenda and a notebook.', { exact: true });
  await reply.scrollIntoViewIfNeeded();
  await expect(reply).toBeInViewport();
  await expect(page.getByRole('navigation', { name: 'Console' })).toHaveCount(0);
  await expect(page.getByPlaceholder('Message Anima…')).toHaveCount(0);
  expect(fixture.calls.every(call => call.method === 'GET' && call.path.startsWith('/api/shared/conversations/'))).toBe(true);
  expect(fixture.calls.every(call => !call.headers['x-api-key'] && !call.headers.cookie)).toBe(true);
  expect(fixture.calls.some(call => call.headers['x-anima-viewer-secret'] === viewer.secret)).toBe(true);
  await screenshot(page, 'viewer');
  grant.revoked = true;
  await page.getByRole('button', { name: 'Refresh conversation' }).click();
  await expect(page.getByRole('alert')).toContainText('Viewer access is unavailable.');
  await expect(page.getByRole('region', { name: 'Shared transcript' })).not.toContainText('Bring the agenda and a notebook.');
  fixture.assertClean();
});

test('chat-suite owner to viewer transition clears owner credentials and bootstrap', async ({ page }) => {
  const { state } = ownerState();
  const fixture = await installConsoleFixture(page, state, { chatSuite: { ownerApiKey: OWNER_KEY, viewer: { ...viewer } } });
  await page.goto('/');
  await page.getByLabel('Owner API key').fill(OWNER_KEY);
  await page.getByRole('button', { name: 'Unlock owner console' }).click();
  await expect(page.getByRole('navigation', { name: 'Console' })).toBeVisible();
  await fixture.waitForStream();
  await page.evaluate(hash => { location.hash = hash; }, `/shared/${viewer.shareId}`);
  await expect(page.getByRole('button', { name: 'Open conversation' })).toBeVisible();
  await expect(page).toHaveURL(`${ORIGIN}${sharedPath}`);
  const boundary = fixture.calls.length;
  await page.getByLabel('Viewer ID', { exact: true }).fill(viewer.viewerId);
  await page.getByLabel('Viewer secret', { exact: true }).fill(viewer.secret);
  await page.getByRole('button', { name: 'Open conversation' }).click();
  await expect(page.getByRole('region', { name: 'Shared transcript' })).toBeVisible();
  const after = fixture.calls.slice(boundary);
  expect(after).toHaveLength(2);
  expect(after.every(call => call.path.startsWith('/api/shared/conversations/') && !call.headers['x-api-key'])).toBe(true);
  await page.evaluate(() => { location.hash = ''; });
  await expect(page.getByRole('heading', { name: 'Open your Anima console' })).toBeVisible();
  expect(fixture.calls.at(-1)?.headers['x-api-key']).toBeUndefined();
  fixture.assertClean();
});
