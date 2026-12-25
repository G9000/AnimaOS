import { defineConfig } from '@playwright/test';
import pilot from './playwright.pilot.config';

export default defineConfig({
  ...pilot,
  testIgnore: [],
  testDir: './src/console/pilot/autonomy',
  testMatch: [
    'guards.acceptance.ts',
    'installed.acceptance.ts',
    'everyday.acceptance.ts',
  ],
  outputDir: './test-output/autonomy',
  timeout: 12 * 60_000,
  retries: 0,
  workers: 1,
});
