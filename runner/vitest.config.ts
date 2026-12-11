import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Every file the runner reads or changes in a repo goes through the repo's helper,
    // a program of its own, which makes runs and edits slower when two suites share one machine.
    testTimeout: 40_000,
    hookTimeout: 40_000,
    // Inside a workspace container (containers.test.ts): the runner's git goes through the exec
    // service of `work`, as it does there in production.
    setupFiles: process.env.BOARD_TEST_GIT_AS_WORK === '1' ? ['test/git-as-work.ts'] : [],
  },
});
