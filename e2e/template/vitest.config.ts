import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  test: {
    // Node calls its SQLite experimental, on every start.
    execArgv: ['--disable-warning=ExperimentalWarning'],
    include: ['**/*.test.ts'],
    setupFiles: ['../api/support/failed.ts'],
    // A test starts the command many times, one after another, and each start is a program of its own.
    testTimeout: 60_000,
    hookTimeout: 30_000,
  },
});
