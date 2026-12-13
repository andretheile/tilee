import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // The temporary folders of each file go when it ends.
    setupFiles: ['test/remove-temp-dirs.ts'],
    // node:sqlite still prints an ExperimentalWarning on Node 25.
    execArgv: ['--disable-warning=ExperimentalWarning'],
    testTimeout: 15_000,
    hookTimeout: 15_000,
  },
});
