import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { installConsoleFixture } from './fixtures/api';
import { about, openConsole, send } from './fixtures/journeys';
import { createState, session } from './fixtures/state';

test('streams math and a diagram with keyboard access to the original source', async ({
  page,
}) => {
  const workers: string[] = [];
  page.on('worker', (worker) => workers.push(worker.url()));
  const fixture = await openConsole(page);
  const run = await send(
    page,
    fixture,
    'Show the area of a circle and the calculation steps.',
  );
  const graph = [
    'flowchart LR',
    '  accTitle: Area calculation',
    '  A[Radius]-->B[Square the radius]-->C[Multiply by pi]-->D[Area]',
  ].join('\n');
  const start = [
    'For radius $r$, the area is',
    '$$\nA = \\pi r^2\n$$',
    '```mermaid\n' + graph,
  ].join('\n\n');
  const delta = {
    type: 'step.delta' as const,
    ...about(run),
    stepId: run.id + ':1',
  };
  await fixture.emit({ ...delta, offset: 0, text: start });
  const reply = page.locator('.chat-md').last();
  await expect(reply.locator('.katex')).toHaveCount(2);
  await expect(reply.locator('math msup')).toHaveCount(1);
  const mathFonts = await page.evaluate(async () => {
    const fonts = await document.fonts.load('16px KaTeX_Main');
    return fonts.map((font) => font.status);
  });
  expect(mathFonts).toContain('loaded');
  await expect(reply.locator('pre')).toContainText('Square the radius');
  expect(workers.filter((url) => url.includes('mermaid'))).toHaveLength(0);

  const end = '\n```\n\nThis also works for $r=0$.';
  await fixture.emit({ ...delta, offset: start.length, text: end });
  const image = reply.getByRole('img', { name: 'Area calculation' });
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth))
    .toBeGreaterThan(0);
  await expect(reply.locator('.katex')).toHaveCount(3);
  const source = reply.getByRole('button', { name: 'Show source' });
  await source.press('Enter');
  await expect(reply.locator('pre')).toHaveText(graph);
  await reply.getByRole('button', { name: 'Show diagram' }).press('Space');
  await expect(image).toBeVisible();
  expect(workers.filter((url) => url.includes('mermaid'))).toHaveLength(1);

  await page.setViewportSize({ width: 320, height: 640 });
  const scroller = page.locator('.studio-message-scroller');
  await expect
    .poll(() => scroller.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBe(0);
  const diagram = reply.locator('[data-markdown-overflow="diagram"]');
  expect(await diagram.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(
    true,
  );
  await diagram.press('ArrowRight');
  await expect
    .poll(() => diagram.evaluate((el) => el.scrollLeft))
    .toBeGreaterThan(0);

  fixture.finish(run, start + end);
  await fixture.emit({ type: 'run.completed', ...about(run), run });
  await expect(page.locator('.run-activity .chat-md')).toHaveCount(0);
  await expect(image).toBeVisible();
  expect(workers.filter((url) => url.includes('mermaid'))).toHaveLength(1);
  await page.reload();
  await expect(image).toBeVisible();
  await expect(reply.locator('.katex')).toHaveCount(3);
  await expect
    .poll(() =>
      scroller.evaluate(
        (el) => el.scrollHeight - el.scrollTop - el.clientHeight,
      ),
    )
    .toBeLessThan(2);
  fixture.assertClean();
});

test('preview reuse ends when switching conversations', async ({ page }) => {
  const state = createState();
  const main = { ...session('chat:main'), mainChat: true, messageCount: 1 };
  const other = { ...session('chat:other'), messageCount: 1 };
  state.sessions = [main, other];
  for (const { id } of state.sessions) {
    state.messages[id] = [
      {
        id: id + ':1',
        role: 'assistant',
        text: id + '\n\n```mermaid\ngraph TD; A-->B;\n```',
        attachments: [],
        metadata: {},
        createdAtMs: 1,
      },
    ];
  }
  let renders = 0;
  page.on('worker', (worker) => {
    if (worker.url().includes('mermaid')) renders++;
  });
  const fixture = await openConsole(page, state);
  const image = page.getByRole('img', { name: 'Mermaid diagram' });
  await expect(image).toBeVisible();
  expect(renders).toBe(1);
  await page.goto('/#/s/' + encodeURIComponent(other.id));
  await expect(page.locator('.chat-md')).toContainText(other.id);
  await expect(image).toBeVisible();
  expect(renders).toBe(2);
  fixture.assertClean();
});

test('a late sequence diagram leaves a reader in older history in place', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 720 });
  const fixture = await openConsole(page);
  const run = await send(page, fixture);
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/assets/mermaid.worker-*.js', async (route) => {
    await waiting;
    await route.fallback();
  });
  const started = page.waitForRequest('**/assets/mermaid.worker-*.js');
  const text =
    'Long conversation.\n\n'.repeat(35) +
    '```mermaid\nsequenceDiagram\nReader->>Anima: Question\nAnima-->>Reader: Answer\n```';
  await fixture.emit({
    type: 'step.delta',
    ...about(run),
    stepId: run.id + ':1',
    text,
    offset: 0,
  });
  const scroller = page.locator('.studio-message-scroller');
  try {
    await started;
    await expect(scroller.locator('pre')).toContainText('sequenceDiagram');
    await scroller.evaluate((el) => {
      el.scrollTop = 100;
    });
    await expect(
      page.getByRole('button', { name: 'Jump to latest' }),
    ).toBeVisible();
  } finally {
    release();
  }
  await expect(
    scroller.getByRole('img', { name: 'Mermaid diagram' }),
  ).toBeVisible();
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(100);
  await page.getByRole('button', { name: 'Jump to latest' }).click();
  await expect
    .poll(() =>
      scroller.evaluate(
        (el) => el.scrollHeight - el.clientHeight - el.scrollTop,
      ),
    )
    .toBeLessThan(2);
  fixture.assertClean();
});

test('keeps bad diagrams readable and isolates diagram links and math commands', async ({
  page,
}) => {
  const fixture = await openConsole(page);
  const run = await send(page, fixture);
  const text = [
    'From $5 to $10, for $x^2$.',
    '$\\includegraphics{https://external.invalid/secret}$',
    '```mermaid\nflowchart TD\nA-->\n```',
    '```mermaid\ngraph TD\nA-->B\nclick A "https://external.invalid/page"\n```',
  ].join('\n\n');
  fixture.finish(run, text);
  await fixture.emit({ type: 'run.completed', ...about(run), run });
  const reply = page.locator('.chat-md').last();
  await expect(reply.getByText('Diagram unavailable')).toBeVisible();
  await expect(reply.locator('pre')).toContainText('A-->');
  await expect(
    reply.getByRole('img', { name: 'Mermaid diagram' }),
  ).toHaveAttribute('src', /^data:image\/svg\+xml/);
  await expect(
    reply.locator('a, svg, script, iframe, img[src^="http"]'),
  ).toHaveCount(0);
  await expect(reply).toContainText('From $5 to $10');
  await expect(reply).toContainText(
    '$\\includegraphics{https://external.invalid/secret}$',
  );
  await expect(reply.locator('math msup')).toHaveCount(1);
  fixture.assertClean();
});

function savedReply(text: string) {
  const state = createState();
  const main = { ...session('chat:main'), mainChat: true, messageCount: 1 };
  state.sessions = [main];
  state.messages[main.id] = [
    {
      id: main.id + ':1',
      role: 'assistant',
      text,
      attachments: [],
      metadata: {},
      createdAtMs: 1,
    },
  ];
  return state;
}

const diagramSource = [
  'flowchart LR',
  '  accTitle: Review process',
  '  A[Draft] --> B[Review] --> C[Publish]',
].join('\n');

const longLine =
  'export const destination = "' + 'field-guide/'.repeat(12) + 'print.pdf";';
const mixedReply = [
  'The area is $A = \\pi r^2$.',
  '```mermaid\n' + diagramSource + '\n```',
  '```ts\n' + longLine + '\n\nprint(destination);\n```',
].join('\n\n');

test('finds rich replies in settings and applies local display choices to saved messages', async ({
  page,
}) => {
  const workers: string[] = [];
  page.on('worker', (worker) => workers.push(worker.url()));
  const fixture = await installConsoleFixture(page, savedReply(mixedReply), {
    chatSuite: {},
  });
  await page.goto('/#/memory');
  const search = page.getByRole('searchbox', { name: 'Search settings' });
  await search.fill('line numbers');
  await search.press('Enter');
  const panel = page.locator('#settings-replies');
  await expect(panel.locator('summary')).toBeFocused();
  await expect(page).toHaveURL(/#\/you\/replies$/);
  await expect(panel.locator('.katex')).toHaveCount(2);
  await page.setViewportSize({ width: 320, height: 640 });
  for (const name of [
    'Render math',
    'Preview diagrams',
    'Wrap long code lines',
    'Show line numbers',
  ]) {
    const option = panel.getByRole('switch', { name });
    await option.press('Space');
    await expect(option).toBeFocused();
  }
  await expect(panel.getByRole('radio', { name: 'Code' })).toBeChecked();
  await expect(panel.locator('.token.keyword').first()).toBeVisible();
  expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await page.reload();
  await expect(
    panel.getByRole('switch', { name: 'Preview diagrams' }),
  ).not.toBeChecked();
  await expect(
    panel.getByRole('switch', { name: 'Wrap long code lines' }),
  ).toBeChecked();
  await page.goto('/#/');
  const reply = page.locator('.chat-turn.is-agent .chat-md').last();
  await expect(
    reply.getByRole('button', { name: 'Show diagram' }),
  ).toBeVisible();
  await expect(reply.locator('.katex')).toHaveCount(0);
  await expect(reply).toContainText('A = \\pi r^2');
  expect(workers.filter((url) => url.includes('mermaid'))).toHaveLength(0);
  const block = reply.locator('.studio-code').last();
  await expect(block.locator('.token.keyword').first()).toBeVisible();
  const code = block.locator('[data-markdown-overflow="code"]');
  await expect(code).toHaveAttribute('data-numbered', 'true');
  await expect(code.locator('.chat-code-line')).toHaveCount(3);
  const overflow = () => code.evaluate((el) => el.scrollWidth - el.clientWidth);
  await expect.poll(overflow).toBe(0);
  const wrap = block.getByRole('button', { name: 'Wrap code' });
  await wrap.press('Space');
  await expect.poll(overflow).toBeGreaterThan(0);
  await page.reload();
  await expect(wrap).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(overflow).toBe(0);
  await reply.getByRole('button', { name: 'Show diagram' }).click();
  await expect(
    reply.getByRole('img', { name: 'Review process' }),
  ).toBeVisible();
  expect(workers.filter((url) => url.includes('mermaid'))).toHaveLength(1);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  const command = page.getByRole('combobox', { name: 'Search commands' });
  await command.fill('mermaid');
  await command.press('Enter');
  await expect(
    panel.getByRole('button', { name: 'Reset rich replies' }),
  ).toBeVisible();
  await panel.getByRole('button', { name: 'Reset rich replies' }).click();
  await expect(
    panel.getByRole('switch', { name: 'Preview diagrams' }),
  ).toBeChecked();
  await expect(
    panel.getByRole('switch', { name: 'Wrap long code lines' }),
  ).not.toBeChecked();
  fixture.assertClean();
});

test('defers offscreen diagrams until the reader scrolls back to them', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 720 });
  const workers: string[] = [];
  page.on('worker', (worker) => workers.push(worker.url()));
  const text =
    '```mermaid\n' +
    diagramSource +
    '\n```\n\n' +
    'Later in this reply.\n\n'.repeat(40) +
    'Finished.';
  const fixture = await openConsole(page, savedReply(text));
  const chat = page.locator('.studio-message-scroller');
  const diagram = chat.locator('.studio-code');
  await expect(chat.getByText('Finished.', { exact: true })).toBeInViewport();
  await expect(diagram).not.toBeInViewport();
  await expect(diagram.locator('pre')).toContainText(diagramSource);
  expect(workers.filter((url) => url.includes('mermaid'))).toHaveLength(0);
  await diagram.scrollIntoViewIfNeeded();
  await expect(
    chat.getByRole('img', { name: 'Review process' }),
  ).toBeInViewport();
  expect(workers.filter((url) => url.includes('mermaid'))).toHaveLength(1);
  fixture.assertClean();
});

test('zooms, saves a local PNG and restores diagram focus without re-rendering', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 710 });
  const workers: string[] = [];
  page.on('worker', (worker) => workers.push(worker.url()));
  const fixture = await openConsole(page, savedReply(mixedReply));
  const expand = page.getByRole('button', { name: 'Expand diagram' });
  await expand.press('Enter');
  const viewer = page.getByRole('dialog', { name: 'Review process' });
  const area = viewer.locator('.diagram-viewport');
  await expect(area).toBeFocused();
  const width = () => area.evaluate((el) => el.scrollWidth - el.clientWidth);
  await expect.poll(width).toBeLessThanOrEqual(1);
  await viewer.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(width).toBeGreaterThan(0);
  await expect(viewer.getByLabel('Diagram zoom')).toHaveText('150%');
  await viewer.getByRole('button', { name: 'Fit diagram' }).click();
  await expect.poll(width).toBeLessThanOrEqual(1);
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    viewer.getByRole('button', { name: 'Save PNG' }).click(),
  ]);
  expect(file.suggestedFilename()).toBe('diagram.png');
  const png = await readFile(await file.path());
  expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  expect(png.readUInt32BE(16)).toBeGreaterThan(0);
  expect(png.readUInt32BE(20)).toBeGreaterThan(0);
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  await expect(expand).toBeFocused();
  expect(workers.filter((url) => url.includes('mermaid'))).toHaveLength(1);
  fixture.assertClean();
});
