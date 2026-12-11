// Set up by vitest.config.ts when BOARD_TEST_GIT_AS_WORK=1, inside a workspace container that
// containers.test.ts starts: every Git the tests make without a spawner of their own runs git as
// `work`, through work's exec service and by the image's full path, exactly as the runner does in a
// workspace, so that the tests that git cannot be made to run something (git-safety.test.ts)
// show that the protections hold there too.

import { IMAGE_GIT, containerExec, readUserIds } from '../src/exec.ts';
import { setDefaultGitSpawner } from '../src/git.ts';

setDefaultGitSpawner(containerExec({ dir: process.env.BOARD_EXEC_DIR || '/run/board', ids: readUserIds() }).spawner('work'), IMAGE_GIT);
