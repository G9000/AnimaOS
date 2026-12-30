import { defineConfig } from '@playwright/test';

const repeat = process.env.ANIMA_PILOT_REPEAT;
if (repeat !== undefined && repeat !== 'pwd')
  throw new Error('ANIMA_PILOT_REPEAT only supports the fixed pwd check');

export default defineConfig({
  testDir: './src/console/pilot',
  testIgnore: '**/autonomy/**',
  testMatch: repeat
    ? ['repeat.acceptance.ts']
    : ['installed.acceptance.ts', 'guards.acceptance.ts', 'browser-access.acceptance.ts'],
  outputDir: './test-output/installed-pilot',
  timeout: 180_000,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: {
    channel: 'msedge',
    serviceWorkers: 'block',
    launchOptions: {
      args: ['--disable-webgl'],
      env: Object.fromEntries(
        [
          'SystemRoot',
          'PATH',
          'TEMP',
          'TMP',
          'LOCALAPPDATA',
          'PROGRAMFILES',
          'PROGRAMFILES(X86)',
        ].flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : [])),
      ),
    },
    actionTimeout: 12_000,
    navigationTimeout: 15_000,
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
});
