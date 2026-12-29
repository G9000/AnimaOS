/// <reference lib="dom" />
import { createHash } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { installConsoleFixture } from './fixtures/api';
import { about } from './fixtures/journeys';
import { createState, queuedRun, session } from './fixtures/state';

declare global {
  interface Window {
    testTalk?: {
      pulse(): void;
      track: MediaStreamTrack;
      close(): void;
    };
  }
}

const origin = 'http://127.0.0.1:18753';

async function syntheticMic(page: Page) {
  await page.addInitScript(() => {
    // Worklet requests bypass Playwright route interception. Load the built asset
    // through the fixture first and give its unchanged bytes to the real worklet.
    const prototype = Object.getPrototypeOf(
      new OfflineAudioContext(1, 128, 48_000).audioWorklet,
    );
    const add = prototype.addModule;
    prototype.addModule = async function (url: string) {
      const blob = await (await fetch(url)).blob();
      const local = URL.createObjectURL(blob);
      try {
        await add.call(this, local);
      } finally {
        URL.revokeObjectURL(local);
      }
    };
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext();
      await context.resume();
      const dest = context.createMediaStreamDestination();
      const track = dest.stream.getAudioTracks()[0];
      window.testTalk = {
        track,
        pulse() {
          const tone = context.createOscillator();
          const volume = context.createGain();
          tone.frequency.value = 240;
          volume.gain.value = 0.24;
          tone.connect(volume).connect(dest);
          tone.start();
          tone.stop(context.currentTime + 0.56);
        },
        close() {
          void context.close();
        },
      };
      return dest.stream;
    };
  });
}

async function fixtureForTalk(page: Page) {
  const state = createState();
  const chat = { ...session('chat:main', 'Conversation'), mainChat: true };
  state.sessions = [chat];
  state.messages[chat.id] = [];
  const fixture = await installConsoleFixture(page, state, {
    origin,
    chatSuite: {},
  });
  await syntheticMic(page);
  const speech = [
    'Show my notes.',
    'This week only.',
    'Actually, show tomorrow.',
  ];
  const turns: { key: string; body: Record<string, unknown> }[] = [];
  const streams: Record<string, unknown>[] = [];
  let warm = 0;
  let recordings = 0;
  await page.route(
    /\/api\/(?:voice\/local\/capabilities|agents\/[^/]+\/sessions\/[^/]+\/voice)$/,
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
  await page.route('**/api/voice/ming', (route) =>
    route.fulfill({
      json: {
        model: 'Ming-3.0-TTS-0.5B',
        status: 'ready',
        downloadBytes: 1801691983,
        downloadedBytes: 1801691983,
      },
    }),
  );
  await page.route(/\/voice\/local\/preview\/[^/]+\/check$/, (route) =>
    route.fulfill({ json: {} }),
  );
  await page.route('**/voice/talk/warm', (route) => {
    expect(route.request().postDataJSON()).toEqual({
      operationId: expect.any(String),
    });
    warm++;
    return route.fulfill({ status: 204 });
  });
  await page.route(/\/voice\/dictation\/[^/]+$/, (route) => {
    const wav = route.request().postDataBuffer()!;
    expect(route.request().headers()['content-type']).toBe('audio/wav');
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.readUInt32LE(24)).toBe(16_000);
    expect(wav.byteLength).toBeGreaterThan(12_000);
    return route.fulfill({ json: speech[recordings++] });
  });
  await page.route(/\/sessions\/[^/]+\/runs$/, async (route) => {
    const request = route.request();
    if (request.method() !== 'POST') return route.fallback();
    const body = request.postDataJSON();
    const key = request.headers()['idempotency-key'];
    expect(key).toBeTruthy();
    expect(body).toEqual({
      mode: turns.length === 1 ? 'steer' : 'queue',
      text: speech[turns.length],
      spoken: true,
      timeZone: expect.any(String),
    });
    turns.push({ key, body });
    if (body.mode === 'steer')
      return route.fulfill({
        status: 202,
        json: { run: state.runs[0], steer: { status: 'pending' } },
      });
    const run = queuedRun(
      chat.id,
      { text: body.text, attachmentIds: [], skill: null },
      key,
    );
    run.id = 'run_' + turns.length;
    state.runs.push(run);
    chat.activeRuns = 1;
    await route.fulfill({ status: 202, json: { run } });
  });
  await page.route('**/voice/talk', async (route) => {
    const input = route.request().postDataJSON();
    streams.push(input);
    // Silent PCM keeps the real playback queue active during an interruption.
    const packet = Buffer.alloc(44_100);
    const body = [
      { type: 'start', sampleRate: 44100, text: 'You have two notes.' },
      ...Array.from({ length: 16 }, () => ({
        type: 'audio',
        pcm: packet.toString('base64'),
      })),
      { type: 'done', bytes: packet.byteLength * 16 },
    ]
      .map((frame) => 'data: ' + JSON.stringify(frame) + '\n\n')
      .join('');
    await route.fulfill({ contentType: 'text/event-stream', body });
  });
  await page.goto(origin);
  await fixture.waitForStream();
  const input = page.getByPlaceholder('Message Anima…');
  await expect(input).toBeEditable();
  const pulse = () => page.evaluate(() => window.testTalk!.pulse());
  const micState = () =>
    page.evaluate(() => {
      const track = window.testTalk?.track;
      return track
        ? track.readyState === 'ended'
          ? 'ended'
          : track.enabled
            ? 'listening'
            : 'muted'
        : 'off';
    });
  const panel = page.getByRole('group', { name: 'Talk', exact: true });
  return {
    fixture,
    state,
    chat,
    input,
    turns,
    streams,
    panel,
    pulse,
    micState,
    warm: () => warm,
    recordings: () => recordings,
  };
}

test('Talk sends once, steers ongoing work, reads the matching final and accepts a spoken interruption', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const {
    fixture,
    state,
    chat,
    input,
    turns,
    streams,
    panel,
    pulse,
    micState,
    warm,
    recordings,
  } = await fixtureForTalk(page);
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true });
  await input.fill('Leave this unsent');
  await expect(button('Dictate message')).toBeVisible();
  await button('Talk').click();
  await expect(panel).toContainText('when you pause');
  expect(await micState()).toBe('off');
  expect(warm()).toBe(0);
  await button('Start talking').click();
  await expect(panel).toContainText('Listening');
  await expect.poll(warm).toBe(1);
  await expect.poll(micState).toBe('listening');
  await pulse();
  await expect.poll(() => turns.length).toBe(1);
  await expect(input).toHaveValue('Leave this unsent');
  const run = state.runs[0];
  fixture.start(run);
  await fixture.emit({ type: 'run.started', ...about(run), run });
  await expect(
    page.getByRole('region', { name: 'Anima is replying' }),
  ).toBeVisible();
  await pulse();
  await expect.poll(() => turns.length).toBe(2);
  expect(turns[1].key).not.toBe(turns[0].key);
  expect(streams).toHaveLength(0);
  const reply = 'You have two notes.\n\n' + 'Technical details. '.repeat(230);
  fixture.finish(run, reply);
  state.messages[chat.id].splice(1, 0, {
    id: 'correction',
    role: 'user',
    text: 'This week only.',
    attachments: [],
    metadata: { clientRequestId: turns[1].key, runId: run.id },
    createdAtMs: 15,
  });
  await fixture.emit({ type: 'run.completed', ...about(run), run });
  await expect(panel).toContainText('Speaking', { timeout: 10_000 });
  expect(streams).toEqual([
    {
      messageId: run.replyMessageId,
      operationId: expect.any(String),
      voice: 'US_Emma',
      consent: true,
      textSha256: createHash('sha256').update(reply).digest('hex'),
    },
  ]);
  await pulse();
  await expect.poll(() => turns.length).toBe(3);
  await expect(button('Skip reply')).toHaveCount(0);
  await expect(input).toHaveValue('Leave this unsent');
  expect(recordings()).toBe(3);
  expect(run.status).toBe('completed');
  await button('Mute microphone').click();
  await expect.poll(micState).toBe('muted');
  await button('Unmute microphone').click();
  await expect.poll(micState).toBe('listening');
  await button('End Talk').click();
  await expect.poll(micState).toBe('ended');
  await expect(button('Talk')).toBeFocused();
  await page.evaluate(() => window.testTalk?.close());
  expect(streams).toHaveLength(1);
  expect(
    fixture.calls.filter((call) => call.path.endsWith('/stop')),
  ).toHaveLength(0);
  fixture.assertClean();
});

test('Talk fits the phone composer, respects Escape and releases a hidden microphone', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const { fixture, turns, panel, micState } = await fixtureForTalk(page);
  const talk = page.getByRole('button', { name: 'Talk', exact: true });
  await expect(talk).toBeInViewport({ ratio: 1 });
  await talk.press('Enter');
  await expect(panel).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expect(talk).toBeFocused();
  expect(await micState()).toBe('off');
  await talk.press('Enter');
  await page.getByRole('button', { name: 'Start talking' }).click();
  await expect(panel).toContainText('Listening');
  await expect(panel.getByRole('button', { name: 'End Talk' })).toBeInViewport({
    ratio: 1,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', {
      get: () => true,
      configurable: true,
    });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(micState).toBe('ended');
  expect(turns).toEqual([]);
  await page.evaluate(() => window.testTalk?.close());
  fixture.assertClean();
});
