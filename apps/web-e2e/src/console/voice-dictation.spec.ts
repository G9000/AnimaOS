import { expect, test } from '@playwright/test';
import { installConsoleFixture } from './fixtures/api';
import { openRow } from './fixtures/journeys';
import { createState, session } from './fixtures/state';

const origin = 'http://127.0.0.1:18753';
const capabilities =
  /\/api\/(?:agents\/[^/]+\/sessions\/[^/]+\/voice|voice\/local\/capabilities)$/;

test.use({
  launchOptions: {
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
    ],
  },
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    // Chromium fetches worklet modules outside page.route(). Load the same
    // built asset via the isolated static fixture, then run it in the worklet.
    const addModule = AudioWorklet.prototype.addModule;
    AudioWorklet.prototype.addModule = async function (url, options) {
      const response = await fetch(url);
      if (!response.ok) throw new Error('Missing audio worklet');
      const module = URL.createObjectURL(await response.blob());
      try {
        await addModule.call(this, module, options);
      } finally {
        URL.revokeObjectURL(module);
      }
    };
  });
});

test('defaults to Whisper and links to installation without offering browser speech', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const state = createState();
  const main = { ...session('chat:main', 'Conversation'), mainChat: true };
  state.sessions = [main];
  state.messages[main.id] = [];
  const fixture = await installConsoleFixture(page, state, {
    chatSuite: {},
    origin,
  });
  await page.addInitScript(() => {
    const media = navigator.mediaDevices;
    const open = media.getUserMedia.bind(media);
    media.getUserMedia = (options) => {
      document.documentElement.dataset.micOpened = 'true';
      return open(options);
    };
    Object.defineProperty(window, 'SpeechRecognition', {
      value: class {
        start() {
          document.documentElement.dataset.browserSpeech = 'true';
        }
      },
    });
  });
  let installs = 0;
  let ready = false;
  let checks = 0;
  const bytes = 82_653_683;
  let finishDownload!: () => void;
  const download = new Promise<void>((resolve) => {
    finishDownload = resolve;
  });
  await page.route('**/api/voice/whisper', async (route) => {
    if (route.request().method() === 'POST') {
      expect(route.request().postDataJSON()).toEqual({ consent: true });
      installs++;
      await download;
      ready = true;
    }
    await route.fulfill({
      json: {
        model: 'whisper-base',
        status: ready ? 'ready' : installs ? 'installing' : 'not_installed',
        downloadBytes: bytes,
        downloadedBytes: ready ? bytes : installs ? 42_000_000 : 0,
      },
    });
  });
  await page.route(capabilities, (route) =>
    route.fulfill({
      json: {
        version: 1,
        provider: 'local',
        model: 'whisper-base',
        available: ready,
        reason: ready ? 'available' : 'disabled',
      },
    }),
  );
  await page.route('**/api/voice/local/preview/*/check', async (route) => {
    expect(ready).toBe(true);
    checks++;
    await route.fulfill({ status: 204 });
  });
  await page.goto(origin);
  const input = page.locator('[data-workspace-composer]');
  await input.fill('Keep this draft');
  const setup = page.getByRole('link', {
    name: /Download Whisper for offline dictation/,
  });
  await expect(setup).toHaveAttribute('href', '#/you/microphone');
  await expect(page.getByText('Use browser in this tab')).toHaveCount(0);
  await setup.click();
  const install = page.getByRole('button', {
    name: 'Download Whisper · 83 MB',
  });
  await expect(install).toBeInViewport();
  const section = page.locator('#settings-microphone');
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(install).toBeVisible();
    expect(
      await section.evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBeLessThanOrEqual(1);
  }
  expect(installs).toBe(0);
  await install.click();
  await expect(
    section.getByRole('progressbar', { name: 'Whisper download' }),
  ).toBeVisible();
  await expect(section.getByText('Downloading Whisper… 50%')).toBeVisible();
  finishDownload();
  await expect(section.getByText(/Installed · Works offline/)).toBeVisible();
  await openRow(page, 'More voice options');
  await expect(
    section.getByRole('combobox', { name: 'Turn speech into text' }),
  ).toHaveValue('local');
  await section.getByRole('button', { name: 'Check local model' }).click();
  await expect(section.getByText('Local Whisper is ready.')).toBeVisible();
  expect(checks).toBe(1);
  await expect(page.locator('html')).not.toHaveAttribute(
    'data-mic-opened',
    'true',
  );
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goBack();
  await expect(input).toHaveValue('Keep this draft');
  const mic = page.getByRole('button', { name: 'Dictate message' });
  await expect(mic).toHaveAttribute('title', /Local Whisper/);
  await mic.click();
  await expect(page.getByText('Listening locally')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-mic-opened', 'true');
  await expect(page.locator('html')).not.toHaveAttribute(
    'data-browser-speech',
    'true',
  );
  await page.keyboard.press('Escape');
  await expect(input).toBeEditable();
  await expect(input).toHaveValue('Keep this draft');
  expect(installs).toBe(1);
  expect(state.messages[main.id]).toEqual([]);
  fixture.assertClean();
});

test('keeps an explicit automatic choice and asks before using browser speech', async ({
  page,
}) => {
  const fixture = await installConsoleFixture(page, undefined, {
    chatSuite: {},
    origin,
  });
  await page.route(capabilities, (route) =>
    route.fulfill({
      json: {
        version: 1,
        provider: 'local',
        model: 'whisper-base',
        available: false,
        reason: 'disabled',
      },
    }),
  );
  await page.goto(origin + '/#/you/microphone');
  const more = await openRow(page, 'More voice options');
  const engine = more.getByRole('combobox', { name: 'Turn speech into text' });
  await engine.selectOption('auto');
  await page.goto(origin);
  await page.locator('[data-workspace-composer]').fill('Keep this draft');
  await page.getByRole('button', { name: 'Dictate message' }).click();
  const warning = page.getByRole('alert').filter({ hasText: 'Whisper' });
  await expect(warning).toContainText('online speech service');
  await expect(
    warning.getByRole('button', { name: 'Use browser in this tab' }),
  ).toBeVisible();
  await warning.getByRole('link', { name: 'Voice settings' }).click();
  await openRow(page, 'More voice options');
  await expect(engine).toHaveValue('auto');
  fixture.assertClean();
});

test('phone search finds Whisper for attachments while dictation stays off', async ({
  page,
}) => {
  const fixture = await installConsoleFixture(page, undefined, {
    chatSuite: {},
    origin,
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.addInitScript(() => {
    localStorage.setItem(
      'anima.voiceSettings',
      JSON.stringify({ dictationEngine: 'off' }),
    );
    navigator.mediaDevices.getUserMedia = async () => {
      document.documentElement.dataset.micOpened = 'true';
      throw new Error('Microphone is off');
    };
  });
  let installs = 0;
  await page.route('**/api/voice/whisper', async (route) => {
    if (route.request().method() === 'POST') {
      expect(route.request().postDataJSON()).toEqual({ consent: true });
      installs++;
    }
    await route.fulfill({
      json: {
        model: 'whisper-base',
        status: installs ? 'ready' : 'not_installed',
        downloadBytes: 82_653_683,
        downloadedBytes: installs ? 82_653_683 : 0,
      },
    });
  });
  await page.goto(origin + '/#/settings');
  const search = page.getByRole('searchbox', { name: 'Search settings' });
  await search.fill('Whisper');
  await search.press('Enter');
  const install = page.getByRole('button', {
    name: 'Download Whisper · 83 MB',
  });
  await expect(install).toBeInViewport();
  expect(installs).toBe(0);
  await install.click();
  await expect(
    page.getByText('Installed for audio files. Dictation is off.'),
  ).toBeVisible();
  await expect(
    page.getByRole('combobox', { name: 'Input device' }),
  ).toHaveValue('off');
  await expect(page.locator('html')).not.toHaveAttribute(
    'data-mic-opened',
    'true',
  );
  expect(installs).toBe(1);
  fixture.assertClean();
});

test('records PCM, cancels, retries in memory and inserts at the cursor without sending', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const state = createState();
  const main = {
    ...session('chat:main', 'Conversation'),
    mainChat: true,
    messageCount: 0,
  };
  state.sessions = [main];
  state.messages[main.id] = [];
  const fixture = await installConsoleFixture(page, state, {
    chatSuite: {},
    origin,
  });
  await page.addInitScript(() => {
    localStorage.setItem(
      'anima.voiceSettings',
      JSON.stringify({
        language: 'en',
        dictionary: 'tea three code = T3 Code',
        autoClean: true,
      }),
    );
  });

  const uploads: { url: string; wav: Buffer }[] = [];
  await page.route(capabilities, (route) =>
    route.fulfill({
      json: {
        version: 1,
        provider: 'local',
        model: 'faster-whisper',
        available: true,
        reason: 'available',
      },
    }),
  );
  await page.route(/\/voice\/(?:dictation|local\/preview)\//, async (route) => {
    const request = route.request();
    expect(request.method()).toBe('POST');
    expect(request.headers()['content-type']).toBe('audio/wav');
    const url = request.url();
    const wav = request.postDataBuffer()!;
    uploads.push({ url, wav });
    if (uploads.length === 1) {
      fixture.expectHttpRefusal(url);
      return route.fulfill({ status: 429, json: { error: 'busy' } });
    }
    return route.fulfill({ json: 'um, use tea three code' });
  });

  await page.goto(origin);
  const input = page.locator('[data-workspace-composer]');
  await expect(input).toBeVisible();
  await input.fill('Please replace this today.');
  const select = () =>
    input.evaluate((field: HTMLTextAreaElement) => {
      field.focus();
      field.setSelectionRange(7, 19);
    });
  await select();
  const mic = page.getByRole('button', { name: 'Dictate message' });
  await expect(mic).toBeEnabled();
  await input.press('Control+Shift+d');
  const listening = page.getByText('Listening locally');
  await expect(listening).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(input).toBeEditable();
  await expect(input).toHaveValue('Please replace this today.');
  expect(uploads).toHaveLength(0);

  await select();
  await mic.click();
  await expect(listening).toBeVisible();
  const meter = page.locator('.voice-capture-bar .voice-level');
  await expect
    .poll(() =>
      meter
        .locator('span')
        .evaluateAll((bars) =>
          bars.some((bar) => bar.getBoundingClientRect().height > 3),
        ),
    )
    .toBe(true);
  await expect(
    page.getByRole('button', { name: 'Send', exact: true }),
  ).toBeHidden();
  await expect(page.locator('.composer-voice-status')).toBeInViewport();
  const bar = await page.locator('.voice-capture-bar').boundingBox();
  const field = await input.boundingBox();
  expect(bar!.y).toBeGreaterThanOrEqual(field!.y + field!.height - 1);

  await page.getByRole('button', { name: 'Done', exact: true }).click();
  const retry = page.getByRole('button', { name: 'Retry transcription' });
  await expect(retry).toBeVisible();
  await page.setViewportSize({ width: 390, height: 820 });
  await expect(retry).toBeInViewport();
  await expect(
    page.getByRole('button', { name: 'Discard', exact: true }),
  ).toBeInViewport();

  await retry.click();
  await expect(input).toHaveValue('Please use T3 Code today.');
  await page.getByRole('button', { name: 'Undo cleanup' }).click();
  await expect(input).toHaveValue('Please um, use T3 Code today.');
  expect(uploads).toHaveLength(2);
  expect(new URL(uploads[0].url).search).toBe('?language=en');
  expect(uploads[1].url).not.toBe(uploads[0].url);
  const { wav } = uploads[0];
  expect(uploads[1].wav.equals(wav)).toBe(true);
  expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
  expect(wav.readUInt16LE(20)).toBe(1);
  expect(wav.readUInt16LE(22)).toBe(1);
  expect(wav.readUInt32LE(24)).toBe(16000);
  expect(wav.readUInt16LE(34)).toBe(16);
  expect(wav.readUInt32LE(40)).toBe(wav.length - 44);
  expect(wav.length).toBeGreaterThan(3200);
  expect(state.messages[main.id]).toEqual([]);
  expect(
    fixture.calls.filter(
      (call) =>
        call.method === 'POST' && /\/(runs|attachments)$/.test(call.path),
    ),
  ).toEqual([]);
  fixture.assertClean();
});
