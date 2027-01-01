import { expect, test } from '@playwright/test';
import { installConsoleFixture } from './fixtures/api';
import { openRow } from './fixtures/journeys';
import { AGENT, createState, session } from './fixtures/state';

test('Settings keeps the current page and all of its links reachable on a short desktop', async ({
  page,
}) => {
  const state = createState();
  state.agents[0].state.name = 'Research'.repeat(6);
  await page.setViewportSize({ width: 1180, height: 440 });
  await installConsoleFixture(page, state, { chatSuite: {} });
  await page.goto('/#/system');
  const list = page.locator('.settings-nav-list');
  const system = list.getByRole('button', { name: 'System' });
  const search = list.getByRole('searchbox', { name: 'Search settings' });
  await expect(system).toBeInViewport({ ratio: 1 });
  expect(
    await list.evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  await search.fill('log');
  await expect(
    list.getByRole('button', { name: 'Activity log System' }),
  ).toBeInViewport();
  await search.press('Enter');
  await expect(page.locator('#settings-log > summary')).toBeFocused();
  await expect(page.locator('#settings-log > summary')).toBeInViewport();
  await page.setViewportSize({ width: 320, height: 610 });
  const back = page.getByRole('button', { name: 'All settings' });
  await page.locator('.settings-view').evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(back).toBeInViewport({ ratio: 1 });
  await back.press('Enter');
  const index = page.getByRole('list', { name: 'Settings pages' });
  const entry = index.getByRole('button', { name: /^System/ });
  await expect(entry).toBeFocused();
  await expect(entry).toBeInViewport({ ratio: 1 });
  expect(
    await index.evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
});

test('Settings search opens the workspace editor and lets Tab reach the name', async ({
  page,
}) => {
  await installConsoleFixture(page, undefined, { chatSuite: {} });
  await page.goto('/#/memory');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  const query = page.getByRole('combobox', { name: 'Search commands' });
  await query.fill('workspace name');
  await query.press('Enter');
  await expect(page.locator('#settings-workspace > summary')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(
    page.getByRole('textbox', { name: 'Workspace name' }),
  ).toBeFocused();
});

test('personal tabs follow the keyboard and keep the agent draft until saved', async ({
  page,
}) => {
  const fixture = await installConsoleFixture(page, undefined, {
    chatSuite: {},
  });
  await page.goto('/#/you');
  const profile = page.getByRole('tab', { name: 'Profile' });
  await page.locator('#settings-profile > summary').click();
  const draft = page.getByRole('textbox', { name: 'Name', exact: true });
  await draft.fill('Unfinished name');
  await profile.press('ArrowRight');
  await expect(page).toHaveURL(/#\/you\/voice$/);
  await expect(page.getByRole('tab', { name: 'Voice' })).toBeFocused();
  await expect(page.getByRole('region', { name: 'Microphone' })).toBeVisible();
  await page.getByRole('tab', { name: 'Look' }).click();
  await expect(page.getByRole('tabpanel', { name: 'Look' })).toBeVisible();
  await page.getByRole('tab', { name: 'Notifications' }).click();
  await expect(
    page.getByRole('tabpanel', { name: 'Notifications' }),
  ).toBeVisible();
  await profile.click();
  await expect(draft).toBeVisible();
  await expect(draft).toHaveValue('Unfinished name');
  fixture.assertClean();
});

test('phone search opens the named setting and its tab without a detour', async ({
  page,
}) => {
  const fixture = await installConsoleFixture(page, undefined, {
    chatSuite: {},
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/#/settings');
  const search = page.getByRole('searchbox', { name: 'Search settings' });
  await search.fill('not a setting');
  await expect(page.getByText('No matching settings')).toBeVisible();
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await search.fill('voice');
  await search.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(
    page.getByRole('button', { name: /^Voice engine/ }),
  ).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');
  await search.fill('microphone');
  await search.press('Enter');
  await expect(page.getByRole('tab', { name: 'Voice' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('heading', { name: 'Microphone' })).toBeFocused();
  await page.getByRole('button', { name: 'All settings' }).click();
  await search.fill('accent');
  await page.getByRole('button', { name: /^Accent/ }).click();
  await expect(page.getByRole('tab', { name: 'Look' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.locator('#settings-accent > summary')).toBeFocused();
  await expect(page.locator('#settings-accent')).toHaveAttribute('open', '');
  fixture.assertClean();
});

test('search waits for a memory row and leaves focus alone after the user moves on', async ({
  page,
}) => {
  const fixture = await installConsoleFixture(page, undefined, {
    chatSuite: {},
  });
  const core = `**/api/agents/${AGENT}/core-memory`;
  let pending: (() => void) | undefined;
  await page.route(core, async (route) => {
    await new Promise<void>((resolve) => {
      pending = resolve;
    });
    await route.fallback();
  });
  await page.goto('/#/system');
  const search = page.getByRole('searchbox', { name: 'Search settings' });
  for (const moveAway of [false, true]) {
    await search.fill('About you');
    await search.press('Enter');
    await expect.poll(() => !!pending).toBe(true);
    await expect(
      page.getByRole('heading', { name: 'Memory', exact: true }),
    ).toBeFocused();
    if (moveAway) await search.click();
    pending!();
    pending = undefined;
    const row = page.locator('#settings-about > summary');
    await expect(row).toBeVisible();
    await expect(moveAway ? search : row).toBeFocused();
    await page
      .locator('.settings-nav')
      .getByRole('button', { name: 'System' })
      .click();
  }
  fixture.assertClean();
});

test('all settings pages keep their rows within the reading column with large type', async ({
  page,
}) => {
  const fixture = await installConsoleFixture(page, undefined, {
    chatSuite: {},
  });
  await page.addInitScript(() =>
    localStorage.setItem(
      'anima.appearance',
      JSON.stringify({
        theme: 'light',
        textSize: 'large',
        accent: 'sage',
        density: 'compact',
      }),
    ),
  );
  await page.goto('/#/you');
  const view = page.locator('.settings-view');
  for (const route of [
    'you',
    'you/voice',
    'you/look',
    'you/notifications',
    'memory',
    'permissions',
    'connections',
    'automations',
    'work',
    'models',
    'system',
  ]) {
    await page.evaluate((path) => {
      location.hash = '#/' + path;
    }, route);
    const [name, tab] = route.split('/');
    await expect(view).toHaveAttribute('data-page', name);
    if (tab)
      await expect(view.getByRole('tab', { name: tab })).toHaveAttribute(
        'aria-selected',
        'true',
      );
    await expect(view.locator('.sk-card:visible').first()).toBeVisible();
    for (const width of [320, 390, 768, 1180, 1440]) {
      await page.setViewportSize({ width, height: 740 });
      const wide = await view.evaluate((root) =>
        [
          root,
          ...root.querySelectorAll<HTMLElement>(
            '.settings-window-page, .sk-row, .section-tabs-list',
          ),
        ]
          .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
          .map((el) => el.className),
      );
      expect(wide, `${route} at ${width}px`).toEqual([]);
    }
  }
  fixture.assertClean();
});

test('a phone lists every page with how it stands, and comes back to the list', async ({
  page,
}) => {
  const fixture = await installConsoleFixture(page, undefined, {
    chatSuite: {},
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#/settings');
  const list = page.getByRole('list', { name: 'Settings pages' });
  await expect(list.getByRole('button')).toHaveCount(8);
  for (const name of [
    'You and Anima',
    'Memory',
    'Permissions',
    'Connections',
    'Automations',
    'Work',
    'Model and skills',
    'System',
  ]) {
    const entry = list.getByRole('button', { name: new RegExp(`^${name}`) });
    expect((await entry.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await entry.click();
    await expect(
      page
        .getByRole('region', { name: 'Settings', exact: true })
        .getByRole('heading', { name, exact: true, level: 2 })
        .first(),
    ).toBeVisible();
    await page.getByRole('button', { name: 'All settings' }).click();
    await expect(list).toBeVisible();
  }
  fixture.assertClean();
});

test('Tool rows keep their switch and count beside the name at every width', async ({
  page,
}) => {
  const fixture = await installConsoleFixture(page, undefined, {
    chatSuite: {},
  });
  // The name of the page this used to be.
  await page.goto('/#/capabilities');
  await openRow(page, 'Built-in tools');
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
        const box = (selector: string) =>
          row.querySelector(selector)!.getBoundingClientRect();
        const text = box('.sk-row-text'),
          count = box('.sk-meta'),
          toggle = box('[role="switch"]');
        return {
          textWidth: text.width,
          clear: text.right <= Math.min(count.left, toggle.left),
          countBelowSwitch: count.top >= toggle.bottom,
          overflow: row.scrollWidth - row.clientWidth,
        };
      }),
    );
    expect(bounds.length).toBeGreaterThan(0);
    for (const row of bounds) {
      expect(row.clear).toBe(true);
      expect(row.countBelowSwitch).toBe(width <= 560);
      expect(row.textWidth).toBeGreaterThan(120);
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

test('Settings actions keep their names and keyboard behavior on a phone', async ({
  page,
}) => {
  const fixture = await installConsoleFixture(page, undefined, {
    chatSuite: {},
  });
  await page.setViewportSize({ width: 320, height: 720 });
  for (const [path, section] of [
    ['automations', 'On a schedule'],
    ['models/skills', 'Skills'],
  ] as const) {
    await page.goto(`/#/${path}`);
    const create = page
      .getByRole('region', { name: section })
      .getByRole('button', { name: 'New', exact: true });
    await create.scrollIntoViewIfNeeded();
    await expect(create).toBeInViewport({ ratio: 1 });
    expect((await create.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  const create = page
    .getByRole('region', { name: 'Skills' })
    .getByRole('button', { name: 'New', exact: true });
  await create.focus();
  await page.keyboard.press('Enter');
  const editor = page.getByRole('form', { name: 'Skill editor' });
  await expect(editor).toBeVisible();
  await editor.getByRole('button', { name: 'Cancel' }).press('Enter');
  await expect(editor).toHaveCount(0);
  fixture.assertClean();
});

test('the theme pictures fill their choices and stay inside the section', async ({
  page,
}) => {
  await installConsoleFixture(page, undefined, { chatSuite: {} });
  await page.goto('/#/you/look');
  await openRow(page, 'Theme');
  const themes = page.getByRole('radiogroup', { name: 'Theme' });
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const group = (await themes.boundingBox())!;
    const pictures = themes.locator('.theme-card-picture');
    await expect(pictures).toHaveCount(3);
    for (const picture of await pictures.all()) {
      const box = (await picture.boundingBox())!;
      expect(box.width).toBeGreaterThan(group.width / 4);
      expect(box.y).toBeGreaterThanOrEqual(group.y);
      expect(box.y + box.height).toBeLessThanOrEqual(group.y + group.height);
    }
  }
  await themes.getByRole('radio', { name: 'Light' }).check();
  await expect(page.locator('html')).toHaveAttribute(
    'data-appearance-theme',
    'light',
  );
});

test('voice settings keep their controls and the sample within reach at every width', async ({
  page,
}) => {
  const fixture = await installConsoleFixture(page, undefined, {
    chatSuite: {},
  });
  await page.goto('/#/you/voice');
  const more = await openRow(page, 'More voice options');
  const engine = more.getByRole('combobox', { name: 'Turn speech into text' });
  await expect(engine).toHaveValue('local');
  const sample = more.getByRole('region', { name: 'Local voice preview' });
  const view = page.locator('.settings-view');
  for (const width of [1280, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 720 });
    for (const name of ['Check local model', 'Record sample']) {
      const action = sample.getByRole('button', { name, exact: true });
      await action.scrollIntoViewIfNeeded();
      await expect(action).toBeInViewport({ ratio: 1 });
      if (width < 768)
        expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    expect(
      await view.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
  }
  await engine.selectOption('browser');
  await expect(sample).toHaveCount(0);
  fixture.assertClean();
});

test('a mounted character follows the owner and system motion choices without a reload', async ({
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
    // Characters share one drawing surface, then copy onto their own canvas.
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (
      this: CanvasRenderingContext2D,
      ...args: unknown[]
    ) {
      Reflect.apply(draw, this, args);
      if (this.canvas.closest('.agent-switch-trigger'))
        this.canvas.dataset.frames = String(
          Number(this.canvas.dataset.frames ?? 0) + 1,
        );
    };
  });
  await page.goto('/#/you/chat');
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
  const reduce = page.getByRole('switch', { name: 'Keep characters still' });
  await reduce.click();
  await expect(reduce).toBeChecked();
  await expect.poll(isMoving).toBe(false);
  const frames = await canvas.getAttribute('data-frames');
  await openRow(page, 'Accent');
  await page.getByRole('radio', { name: 'Sage' }).check();
  await expect(canvas).not.toHaveAttribute('data-frames', frames!);
  await expect.poll(isMoving).toBe(false);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openRow(page, 'More about the chat');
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
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto('/#/logs');
  const active = page.locator('.settings-nav [aria-current="page"]');
  await expect(active).toHaveAccessibleName('System');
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

test('a phone opens each page at its top and a link to a part at that part', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 610 });
  await installConsoleFixture(page, undefined, { chatSuite: {} });
  await page.goto('/#/you');
  const view = page.locator('.settings-view');
  await expect(page.getByRole('tab', { name: 'Profile' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await view.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect
    .poll(() => view.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(50);
  await page.evaluate(() => {
    location.hash = '#/models';
  });
  await expect(
    page.getByRole('heading', { name: 'Model and skills' }),
  ).toBeInViewport();
  expect(await view.evaluate((el) => el.scrollTop)).toBe(0);
  await page.evaluate(() => {
    location.hash = '#/models/skills';
  });
  await expect(
    page.getByRole('heading', { name: 'Skills', exact: true }),
  ).toBeInViewport({ ratio: 1 });
  const row = await openRow(page, 'Import a skill');
  await row.scrollIntoViewIfNeeded();
  expect(
    await view.evaluate((el) => el.scrollWidth - el.clientWidth),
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
  // The chat's own box asks here, so the request waits in the inbox only
  // from somewhere else.
  await page.goto('/#/you');
  const trigger = page.getByRole('button', { name: 'Inbox, 1 waiting' });
  await trigger.click();
  const inbox = page.getByRole('dialog', { name: 'Inbox' });
  await expect(inbox).toBeInViewport({ ratio: 1 });
  await expect(inbox.getByRole('button', { name: 'Allow once' })).toHaveCount(
    0,
  );
  await expect(inbox.getByText('git status')).toHaveCount(0);
  await expect(
    inbox.getByRole('button', { name: 'Review request' }),
  ).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expect(inbox).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(state.approvals[0].status).toBe('pending');

  await trigger.click();
  await inbox.getByRole('button', { name: 'Review request' }).click();
  const card = inbox.getByRole('region', { name: 'Approval needed: bash' });
  await expect(card.getByLabel('Arguments')).toHaveText(
    '{"command":"git status"}',
  );
  const allow = card.getByRole('button', { name: 'Allow once' });
  await allow.scrollIntoViewIfNeeded();
  await expect(allow).toBeInViewport({ ratio: 1 });
  expect(
    await inbox.evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  expect(state.approvals[0].status).toBe('pending');
});

test('phone permission labels give each checkbox a full tap target and keep edits local', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const fixture = await installConsoleFixture(page, createState(), {
    chatSuite: {},
  });
  await page.goto('/#/permissions');
  const section = await openRow(page, 'Specific permissions');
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
  expect(
    await page
      .locator('.settings-form')
      .evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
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

test('a short permissions page keeps both the focused acknowledgement and Save reachable', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 480 });
  const fixture = await installConsoleFixture(page, createState(), {
    chatSuite: {},
  });
  await page.goto('/#/permissions');
  const mode = await openRow(page, 'Permission mode');
  await mode.getByText('Unrestricted', { exact: true }).click();
  const acknowledgement = mode.getByRole('checkbox', {
    name: /understand the risks/,
  });
  await acknowledgement.focus();
  const save = page.getByRole('button', { name: 'Save changes' });
  await expect(save).toBeDisabled();
  await expect(save).toBeInViewport({ ratio: 1 });
  await expect(acknowledgement).toBeInViewport({ ratio: 1 });
  const label = (await acknowledgement.locator('..').boundingBox())!;
  const bar = (await save.locator('..').boundingBox())!;
  expect(label.y + label.height).toBeLessThanOrEqual(bar.y);
  await acknowledgement.press('Space');
  await expect(save).toBeEnabled();
  await acknowledgement.press('Space');
  await expect(save).toBeDisabled();
  expect(fixture.calls.some(({ method }) => method === 'PATCH')).toBe(false);
  fixture.assertClean();
});

test('a narrow light profile keeps photo controls and agent confirmations readable', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 600 });
  await page.addInitScript(() =>
    localStorage.setItem(
      'anima.appearance',
      JSON.stringify({
        theme: 'light',
        textSize: 'large',
        advancedInput: true,
      }),
    ),
  );
  const fixture = await installConsoleFixture(page, createState(), {
    chatSuite: {},
  });
  await page.goto('/#/you');
  const profile = await openRow(page, 'Anima');
  const picture = profile.getByText('Picture', { exact: true });
  const photo = profile.getByRole('button', { name: 'Use a photo' });
  await photo.scrollIntoViewIfNeeded();
  await expect(photo).toBeInViewport({ ratio: 1 });
  expect((await picture.boundingBox())!.height).toBeLessThan(30);
  expect(await profile.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
    0,
  );
  await expect(page.locator('.composer-outcome')).toHaveCount(0);
  const manage = await openRow(page, 'Manage agent');
  for (const action of ['Archive', 'Reset', 'Delete']) {
    const trigger = manage.getByRole('button', { name: action + '…' });
    await trigger.click();
    const dialog = page.getByRole('alertdialog', { name: action + ' Anima?' });
    await expect(dialog).toBeInViewport({ ratio: 1 });
    await expect(dialog).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    expect((await dialog.boundingBox())!.width).toBeGreaterThanOrEqual(280);
    const cancel = dialog.getByRole('button', { name: 'Cancel' });
    await expect(cancel).toHaveCSS('color', 'rgb(33, 31, 34)');
    const confirm = dialog.getByRole('button', {
      name: new RegExp('^' + action),
    });
    await expect(confirm).toBeEnabled();
    await expect(confirm).toBeInViewport({ ratio: 1 });
    await expect(dialog).not.toContainText(/\b0 (chats|private memories)/);
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
  }
  expect(
    fixture.calls.filter(
      ({ method, path }) =>
        method !== 'GET' &&
        path.startsWith(`/api/agents/${AGENT}/`) &&
        /\/(archive|reset|delete)$/.test(path),
    ),
  ).toEqual([]);
  fixture.assertClean();
});

test('an incomplete inventory leaves navigation working and command notes fit a phone', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 610 });
  await installConsoleFixture(page, undefined, { chatSuite: {} });
  await page.goto('/#/permissions');
  await openRow(page, 'Every tool');
  await expect(
    page.getByText('The daemon returned an incomplete tool list.'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'All settings' }).click();
  await page.getByRole('button', { name: /^System/ }).click();
  const commands = await openRow(page, 'From a terminal');
  await expect(commands.getByText('anima logs --follow')).toBeVisible();
  expect(
    await commands.evaluate((el) =>
      Array.from(el.querySelectorAll('*'))
        // The arrow is still turning, so its corners may stick out a little.
        .filter(
          (node) =>
            node.clientWidth > 1 && node.scrollWidth > node.clientWidth + 4,
        )
        .map((node) => node.outerHTML.slice(0, 120)),
    ),
  ).toEqual([]);
});

test('the main model says which it is, and opens to its controls, on a phone', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const origin = 'https://anima-console.test';
  await installConsoleFixture(page, undefined, { origin });
  await page.goto(origin + '/#/model');
  await expect(page.getByTestId('main-model')).toContainText('test-model');
  const row = await openRow(page, 'Main model');
  const provider = row.getByRole('combobox', { name: 'Provider' });
  await expect(provider).toBeInViewport({ ratio: 1 });
  expect((await provider.boundingBox())!.height).toBeGreaterThanOrEqual(44);
});

test('Personality shows how the agent talks and what it picked up at every width', async ({
  page,
}) => {
  await installConsoleFixture(page, undefined, { chatSuite: {} });
  await page.goto('/#/you');
  const row = await openRow(page, 'Personality');
  await expect(
    row.getByRole('radio', { name: 'In your own words' }),
  ).toBeChecked();
  await expect(row.getByLabel('Who should I be?')).toHaveValue(
    'Synthetic browser personality.',
  );
  await row.getByRole('radio', { name: 'Playful' }).check();
  await expect(row.getByText(/doing two jobs/)).toBeVisible();
  await expect(row.getByText('Mondays need a soft start.')).toBeVisible();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 1100 });
    await expect(row.getByRole('button', { name: 'Save' })).toBeEnabled();
    expect(
      await row.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
  }
});
