import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './src/console',
  testMatch: 'onboarding-transport.acceptance.ts',
  outputDir: './test-output/onboarding-transport',
  workers: 1,
  timeout: 90_000,
  reporter: 'list',
  use: {
    serviceWorkers: 'block',
    channel: process.platform === 'win32' ? 'msedge' : undefined,
    launchOptions: { args: ['--disable-webgl'] },
  },
});
