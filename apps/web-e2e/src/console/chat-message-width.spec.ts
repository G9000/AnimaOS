import { expect, test } from '@playwright/test';
import { installConsoleFixture } from './fixtures/api';
import { createState, session } from './fixtures/state';

test('a narrow advanced composer keeps the full line and an editable starter across navigation', async ({ page }) => {
  const state = createState();
  const chat = { ...session('chat:draft', 'Conversation'), mainChat: true, messageCount: 0 };
  state.sessions = [chat];
  state.messages[chat.id] = [];
  await installConsoleFixture(page, state, { chatSuite: {} });
  await page.setViewportSize({ width: 320, height: 610 });
  await page.goto('/#/appearance');
  await page.getByRole('checkbox', { name: /Advanced input/ }).check();
  await page.getByRole('button', { name: 'Open companion chat' }).click();
  const field = page.getByPlaceholder('Message Anima…');
  await expect(field).toBeEditable();
  const bounds = await field.boundingBox();
  const add = page.getByRole('button', { name: 'Add', exact: true });
  expect(bounds!.width).toBeGreaterThan(240);
  expect((await add.boundingBox())!.y).toBeGreaterThanOrEqual(bounds!.y + bounds!.height);
  await page.getByRole('button', { name: /Plan my day/ }).click();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Help me plan my day');
  await expect(page.getByRole('group', { name: 'Conversation starters' })).toHaveCount(0);
  await field.fill('My own version');
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create project' })).toBeInViewport();
  await page.getByRole('button', { name: 'Back to chat' }).click();
  await expect(field).toHaveValue('My own version');
  expect(state.runs).toHaveLength(0);
});

test('composer menus stay below the header and let the keyboard leave on a short screen', async ({ page }) => {
  const state = createState();
  const fixture = await installConsoleFixture(page, state, { chatSuite: {} });
  await page.setViewportSize({ width: 320, height: 360 });
  await page.addInitScript(() => {
    localStorage.setItem('anima.appearance', JSON.stringify({ advancedInput: true }));
  });
  await page.goto('/');
  const input = page.getByPlaceholder('Message Anima…');
  await expect(input).toBeEditable();
  const add = page.getByRole('button', { name: 'Add', exact: true });
  await add.press('ArrowUp');
  await expect(page.getByRole('menuitem', { name: /Commands/ })).toBeFocused();
  await page.keyboard.press('Tab');
  const picker = page.getByRole('button', { name: /Change how it works/ });
  await expect(picker).toBeFocused();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await picker.press('ArrowDown');
  const menu = page.getByRole('menu');
  const header = await page.locator('.scenic-topbar').boundingBox();
  await expect(menu).toBeInViewport({ ratio: 1 });
  expect((await menu.boundingBox())!.y).toBeGreaterThanOrEqual(header!.y + header!.height);
  await page.keyboard.press('End');
  const allModels = page.getByRole('menuitem', { name: /All models in Settings/ });
  await expect(allModels).toBeFocused();
  await expect(allModels).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expect(picker).toBeFocused();
  await input.fill('A longer draft. '.repeat(70));
  await expect.poll(() => input.evaluate((el) => {
    const lineHeight = Number.parseFloat(getComputedStyle(el).lineHeight);
    return el.scrollHeight > el.clientHeight && el.clientHeight % lineHeight === 0;
  })).toBe(true);
  expect(state.runs).toHaveLength(0);
  fixture.assertClean();
});

test('resizing follows the latest turn only while the reader is at the bottom', async ({ page }) => {
  const state = createState();
  const chat = { ...session('chat:resize', 'Conversation'), mainChat: true, messageCount: 12 };
  state.sessions = [chat];
  state.messages[chat.id] = Array.from({ length: 12 }, (_, index) => ({
    id: 'reply-' + index, role: 'assistant' as const,
    text: 'These notes take up more lines when the conversation gets narrower. '.repeat(3) + index,
    attachments: [], metadata: {}, createdAtMs: Date.now() - 1000 * (12 - index),
  }));
  await installConsoleFixture(page, state, { chatSuite: {} });
  await page.goto('/');
  const messages = page.locator('.studio-message-scroller');
  const gap = () => messages.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  await expect(page.locator('.chat-turn')).toHaveCount(12);
  await expect.poll(gap).toBeLessThan(2);
  await page.setViewportSize({ width: 320, height: 610 });
  await expect.poll(gap).toBeLessThan(2);
  await messages.evaluate((el) => { el.scrollTop = 120; });
  const latest = page.getByRole('button', { name: /Jump to latest/ });
  await expect(latest).toBeVisible();
  await page.setViewportSize({ width: 390, height: 730 });
  await expect(latest).toBeVisible();
  await expect.poll(gap).toBeGreaterThan(200);
  await latest.click();
  await expect.poll(gap).toBeLessThan(2);
});

test('assistant replies use the full conversation width', async ({ page }) => {
  const state = createState();
  const chat = { ...session('chat:width', 'Conversation'), mainChat: true, messageCount: 1 };
  state.sessions = [chat];
  state.messages[chat.id] = [{
    id: 'answer', role: 'assistant', text: 'A reply that can use the full conversation width.',
    attachments: [], metadata: {}, createdAtMs: 1,
  }];
  await installConsoleFixture(page, state, { chatSuite: {} });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const reply = page.locator('.chat-turn.is-agent .scenic-agent-text');
  await expect(reply).toBeVisible();
  const widths = await reply.evaluate((element) => ({
    reply: element.getBoundingClientRect().width,
    turn: element.parentElement!.getBoundingClientRect().width,
  }));
  expect(widths.reply).toBeCloseTo(widths.turn, 0);
});

test('the plus menu offers attachment and stays aligned with the composer', async ({ page }) => {
  const state = createState();
  const chat = { ...session('chat:options', 'Conversation'), mainChat: true, messageCount: 0 };
  state.sessions = [chat];
  state.messages[chat.id] = [];
  await installConsoleFixture(page, state, { chatSuite: {} });
  await page.goto('/');
  const trigger = page.getByRole('button', { name: 'Add', exact: true });
  await trigger.click();
  const attach = page.getByRole('menuitem', { name: /Attach files/ });
  await expect(attach).toBeVisible();
  await expect(page.getByText('Spoken replies')).toHaveCount(0);
  await expect(page.getByText('Browser task')).toHaveCount(0);
  const menu = await page.getByRole('menu').filter({ has: attach }).boundingBox();
  const button = await trigger.boundingBox();
  expect(Math.abs(menu!.x - button!.x)).toBeLessThan(24);
  const chooser = page.waitForEvent('filechooser');
  await attach.click();
  await (await chooser).setFiles({ name: 'hello.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  // The fixture returns the stored attachment under its canonical name.
  const remove = page.getByRole('button', { name: 'Remove pixel.png' });
  await expect(remove).toBeVisible();
  await remove.click();
  await expect(page.getByRole('list', { name: 'Message attachments' })).toHaveCount(0);
});
test('the chat continues behind a transparent navigation bar without a day label', async ({ page }) => {
  const state = createState();
  const chat = { ...session('chat:seamless', 'Conversation'), mainChat: true, messageCount: 1 };
  state.sessions = [chat];
  state.messages[chat.id] = [{
    id: 'answer', role: 'assistant', text: 'A conversation reply.',
    attachments: [], metadata: {}, createdAtMs: Date.now() - 86_400_000,
  }];
  await installConsoleFixture(page, state, { chatSuite: {} });
  await page.goto('/');
  await expect(page.getByText('A conversation reply.', { exact: true })).toBeVisible();
  const bar = page.locator('.scenic-topbar');
  await expect(bar.locator('.header-context-day')).toHaveCount(0);
  expect(await bar.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
  expect(await page.locator('.studio-message-scroller').evaluate((element) => getComputedStyle(element).maskImage)).toBe('none');
});
