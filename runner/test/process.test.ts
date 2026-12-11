// Real processes: the time limit and shutdown must stop a script together with its children.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveRefresh, type RefreshSpec } from '../src/manifest.ts';
import { createLauncher } from '../src/process.ts';
import { RefreshScheduler } from '../src/scheduler.ts';
import { cleanupTmp, isAlive, isRunning, memoryLogger, tmpDir, until, write } from './helpers.ts';

afterEach(cleanupTmp);

async function specFor(dir: string, widget: string, script: string, every = '1m'): Promise<RefreshSpec> {
  write(dir, `widgets/${widget}/refresh.sh`, script, 0o755);
  const entry = await resolveRefresh(widget, path.join(dir, 'widgets', widget), { command: './refresh.sh', every });
  if (!entry || 'error' in entry) throw new Error(`bad spec: ${JSON.stringify(entry)}`);
  return entry;
}

describe('refresh scripts as real processes', () => {
  it('the time limit kills the script and the processes it started', async () => {
    const dir = tmpDir();
    const spec = await specFor(
      dir,
      'hang',
      `#!/bin/sh
sleep 300 &
echo $! > child.pid
echo $$ > script.pid
echo "working on it" >&2
sleep 300
`,
    );
    const statuses: unknown[] = [];
    const sched = new RefreshScheduler({ launch: createLauncher(process.env, 500), log: memoryLogger(), onStatus: () => {}, timeLimitMs: 700 });
    sched.sync(new Map([[spec.widget, spec]]));
    const result = sched.runNow('hang');
    sched.start();
    const childPid = Number(await until(() => fs.existsSync(path.join(spec.cwd, 'child.pid')) && fs.readFileSync(path.join(spec.cwd, 'child.pid'), 'utf8').trim(), 5000, 'child pid'));
    // The script writes its own pid one line after the child's.
    const scriptPid = Number(await until(() => fs.existsSync(path.join(spec.cwd, 'script.pid')) && fs.readFileSync(path.join(spec.cwd, 'script.pid'), 'utf8').trim(), 5000, 'script pid'));
    expect(isAlive(childPid)).toBe(true);

    const outcome = await result;
    statuses.push(sched.status());
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toContain('working on it');
    expect(outcome.message).toContain('time limit');
    await until(() => !isRunning(childPid) && !isRunning(scriptPid), 15_000, 'script and child to be gone');
    await sched.stop();
  });

  it('a script that ignores SIGTERM is killed after the grace period', async () => {
    const dir = tmpDir();
    const spec = await specFor(dir, 'stubborn', `#!/bin/sh\ntrap '' TERM\necho $$ > script.pid\nwhile true; do sleep 0.05; done\n`);
    const launch = createLauncher(process.env, 300);
    const handle = launch(spec);
    const pid = Number(await until(() => fs.existsSync(path.join(spec.cwd, 'script.pid')) && fs.readFileSync(path.join(spec.cwd, 'script.pid'), 'utf8').trim(), 5000, 'pid'));
    const t = Date.now();
    handle.kill();
    const exit = await handle.done;
    expect(exit.signal).toBe('SIGKILL');
    expect(Date.now() - t).toBeGreaterThanOrEqual(250);
    expect(isAlive(pid)).toBe(false);
  });

  it('leaves no background process behind after a script exits normally', async () => {
    const dir = tmpDir();
    const spec = await specFor(dir, 'leaky', `#!/bin/sh\nsleep 300 &\necho $! > child.pid\nexit 0\n`);
    const exit = await createLauncher(process.env)(spec).done;
    expect(exit.code).toBe(0);
    const childPid = Number(fs.readFileSync(path.join(spec.cwd, 'child.pid'), 'utf8').trim());
    await until(() => !isAlive(childPid), 3000, 'leftover child to be gone');
  });

  it('runs in the widget folder, and never with a token in its environment', async () => {
    const dir = tmpDir();
    const spec = await specFor(dir, 'env', `#!/bin/sh\npwd > where.txt\necho "$BOARD_HUB_URL [$BOARD_TOKEN]" > env.txt\necho oops >&2\nexit 3\n`);
    const exit = await createLauncher({ ...process.env, BOARD_HUB_URL: 'http://hub:4400', BOARD_TOKEN: 'bw_test' })(spec, { BOARD_TOKEN: 'bw_extra' }).done;
    expect(exit).toMatchObject({ code: 3, stderr: 'oops\n' });
    expect(fs.realpathSync(fs.readFileSync(path.join(spec.cwd, 'where.txt'), 'utf8').trim())).toBe(fs.realpathSync(spec.cwd));
    expect(fs.readFileSync(path.join(spec.cwd, 'env.txt'), 'utf8').trim()).toBe('http://hub:4400 []');
  });

  it('refuses scripts outside the widget folder, missing ones and ones that are not executable', async () => {
    const dir = tmpDir();
    const widgetDir = path.join(dir, 'widgets', 'w');
    write(dir, 'widgets/w/plain.mjs', 'console.log(1)', 0o644);
    write(dir, 'bin/tool', '#!/bin/sh\n', 0o755);
    fs.symlinkSync('../../bin/tool', path.join(widgetDir, 'link.sh'));
    const error = async (refresh: unknown) => {
      const entry = await resolveRefresh('w', widgetDir, refresh);
      return entry && 'error' in entry ? entry.error : null;
    };
    expect(await error({ command: '../../bin/tool', every: '5m' })).toContain('must be inside widgets/w/');
    expect(await error({ command: './link.sh', every: '5m' })).toContain('must be inside widgets/w/');
    expect(await error({ command: '/bin/sh -c true', every: '5m' })).toContain('must be inside widgets/w/');
    expect(await error({ command: './nope.mjs', every: '5m' })).toBe('refresh script ./nope.mjs does not exist');
    expect(await error({ command: './plain.mjs', every: '5m' })).toBe('refresh script ./plain.mjs is not executable (chmod +x)');
    expect(await error({ command: './plain.mjs', every: '30s' })).toContain('at least "1m"');
    expect(await error({ command: '', every: '5m' })).toContain('non-empty');
    expect(await resolveRefresh('w', widgetDir, undefined)).toBeNull();
  });
});
