import { expect, test } from '@playwright/test';
import { installConsoleFixture } from './fixtures/api';
import { createState, session } from './fixtures/state';
import { pickFromMenu } from './fixtures/journeys';

function recent(name: string, lastActivityAtMs: number) {
  return {
    ...session('chat:' + name, name),
    messageCount: 1,
    lastActivityAtMs,
  };
}

test('the empty main chat offers only this agent’s recent conversations and editable ideas', async ({
  page,
}) => {
  const state = createState();
  const main = { ...session('chat:home'), mainChat: true };
  state.sessions = [
    main,
    recent('First', 1),
    recent('Third', 3),
    recent('Second', 2),
    recent('Latest', 4),
    { ...recent('Archived', 7), archived: true },
    { ...recent('Empty', 8), messageCount: 0 },
    { ...recent('Helper', 9), agentId: 'helper' },
    { ...recent('Job', 10), kind: 'job' },
  ];
  state.messages[main.id] = [];
  state.messages['chat:Latest'] = [
    {
      id: 'old',
      role: 'assistant',
      text: 'Previous conversation.',
      attachments: [],
      metadata: {},
      createdAtMs: Date.now(),
    },
  ];
  const fixture = await installConsoleFixture(page, state, { chatSuite: {} });
  await page.setViewportSize({ width: 390, height: 730 });
  await page.goto('/');
  const list = page.getByRole('group', { name: 'Recent chats' });
  await expect(list.getByRole('button')).toHaveText([
    /^Latest/,
    /^Third/,
    /^Second/,
  ]);
  await expect(page.locator('.companion-chat-panel .agent-avatar')).toHaveCount(
    0,
  );
  await page.getByRole('button', { name: 'Try a prompt' }).click();
  await page.getByRole('button', { name: /Plan my day/ }).click();
  const field = page.getByPlaceholder('Message Anima…');
  await expect(field).toHaveValue('Help me plan my day');
  await expect(list).toHaveCount(0);
  await field.fill('');
  await list.getByRole('button', { name: /^Latest/ }).click();
  await expect(
    page.getByText('Previous conversation.', { exact: true }),
  ).toBeVisible();
  await pickFromMenu(page, 'Main chat');
  await expect(list).toBeVisible();
  expect(state.runs).toHaveLength(0);
  fixture.assertClean();
});

test('short screens leave room for recent chats and keep all ten attachments reachable', async ({
  page,
}) => {
  const state = createState();
  const main = { ...session('chat:short'), mainChat: true };
  state.sessions = [
    main,
    recent('One', 1),
    recent('Two', 2),
    recent('Three', 3),
  ];
  state.messages[main.id] = [];
  const fixture = await installConsoleFixture(page, state, { chatSuite: {} });
  await page.setViewportSize({ width: 568, height: 320 });
  await page.goto('/');
  const recentChats = page.getByRole('group', { name: 'Recent chats' });
  await expect(recentChats.getByRole('button').first()).toBeInViewport({
    ratio: 1,
  });
  const input = page.locator('[data-workspace-composer]');
  await input.fill('Please read these files.');
  await page.getByLabel('Choose attachments').setInputFiles(
    Array.from({ length: 10 }, (_, index) => ({
      name: 'report-' + index + '.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Text ' + index),
    })),
  );
  const remove = page.getByRole('button', { name: 'Remove pixel.png' });
  await expect(remove).toHaveCount(10);
  const send = page.getByRole('button', { name: 'Send', exact: true });
  for (const width of [568, 320]) {
    await page.setViewportSize({ width, height: 320 });
    await expect(send).toBeInViewport({ ratio: 1 });
    await expect(input).toBeInViewport({ ratio: 1 });
    const bar = (await page.locator('.scenic-topbar').boundingBox())!;
    const tray = (await page.locator('.composer-tray').boundingBox())!;
    expect(tray.y).toBeGreaterThanOrEqual(bar.y + bar.height);
    for (const button of [remove.last(), remove.first()]) {
      await button.focus();
      await expect(button).toBeInViewport({ ratio: 1 });
    }
  }
  await remove.first().press('Enter');
  await expect(remove).toHaveCount(9);
  await expect(remove.first()).toBeFocused();
  expect(state.runs).toHaveLength(0);
  fixture.assertClean();
});

test('both speakers share a reading column and the composer is one box that rests on one line when narrow', async ({
  page,
}) => {
  const state = createState();
  const main = { ...session('chat:column'), mainChat: true, messageCount: 2 };
  state.sessions = [main];
  state.messages[main.id] = (['user', 'assistant'] as const).map(
    (role, index) => ({
      role,
      text: index ? 'I can help.' : 'Look at this draft.',
      id: String(index),
      createdAtMs: Date.now(),
      attachments: [],
      metadata: {},
    }),
  );
  const fixture = await installConsoleFixture(page, state, { chatSuite: {} });
  await page.goto('/');
  const user = page.locator('.chat-turn.is-user');
  const assistant = page.locator('.chat-turn.is-agent');
  await expect(user.getByText('You', { exact: true })).toBeVisible();
  await expect(assistant.getByText('Anima', { exact: true })).toBeVisible();
  const field = page.getByPlaceholder('Message Anima…');
  await expect(field).toBeEditable();
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 740 });
    const lines = page.locator('.chat-body, .composer-bar');
    const bounds = await lines.evaluateAll((nodes) =>
      nodes.map((node) => {
        const style = getComputedStyle(node);
        const box = node.getBoundingClientRect();
        return {
          x: box.x,
          width: box.width,
          background: style.backgroundColor,
          shadow: style.boxShadow,
        };
      }),
    );
    expect(bounds).toHaveLength(3);
    for (const box of bounds) {
      expect(box.x).toBeCloseTo(bounds[0].x, 0);
      expect(box.width).toBeCloseTo(bounds[0].width, 0);
      expect(box.shadow).toBe('none');
    }
    expect(bounds.map(({ background }) => background)).toEqual([
      'rgba(0, 0, 0, 0)',
      'rgba(0, 0, 0, 0)',
      'rgb(23, 23, 26)',
    ]);
    // Press empty space beside the greeting, as an owner leaving would.
    await page.mouse.click(4, 300);
    const add = page.getByRole('button', { name: 'Add', exact: true });
    const talk = page.getByRole('button', { name: 'Talk', exact: true });
    const below = async () => {
      const input = (await field.boundingBox())!;
      const rows = await Promise.all(
        [add, talk].map(async (control) => (await control.boundingBox())!.y),
      );
      expect(rows[0]).toBeCloseTo(rows[1], 0);
      return rows[0] >= input.y + input.height - 1;
    };
    // A narrow box opens up once it is used; a wide one never moves.
    expect(await below()).toBe(width > 600);
    await field.focus();
    await expect.poll(below).toBe(true);
    await expect(page.getByRole('button', { name: 'Send' })).toBeHidden();
    await field.fill('A draft that wraps onto multiple lines. '.repeat(12));
    await expect
      .poll(() => field.evaluate((el) => el.clientHeight))
      .toBeGreaterThan(40);
    await field.fill('');
  }
  fixture.assertClean();
});

test('a narrow advanced composer keeps the full line and an editable starter across navigation', async ({
  page,
}) => {
  const state = createState();
  const chat = {
    ...session('chat:draft', 'Conversation'),
    mainChat: true,
    messageCount: 0,
  };
  state.sessions = [chat];
  state.messages[chat.id] = [];
  await installConsoleFixture(page, state, { chatSuite: {} });
  await page.setViewportSize({ width: 320, height: 610 });
  await page.goto('/#/you/chat');
  await page
    .getByRole('switch', { name: /^Show Do, Plan and the model/ })
    .click();
  await page.getByRole('button', { name: 'Close settings' }).click();
  const field = page.getByPlaceholder('Message Anima…');
  await expect(field).toBeEditable();
  const bounds = await field.boundingBox();
  const add = page.getByRole('button', { name: 'Add', exact: true });
  expect(bounds!.width).toBeGreaterThan(240);
  expect((await add.boundingBox())!.y).toBeGreaterThanOrEqual(
    bounds!.y + bounds!.height,
  );
  await page.getByRole('button', { name: /Plan my day/ }).click();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Help me plan my day');
  await expect(
    page.getByRole('group', { name: 'Conversation starters' }),
  ).toHaveCount(0);
  await field.fill('My own version');
  await pickFromMenu(page, 'Memory');
  await page.getByRole('button', { name: 'Close settings' }).click();
  await expect(field).toHaveValue('My own version');
  expect(state.runs).toHaveLength(0);
});

test('composer menus stay below the header and let the keyboard leave on a short screen', async ({
  page,
}) => {
  const state = createState();
  const fixture = await installConsoleFixture(page, state, { chatSuite: {} });
  await page.setViewportSize({ width: 320, height: 360 });
  await page.addInitScript(() => {
    localStorage.setItem(
      'anima.appearance',
      JSON.stringify({ advancedInput: true }),
    );
  });
  await page.goto('/');
  const input = page.getByPlaceholder('Message Anima…');
  await expect(input).toBeEditable();
  const add = page.getByRole('button', { name: 'Add', exact: true });
  const menu = page.getByRole('menu');
  const header = await page.locator('.scenic-topbar').boundingBox();
  const expectMenuBelowHeader = async () => {
    await expect(menu).toBeInViewport({ ratio: 1 });
    expect((await menu.boundingBox())!.y).toBeGreaterThanOrEqual(
      header!.y + header!.height,
    );
  };
  const commands = page.getByRole('menuitem', { name: 'Commands' });
  await add.press('ArrowDown');
  await expect(
    page.getByRole('menuitem', { name: 'Attach files' }),
  ).toBeFocused();
  await expectMenuBelowHeader();
  await page.keyboard.type('co');
  await expect(commands).toBeFocused();
  await expect(commands).toBeInViewport({ ratio: 1 });
  await expect(input).toHaveValue('');
  await page.keyboard.press('Escape');
  await expect(add).toBeFocused();
  await add.press('ArrowUp');
  await expect(commands).toBeFocused();
  await page.keyboard.press('Tab');
  const picker = page.getByRole('button', { name: /Change how it works/ });
  await expect(picker).toBeFocused();
  await expect(menu).toHaveCount(0);
  await picker.press('ArrowDown');
  await expect(
    page.getByRole('menuitemradio', { name: /^Do\b/ }),
  ).toBeFocused();
  await expectMenuBelowHeader();
  await page.keyboard.press('End');
  const allModels = page.getByRole('menuitem', {
    name: /All models in Settings/,
  });
  await expect(allModels).toBeFocused();
  await expect(allModels).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expect(picker).toBeFocused();
  await input.fill('A longer draft. '.repeat(70));
  await expect
    .poll(() =>
      input.evaluate((el) => {
        const lineHeight = Number.parseFloat(getComputedStyle(el).lineHeight);
        return (
          el.scrollHeight > el.clientHeight &&
          el.clientHeight % lineHeight === 0
        );
      }),
    )
    .toBe(true);
  await page.setViewportSize({ width: 568, height: 320 });
  await input.fill('');
  await add.press('ArrowUp');
  await expect(commands).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('/');
  await expect(page.getByRole('listbox', { name: 'Commands' })).toBeInViewport({
    ratio: 1,
  });
  const send = page.getByRole('button', { name: 'Send', exact: true });
  await expect(add).toBeInViewport({ ratio: 1 });
  await expect(send).toBeInViewport({ ratio: 1 });
  await input.fill('');
  const talk = page.getByRole('button', { name: 'Talk', exact: true });
  await add.click();
  await page.getByRole('menuitem', { name: 'Success criteria' }).click();
  await page.getByRole('checkbox', { name: 'Check this result' }).check();
  const acceptance = page.getByRole('checkbox', {
    name: 'Require my acceptance',
  });
  await acceptance.focus();
  await expect(acceptance).toBeInViewport({ ratio: 1 });
  await expect(input).toBeInViewport({ ratio: 1 });
  await expect(add).toBeInViewport({ ratio: 1 });
  await expect(talk).toBeInViewport({ ratio: 1 });
  expect(state.runs).toHaveLength(0);
  fixture.assertClean();
});

test('resizing follows the latest turn only while the reader is at the bottom', async ({
  page,
}) => {
  const state = createState();
  const chat = {
    ...session('chat:resize', 'Conversation'),
    mainChat: true,
    messageCount: 12,
  };
  state.sessions = [chat];
  state.messages[chat.id] = Array.from({ length: 12 }, (_, index) => ({
    id: 'reply-' + index,
    role: 'assistant' as const,
    text:
      'These notes take up more lines when the conversation gets narrower. '.repeat(
        3,
      ) + index,
    attachments: [],
    metadata: {},
    createdAtMs: Date.now() - 1000 * (12 - index),
  }));
  await installConsoleFixture(page, state, { chatSuite: {} });
  await page.goto('/');
  const messages = page.locator('.studio-message-scroller');
  const gap = () =>
    messages.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  await expect(page.locator('.chat-turn')).toHaveCount(12);
  await expect.poll(gap).toBeLessThan(2);
  await page.setViewportSize({ width: 320, height: 610 });
  await expect.poll(gap).toBeLessThan(2);
  await messages.evaluate((el) => {
    el.scrollTop = 120;
  });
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
  const chat = {
    ...session('chat:width', 'Conversation'),
    mainChat: true,
    messageCount: 1,
  };
  state.sessions = [chat];
  state.messages[chat.id] = [
    {
      id: 'answer',
      role: 'assistant',
      text: 'A reply that can use the full conversation width.',
      attachments: [],
      metadata: {},
      createdAtMs: 1,
    },
  ];
  await installConsoleFixture(page, state, { chatSuite: {} });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const reply = page.locator('.chat-turn.is-agent .chat-body');
  await expect(reply).toBeVisible();
  const widths = await reply.evaluate((element) => ({
    reply: element.getBoundingClientRect().width,
    turn: element.parentElement!.getBoundingClientRect().width,
  }));
  expect(widths.reply).toBeCloseTo(widths.turn, 0);
});

test('the plus menu offers attachment and stays aligned with the composer', async ({
  page,
}) => {
  const state = createState();
  const chat = {
    ...session('chat:options', 'Conversation'),
    mainChat: true,
    messageCount: 0,
  };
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
  const menu = await page
    .getByRole('menu')
    .filter({ has: attach })
    .boundingBox();
  const button = await trigger.boundingBox();
  expect(Math.abs(menu!.x - button!.x)).toBeLessThan(24);
  const chooser = page.waitForEvent('filechooser');
  await attach.click();
  await (
    await chooser
  ).setFiles({
    name: 'hello.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('hello'),
  });
  // The fixture returns the stored attachment under its canonical name.
  const remove = page.getByRole('button', { name: 'Remove pixel.png' });
  await expect(remove).toBeVisible();
  await remove.click();
  await expect(
    page.getByRole('list', { name: 'Message attachments' }),
  ).toHaveCount(0);
});
test('the chat continues behind a transparent navigation bar without a day label', async ({
  page,
}) => {
  const state = createState();
  const chat = {
    ...session('chat:seamless', 'Conversation'),
    mainChat: true,
    messageCount: 1,
  };
  state.sessions = [chat];
  state.messages[chat.id] = [
    {
      id: 'answer',
      role: 'assistant',
      text: 'A conversation reply.',
      attachments: [],
      metadata: {},
      createdAtMs: Date.now() - 86_400_000,
    },
  ];
  await installConsoleFixture(page, state, { chatSuite: {} });
  await page.goto('/');
  await expect(
    page.getByText('A conversation reply.', { exact: true }),
  ).toBeVisible();
  const bar = page.locator('.scenic-topbar');
  await expect(bar.locator('.header-context-day')).toHaveCount(0);
  expect(
    await bar.evaluate((element) => getComputedStyle(element).backgroundColor),
  ).toBe('rgba(0, 0, 0, 0)');
  expect(
    await page
      .locator('.studio-message-scroller')
      .evaluate((element) => getComputedStyle(element).maskImage),
  ).toBe('none');
});
