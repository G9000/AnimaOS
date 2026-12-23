import { expect, test } from '@playwright/test';
import { installConsoleFixture } from './fixtures/api';
import { AGENT, createState, session } from './fixtures/state';

test('Settings search makes room for the query and restores the shortcut on Escape', async ({
  page,
}) => {
  const fixture = await installConsoleFixture(page, undefined, {
    chatSuite: {},
  });
  await page.setViewportSize({ width: 1100, height: 720 });
  await page.goto('/#/appearance');
  const search = page.getByRole('searchbox', { name: 'Search settings' });
  const shortcut = page.locator('.settings-search kbd');
  await expect(shortcut).toBeVisible();
  const idleWidth = (await search.boundingBox())!.width;
  await search.fill('Permissions');
  await expect(shortcut).toBeHidden();
  expect((await search.boundingBox())!.width).toBeGreaterThan(idleWidth);
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await expect(shortcut).toBeVisible();
  fixture.assertClean();
});

test('Tool icons stay with their labels when descriptions wrap', async ({
  page,
}) => {
  const fixture = await installConsoleFixture(page, undefined, {
    chatSuite: {},
  });
  await page.goto('/#/capabilities');
  const tool = page.getByRole('switch', {
    name: 'Workspace files',
    exact: true,
  });
  await expect(tool).toBeVisible();
  const groups = page.locator('.settings-tool-group');
  for (const width of [1120, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 720 });
    const bounds = await groups.evaluateAll((rows) =>
      rows.map((row) => {
        const icon = row.querySelector('svg.ph-icon[aria-hidden="true"]');
        const title = row.querySelector('.sk-row-title')!;
        const text = document.createRange();
        text.selectNodeContents(title);
        const firstLine = text.getClientRects()[0];
        const box = icon?.getBoundingClientRect();
        const count = row.querySelector('.sk-meta')!.getBoundingClientRect();
        const toggle = row
          .querySelector('[role="switch"]')!
          .getBoundingClientRect();
        return {
          size: box?.width,
          offset: box
            ? Math.abs(
                box.y + box.height / 2 - firstLine.y - firstLine.height / 2,
              )
            : null,
          countBelowSwitch: count.top >= toggle.bottom,
          overflow: row.scrollWidth - row.clientWidth,
        };
      }),
    );
    expect(bounds.length).toBeGreaterThan(0);
    for (const row of bounds) {
      expect(row.size).toBe(16);
      expect(row.offset).toBeLessThan(3);
      expect(row.countBelowSwitch).toBe(width <= 560);
      expect(row.overflow).toBeLessThanOrEqual(1);
    }
  }
  const enabled = await tool.isChecked();
  await page.getByText('Workspace files', { exact: true }).click();
  await expect(tool).toBeChecked({ checked: !enabled });
  await tool.press('Space');
  await expect(tool).toBeChecked({ checked: enabled });
  fixture.assertClean();
});

test('Settings actions keep their names, keyboard behavior and icons on a phone', async ({
  page,
}) => {
  const fixture = await installConsoleFixture(page, undefined, {
    chatSuite: {},
  });
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto('/#/automations');
  for (const [section, actions] of [
    ['automations', ['New automation', 'Add heartbeat']],
    ['skills', ['New skill']],
  ] as const) {
    await page
      .locator('.settings-mobile-navigation select')
      .selectOption(section);
    for (const name of actions) {
      const action = page.getByRole('button', { name, exact: true });
      await expect(
        action.locator('svg.ph-icon[aria-hidden="true"]'),
      ).toBeVisible();
      await action.scrollIntoViewIfNeeded();
      await expect(action).toBeInViewport({ ratio: 1 });
    }
  }
  const create = page.getByRole('button', { name: 'New skill', exact: true });
  await create.focus();
  await page.keyboard.press('Enter');
  const editor = page.getByRole('form', { name: 'Skill editor' });
  await expect(editor).toBeVisible();
  await editor.getByRole('button', { name: 'Cancel' }).press('Enter');
  await expect(editor).toHaveCount(0);
  fixture.assertClean();
});

test('Profile keeps audio icons with their labels and sample controls within reach', async ({
  page,
}) => {
  const fixture = await installConsoleFixture(page, undefined, {
    chatSuite: {},
  });
  await page.goto('/#/profile');
  const voice = page.getByRole('region', { name: 'Voice input' });
  const mic = voice.getByRole('combobox', { name: 'Chat microphone' });
  await mic.selectOption('local');
  const sample = page.getByRole('region', { name: 'Local voice preview' });
  const panel = page.locator('.settings-window-page');
  for (const width of [1120, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 720 });
    const title = voice.getByText('Chat microphone', { exact: true });
    const icon = title.locator('svg.ph-icon');
    await expect(
      page.locator('.profile-playback .settings-item-icon .ph-icon'),
    ).toBeVisible();
    if (width < 768)
      await expect(
        page.locator('.settings-mobile-navigation .ph-icon'),
      ).toBeVisible();
    await expect(icon).toBeVisible();
    await expect(icon).toHaveAttribute('aria-hidden', 'true');
    const labelBox = (await title.boundingBox())!;
    const iconBox = (await icon.boundingBox())!;
    expect(iconBox.y + iconBox.height / 2).toBeCloseTo(
      labelBox.y + labelBox.height / 2,
      0,
    );
    for (const name of ['Check local model', 'Record sample']) {
      const action = sample.getByRole('button', { name, exact: true });
      await expect(action.locator('svg.ph-icon')).toBeVisible();
      await action.scrollIntoViewIfNeeded();
      await expect(action).toBeInViewport({ ratio: 1 });
      if (width < 768)
        expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    expect(
      await panel.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
  }
  await mic.selectOption('off');
  await expect(sample).toHaveCount(0);
  await expect(
    page
      .getByRole('button', { name: 'Preview', exact: true })
      .locator('svg.ph-icon'),
  ).toBeVisible();
  fixture.assertClean();
});

test('a mounted orb follows the owner and system motion choices without a reload', async ({
  page,
}) => {
  await installConsoleFixture(page, undefined, { chatSuite: {} });
  await page.emulateMedia({
    colorScheme: 'light',
    reducedMotion: 'no-preference',
  });
  await page.addInitScript(() => {
    // Count real frames on the visible agent only. A static canvas should
    // still redraw once after a colour or size change.
    const draw = WebGLRenderingContext.prototype.drawArrays;
    WebGLRenderingContext.prototype.drawArrays = function (mode, first, count) {
      draw.call(this, mode, first, count);
      if (
        this.canvas instanceof HTMLCanvasElement &&
        this.canvas.closest('.agent-switch-trigger')
      ) {
        this.canvas.dataset.frames = String(
          Number(this.canvas.dataset.frames ?? 0) + 1,
        );
      }
    };
  });
  await page.goto('/#/appearance');
  const orb = page.locator('.agent-switch-trigger .halo-orb');
  await expect(orb).toBeVisible();
  test.skip(
    (await orb.getAttribute('data-fallback')) === 'true',
    'WebGL unavailable on this browser',
  );
  const canvas = orb.locator('canvas');
  const isMoving = () =>
    canvas.evaluate(async (element) => {
      const frames = element.getAttribute('data-frames');
      for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
      return frames !== element.getAttribute('data-frames');
    });
  await expect.poll(isMoving).toBe(true);
  const reduce = page.getByRole('switch', { name: /Reduce motion/ });
  await reduce.click();
  await expect(reduce).toBeChecked();
  await expect.poll(isMoving).toBe(false);
  const frames = await canvas.getAttribute('data-frames');
  await page.getByRole('radio', { name: 'Sage' }).check();
  await expect(canvas).not.toHaveAttribute('data-frames', frames!);
  await expect.poll(isMoving).toBe(false);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await reduce.click();
  await expect(reduce).not.toBeChecked();
  await expect.poll(isMoving).toBe(false);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect.poll(isMoving).toBe(true);
});

test('deep links reveal the active settings item and long log entries fit the panel', async ({
  page,
}) => {
  await installConsoleFixture(page, undefined, { chatSuite: {} });
  const line = {
    seq: 1,
    at: Date.now(),
    level: 'warn',
    target: 'anima_daemon::workspace::file_preview',
    message:
      'Reading reports/' + 'quarterly-review-'.repeat(14) + 'summary.txt',
  };
  await page.route('**/api/logs?*', (route) =>
    route.fulfill({ json: { lines: [line], newestSeq: 1 } }),
  );
  await page.route('**/api/logs/stream*', (route) =>
    route.fulfill({
      contentType: 'text/event-stream',
      body: ': connected\n\n',
    }),
  );
  await page.setViewportSize({ width: 1024, height: 600 });
  await page.goto('/#/logs');
  const active = page.locator('.settings-window-nav [aria-current="page"]');
  await expect(active).toHaveAccessibleName('Logs');
  await expect(active).toBeInViewport({ ratio: 1 });
  const panel = page.locator('.system-log');
  await expect(panel.getByText(line.message)).toBeVisible();
  for (const width of [1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 600 });
    await expect
      .poll(() => panel.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
    const search = page.getByRole('searchbox', { name: 'Search logs' });
    expect((await search.boundingBox())!.width).toBeGreaterThan(110);
  }
});

test('the agent list wraps long model names and keeps phone actions in reach', async ({
  page,
}) => {
  const state = createState();
  const model = 'personal-' + 'local'.repeat(14);
  state.agents[0].state.config.model = model;
  await installConsoleFixture(page, state, { chatSuite: {} });
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto('/#/agents');
  const list = page.getByRole('region', { name: 'Agent list' });
  const row = list.getByRole('article', { name: 'Anima agent' });
  await expect(row).toHaveAttribute('aria-current', 'true');
  await expect(row.getByText('openai/' + model)).toBeVisible();
  const search = list.getByRole('searchbox', { name: 'Search agents' });
  const create = list.getByRole('button', { name: 'New agent' });
  const chat = row.getByRole('button', { name: 'Chat with Anima' });
  for (const button of [create, chat, page.locator('.agent-switch-trigger')]) {
    await expect(button).toBeInViewport({ ratio: 1 });
    const bounds = await button.boundingBox();
    expect(bounds!.height).toBeGreaterThanOrEqual(44);
    expect(bounds!.width).toBeGreaterThanOrEqual(44);
    expect(
      await button.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
  }
  await search.fill('missing-model');
  await list.getByRole('button', { name: 'Clear search' }).click();
  await expect(search).toBeFocused();
  await expect(row).toBeVisible();
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 680 });
    await expect
      .poll(() => list.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
  }
  await create.click();
  await expect(page).toHaveURL(/#\/new-agent$/);
});

test('the phone section picker stays visible, resets scroll and keeps all skill actions in reach', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 610 });
  await installConsoleFixture(page, undefined, { chatSuite: {} });
  await page.goto('/#/appearance');
  const picker = page.getByRole('combobox', { name: 'Settings section' });
  await expect(picker).toHaveValue('appearance');
  const content = page.locator('.settings-window-page');
  await content.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect
    .poll(() => content.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(50);
  await expect(picker).toBeInViewport();
  await page.setViewportSize({ width: 320, height: 360 });
  await picker.selectOption('profile');
  const mic = page.getByLabel('Chat microphone');
  await mic.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await expect(mic).toBeInViewport();
  await expect(picker).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 320, height: 610 });
  await picker.selectOption('skills');
  await expect(
    page.getByRole('heading', { name: 'Your skills' }),
  ).toBeInViewport();
  expect(await content.evaluate((el) => el.scrollTop)).toBe(0);
  await expect(
    page.getByText('Import skill folder', { exact: true }),
  ).toBeInViewport({ ratio: 1 });
  expect(
    await content.evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
});

test('pending approvals stay reachable on a narrow light screen and Escape returns to the inbox trigger', async ({
  page,
}) => {
  const state = createState();
  const chat = {
    ...session('chat:inbox', 'Conversation'),
    mainChat: true,
    messageCount: 0,
  };
  state.sessions = [chat];
  state.messages[chat.id] = [];
  state.approvals.push({
    id: 'approval-layout',
    agentId: AGENT,
    sessionId: chat.id,
    runId: 'run-inbox',
    toolCallId: 'call-1',
    tool: 'bash',
    class: 'exec',
    arguments: '{"command":"git status"}',
    argumentsTruncated: false,
    suggestedMatcher: { kind: 'command_prefix', value: 'git status' },
    matcherKinds: ['command_prefix', 'any'],
    createdAtMs: Date.now(),
    expiresAtMs: Date.now() + 1800000,
    status: 'pending',
    revision: 1,
    resolution: null,
  });
  await page.setViewportSize({ width: 320, height: 610 });
  await page.addInitScript(() =>
    localStorage.setItem(
      'anima.appearance',
      JSON.stringify({ theme: 'light' }),
    ),
  );
  await installConsoleFixture(page, state, { chatSuite: {} });
  await page.goto('/');
  const trigger = page.getByRole('button', { name: /Inbox, 1 need you/ });
  await trigger.click();
  const inbox = page.getByRole('dialog', { name: 'Inbox' });
  await expect(inbox).toBeInViewport({ ratio: 1 });
  for (const name of ['Allow once', 'Deny', 'Open chat']) {
    await expect(
      inbox.getByRole('button', { name, exact: true }),
    ).toBeInViewport({ ratio: 1 });
  }
  await page.keyboard.press('Escape');
  await expect(inbox).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(state.approvals[0].status).toBe('pending');
});

test('phone permission labels give each checkbox a full tap target and keep edits local', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const fixture = await installConsoleFixture(page, createState(), {
    chatSuite: {},
  });
  await page.goto('/#/capabilities');
  await page.getByText('Specific permissions', { exact: true }).click();
  const section = page.locator('.settings-tools-advanced');
  const checks = section.getByRole('checkbox');
  const history = section.getByRole('checkbox', {
    name: 'Allow reading conversation context',
  });
  await expect(history).toBeVisible();
  expect(
    await checks.evaluateAll((items) =>
      items.every((item) =>
        Array.from((item as HTMLInputElement).labels ?? []).some((label) => {
          const { width, height } = label.getBoundingClientRect();
          return width >= 44 && height >= 44;
        }),
      ),
    ),
  ).toBe(true);
  const original = await history.isChecked();
  await section
    .getByText('Allow reading conversation context', { exact: true })
    .click();
  await expect(history).toBeChecked({ checked: !original });
  const save = page.getByRole('button', { name: 'Save changes' });
  await expect(save).toBeVisible();
  await history.press('Space');
  await expect(history).toBeChecked({ checked: original });
  await expect(save).toBeHidden();
  expect(
    fixture.calls.filter(
      ({ method, path }) =>
        method === 'PATCH' && path === `/api/agents/${AGENT}`,
    ),
  ).toEqual([]);
});

test('an incomplete inventory leaves navigation working and command notes fit a phone', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 610 });
  await installConsoleFixture(page, undefined, { chatSuite: {} });
  await page.goto('/#/capabilities');
  await page.getByText('Registered tools and runtime details').click();
  await expect(
    page.getByText('The daemon returned an incomplete tool list.'),
  ).toBeVisible();
  await page
    .locator('.settings-mobile-navigation select')
    .selectOption('runtime');
  const commands = page.getByRole('region', { name: 'Command line' });
  await expect(commands.getByText('anima logs --follow')).toBeVisible();
  expect(
    await commands.evaluate((el) =>
      Array.from(el.querySelectorAll('*')).every(
        (node) =>
          node.clientWidth === 0 || node.scrollWidth <= node.clientWidth + 1,
      ),
    ),
  ).toBe(true);
});

test('mobile model settings keep the first control next to its description', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const origin = 'https://anima-console.test';
  await installConsoleFixture(page, undefined, { origin });
  await page.goto(origin + '/#/model');

  const heading = page.getByRole('heading', {
    name: 'Main model',
    exact: true,
  });
  const section = page.locator('section.sk-section').filter({ has: heading });
  await expect(section.locator('.settings-model-summary')).toBeVisible();
  const gap = await section.evaluate((element) => {
    const description = element.querySelector('.sk-section-desc')!;
    const summary = element.querySelector('.settings-model-summary')!;
    return (
      summary.getBoundingClientRect().top -
      description.getBoundingClientRect().bottom
    );
  });
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThan(24);
});
