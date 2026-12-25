// The runner in TypeScript as one process of the user who runs the tests, with a folder for the repository and
// one for its home.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from '../../api/support/folders.ts';
import { endOf, linesOf, run } from './program.ts';
import type { Running, Setting } from './workspace.ts';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
/** Programs that stand for those of the agents, and reach nobody. */
export const STAND_INS = path.join(ROOT, 'runner/test/fixtures/fake-cli');
/** The runner refuses to be root. Where the tests are, this number is nobody's. */
const NOT_ROOT = process.getuid?.() === 0 ? { uid: 61001, gid: 61001 } : {};

export async function runAlone(): Promise<(setting: Setting) => Promise<Running>> {
  const place = await tempDir('tilee-workspace-');
  const [repository, home] = [path.join(place, 'repository'), path.join(place, 'home')];
  for (const folder of [repository, home]) fs.mkdirSync(folder);
  if (NOT_ROOT.uid) for (const folder of [place, repository, home]) fs.chownSync(folder, NOT_ROOT.uid, NOT_ROOT.gid);
  const env = { PATH: `${STAND_INS}:${process.env.PATH!}`, HOME: home, LANG: 'C.UTF-8', NODE_NO_WARNINGS: '1' };

  return async ({ hub, token, more, home: atHome }) => {
    const settings = { ...more, ...(atHome && { BOARD_ROLE: 'connector' }), BOARD_HUB_URL: hub, BOARD_TOKEN: token, WORKSPACE_DIR: repository, BOARD_TEMPLATE_DIR: path.join(ROOT, 'workspace-template'), BOARD_UNSEPARATED_FOR_TESTS: '1' };
    const runner = spawn(process.execPath, [path.join(ROOT, 'runner/src/main.ts')], { cwd: repository, env: { ...env, ...settings }, stdio: ['ignore', 'pipe', 'pipe'], ...NOT_ROOT });
    const [log, ended] = [linesOf(runner), endOf(runner)];
    return {
      log,
      ended,
      sh: (script) => run('/bin/sh', ['-euc', script], { cwd: repository, env, ...NOT_ROOT }),
      as: (_, script) => run('/bin/sh', ['-euc', script], { cwd: home, env, ...NOT_ROOT }),
      asRoot: () => Promise.reject(new Error('this workspace has one user alone')),
      stop() {
        runner.kill('SIGTERM');
        return ended;
      },
    };
  };
}
