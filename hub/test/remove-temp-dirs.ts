// Run before every test file (vitest.config.ts, setupFiles): the folders it made with tempDir and
// memoryDir go when the file ends, also after a failed test and in a file that never removes them
// itself.

import { afterAll } from 'vitest';
import { removeTempDirs } from './helpers.ts';

afterAll(removeTempDirs);
