/// <reference lib="dom" />
import { createHash } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { installConsoleFixture } from './fixtures/api';
import { about } from './fixtures/journeys';
import { createState, queuedRun, session } from './fixtures/state';

declare global {
  interface Window {
    testCamera?: { id: string; track: MediaStreamTrack }[];
    testDisplay?: { requests: number; deny: boolean; track?: MediaStreamTrack };
    testLive?: {
      modes: boolean[];
      models: (string | undefined)[];
      emit(event: Record<string, unknown>): void;
      inputs: {
        type: string;
        index?: number;
        size?: [number, number];
        key?: string;
        outcome?: string;
      }[];
      consent: boolean;
      closed: boolean;
    };
    testTalk?: {
      requests: number;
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
        requests: (window.testTalk?.requests ?? 0) + 1,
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

async function fixtureForTalk(page: Page, live = true) {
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
  if (live)
    await page.route('**/api/voice/live/models', (route) =>
      route.fulfill({ json: { enabled: true, active: null, models: [] } }),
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
  await expect(button('Live')).toHaveCount(0);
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
  await setHidden(page, true);
  await expect.poll(micState).toBe('ended');
  expect(turns).toEqual([]);
  await page.evaluate(() => window.testTalk?.close());
  fixture.assertClean();
});

test('Live stays out of chat, settings and search until the computer turns it on', async ({
  page,
}) => {
  const { panel, fixture } = await fixtureForTalk(page, false);
  await page.evaluate(() =>
    localStorage.setItem('anima.voiceSettings', '{"miniCpmLive":true}'),
  );
  await page.reload();
  await page.getByRole('button', { name: 'Talk', exact: true }).click();
  await expect(panel).toContainText('when you pause');
  await expect(panel).not.toContainText('Live');
  await page.evaluate(() => (location.hash = '#/you/voice'));
  await expect(page.getByRole('region', { name: 'Microphone' })).toBeVisible();
  await expect(page.getByText('Live conversation')).toHaveCount(0);
  await page.getByRole('searchbox', { name: /settings/i }).fill('minicpm');
  await expect(page.getByRole('link', { name: /MiniCPM/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /MiniCPM/ })).toHaveCount(0);
  await page.evaluate(() => window.testTalk?.close());
  fixture.assertClean();
});

async function enableLive(page: Page) {
  await page.getByRole('button', { name: 'Talk', exact: true }).click();
  await page.getByRole('link', { name: /Enable MiniCPM Live/ }).click();
  const toggle = page.getByRole('switch', { name: 'MiniCPM Live' });
  await expect(toggle).not.toBeChecked();
  await expect(page.getByText(/full GPU acceleration/i)).toBeVisible();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await page.reload();
  await expect(toggle).toBeChecked();
  expect(await page.evaluate(() => !!window.testTalk)).toBe(false);
  await page.getByRole('button', { name: 'Close settings' }).click();
  await expect(
    page.getByRole('button', { name: 'Talk', exact: true }),
  ).toBeEnabled();
}

async function liveTransport(page: Page) {
  await page.evaluate(() => {
    const original = globalThis.fetch.bind(globalThis);
    let stream: ReadableStreamDefaultController<Uint8Array>;
    const live: NonNullable<Window['testLive']> = {
      consent: false,
      modes: [],
      models: [],
      closed: false,
      inputs: [],
      emit(event) {
        stream.enqueue(
          new TextEncoder().encode('data: ' + JSON.stringify(event) + '\n\n'),
        );
      },
    };
    window.testLive = live;
    let operation = '';
    globalThis.fetch = async (input, init) => {
      const path = new URL(
        input instanceof Request ? input.url : String(input),
        location.href,
      ).pathname;
      if (
        operation &&
        init?.method === 'DELETE' &&
        path.endsWith('/voice/speech/' + operation)
      ) {
        live.closed = true;
        return new Response(null, { status: 204 });
      }
      if (!/\/voice\/live\/(?!models$)/.test(path))
        return original(input, init);
      const body = JSON.parse(String(init?.body));
      if (init?.method === 'POST') {
        operation = path.split('/').at(-1)!;
        live.consent = body.consent === true;
        live.modes.push(body.screen === true);
        live.models.push(body.model);
        const response = new ReadableStream<Uint8Array>({
          start(controller) {
            stream = controller;
            live.emit({ type: 'ready' });
          },
        });
        return new Response(response, {
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      if (
        !operation ||
        !path.endsWith('/' + operation) ||
        init?.method !== 'PUT'
      )
        throw new Error('Unknown voice operation');
      if (body.type === 'audio') {
        if (atob(body.pcm).length !== 32000)
          throw new Error('Unexpected PCM size');
        if (Boolean(body.jpeg) !== live.modes.at(-1))
          throw new Error('Unexpected display mode');
        if (body.jpeg) {
          const data = Uint8Array.from(atob(body.jpeg), (c) => c.charCodeAt(0));
          if (data.length > 256 * 1024) throw new Error('Large screen frame');
          const image = await createImageBitmap(
            new Blob([data], { type: 'image/jpeg' }),
          );
          live.inputs.push({
            type: 'audio',
            index: body.index,
            size: [image.width, image.height],
          });
          image.close();
        } else live.inputs.push({ type: 'audio', index: body.index });
      } else live.inputs.push(body);
      return new Response(null, { status: 204 });
    };
  });
  return {
    emit: (event: Record<string, unknown>) =>
      page.evaluate((e) => window.testLive!.emit(e), event),
    inputs: () => page.evaluate(() => window.testLive!.inputs),
    count: () =>
      page.evaluate(
        () => window.testLive!.inputs.filter((i) => i.type === 'audio').length,
      ),
  };
}

async function syntheticScreen(page: Page) {
  await page.evaluate(() => {
    const chooser = {
      requests: 0,
      deny: false,
      track: undefined as MediaStreamTrack | undefined,
    };
    window.testDisplay = chooser;
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
      value: async (options: DisplayMediaStreamOptions) => {
        chooser.requests++;
        if (options.audio !== false)
          throw new Error('Unexpected display audio');
        if (chooser.deny)
          throw new DOMException('Cancelled', 'NotAllowedError');
        const canvas = document.createElement('canvas');
        canvas.width = 1920;
        canvas.height = 1080;
        const ctx = canvas.getContext('2d')!;
        const stream = canvas.captureStream(4);
        const track = stream.getVideoTracks()[0];
        chooser.track = track;
        const draw = () => {
          ctx.fillStyle = '#0670ed';
          ctx.fillRect(0, 0, 1920, 1080);
          ctx.fillStyle = 'white';
          ctx.font = 'bold 84px sans-serif';
          ctx.fillText('Demo 732', 400, 540);
          if (track.readyState === 'live') setTimeout(draw, 250);
        };
        draw();
        return stream;
      },
    });
  });
}

test('Live shares only the chosen screen, pauses both inputs and switches back to voice with a single microphone', async ({
  page,
}) => {
  test.setTimeout(55_000);
  const { panel, micState, fixture, turns, pulse } = await fixtureForTalk(page);
  await enableLive(page);
  await syntheticScreen(page);
  const { inputs, emit } = await liveTransport(page);
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true });
  await expect(button('Live')).toBeInViewport({ ratio: 1 });
  await button('Live').click();
  await expect(button('Share screen')).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => window.testDisplay!.requests)).toBe(0);
  await button('Share screen').click();
  await expect.poll(micState).toBe('listening');
  await expect(panel.locator('video')).toBeVisible();
  await expect(panel).toContainText('Screen shared');
  await expect.poll(async () => (await inputs())[0]?.size).toEqual([896, 504]);
  await pulse();
  await expect
    .poll(async () => (await inputs()).length)
    .toBeGreaterThanOrEqual(3);
  await emit({
    type: 'offer',
    key: 'bb7294fc-ba4d-44b0-8d4b-4b66af342985',
    text: 'Test request from a shared window.',
  });
  await expect(button('Send now')).toBeVisible();
  await expect(panel).not.toContainText('Sending to');
  await button('Cancel task').click();
  await button('Pause both').click();
  await expect.poll(micState).toBe('muted');
  await expect(panel.locator('video')).not.toBeVisible();
  await expect(panel).toContainText('Sharing paused');
  expect(await page.evaluate(() => window.testDisplay!.track!.enabled)).toBe(
    false,
  );
  await button('Resume both').click();
  const frames = (await inputs()).filter((i) => i.size).length;
  await expect
    .poll(async () => (await inputs()).filter((i) => i.size).length)
    .toBeGreaterThan(frames);
  await button('Stop sharing').click();
  await expect.poll(micState).toBe('listening');
  expect(await page.evaluate(() => window.testDisplay!.track!.readyState)).toBe(
    'ended',
  );
  await expect(panel.locator('video')).toHaveCount(0);
  await expect.poll(inputs).toContainEqual({ type: 'audio', index: 0 });
  expect(await page.evaluate(() => window.testLive!.modes)).toEqual([
    true,
    false,
  ]);
  await button('Share screen').click();
  await expect(panel.locator('video')).toBeVisible();
  await page.evaluate(() =>
    window.testDisplay!.track!.dispatchEvent(new Event('ended')),
  );
  await expect.poll(micState).toBe('listening');
  await expect(button('Share screen')).toBeEnabled();
  expect(await page.evaluate(() => window.testLive!.modes)).toEqual([
    true,
    false,
    true,
    false,
  ]);
  expect(await page.evaluate(() => window.testDisplay!.requests)).toBe(2);
  expect(await page.evaluate(() => window.testTalk!.requests)).toBe(1);
  expect(turns).toEqual([]);
  await button('End Talk').click();
  await expect.poll(micState).toBe('ended');
  await expect(button('Live')).toBeFocused();
  await page.evaluate(() => window.testTalk?.close());
  fixture.assertClean();
});

test('Live setup keeps both start choices visible without opening devices', async ({
  page,
}) => {
  const { fixture, micState, panel, input } = await fixtureForTalk(page);
  await enableLive(page);
  await syntheticScreen(page);
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true });
  await input.fill('Unsent draft');
  await button('Live').press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Anima Live' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveCSS('color-scheme', 'dark');
  await expect(panel.getByRole('timer')).toHaveCount(0);
  for (const [width, height] of [
    [1280, 820],
    [740, 360],
    [320, 568],
  ]) {
    await page.setViewportSize({ width, height });
    for (const action of ['Start Live', 'Camera', 'Share screen', 'Cancel']) {
      await expect(button(action)).toBeInViewport({ ratio: 1 });
      expect(
        (await button(action).boundingBox())?.height,
      ).toBeGreaterThanOrEqual(44);
    }
    expect(
      await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(button('Live')).toBeFocused();
  await expect(input).toHaveValue('Unsent draft');
  expect(await micState()).toBe('off');
  expect(await page.evaluate(() => window.testDisplay!.requests)).toBe(0);
  fixture.assertClean();
});

test('Live lets the owner pick a voice model and remembers it', async ({
  page,
}) => {
  const { fixture } = await fixtureForTalk(page);
  const voice = (id: string, name: string, more: object) => ({
    id,
    name,
    detail: 'Runs on this computer.',
    memoryGib: 20,
    tasks: true,
    installed: true,
    ...more,
  });
  await page.route('**/api/voice/live/models', (route) =>
    route.fulfill({
      json: {
        enabled: true,
        active: 'full',
        models: [
          voice('full', 'Full voice', {}),
          voice('light', 'Light voice', { tasks: false }),
          voice('absent', 'Absent voice', { installed: false }),
        ],
      },
    }),
  );
  await enableLive(page);
  await liveTransport(page);
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true });
  await button('Live').click();
  const picker = page.getByRole('combobox', { name: 'Voice model' });
  await expect(picker).toHaveText('Full voice');
  await picker.press('Enter');
  await expect(page.getByRole('listbox')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await expect(picker).toBeFocused();
  const automatic = page.getByText(/Send tasks automatically/);
  await expect(automatic).toBeVisible();
  await page.setViewportSize({ width: 320, height: 568 });
  await picker.click();
  const option = (name: string) =>
    page.getByRole('option', { name, exact: true });
  await expect(option('Absent voice')).toBeDisabled();
  for (const name of ['Full voice', 'Light voice'])
    await expect(option(name)).toBeInViewport({ ratio: 1 });
  await option('Light voice').click();
  await expect(picker).toHaveText('Light voice');
  await expect(automatic).toHaveCount(0);
  await expect(page.getByText('This model can talk and see.')).toBeVisible();
  for (const name of ['Start Live', 'Camera', 'Share screen', 'Cancel'])
    await expect(button(name)).toBeInViewport({ ratio: 1 });
  await button('Start Live').click();
  await expect(button('End Talk')).toBeVisible();
  expect(await page.evaluate(() => window.testLive!.models)).toEqual(['light']);
  await button('End Talk').click();
  await button('Live').click();
  await expect(picker).toHaveText('Light voice');
  fixture.assertClean();
});

test('Live keeps the same devices when minimized and hangs up only after a spoken farewell finishes', async ({
  page,
}) => {
  test.setTimeout(55_000);
  await page.setViewportSize({ width: 360, height: 740 });
  const { panel, micState, fixture, turns, pulse, input } =
    await fixtureForTalk(page);
  await enableLive(page);
  await syntheticScreen(page);
  const { inputs, emit, count } = await liveTransport(page);
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true });
  await input.fill('Keep this unsent.');
  await button('Live').click();
  await button('Start Live').click();
  await expect.poll(micState).toBe('listening');
  const dialog = page.getByRole('dialog', { name: 'Anima Live' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveCSS('color-scheme', 'dark');
  await expect(dialog.locator('.halo-orb')).toBeVisible();
  expect(await dialog.boundingBox()).toEqual({
    x: 0,
    y: 0,
    width: 360,
    height: 740,
  });
  for (const control of [
    'Mute microphone',
    'Camera',
    'Share screen',
    'End Talk',
  ]) {
    await expect(button(control)).toBeInViewport({ ratio: 1 });
    const rect = await button(control).boundingBox();
    expect(rect?.width).toBeGreaterThanOrEqual(44);
    expect(rect?.height).toBeGreaterThanOrEqual(44);
  }
  await button('Share screen').click();
  await expect(panel.locator('video')).toBeVisible();
  await expect.poll(micState).toBe('listening');
  await button('Show chat').click();
  await expect(dialog).toHaveCount(0);
  await expect(input).toHaveValue('Keep this unsent.');
  await expect(button('Expand Live')).toBeFocused();
  await expect(
    panel.getByRole('timer', { name: 'Call duration' }),
  ).toBeVisible();
  for (const width of [360, 1280]) {
    await page.setViewportSize({ width, height: 740 });
    for (const name of [
      'Expand Live',
      'Pause both',
      'Camera',
      'Stop sharing',
      'End Talk',
    ]) {
      const control = button(name);
      await expect(control).toBeInViewport({ ratio: 1 });
      expect(
        await control.evaluate(
          (el) => el.scrollWidth <= el.clientWidth && el.clientHeight >= 42,
        ),
      ).toBe(true);
    }
  }
  await page.setViewportSize({ width: 360, height: 740 });
  await button('Expand Live').click();
  await expect(dialog.locator('video')).toBeVisible();
  expect(
    await page.evaluate(() => [
      window.testTalk!.requests,
      window.testDisplay!.requests,
    ]),
  ).toEqual([1, 1]);
  const signOff = async (text: string) => {
    const current = await count();
    await pulse();
    await expect.poll(count).toBeGreaterThanOrEqual(current + 2);
    const unit = await count();
    const key = crypto.randomUUID();
    await emit({ type: 'caption', text });
    await emit({ type: 'endCall', key, unit });
    await expect(button('Stay on call')).toBeVisible();
    return { key, unit };
  };
  const first = await signOff('Sampai jumpa lagi!');
  await button('Stay on call').click();
  await expect
    .poll(async () => (await inputs()).find((i) => i.key === first.key))
    .toEqual({ type: 'resolve', key: first.key, outcome: 'declined' });
  await emit({ type: 'boundary', unit: first.unit });
  await expect(panel).toContainText('Listening');
  await expect.poll(micState).toBe('listening');
  const last = await signOff('再见。');
  await expect(dialog).toContainText('再见。');
  await emit({ type: 'boundary', unit: last.unit + 1 });
  await expect(button('Stay on call')).toBeVisible();
  await emit({
    type: 'audio',
    unit: last.unit + 1,
    pcm: Buffer.alloc(48_000).toString('base64'),
  });
  await expect(dialog).toContainText('Saying goodbye');
  expect(await micState()).toBe('listening');
  await expect.poll(micState).toBe('ended');
  expect((await inputs()).filter((i) => i.key === last.key)).toEqual([
    { type: 'resolve', key: last.key, outcome: 'completed' },
  ]);
  expect(await page.evaluate(() => window.testDisplay!.track!.readyState)).toBe(
    'ended',
  );
  await expect(dialog).toHaveCount(0);
  await expect(button('Live')).toBeFocused();
  await expect(input).toHaveValue('Keep this unsent.');
  expect(await page.evaluate(() => window.testLive!.closed)).toBe(true);
  expect(turns).toEqual([]);
  await page.evaluate(() => window.testTalk?.close());
  fixture.assertClean();
});

test('a spoken request to stop sharing goes back to voice without opening another microphone', async ({
  page,
}) => {
  const { panel, micState, fixture, turns, pulse } = await fixtureForTalk(page);
  await enableLive(page);
  await syntheticScreen(page);
  const { emit, count } = await liveTransport(page);
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true });
  await button('Live').click();
  await button('Share screen').click();
  await expect.poll(micState).toBe('listening');
  await expect(panel.locator('video')).toBeVisible();
  await emit({ type: 'endCall', key: crypto.randomUUID(), unit: 0 });
  await emit({ type: 'stopSharing', key: crypto.randomUUID(), unit: 0 });
  await expect(panel.locator('video')).toBeVisible();
  await pulse();
  await expect.poll(count).toBeGreaterThanOrEqual(2);
  await emit({
    type: 'stopSharing',
    key: crypto.randomUUID(),
    unit: await count(),
  });
  await expect(panel.locator('video')).toHaveCount(0);
  await expect.poll(micState).toBe('listening');
  expect(await page.evaluate(() => window.testLive!.modes)).toEqual([
    true,
    false,
  ]);
  expect(await page.evaluate(() => window.testDisplay!.track!.readyState)).toBe(
    'ended',
  );
  expect(await page.evaluate(() => window.testTalk!.requests)).toBe(1);
  await expect(button('Share screen')).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect.poll(micState).toBe('ended');
  expect(turns).toEqual([]);
  await page.evaluate(() => window.testTalk?.close());
  fixture.assertClean();
});

async function syntheticCamera(page: Page) {
  await page.evaluate(() => {
    const media = navigator.mediaDevices;
    const mic = media.getUserMedia.bind(media);
    const colors: Record<string, string> = {
      desk: '#1f7a4d',
      phone: '#8a4b12',
    };
    const opened: { id: string; track: MediaStreamTrack }[] = [];
    window.testCamera = opened;
    media.enumerateDevices = async () =>
      Object.keys(colors).map((deviceId) => ({
        deviceId,
        groupId: '',
        kind: 'videoinput' as const,
        label: deviceId + ' camera',
        toJSON: () => ({}),
      }));
    media.getUserMedia = async (options) => {
      if (!options?.video) return mic(options);
      if (options.audio !== false) throw new Error('Unexpected camera audio');
      const { deviceId } = options.video as {
        deviceId?: { ideal: string };
      };
      const id = deviceId?.ideal ?? 'desk';
      const canvas = document.createElement('canvas');
      canvas.width = 1280;
      canvas.height = 720;
      const ctx = canvas.getContext('2d')!;
      const stream = canvas.captureStream(4);
      const track = stream.getVideoTracks()[0];
      track.getSettings = () => ({ deviceId: id });
      opened.push({ id, track });
      const draw = () => {
        ctx.fillStyle = colors[id];
        ctx.fillRect(0, 0, 1280, 720);
        ctx.fillStyle = 'white';
        ctx.font = 'bold 84px sans-serif';
        ctx.fillText('Camera ' + id, 330, 380);
        if (track.readyState === 'live') setTimeout(draw, 250);
      };
      draw();
      return stream;
    };
  });
}

test('Live sees through a camera in the background, switches views in one session and releases the camera', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const { micState, panel, fixture, turns } = await fixtureForTalk(page);
  await enableLive(page);
  await syntheticScreen(page);
  await syntheticCamera(page);
  const { count, inputs } = await liveTransport(page);
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true });
  const cameras = () =>
    page.evaluate(() =>
      window.testCamera!.map(({ id, track }) => [id, track.readyState]),
    );
  await button('Live').click();
  expect(await cameras()).toEqual([]);
  await button('Camera').click();
  await expect.poll(micState).toBe('listening');
  await expect(panel).toContainText('Camera on');
  await setHidden(page, true);
  const before = await count();
  await expect.poll(count).toBeGreaterThanOrEqual(before + 3);
  expect((await inputs()).at(-1)?.size).toEqual([896, 504]);
  expect(await cameras()).toEqual([['desk', 'live']]);
  await setHidden(page, false);
  await button('Switch camera').click();
  await expect.poll(cameras).toEqual([
    ['desk', 'ended'],
    ['phone', 'live'],
  ]);
  await expect(panel.locator('video')).toBeVisible();
  await page.mouse.move(400, 300);
  await expect(panel.locator('footer')).toHaveCSS('opacity', '1');
  await expect(panel.locator('footer')).toHaveCSS('opacity', '0');
  const { width: across, height: down } = page.viewportSize()!;
  await expect
    .poll(() => panel.locator('video').boundingBox())
    .toEqual({ x: 0, y: 0, width: across, height: down });
  await page.mouse.move(420, 320);
  await expect(panel.locator('footer')).toHaveCSS('opacity', '1');
  for (const [width, height] of [
    [1280, 820],
    [740, 360],
    [320, 568],
  ]) {
    await page.setViewportSize({ width, height });
    expect(await panel.locator('video').boundingBox()).toEqual({
      x: 0,
      y: 0,
      width,
      height,
    });
    for (const name of [
      'Show chat',
      'Pause both',
      'Stop camera',
      'Share screen',
      'End Talk',
      'Switch camera',
    ]) {
      await expect(button(name)).toBeInViewport({ ratio: 1 });
      expect(
        await button(name).evaluate(
          (el) => Math.min(el.clientWidth, el.clientHeight) >= 44,
        ),
      ).toBe(true);
    }
  }
  await button('Share screen').click();
  await expect(panel).toContainText('Screen shared');
  expect(await page.evaluate(() => window.testLive!.modes)).toEqual([true]);
  await button('Camera').click();
  await expect(panel).toContainText('Camera on');
  expect((await cameras()).at(-1)).toEqual(['phone', 'live']);
  await button('Stop camera').click();
  await expect
    .poll(() => page.evaluate(() => window.testLive!.modes))
    .toEqual([true, false]);
  await expect.poll(micState).toBe('listening');
  await button('End Talk').click();
  await expect.poll(micState).toBe('ended');
  expect((await cameras()).every(([, state]) => state === 'ended')).toBe(true);
  expect(await page.evaluate(() => window.testTalk!.requests)).toBe(1);
  expect(turns).toEqual([]);
  await page.evaluate(() => window.testTalk?.close());
  fixture.assertClean();
});

async function setHidden(page: Page, hidden: boolean) {
  await page.evaluate((value) => {
    Object.defineProperty(document, 'hidden', {
      get: () => value,
      configurable: true,
    });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

test('Live carries on in another tab and holds a task until its owner returns', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const { micState, panel, fixture, turns, pulse } = await fixtureForTalk(page);
  await enableLive(page);
  const { emit, count } = await liveTransport(page);
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true });
  const title = await page.title();
  await button('Live').click();
  await setHidden(page, true);
  await setHidden(page, false);
  await expect(panel.getByRole('checkbox')).toBeChecked();
  await button('Start Live').click();
  await expect.poll(micState).toBe('listening');
  await setHidden(page, true);
  await expect.poll(() => page.title()).toMatch(/^● Live \d\d:\d\d · Anima$/);
  const before = await count();
  await pulse();
  await expect.poll(count).toBeGreaterThanOrEqual(before + 2);
  await emit({
    type: 'offer',
    key: crypto.randomUUID(),
    text: 'Show my notes.',
  });
  await expect.poll(() => page.title()).toContain('Task waiting');
  await page.waitForTimeout(5_000);
  expect(turns).toEqual([]);
  expect(await micState()).toBe('listening');
  await setHidden(page, false);
  await button('Send now').click();
  await expect.poll(() => turns.length).toBe(1);
  expect(await page.evaluate(() => window.testTalk!.requests)).toBe(1);
  await button('End Talk').click();
  await expect.poll(micState).toBe('ended');
  expect(await page.title()).toBe(title);
  await page.evaluate(() => window.testTalk?.close());
  fixture.assertClean();
});

test('sharing continues on the selected tab and falls back to voice when the browser stops it', async ({
  page,
}) => {
  const { micState, panel, fixture, turns } = await fixtureForTalk(page);
  await enableLive(page);
  await syntheticScreen(page);
  const { count } = await liveTransport(page);
  await page.getByRole('button', { name: 'Live', exact: true }).click();
  await panel.getByRole('button', { name: 'Share screen' }).click();
  await expect.poll(micState).toBe('listening');
  await setHidden(page, true);
  await expect.poll(count).toBeGreaterThan(0);
  expect(await micState()).toBe('listening');
  await page.evaluate(() =>
    window.testDisplay!.track!.dispatchEvent(new Event('ended')),
  );
  await expect
    .poll(() => page.evaluate(() => window.testLive!.modes))
    .toEqual([true, false]);
  expect(await page.evaluate(() => window.testDisplay!.track!.readyState)).toBe(
    'ended',
  );
  await expect.poll(micState).toBe('listening');
  expect(turns).toEqual([]);
  await page.evaluate(() => window.testTalk?.close());
  fixture.assertClean();
});

test('declining screen access never starts the microphone or interrupts a running voice call', async ({
  page,
}) => {
  const { micState, panel, fixture } = await fixtureForTalk(page);
  await enableLive(page);
  await syntheticScreen(page);
  const { inputs } = await liveTransport(page);
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true });
  await page.evaluate(() => {
    window.testDisplay!.deny = true;
  });
  await button('Live').click();
  await button('Share screen').click();
  await expect(panel.getByRole('alert')).toContainText('No screen was shared');
  expect(await micState()).toBe('off');
  expect(await page.evaluate(() => window.testLive!.modes)).toEqual([]);
  await button('Dismiss').click();
  await button('Live').click();
  await button('Start Live').click();
  await expect.poll(micState).toBe('listening');
  await button('Share screen').click();
  await expect(panel).toContainText('No screen was shared');
  await expect.poll(micState).toBe('listening');
  await expect.poll(async () => (await inputs()).length).toBeGreaterThan(0);
  expect((await inputs()).every((i) => !i.size)).toBe(true);
  expect(await page.evaluate(() => window.testLive!.modes)).toEqual([false]);
  await button('End Talk').click();
  await page.evaluate(() => window.testTalk?.close());
  fixture.assertClean();
});

test('opting out in another tab closes Live and withdraws a pending request', async ({
  page,
}) => {
  const { panel, turns, micState, pulse, fixture } = await fixtureForTalk(page);
  await enableLive(page);
  const { emit, count } = await liveTransport(page);
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true });
  await button('Talk').click();
  await button('Live').click();
  await button('Start Live').click();
  await expect.poll(micState).toBe('listening');
  await pulse();
  await expect.poll(count).toBeGreaterThanOrEqual(2);
  await emit({
    type: 'offer',
    key: crypto.randomUUID(),
    text: 'Show my notes.',
  });
  await expect(panel).toContainText('Sending to');
  await page.evaluate(() => {
    const key = 'anima.voiceSettings';
    const saved = JSON.parse(localStorage.getItem(key)!);
    const newValue = JSON.stringify({ ...saved, miniCpmLive: false });
    localStorage.setItem(key, newValue);
    window.dispatchEvent(new StorageEvent('storage', { key, newValue }));
  });
  await expect.poll(micState).toBe('ended');
  expect(await page.evaluate(() => window.testLive!.closed)).toBe(true);
  await button('Talk').click();
  await expect(button('Start talking')).toBeVisible();
  await expect(button('Live')).toHaveCount(0);
  expect(turns).toEqual([]);
  await page.evaluate(() => window.testTalk?.close());
  fixture.assertClean();
});

test('Live keeps talking over a queued run and delivers its saved answer without dictating the follow-up', async ({
  page,
}) => {
  const {
    fixture,
    state,
    panel,
    turns,
    streams,
    recordings,
    micState,
    pulse,
    input,
  } = await fixtureForTalk(page);
  await enableLive(page);
  const { emit, inputs, count } = await liveTransport(page);
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true });
  await input.fill('Keep my draft.');
  await button('Talk').click();
  await button('Live').click();
  await expect(panel).toContainText('Voice runs on your AnimaOS computer');
  await panel.getByRole('checkbox').click();
  await expect(panel.getByRole('checkbox')).not.toBeChecked();
  expect(await micState()).toBe('off');
  await button('Start Live').click();
  await expect(panel).toContainText('Listening');
  expect(await page.evaluate(() => window.testLive!.consent)).toBe(true);
  await pulse();
  await expect.poll(count).toBeGreaterThanOrEqual(2);
  const key = crypto.randomUUID();
  await emit({ type: 'offer', key, text: 'Show my notes.' });
  await expect(panel).toContainText('Show my notes.');
  expect(turns).toHaveLength(0);
  await button('Send now').click();
  await expect.poll(() => turns.length).toBe(1);
  expect(turns[0].key).toBe(key);
  const run = state.runs[0];
  fixture.start(run);
  await fixture.emit({ type: 'run.started', ...about(run), run });
  await expect(panel).toContainText('working in chat');
  const before = await count();
  await pulse();
  await expect.poll(count).toBeGreaterThanOrEqual(before + 2);
  await emit({ type: 'caption', text: 'Forty-two.' });
  await emit({
    type: 'audio',
    unit: 5,
    pcm: Buffer.alloc(48000).toString('base64'),
  });
  await expect(panel).toContainText('Forty-two.');
  await expect(panel).toContainText('Speaking');
  expect(await micState()).toBe('listening');
  expect(turns).toHaveLength(1);
  fixture.finish(run, 'You have two notes.');
  await fixture.emit({ type: 'run.completed', ...about(run), run });
  await expect
    .poll(async () => (await inputs()).filter((i) => i.type === 'resolve'))
    .toEqual([{ type: 'resolve', key, outcome: 'completed' }]);
  await emit({ type: 'boundary', unit: 6 });
  await emit({ type: 'caption', text: 'You have two notes.' });
  await expect(panel).toContainText('You have two notes.');
  await expect(input).toHaveValue('Keep my draft.');
  expect(recordings()).toBe(0);
  expect(streams).toHaveLength(0);
  await button('End Talk').click();
  await expect.poll(micState).toBe('ended');
  expect(await page.evaluate(() => window.testLive!.closed)).toBe(true);
  await page.evaluate(() => window.testTalk?.close());
  fixture.assertClean();
});

test('Live sends automatically on a phone by default and a spoken correction cancels the countdown', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const { panel, turns, micState, pulse, fixture, input } =
    await fixtureForTalk(page);
  await enableLive(page);
  await expect
    .poll(() => input.evaluate((field) => field.clientWidth))
    .toBeGreaterThan(180);
  await expect(
    page.getByRole('button', { name: 'Live', exact: true }),
  ).toBeInViewport({ ratio: 1 });
  const { emit, inputs, count } = await liveTransport(page);
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true });
  await button('Talk').click();
  await button('Live').click();
  await expect(panel.getByRole('checkbox')).toBeChecked();
  await expect(button('Start Live')).toBeInViewport({ ratio: 1 });
  await expect(button('Share screen')).toBeInViewport({ ratio: 1 });
  await button('Start Live').click();
  await expect.poll(micState).toBe('listening');
  await pulse();
  await expect.poll(count).toBeGreaterThanOrEqual(2);
  const key = crypto.randomUUID();
  await page.setViewportSize({ width: 320, height: 568 });
  await emit({
    type: 'caption',
    text: 'Let me compare those notes while we talk about the next steps. '.repeat(
      4,
    ),
  });
  await emit({
    type: 'offer',
    key,
    text: 'Compare the notes from last week with this week’s plan. Highlight changed deadlines, new tasks, and decisions that still need approval.',
  });
  await expect(panel).toContainText('Sending to');
  await expect(button('Send now')).toHaveCount(0);
  await expect(button('Cancel task')).toBeInViewport({
    ratio: 1,
    timeout: 2_000,
  });
  await pulse();
  await expect
    .poll(async () => (await inputs()).filter((i) => i.type === 'resolve'))
    .toEqual([{ type: 'resolve', key, outcome: 'declined' }]);
  await expect(panel).toContainText('Listening');
  await emit({
    type: 'offer',
    key: crypto.randomUUID(),
    text: 'Show my notes.',
  });
  await expect.poll(() => turns.length, { timeout: 8000 }).toBe(1);
  await expect(panel).toContainText('Queued for');
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.keyboard.press('Escape');
  await expect.poll(micState).toBe('ended');
  expect(fixture.calls.some((c) => c.path.endsWith('/stop'))).toBe(false);
  await page.evaluate(() => window.testTalk?.close());
  fixture.assertClean();
});
