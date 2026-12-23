import { expect, test } from '@playwright/test';
import { installConsoleFixture } from './fixtures/api';
import { createState, session } from './fixtures/state';

const origin = 'http://127.0.0.1:18753';
test.use({
  launchOptions: {
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
    ],
  },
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
  await page.route(
    /\/api\/(?:agents\/[^/]+\/sessions\/[^/]+\/voice|voice\/local\/capabilities)$/,
    (route) =>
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
