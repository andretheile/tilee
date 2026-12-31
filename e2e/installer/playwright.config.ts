import { defineConfig, devices } from '@playwright/test';

// The installer on a computer as somebody has one: Linux, a Mac, Windows (README.md here).
export default defineConfig({
  testDir: '.',
  outputDir: './test-results',
  workers: 1,
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  // Docker is fetched, installed and started, and a whole Tilee after it.
  timeout: 40 * 60_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: { ...devices['Desktop Chrome'], actionTimeout: 15_000, navigationTimeout: 60_000, screenshot: 'on', trace: 'on' },
});
