import { defineConfig } from '@playwright/test';
import consoleConfig from './playwright.console.config';

/** The same fixture and fake origin as the console suite. */
export default defineConfig({
  ...consoleConfig,
  testDir: './src',
  testMatch: 'companion.spec.ts',
  testIgnore: '**/console/**',
  outputDir: './test-output/companion',
});
