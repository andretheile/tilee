import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // The temporary folders of each file go when it ends.
    // With TEST_FRONT, every request goes through the web front.
    setupFiles: ['test/remove-temp-dirs.ts', ...(process.env.TEST_FRONT ? ['test/through-front.ts'] : [])],
    // node:sqlite still prints an ExperimentalWarning on Node 25.
    execArgv: ['--disable-warning=ExperimentalWarning'],
    testTimeout: 15_000,
    hookTimeout: 15_000,
  },
});
