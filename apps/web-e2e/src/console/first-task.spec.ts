import { createHash } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { installConsoleFixture } from './fixtures/api';
import { createState } from './fixtures/state';

const origin = 'https://anima-console.test';
const endpoint = origin + '/api/first-task';
const prompt = 'Prepare a meeting brief';
const exampleRequest = { task: 'meeting', example: true, prompt, files: [] };
const notes = [
  'Decision: Move the rehearsal to Studio B.',
  'Action: Noor will confirm attendance on Friday.',
  'Question: Who is bringing the piano?',
].join('\n');

function source(name: string, text: string) {
  return {
    name,
    text: text.split('\n').map((line, index) => `line ${index + 1} | ${line}`).join('\n'),
    version: createHash('sha256').update(text).digest('hex'),
  };
}

const sample = {
  task: 'meeting',
  example: true,
  markdown: 'The example workshop is on Tuesday.',
  checked: true,
  questions: ['Who will bring the slides?'],
  reply: null,
  sources: [source('workshop.txt', 'Decision: Hold the example workshop on Tuesday.')],
};

test.use({ viewport: { width: 360, height: 740 }, serviceWorkers: 'block' });

async function prepare(page: Page) {
  const fixture = await installConsoleFixture(page, createState(true), {
    origin, chatSuite: {},
  });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const guide = page.getByRole('region', { name: 'First task', exact: true });
  const result = page.getByRole('region', { name: 'Task result', exact: true });
  const request = guide.getByRole('textbox', { name: 'Task request' });
  const submissions: unknown[] = [];
  const assertLocal = () => {
    expect(fixture.state.agents).toHaveLength(0);
    expect(fixture.state.runs).toHaveLength(0);
    expect(fixture.calls.filter(({ method, path }) =>
      path.includes('/connectors/') ||
      (method !== 'GET' && /^\/api\/(agents|memories|workspace)(\/|$)/.test(path)),
    )).toEqual([]);
    fixture.assertClean();
  };
  return { fixture, button, guide, result, request, submissions, assertLocal };
}

test('a new owner can skip, compare locally on a narrow screen and reopen checked evidence', async ({ page }) => {
  const { button, guide, result, request, submissions, assertLocal } = await prepare(page);
  await page.route(origin + '/api/providers', (route) =>
    route.fulfill({ json: { providers: [] } }),
  );
  await page.route(endpoint, async (route) => {
    submissions.push(route.request().postDataJSON());
    await route.fulfill({ json: {
      task: 'quotes', example: true, checked: true, reply: 'Can you confirm delivery?',
      markdown: [
        '| Quote | `quartz.txt` | `cedar.txt` |',
        '|---|---|---|',
        '| Supplier | Quartz Print | Cedar Press |',
        '| Delivered | MYR 582.00 | MYR 563.20 |',
        '',
        'Cedar Press offers the lower delivered total of MYR 563.20.',
      ].join('\n'),
      questions: ['When will the programs arrive?'],
      sources: [
        source('quartz.txt', 'Quartz Print offers 80 programs for MYR 582.00.'),
        source('cedar.txt', 'Cedar Press offers 80 programs for MYR 563.20.'),
      ],
    } });
  });
  await page.goto(origin);
  await button('Set up Anima').click();
  await button('Try a task').click();
  await button('Skip guide').click();
  await expect(page.getByRole('heading', { name: 'Choose a model' })).toBeVisible();
  await button('Try a task').click();
  await button('Compare two quotes').click();
  await expect(guide).toContainText('Local example');
  await expect(guide).toContainText(/model/i);
  await expect(request).toHaveValue('Compare supplier quotes');
  expect(submissions).toEqual([]);
  await request.press('Enter');
  await expect(guide).toContainText('Result ready');
  await button('Open result').click();
  await expect(result.getByRole('table')).toContainText('563.20');
  await expect(result.getByRole('heading', { name: 'Evidence' })).toBeVisible();
  await button('Show source cedar.txt').click();
  await expect(result).toContainText('Cedar Press offers 80 programs');
  await expect(result).toContainText('When will the programs arrive?');
  await expect(button('Use my files')).toBeVisible();
  expect(await guide.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await button('Back to setup').click();
  await expect(button('Try a task')).toBeVisible();
  await page.reload();
  await button('Set up Anima').click();
  await button('Try a task').click();
  await expect(guide).toContainText('Local example');
  await expect(button('Open result').or(result).first()).toBeVisible();
  if (!await result.isVisible()) await button('Open result').click();
  await expect(result).toContainText('563.20');
  expect(submissions).toEqual([{
    task: 'quotes', example: true, prompt: 'Compare supplier quotes', files: [],
  }]);
  assertLocal();
});

test('when model setup fails the owner can use selected notes, then retry setup', async ({ page }) => {
  const { fixture, button, guide, request, result, submissions, assertLocal } = await prepare(page);
  fixture.setRouteFailure('GET', '/api/providers', 503);
  await page.route(endpoint, async (route) => {
    submissions.push(route.request().postDataJSON());
    await route.fulfill({ json: {
      ...sample, example: false, markdown: 'Noor will confirm attendance on Friday.',
      questions: ['Who is bringing the piano?'], sources: [source('rehearsal.txt', notes)],
    } });
  });
  await page.goto(origin);
  await button('Set up Anima').click();
  await expect(button('Retry providers')).toBeVisible();
  await button('Try a task').click();
  await button('Prepare a meeting brief').click();
  await expect(request).toHaveValue(prompt);
  await button('Use my files').click();
  const picker = guide.getByLabel('Choose files');
  await picker.setInputFiles({
    name: 'rehearsal.txt', mimeType: 'text/plain', buffer: Buffer.from(notes),
  });
  await expect(guide).toContainText(/model/i);
  expect(submissions).toEqual([]);
  await button('Send').click();
  await expect(guide).toContainText('Result ready');
  await button('Open result').click();
  await expect(result).toContainText('Noor will confirm attendance');
  await expect(result).toContainText('Who is bringing the piano?');
  await button('Show source rehearsal.txt').click();
  await expect(result).toContainText('Move the rehearsal to Studio B.');
  expect(submissions).toEqual([{
    task: 'meeting', example: false, prompt,
    files: [{ name: 'rehearsal.txt', dataBase64: Buffer.from(notes).toString('base64') }],
  }]);
  await button('Back to setup').click();
  fixture.setRouteFailure('GET', '/api/providers', null);
  await button('Retry providers').click();
  await expect(page.getByLabel('Model', { exact: true })).toBeVisible();
  assertLocal();
});

test('Stop prevents a late response from replacing a fresh result', async ({ page }) => {
  const { button, result, submissions, assertLocal } = await prepare(page);
  let release!: () => void;
  let finished!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const settled = new Promise<void>((resolve) => { finished = resolve; });
  await page.route(endpoint, async (route) => {
    submissions.push(route.request().postDataJSON());
    if (submissions.length > 1) return route.fulfill({ json: sample });
    try {
      await held;
      await route.fulfill({ json: { ...sample, markdown: 'Obsolete workshop response.' } });
    } finally {
      finished();
    }
  });
  await page.goto(origin);
  await button('Set up Anima').click();
  await button('Try a task').click();
  await button('Prepare a meeting brief').click();
  await button('Send').click();
  try {
    await expect.poll(() => submissions.length).toBe(1);
    await button('Stop').click();
    await expect(button('Open result')).toHaveCount(0);
    await button('Send').click();
    await button('Open result').click();
    await expect(result).toContainText('example workshop is on Tuesday');
  } finally {
    release();
  }
  await settled;
  await expect(result).toContainText('example workshop is on Tuesday');
  await expect(result).not.toContainText('Obsolete workshop response');
  expect(submissions).toEqual([exampleRequest, exampleRequest]);
  assertLocal();
});
