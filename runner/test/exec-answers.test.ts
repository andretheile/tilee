// A service that no longer answers, or cannot end every process of its user, from the runner's side
// and on one machine: stand-ins for board_exec.py's client say what a stopped or wedged service
// would. A process of a service's own user can stop that service (work, quiet, script, job and the
// CLI users run with their user's ids); what is left of a run, a script or a job would then outlive
// it. The runner takes such a service for gone, as one that died, and the container restarts.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { containerExec, type ExecUser, type UserIds } from '../src/exec.ts';
import { cleanupTmp, tmpDir } from './helpers.ts';

afterEach(() => cleanupTmp());

const IDS = { runner: 1, work: 2, quiet: 3, script: 4, job: 5, clis: {} } as unknown as UserIds;

/** A containerExec whose client is `code` (Python), with short limits; and what it took for gone. */
function withClient(code: string) {
  const dir = tmpDir('exec-');
  const script = path.join(dir, 'client.py');
  fs.writeFileSync(script, code);
  const gone: Array<{ user: ExecUser; message: string }> = [];
  const projectGone: Array<{ slot: number; user: ExecUser; message: string }> = [];
  const exec = containerExec({
    dir,
    ids: IDS,
    python: 'python3',
    script,
    endAllWaitMs: 800,
    answerWaitMs: 800,
    onUnreachable: (user, message) => gone.push({ user, message }),
    onProjectGone: (slot, user, message) => projectGone.push({ slot, user, message }),
  });
  return { dir, exec, gone, projectGone };
}

/** What a program started through `exec` as `user` fails with. */
function startFails(exec: ReturnType<typeof containerExec>, user: ExecUser, dir: string) {
  const child = exec.spawner(user)('/bin/true', [], { cwd: dir, env: {}, stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise<NodeJS.ErrnoException>((resolve, reject) => {
    child.on('error', resolve);
    child.on('exit', () => reject(new Error('it exited without an error')));
  });
}

/** A client that never answers, as one whose service was stopped. */
const SILENT = 'import time\ntime.sleep(60)\n';

describe('an end of every process of a user that fails', () => {
  it('takes the service of work, quiet, script and job for gone when it does not answer in time', async () => {
    const { exec, gone } = withClient(SILENT);
    for (const user of ['work', 'quiet', 'script', 'job'] as const) {
      const started = Date.now();
      await expect(exec.endAll(user)).rejects.toThrow(/did not answer within 0.8 seconds/);
      expect(Date.now() - started).toBeLessThan(5000);
    }
    expect(gone.map((g) => g.user)).toEqual(['work', 'quiet', 'script', 'job']);
    expect(gone[0]!.message).toMatch(/^ending every process of work failed: ending the processes of work did not answer/);
  });

  it('takes the service for gone when processes of its user are left, but not a project\'s, whose project fails instead', async () => {
    const { exec, gone } = withClient('import json, sys\nprint(json.dumps({"ended": 2, "left": 1}))\nsys.exit(4)\n');
    await expect(exec.endAll('job')).rejects.toThrow(/1 processes of job are still there/);
    await expect(exec.endAll('project1' as never)).rejects.toThrow(/1 processes of project1 are still there/);
    expect(gone.map((g) => g.user)).toEqual(['job']);
  });

  it('takes nothing for gone when the end succeeds', async () => {
    const { exec, gone } = withClient('import json\nprint(json.dumps({"ended": 3, "left": 0}))\n');
    expect(await exec.endAll('work')).toBe(3);
    expect(gone).toEqual([]);
  });
});

describe('a request a service does not answer', () => {
  it('a program the service does not acknowledge fails within the limit, and the service is taken for gone', async () => {
    const { dir, exec, gone } = withClient(SILENT);
    const child = exec.spawner('work')('/usr/bin/git', ['status'], { cwd: dir, env: {}, stdio: ['ignore', 'pipe', 'pipe'] });
    const started = Date.now();
    const error = await new Promise<NodeJS.ErrnoException>((resolve, reject) => {
      child.on('error', resolve);
      child.on('exit', () => reject(new Error('it exited without an error')));
    });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(error.code).toBe('ESERVICE');
    expect(error.message).toMatch(/the work service did not answer within 0.8 seconds/);
    expect(await child.started).toBeNull();
    expect(gone).toEqual([{ user: 'work', message: 'the work service did not answer within 0.8 seconds' }]);
  });

  it('a program the service acknowledged may run as long as it takes', async () => {
    // The program's id at once, then an end well after the limit for an answer.
    const { dir, exec, gone } = withClient('import json, os, time\nos.write(3, (json.dumps({"started": os.getpid()}) + "\\n").encode())\ntime.sleep(1.5)\n');
    const child = exec.spawner('script')('/bin/true', [], { cwd: dir, env: {}, stdio: ['ignore', 'pipe', 'pipe'] });
    const code = await new Promise<number | null>((resolve, reject) => {
      child.on('error', reject);
      child.on('exit', resolve);
    });
    expect(code).toBe(0);
    expect(await child.started).toEqual(expect.any(Number));
    expect(gone).toEqual([]);
  });

  it('naming a run\'s processes and asking about Codex\'s environments fail within the limit, and the service is taken for gone', async () => {
    const { exec, gone } = withClient(SILENT);
    const started = Date.now();
    await expect(exec.setRoots('work', [123])).rejects.toThrow(/the work service did not answer within 0.8 seconds \(roots\)/);
    await expect(exec.bridged('quiet')).rejects.toThrow(/the quiet service did not answer within 0.8 seconds \(bridged\)/);
    expect(Date.now() - started).toBeLessThan(8000);
    expect(gone.map((g) => g.user)).toEqual(['work', 'quiet']);
  });
});

describe('the service of a project\'s user or command user that is gone', () => {
  // board-start starts both again (RESTARTED): their project fails meanwhile, and the runner goes on.
  it('fails its project when it does not answer in time, not the workspace', async () => {
    const { dir, exec, gone, projectGone } = withClient(SILENT);
    const errors = await Promise.all([startFails(exec, 'projcmd2' as ExecUser, dir), startFails(exec, 'project3' as ExecUser, dir)]);
    expect(errors.map((e) => e.code)).toEqual(['ESERVICE', 'ESERVICE']);
    expect(errors[0]!.message).toMatch(/the projcmd2 service did not answer within 0.8 seconds/);
    expect(gone).toEqual([]);
    expect(projectGone).toEqual([
      { slot: 2, user: 'projcmd2', message: 'the projcmd2 service did not answer within 0.8 seconds' },
      { slot: 3, user: 'project3', message: 'the project3 service did not answer within 0.8 seconds' },
    ]);
  });

  it('fails its project when the client finds no service (ESERVICE), not the workspace', async () => {
    const { dir, exec, gone, projectGone } = withClient('import json, os\nos.write(3, (json.dumps({"error": "ESERVICE", "message": "no service of projcmd1"}) + "\\n").encode())\n');
    const error = await startFails(exec, 'projcmd1' as ExecUser, dir);
    expect(error.code).toBe('ESERVICE');
    expect(error.message).toMatch(/no service of projcmd1/);
    expect(gone).toEqual([]);
    expect(projectGone).toEqual([{ slot: 1, user: 'projcmd1', message: 'no service of projcmd1' }]);
  });
});
