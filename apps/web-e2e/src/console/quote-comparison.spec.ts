import { expect, test } from '@playwright/test';
import type { QuoteComparison } from '@animaos/sdk';
import { installConsoleFixture } from './fixtures/api';
import { AGENT, ORIGIN, createState, queuedRun, session } from './fixtures/state';

test.use({ serviceWorkers: 'block' });

for (const [name, viewport] of [
  ['desktop', { width: 1280, height: 900 }],
  ['mobile', { width: 390, height: 844 }],
] as const) {
  test('local supplier quotes keep edits and withdraw a changed offer on ' + name, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    const state = createState();
    state.agents = state.agents.slice(0, 1);
    const chat = { ...session('chat:quotes', 'Supplier comparison'), mainChat: true, messageCount: 2 };
    const input = { text: 'Compare quotes quartz.txt and cedar.txt', attachmentIds: [], skill: null };
    const run = {
      ...queuedRun(chat.id, input, 'quote-review'),
      status: 'completed' as const,
      replyMessageId: 'quote-reply',
      startedAtMs: 10,
      finishedAtMs: 20,
    };
    state.sessions = [chat];
    state.runs = [run];
    state.messages[chat.id] = [
      { id: 'quote-prompt', role: 'user', text: input.text, attachments: [], metadata: { runId: run.id }, createdAtMs: 10 },
      { id: run.replyMessageId, role: 'assistant', text: 'Previous recommendation should stay hidden.', attachments: [], metadata: { runId: run.id, quoteComparison: true }, createdAtMs: 20 },
    ];
    const fixture = await installConsoleFixture(page, state, { chatSuite: {} });
    const report: QuoteComparison = {
      messageId: run.replyMessageId,
      runId: run.id,
      markdown: [
        '| Quote | `quartz.txt` | `cedar.txt` |',
        '|---|---|---|',
        '| Supplier | Quartz Print · line 1 / Q-103 · line 1 | Cedar Press · line 1 / C-906 · line 1 |',
        '| Item / unit | program · line 2 / each · line 4 | program · line 2 / each · line 2 |',
        '| Quantity | 80 · line 3 | 80 · line 2 |',
        '| Unit price | 6.80 · line 4 | 7.04 · line 2 |',
        '| Currency | MYR · line 4 | MYR · line 2 |',
        '| Tax | Included · line 6 | Included · line 4 |',
        '| Delivery | 38.00 · line 5 | 0.00 · line 3 |',
        '| Valid through | 2099-03-01 · line 7 | 2099-12-10 · line 5 |',
        '| Calculation | (80 × 6.80 → 544.00) + 38.00 delivery + 0.00 tax | (80 × 7.04 → 563.20) + 0.00 delivery + 0.00 tax |',
        '| Delivered | **MYR 582.00** | **MYR 563.20** |',
        '',
        'Prices use the cited terms above. Round goods, delivery and additional tax separately to two decimals, half up, then add. Optional extras excluded.',
        '',
        '**Cedar Press** is cheaper delivered by **MYR 18.80** (582.00 − 563.20). Delivery changes the choice. Quartz Print costs MYR 19.20 less before delivery, but its delivery and related tax cost MYR 38.00 more.',
      ].join('\n'),
      draft: 'Hi Pat, can you confirm the delivered total of MYR 563.20?',
      sources: [{ path: 'quartz.txt', status: 'current' }, { path: 'cedar.txt', status: 'current' }],
    };
    const endpoint = '/api/agents/' + AGENT + '/runs/' + run.id + '/quote-comparison';
    const reads: string[] = [];
    await page.route((url) => url.origin === ORIGIN && url.pathname === endpoint, async (route) => {
      reads.push(route.request().method());
      await route.fulfill({ json: report, headers: { 'Cache-Control': 'no-store' } });
    });
    await page.goto('/');
    const region = page.getByRole('region', { name: 'Supplier quote comparison' });
    const draft = region.getByRole('textbox', { name: 'Unsent reply' });
    await expect(region.getByRole('table')).toContainText('MYR 563.20');
    await expect(region).toContainText('Delivery changes the choice');
    await expect(page.getByText('Previous recommendation should stay hidden.')).toHaveCount(0);
    const edit = 'Please confirm the delivery date before noon.';
    await draft.fill(edit);
    await expect(page.getByPlaceholder('Message Anima…')).toHaveValue('');
    await page.reload();
    await expect(draft).toHaveValue(edit);
    await expect(region.getByRole('button', { name: 'Copy draft' })).toBeVisible();
    await expect(region.getByRole('button', { name: /send/i })).toHaveCount(0);
    expect(await region.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    const table = region.getByRole('table');
    expect(await table.evaluate((element) => {
      const container = element.parentElement!;
      return container.scrollWidth - container.clientWidth;
    })).toBeLessThanOrEqual(1);
    await table.screenshot({ path: testInfo.outputPath('verified.png'), animations: 'disabled' });

    report.sources[0]!.status = 'changed';
    report.markdown = 'quartz.txt changed. The current Cedar Press quote is MYR 563.20. No supplier selected.';
    report.draft = null;
    await region.getByRole('button', { name: 'Refresh comparison' }).click();
    await expect(region).toContainText('quartz.txt changed');
    await expect(region).toContainText('MYR 563.20');
    await expect(region).not.toContainText('MYR 582.00');
    await expect(region).not.toContainText('is cheaper');
    await expect(draft).toHaveCount(0);
    await expect(region.getByRole('button', { name: 'Copy draft' })).toHaveCount(0);
    await region.getByText('Withdrawn draft · local notes only').click();
    await expect(region.getByText(edit)).toBeVisible();
    expect(reads.length).toBeGreaterThanOrEqual(3);
    expect(reads.every((method) => method === 'GET')).toBe(true);
    expect(fixture.calls.filter((c) => c.method !== 'GET' && /\/(?:runs|mail|drafts|send|connectors)(?:\/|$)/.test(c.path))).toEqual([]);
    fixture.assertClean();
  });
}
