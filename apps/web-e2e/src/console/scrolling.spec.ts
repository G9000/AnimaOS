import { expect, test, type Locator } from '@playwright/test';
import { AGENT, createState, session } from './fixtures/state';
import { installConsoleFixture } from './fixtures/api';
import { pickFromMenu } from './fixtures/journeys';

function turns(start: number, count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: 'message-' + (start + index),
    role: 'assistant' as const,
    text: 'Field notes for stop ' + (start + index) + '.',
    createdAtMs: 1_800_000_000_000 + (start + index) * 60_000,
    attachments: [],
    metadata: {},
  }));
}

test('settings keep one readable column, with the page list beside it when there is room', async ({
  page,
}) => {
  const fixture = await installConsoleFixture(page, undefined, {
    chatSuite: {},
  });
  await page.goto('/#/you');
  const view = page.locator('.settings-view');
  const column = page.locator('.settings-window-page');
  const list = page.locator('.settings-nav-list');
  const composer = page.locator('.studio-composer');
  await expect(page.getByRole('tabpanel', { name: 'Profile' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Voice' })).toBeVisible();
  for (const width of [1920, 1440, 1180, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const box = (await column.boundingBox())!;
    expect(box.width).toBeLessThanOrEqual(720);
    expect(Math.abs(box.x * 2 + box.width - width)).toBeLessThanOrEqual(2);
    expect(
      await view.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    if (width >= 1180) {
      await view.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      const nav = (await list.boundingBox())!;
      expect(nav.x).toBeGreaterThanOrEqual(0);
      expect(nav.x + nav.width).toBeLessThanOrEqual(box.x);
      await expect(list.getByRole('button', { name: 'System' })).toBeInViewport(
        { ratio: 1 },
      );
    } else {
      await expect(list).toBeHidden();
      await expect(
        page.getByRole('button', { name: 'All settings' }),
      ).toBeVisible();
    }
    // The message box stays in reach, below the page.
    await expect(composer).toBeInViewport({ ratio: 1 });
    const bar = (await composer.boundingBox())!;
    const area = (await view.boundingBox())!;
    expect(bar.y).toBeGreaterThanOrEqual(area.y + area.height - 1);
  }
  fixture.assertClean();
});

async function expectCenteredJump(scroller: Locator) {
  const page = scroller.page();
  const latest = page.getByRole('button', { name: 'Jump to latest' });
  await expect(latest).toBeInViewport({ ratio: 1 });
  const jump = (await latest.boundingBox())!;
  const viewport = (await scroller.boundingBox())!;
  const composer = (await page.locator('.composer-bar').boundingBox())!;
  expect(
    Math.abs(jump.x + jump.width / 2 - (composer.x + composer.width / 2)),
  ).toBeLessThan(1);
  expect(jump.width).toBeLessThanOrEqual(44);
  expect(jump.height).toBeLessThanOrEqual(44);
  if (page.viewportSize()!.width < 768)
    expect(Math.min(jump.width, jump.height)).toBeGreaterThanOrEqual(44);
  expect(jump.y).toBeGreaterThanOrEqual(viewport.y);
  expect(jump.y + jump.height).toBeCloseTo(viewport.y + viewport.height, 0);
  expect(jump.y + jump.height).toBeLessThanOrEqual(composer.y);
  // Messages right beside the button must still take clicks and scroll gestures.
  const transcriptOnBothSides = await scroller.evaluate((el, button) => {
    const y = button.y + button.height / 2;
    return [button.x - 8, button.x + button.width + 8].every((x) =>
      el.contains(document.elementFromPoint(x, y)),
    );
  }, jump);
  expect(transcriptOnBothSides).toBe(true);
  return jump;
}

test('chat runs behind the navigation controls to the top of the window', async ({
  page,
}) => {
  const state = createState();
  const main = { ...session('chat:reading'), mainChat: true, messageCount: 35 };
  state.sessions = [main];
  state.messages[main.id] = turns(0, 35);
  const fixture = await installConsoleFixture(page, state, { chatSuite: {} });
  await page.goto('/');
  const scroller = page.locator('.studio-message-scroller');
  const top = page.locator('.scenic-topbar');
  const latest = page.getByRole('button', { name: /Jump to latest/ });
  await expect(page.locator('.chat-turn')).toHaveCount(35);
  for (const width of [1920, 1440, 1280, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 790 });
    await expect(top).toHaveCSS('border-bottom-width', '0px');
    const before = await scroller.boundingBox();
    // Let the resize restore the last turn before the reader scrolls up.
    await scroller.hover();
    await page.mouse.wheel(0, -500);
    await expectCenteredJump(scroller);
    const viewport = (await scroller.boundingBox())!;
    const text = (await page.locator('.chat-turn').first().boundingBox())!;
    expect(viewport).toEqual(before);
    // Messages reach the window's top edge.
    expect(viewport.y).toBe(0);
    const bar = (await top.boundingBox())!;
    const agent = (await page.locator('.agent-switch').boundingBox())!;
    expect(
      await page.evaluate(
        ([x, y]) =>
          Boolean(
            document
              .elementFromPoint(x, y)
              ?.closest('.studio-message-scroller'),
          ),
        [agent.x + agent.width + 12, bar.y + bar.height / 2],
      ),
    ).toBe(true);
    if (width >= 1280) {
      const identity = (await page.locator('.agent-switch').boundingBox())!;
      const actions = (await page
        .locator('.studio-topbar-actions')
        .boundingBox())!;
      expect(identity.x + identity.width).toBeLessThan(text.x);
      expect(actions.x).toBeGreaterThan(text.x + text.width);
    }
    // At the very start, the first message is clear of the controls.
    await scroller.evaluate((el) => {
      el.scrollTop = 0;
    });
    const first = (await page.locator('.chat-turn').first().boundingBox())!;
    expect(first.y).toBeGreaterThanOrEqual(bar.y + bar.height);
    await latest.press('Enter');
    await expect(latest).toBeHidden();
    expect(await scroller.boundingBox()).toEqual(before);
    await expect
      .poll(() =>
        scroller.evaluate(
          (el) => el.scrollHeight - el.clientHeight - el.scrollTop,
        ),
      )
      .toBeLessThan(2);
  }
  fixture.assertClean();
});

test('the jump arrow keeps scrolling native as the composer grows', async ({
  page,
}) => {
  const state = createState();
  const main = { ...session('chat:arrow'), mainChat: true, messageCount: 35 };
  state.sessions = [main];
  state.messages[main.id] = turns(0, 35);
  const fixture = await installConsoleFixture(page, state, { chatSuite: {} });
  await page.goto('/');
  await expect(page.locator('.chat-turn')).toHaveCount(35);
  const scroller = page.locator('.studio-message-scroller');
  const input = page.locator('[data-workspace-composer]');
  const latest = page.getByRole('button', { name: 'Jump to latest' });
  const offset = () => scroller.evaluate((el) => el.scrollTop);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 720 });
    await scroller.hover();
    const initialHeight = await scroller.evaluate((el) => el.scrollHeight);
    await page.mouse.wheel(0, -500);
    await expectCenteredJump(scroller);
    expect(await scroller.evaluate((el) => el.scrollHeight)).toBe(
      initialHeight,
    );
    const readingPosition = await offset();
    const draft = 'First line\nSecond line\nThird line';
    await input.fill(draft);
    const arrow = await expectCenteredJump(scroller);
    // Locator actions can scroll a sticky element into view before the gesture.
    await page.mouse.move(
      arrow.x + arrow.width / 2,
      arrow.y + arrow.height / 2,
    );
    expect(await offset()).toBe(readingPosition);
    await page.mouse.wheel(0, 160);
    await expect.poll(offset).toBeGreaterThan(readingPosition);
    await expect(latest).toBeInViewport({ ratio: 1 });
    await page.mouse.down();
    await page.mouse.up();
    await expect(latest).toBeHidden();
    await expect(input).toHaveValue(draft);
    await expect(
      page.getByText('Field notes for stop 34.', { exact: true }),
    ).toBeInViewport({ ratio: 1 });
    await input.fill('');
  }
  fixture.assertClean();
});

test('a short saved excerpt keeps the jump arrow by the composer', async ({
  page,
}) => {
  const state = createState();
  const main = { ...session('chat:excerpt'), mainChat: true, messageCount: 35 };
  state.sessions = [main];
  state.messages[main.id] = turns(0, 35);
  const fixture = await installConsoleFixture(page, state, { chatSuite: {} });
  await page.route(/\/sessions\/[^/]+\/messages\?/, (route) => {
    const anchor = new URL(route.request().url()).searchParams.get('anchor');
    if (!anchor) return route.fallback();
    return route.fulfill({
      json: {
        messages: turns(0, 2),
        anchorMessageId: anchor,
        nextBefore: null,
      },
    });
  });
  await page.goto(
    '/#/s/' + encodeURIComponent(main.id) + '?messageId=message-1',
  );
  const scroller = page.locator('.studio-message-scroller');
  await expect(page.locator('.chat-turn')).toHaveCount(2);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 820 });
    await expectCenteredJump(scroller);
  }
  await page.getByRole('button', { name: 'Jump to latest' }).click();
  await expect(page.getByText('Field notes for stop 34.')).toBeInViewport();
  await expect(
    page.getByRole('button', { name: 'Jump to latest' }),
  ).toBeHidden();
  fixture.assertClean();
});

test('a side chat keeps its actions in the bar and its messages uncut', async ({
  page,
}) => {
  const state = createState();
  const side = { ...session('chat:side', 'Workshop'), messageCount: 35 };
  state.sessions.push(side);
  state.messages[side.id] = turns(0, 35);
  const fixture = await installConsoleFixture(page, state, { chatSuite: {} });
  await page.goto('/#/s/' + encodeURIComponent(side.id));
  const scroller = page.locator('.studio-message-scroller');
  await expect(page.locator('.chat-turn')).toHaveCount(35);
  await expect(
    page.getByRole('button', { name: /^Anima, menu/ }),
  ).toContainText('Workshop');
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 550 : 700 });
    await scroller.hover();
    await page.mouse.wheel(0, -500);
    await expectCenteredJump(scroller);
    expect((await scroller.boundingBox())!.y).toBe(0);
    await page.getByRole('button', { name: 'Chat options' }).click();
    const options = page.getByRole('group', { name: 'Chat options' });
    await expect(options).toBeInViewport({ ratio: 1 });
    await options.getByText('Branch, undo or retry').click();
    for (const name of [
      'Branch chat',
      'Undo latest exchange',
      'Retry latest prompt',
    ]) {
      await expect(options.getByRole('button', { name })).toBeInViewport({
        ratio: 1,
      });
    }
    await expect(options).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Escape');
    await expect(options).toHaveCount(0);
  }
  fixture.assertClean();
});

test('a reply after hidden work keeps the same sender spacing as a plain reply', async ({
  page,
}) => {
  const state = createState();
  const main = { ...session('chat:reply'), mainChat: true, messageCount: 6 };
  state.sessions = [main];
  const [question, call, result, reply, followUp, plain] = turns(0, 6);
  state.messages[main.id] = [
    { ...question, role: 'user' },
    {
      ...call,
      text: '',
      metadata: { toolCalls: [{ id: 'lookup', name: 'read_file', args: {} }] },
    },
    { ...result, role: 'tool', metadata: { toolCallId: 'lookup' } },
    reply,
    { ...followUp, role: 'user' },
    plain,
  ];
  const fixture = await installConsoleFixture(page, state, { chatSuite: {} });
  await page.goto('/');
  const heads = page.locator('.chat-agent-head:visible');
  const replies = page.locator('.chat-turn.is-agent .chat-body');
  await expect(replies).toHaveCount(2);
  await expect(heads).toHaveCount(2);
  for (const width of [1440, 820, 680, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const gap = async (index: number) => {
      // Why: a new message slides up, so both edges must come from one moment.
      const body = await replies.nth(index).elementHandle();
      return heads
        .nth(index)
        .evaluate(
          (head, reply) =>
            reply!.getBoundingClientRect().top -
            head.getBoundingClientRect().bottom,
          body,
        );
    };
    const afterWork = await gap(0);
    expect(afterWork).toBeCloseTo(await gap(1), 0);
    expect(afterWork).toBeLessThanOrEqual(12);
  }
  await page.evaluate(() => {
    const key = 'anima.appearance';
    const newValue = JSON.stringify({ showWork: true });
    localStorage.setItem(key, newValue);
    window.dispatchEvent(new StorageEvent('storage', { key, newValue }));
  });
  await expect(page.getByRole('button', { name: /Worked for/ })).toBeVisible();
  await expect(heads).toHaveCount(2);
  fixture.assertClean();
});

test('approaching the start loads older turns once and preserves the visible text', async ({
  page,
}) => {
  const state = createState();
  const main = { ...session('chat:paging'), mainChat: true, messageCount: 48 };
  state.sessions = [main];
  state.messages[main.id] = turns(24, 24);
  const fixture = await installConsoleFixture(page, state, { chatSuite: {} });
  const requests: string[] = [];
  let release!: () => void;
  const older = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/\/sessions\/[^/]+\/messages\?/, async (route) => {
    const before = new URL(route.request().url()).searchParams.get('before');
    if (before) {
      requests.push(before);
      await older;
    }
    const end = before ? Number(before.slice('message-'.length)) : 48;
    const start = before ? end - 12 : 24;
    await route.fulfill({
      json: {
        messages: turns(start, end - start),
        nextBefore: start ? 'message-' + start : null,
      },
    });
  });
  await page.goto('/');
  const scroller = page.locator('.studio-message-scroller');
  await expect(page.locator('.chat-turn')).toHaveCount(24);
  const reference = page.getByText('Field notes for stop 27.', { exact: true });
  expect(requests).toEqual([]);
  const newest = page.getByText('Field notes for stop 47.', { exact: true });
  await expect(newest).toBeInViewport({ ratio: 1 });
  await scroller.hover();
  const distance = await scroller.evaluate((el) => el.scrollTop);
  await page.mouse.wheel(0, 150 - distance);
  let position = 0;
  try {
    await expect.poll(() => requests).toEqual(['message-24']);
    await scroller.evaluate((el) => {
      el.scrollTop = 90;
    });
    await expect(reference).toBeInViewport();
    position = (await reference.boundingBox())!.y;
    await expect(scroller).toHaveAttribute('aria-busy', 'true');
    await expect(
      scroller.getByRole('button', { name: /Loading older/ }),
    ).toHaveCount(0);
  } finally {
    release();
  }
  await expect(page.locator('.chat-turn')).toHaveCount(36);
  expect(requests).toEqual(['message-24']);
  await expect(reference).toBeInViewport();
  expect(Math.abs((await reference.boundingBox())!.y - position)).toBeLessThan(
    2,
  );
  await scroller.focus();
  await page.keyboard.press('Home');
  await expect(page.locator('.chat-turn')).toHaveCount(48);
  expect(requests).toEqual(['message-24', 'message-12']);
  await scroller.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect(
    page.getByText('Field notes for stop 0.', { exact: true }),
  ).toBeInViewport();
  await expect(
    scroller.getByRole('button', { name: 'Load older messages' }),
  ).toHaveCount(0);
  fixture.assertClean();
});

test('a short initial page fills the viewport without scrolling or a load button', async ({
  page,
}) => {
  const state = createState();
  const main = { ...session('chat:short'), mainChat: true, messageCount: 32 };
  state.sessions = [main];
  state.messages[main.id] = turns(31, 1);
  const fixture = await installConsoleFixture(page, state, { chatSuite: {} });
  const requests: string[] = [];
  await page.route(/\/sessions\/[^/]+\/messages\?/, async (route) => {
    const before = new URL(route.request().url()).searchParams.get('before');
    if (before) requests.push(before);
    const end = before ? Number(before.slice('message-'.length)) : 32;
    const start = end > 30 ? end - 1 : 10;
    await route.fulfill({
      json: {
        messages: turns(start, end - start),
        nextBefore: 'message-' + start,
      },
    });
  });
  await page.goto('/');
  await expect(page.locator('.chat-turn')).toHaveCount(22);
  await expect(
    page.getByText('Field notes for stop 31.', { exact: true }),
  ).toBeInViewport();
  await expect(
    page.getByRole('button', { name: 'Load older messages' }),
  ).toHaveCount(0);
  expect(requests).toEqual(['message-31', 'message-30']);
  fixture.assertClean();
});

async function croppedLabels(list: Locator, selector: string) {
  return list.evaluate((root, rows) => {
    const area = root.getBoundingClientRect();
    return Array.from(root.querySelectorAll<HTMLElement>(rows))
      .filter((el) => {
        const box = el.getBoundingClientRect();
        const css = getComputedStyle(el);
        if (
          !box.height ||
          box.bottom <= area.top ||
          box.top >= area.bottom ||
          css.visibility === 'hidden' ||
          Number(css.opacity) < 0.05
        )
          return false;
        return box.top < area.top - 2 || box.bottom > area.bottom + 2;
      })
      .map((el) => el.innerText.slice(0, 24));
  }, selector);
}

test('Search and History leave complete rows at their scrolling edges', async ({
  page,
}) => {
  const state = createState();
  state.sessions = Array.from({ length: 40 }, (_, i) => ({
    ...session('chat:' + i, 'Reading list ' + i),
    messageCount: 2,
    lastActivityAtMs: Date.now() - i * 60_000,
    kind: i % 2 ? ('discord' as const) : ('chat' as const),
  }));
  const fixture = await installConsoleFixture(page, state, { chatSuite: {} });
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Search' }).click();
  const commands = page.locator('.studio-command-results');
  await expect(
    commands.getByText('Reading list 39', { exact: true }),
  ).toBeAttached();
  await commands.evaluate((el) => {
    el.scrollTop = 295;
  });
  await expect
    .poll(() => croppedLabels(commands, '.studio-command-option'))
    .toEqual([]);
  await page.keyboard.press('ArrowUp');
  const current = commands.locator('[aria-selected="true"]');
  await expect(current).toBeInViewport({ ratio: 1 });
  await expect(current).toHaveCSS('opacity', '1');
  // A History refresh can reorder rows above the selected command.
  const moved = state.sessions.shift()!;
  state.sessions.push({ ...moved, title: 'Renamed chat' });
  await fixture.emit({
    type: 'session.updated',
    agentId: AGENT,
    sessionId: moved.id,
    seq: 0,
    at: Date.now(),
  });
  await expect(
    commands.getByText('Renamed chat', { exact: true }),
  ).toBeAttached();
  await expect(current).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => commands.evaluate((el) => el.scrollTop)).toBe(0);
  await page.keyboard.press('Escape');
  await pickFromMenu(page, 'See all chats');
  const history = page.locator('.session-list');
  await history.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect.poll(() => croppedLabels(history, '.session-row')).toEqual([]);
  const last = history.locator('[data-session-row]').last();
  await expect(last).toBeInViewport({ ratio: 1 });
  await history.locator('.session-row-actions').last().click();
  await expect(history.getByRole('menu')).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await last.focus();
  await page.keyboard.press('ArrowUp');
  await expect(history.locator('[data-session-row]:focus')).toBeInViewport({
    ratio: 1,
  });
  await page.getByRole('button', { name: 'Discord', exact: true }).click();
  await expect.poll(() => history.evaluate((el) => el.scrollTop)).toBe(0);
  await page.keyboard.press('Escape');
  fixture.assertClean();
});
