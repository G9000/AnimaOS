import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { installConsoleFixture } from './fixtures/api';
import { openRow } from './fixtures/journeys';
import { AGENT, createState, session } from './fixtures/state';

const origin = 'http://127.0.0.1:18753';
const text = 'Bring the agenda and a notebook.';
const models = [
  {
    engine: 'ming',
    model: 'Ming-3.0-TTS-0.5B',
    name: 'Ming',
    bytes: 1_801_691_983,
    size: '1.81 GB',
    voice: 'UK_Charlotte',
    speaker: 'Charlotte',
  },
  {
    engine: 'kokoro',
    model: 'Kokoro-82M-v1.0',
    name: 'Kokoro',
    bytes: 94_453_573,
    size: '95 MB',
    voice: 'bf_emma',
    speaker: 'Emma',
  },
];

for (const { engine, model, name, bytes, size, voice, speaker } of models) {
  test(`an owner installs ${name}, previews it, and reads a saved reply after reload`, async ({
    page,
  }) => {
    const state = createState();
    const chat = {
      ...session('chat:main', 'Conversation'),
      mainChat: true,
      messageCount: 1,
    };
    state.sessions = [chat];
    state.messages[chat.id] = [
      {
        id: 'answer-1',
        role: 'assistant',
        text,
        attachments: [],
        metadata: {},
        createdAtMs: 1,
      },
    ];
    const fixture = await installConsoleFixture(page, state, {
      chatSuite: {},
      origin,
    });
    const wav = readFileSync(
      resolve('../../hosts/rust-daemon/tests/fixtures/audio/m58-speech.wav'),
    );
    if (engine === 'ming') {
      // Keep the fixture's silent PCM frames and play them at Ming's native rate.
      wav.writeUInt32LE(44_100, 24);
      wav.writeUInt32LE(88_200, 28);
    }
    let installs = 0;
    const operations: unknown[] = [];
    await page.route(`**/api/voice/${engine}`, async (route) => {
      const request = route.request();
      if (request.method() === 'POST') {
        expect(request.postDataJSON()).toEqual({ consent: true });
        installs++;
      }
      await route.fulfill({
        json: {
          model,
          status: installs ? 'ready' : 'not_installed',
          downloadBytes: bytes,
          downloadedBytes: installs ? bytes : 0,
        },
      });
    });
    await page.route(
      /\/api\/(voice\/(?:kokoro|ming)\/preview|agents\/[^/]+\/sessions\/[^/]+\/voice\/(?:kokoro|ming))$/,
      async (route) => {
        const request = route.request();
        expect(request.method()).toBe('POST');
        if (!installs) {
          expect(decodeURIComponent(new URL(request.url()).pathname)).toBe(
            `/api/agents/${AGENT}/sessions/${chat.id}/voice/ming`,
          );
          expect(request.postDataJSON()).toMatchObject({ voice: 'US_Emma' });
          fixture.expectHttpRefusal(request.url());
          return route.fulfill({
            status: 503,
            json: { error: 'Local speech unavailable' },
          });
        }
        operations.push([
          decodeURIComponent(new URL(request.url()).pathname),
          request.postDataJSON(),
        ]);
        await route.fulfill({ contentType: 'audio/wav', body: wav });
      },
    );
    await page.addInitScript(() => {
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        this.addEventListener(
          'playing',
          () => {
            document.documentElement.dataset.played =
              this.currentSrc.split(':')[0];
          },
          { once: true },
        );
        return play.call(this);
      };
    });
    if (engine === 'ming') {
      await page.goto(origin + '/');
      await page.getByText(text, { exact: true }).first().hover();
      await page
        .getByRole('button', { name: 'Read aloud', exact: true })
        .click();
      const alert = page
        .getByRole('alert')
        .filter({ hasText: 'Check the Ming download' });
      await alert.getByRole('link', { name: 'Voice settings' }).click();
    } else {
      await page.goto(origin + '/#/you/voice');
    }
    await openRow(page, 'Voice engine');
    await expect(
      page.getByRole('radio', { name: 'Ming · Local' }),
    ).toBeChecked();
    if (engine === 'kokoro')
      await page.getByRole('radio', { name: 'Kokoro · Local' }).check();
    const download = page.getByRole('button', { name: `Download ${size}` });
    await expect(download).toBeVisible();
    expect(installs).toBe(0);
    await download.click();
    const row = page.locator('#settings-voice');
    await row.getByText(speaker, { exact: true }).click();
    await expect(row.getByText(`${speaker} · British English`)).toBeVisible();
    expect(installs).toBe(1);
    expect(operations).toEqual([]);
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      const overflow = await row.evaluate(
        (node) => node.scrollWidth - node.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(1);
    }
    await row.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-played', 'blob');
    expect(operations).toEqual([
      [
        `/api/voice/${engine}/preview`,
        { operationId: expect.any(String), voice },
      ],
    ]);

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(origin + '/');
    await page.reload();
    await page.getByText(text, { exact: true }).first().hover();
    await page.getByRole('button', { name: 'Read aloud', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-played', 'blob');
    expect(operations[1]).toEqual([
      `/api/agents/${AGENT}/sessions/${chat.id}/voice/${engine}`,
      {
        operationId: expect.any(String),
        messageId: 'answer-1',
        text,
        voice,
        consent: true,
      },
    ]);
    expect(operations).toHaveLength(2);
    expect(installs).toBe(1);
    fixture.assertClean();
  });
}
