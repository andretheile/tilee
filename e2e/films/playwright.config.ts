import { defineConfig, devices } from '@playwright/test';

// `pnpm films`: the films of the README and of a release (films.record.ts). It is no test: it fails
// only when a story cannot be played to its end, and GitHub's checks do not run it.
export default defineConfig({
  testDir: '.',
  testMatch: 'films.record.ts',
  outputDir: './out/.results',
  fullyParallel: true,
  workers: 2,
  timeout: 240_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  // The film of a minute is made of parts of the others. `--no-deps` takes them as they lie in out/.
  projects: [
    { name: 'films', grepInvert: /minute$/ },
    { name: 'minute', grep: /minute$/, dependencies: ['films'] },
  ],
  use: {
    ...devices['Desktop Chrome'],
    actionTimeout: 10_000,
    navigationTimeout: 15_000,
    trace: 'off',
    // Where the browser is not Playwright's own, such as on a cloud machine.
    launchOptions: { executablePath: process.env.CHROMIUM || undefined },
  },
});
