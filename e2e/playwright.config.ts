import { defineConfig, devices } from '@playwright/test';

// Runs against the production build (pnpm e2e builds first). Each worker starts its own hub on
// free ports with a temporary copy of a workspace; see support/hub.ts.
export default defineConfig({
  testDir: './tests',
  outputDir: './test-results',
  fullyParallel: false,
  workers: 2,
  retries: 0,
  timeout: 30_000,
  expect: { timeout: 5_000 },
  reporter: [['list']],
  use: {
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
