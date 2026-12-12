import { expect, test } from '@playwright/test';
import { installConsoleFixture } from './fixtures/api';
import { AGENT, createState, session } from './fixtures/state';

test('a mounted orb follows the owner and system motion choices without a reload', async ({ page }) => {
  await installConsoleFixture(page, undefined, { chatSuite: {} });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
  await page.addInitScript(() => {
    // Count real frames on the visible agent only. A static canvas should
    // still redraw once after a colour or size change.
    const draw = WebGLRenderingContext.prototype.drawArrays;
    WebGLRenderingContext.prototype.drawArrays = function (mode, first, count) {
      draw.call(this, mode, first, count);
      if (this.canvas instanceof HTMLCanvasElement && this.canvas.closest('.agent-switch-trigger')) {
        this.canvas.dataset.frames = String(Number(this.canvas.dataset.frames ?? 0) + 1);
      }
    };
  });
  await page.goto('/#/appearance');
  const orb = page.locator('.agent-switch-trigger .halo-orb');
  await expect(orb).toBeVisible();
  test.skip(await orb.getAttribute('data-fallback') === 'true', 'WebGL unavailable on this browser');
  const canvas = orb.locator('canvas');
  const isMoving = () => canvas.evaluate(async (element) => {
    const frames = element.getAttribute('data-frames');
    for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
    return frames !== element.getAttribute('data-frames');
  });
  await expect.poll(isMoving).toBe(true);
  const reduce = page.getByRole('checkbox', { name: /Reduce motion/ });
  await reduce.check();
  await expect.poll(isMoving).toBe(false);
  const frames = await canvas.getAttribute('data-frames');
  await page.getByRole('radio', { name: 'Sage' }).check();
  await expect(canvas).not.toHaveAttribute('data-frames', frames!);
  await expect.poll(isMoving).toBe(false);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await reduce.uncheck();
  await expect.poll(isMoving).toBe(false);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect.poll(isMoving).toBe(true);
});

test('the phone section picker stays visible, resets scroll and keeps all skill actions in reach', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 610 });
  await installConsoleFixture(page, undefined, { chatSuite: {} });
  await page.goto('/#/appearance');
  const picker = page.getByRole('combobox', { name: 'Settings section' });
  await expect(picker).toHaveValue('appearance');
  const content = page.locator('.settings-window-page');
  await content.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await expect.poll(() => content.evaluate((el) => el.scrollTop)).toBeGreaterThan(50);
  await expect(picker).toBeInViewport();
  await page.setViewportSize({ width: 320, height: 360 });
  await picker.selectOption('profile');
  const mic = page.getByLabel('Chat microphone');
  await mic.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await expect(mic).toBeInViewport();
  await expect(picker).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 320, height: 610 });
  await picker.selectOption('skills');
  await expect(page.getByRole('heading', { name: 'Your skills' })).toBeInViewport();
  expect(await content.evaluate((el) => el.scrollTop)).toBe(0);
  await expect(page.getByText('Import skill folder', { exact: true })).toBeInViewport({ ratio: 1 });
  expect(await content.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
});

test('pending approvals stay reachable on a narrow light screen and Escape returns to the inbox trigger', async ({ page }) => {
  const state = createState();
  const chat = { ...session('chat:inbox', 'Conversation'), mainChat: true, messageCount: 0 };
  state.sessions = [chat];
  state.messages[chat.id] = [];
  state.approvals.push({
    id: 'approval-layout', agentId: AGENT, sessionId: chat.id, runId: 'run-inbox',
    toolCallId: 'call-1', tool: 'bash', class: 'exec', arguments: '{"command":"git status"}',
    argumentsTruncated: false, suggestedMatcher: { kind: 'command_prefix', value: 'git status' },
    matcherKinds: ['command_prefix', 'any'], createdAtMs: Date.now(), expiresAtMs: Date.now() + 1800000,
    status: 'pending', revision: 1, resolution: null,
  });
  await page.setViewportSize({ width: 320, height: 610 });
  await page.addInitScript(() => localStorage.setItem('anima.appearance', JSON.stringify({ theme: 'light' })));
  await installConsoleFixture(page, state, { chatSuite: {} });
  await page.goto('/');
  const trigger = page.getByRole('button', { name: /Inbox, 1 need you/ });
  await trigger.click();
  const inbox = page.getByRole('dialog', { name: 'Inbox' });
  await expect(inbox).toBeInViewport({ ratio: 1 });
  for (const name of ['Allow once', 'Deny', 'Open chat']) {
    await expect(inbox.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 });
  }
  await page.keyboard.press('Escape');
  await expect(inbox).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(state.approvals[0].status).toBe('pending');
});

test('an incomplete inventory leaves navigation working and command notes fit a phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 610 });
  await installConsoleFixture(page, undefined, { chatSuite: {} });
  await page.goto('/#/capabilities');
  await page.getByText('Registered tools and runtime details').click();
  await expect(page.getByText('The daemon returned an incomplete tool list.')).toBeVisible();
  await page.locator('.settings-mobile-navigation select').selectOption('runtime');
  const commands = page.getByRole('region', { name: 'Command line' });
  await expect(commands.getByText('anima logs --follow')).toBeVisible();
  expect(await commands.evaluate((el) => Array.from(el.querySelectorAll('*'))
    .every((node) => node.clientWidth === 0 || node.scrollWidth <= node.clientWidth + 1))).toBe(true);
});

test('mobile model settings keep the first control next to its description', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const origin = 'https://anima-console.test';
  await installConsoleFixture(page, undefined, { origin });
  await page.goto(origin + '/#/model');

  const heading = page.getByRole('heading', { name: 'Main model', exact: true });
  const section = page.locator('section.sk-section').filter({ has: heading });
  await expect(section.locator('.settings-model-summary')).toBeVisible();
  const gap = await section.evaluate((element) => {
    const description = element.querySelector('.sk-section-desc')!;
    const summary = element.querySelector('.settings-model-summary')!;
    return summary.getBoundingClientRect().top - description.getBoundingClientRect().bottom;
  });
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThan(24);
});
