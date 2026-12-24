import { defineConfig } from 'vitest/config';

// What the page works out by itself, without a browser and without a server. What a browser shows of it is in e2e/tests.
export default defineConfig({ test: { include: ['test/**/*.test.ts'] } });
