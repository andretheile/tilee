import { defineConfig, devices } from '@playwright/test';

// `pnpm looks`: pictures of every look, for whoever builds or reviews one (looks.draw.ts). It is no
// test: it fails only when a page cannot be drawn, and GitHub's checks do not run it.
export default defineConfig({
  testDir: '.',
  testMatch: 'looks.draw.ts',
  outputDir: './out/.results',
  fullyParallel: true,
  workers: 3,
  timeout: 180_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  globalTeardown: './report.ts',
  use: { ...devices['Desktop Chrome'], actionTimeout: 10_000, trace: 'off' },
});
