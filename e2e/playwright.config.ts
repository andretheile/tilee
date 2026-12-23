import { defineConfig, devices } from '@playwright/test';

// Runs against the production build (pnpm e2e builds first). Each worker starts its own hub on
// free ports with a temporary copy of a workspace; see support/hub.ts.
export default defineConfig({
  testDir: './tests',
  outputDir: './test-results',
  fullyParallel: false,
  workers: 2,
  // On GitHub a test that fails is tried once more: a first try failed in most runs there and held every
  // deployment back, and most of those failures had a few causes of their own (positions read while tiles
  // still changed their height, a refresh status lost while the page loaded), not a different test each time.
  // The report names a test that passed on the second try as flaky.
  retries: process.env.CI ? 1 : 0,
  timeout: 30_000,
  expect: { timeout: 5_000 },
  reporter: [['list']],
  use: {
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
