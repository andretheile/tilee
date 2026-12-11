import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // The tests run the real scripts (bash) against a stand-in docker program, and two suites may
    // share one busy machine.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
