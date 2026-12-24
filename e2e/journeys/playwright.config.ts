import { defineConfig, devices } from '@playwright/test';

// The journeys: whole Tilees on servers of their own, and people in browsers. README.md here says what
// belongs in them and how to add one. They need Docker and nothing else.
export default defineConfig({
  testDir: './tests',
  outputDir: './test-results',
  globalSetup: './support/run.ts',
  // Each worker sets up one server for all of its tests that need none of their own.
  workers: 2,
  fullyParallel: true,
  // Never a second try: a journey that passes only sometimes has found something.
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  timeout: 5 * 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    ...devices['Desktop Chrome'],
    actionTimeout: 15_000,
    trace: 'retain-on-failure',
  },
});
