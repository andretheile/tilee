// A test that failed shows what its servers said last: some fail only now and then, on a machine that is busy.

import { beforeEach, onTestFailed } from 'vitest';
import { latestLogs } from './world.ts';

beforeEach(() => {
  onTestFailed(({ task }) => {
    for (const log of latestLogs()) console.error(`What the server said before "${task.name}" failed:\n${log}`);
  });
});
