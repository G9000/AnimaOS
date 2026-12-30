import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { portablePilot, withInstallation } from './install';
import { startProvider } from './provider';

test('a waiting tab reconnects and a bookmarked console survives a browser restart', async ({
  playwright,
  launchOptions,
}) => {
  test.skip(!!(process.env.ANIMA_PILOT_BILL || process.env.ANIMA_PILOT_UPGRADE_BINARY || process.env.ANIMA_PILOT_DISCOVERY));
  const provider = await startProvider();
  try {
    await withInstallation(provider, async (app) => {
      const profile = join(dirname(app.workspace), 'browser-profile');
      const start = () => playwright.chromium.launchPersistentContext(profile, {
        ...launchOptions,
        channel: 'msedge',
        serviceWorkers: 'block',
      });
      const first = await start();
      try {
        const waiting = await first.newPage();
        await waiting.goto(app.origin);
        await expect(waiting.getByText(/This tab will connect automatically/)).toBeVisible();
        const signedIn = await first.newPage();
        await signedIn.goto(app.launch).catch(() => {
          throw new Error('The console launch did not reach the private test installation');
        });
        for (const tab of [signedIn, waiting]) {
          await expect(tab.getByRole('button', { name: 'Set up Anima' })).toBeVisible();
          expect(new URL(tab.url()).searchParams.has('anima-login')).toBe(false);
        }
        const cookie = (await first.cookies(app.origin + '/api/capabilities'))
          .find(({ name }) => name.startsWith('anima_console_'));
        expect(cookie?.httpOnly).toBe(true);
        expect(cookie?.sameSite).toBe('Strict');
        expect(cookie?.expires).toBeGreaterThan(Date.now() / 1000 + 29 * 86400);
      } finally {
        await first.close();
      }

      const reopened = await start();
      try {
        const bookmark = await reopened.newPage();
        await bookmark.goto(app.origin.replace('127.0.0.1', 'localhost'));
        expect(new URL(bookmark.url()).origin).toBe(app.origin);
        await expect(bookmark.getByRole('button', { name: 'Set up Anima' })).toBeVisible();
        await reopened.clearCookies();
        await bookmark.reload();
        await expect(bookmark.getByText(/This tab will connect automatically/)).toBeVisible();
      } finally {
        await reopened.close();
      }
    }, portablePilot(process.env));
  } finally {
    await provider.stop();
  }
});
