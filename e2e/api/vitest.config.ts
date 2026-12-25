import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  test: {
    // Node calls its SQLite experimental, on every start.
    execArgv: ['--disable-warning=ExperimentalWarning'],
    include: ['**/*.test.ts'],
    setupFiles: ['support/failed.ts'],
    testTimeout: 15_000,
    hookTimeout: 15_000,
  },
});
