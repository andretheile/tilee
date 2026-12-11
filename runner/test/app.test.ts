// The runner as a process: settings, refusing root, first start, and a clean stop on SIGTERM.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runApp, UNSEPARATED_FOR_TESTS, UNSEPARATED_REFUSAL } from '../src/app.ts';
import { FAKE_CLI_DIR } from './agents-helpers.ts';
import { RUNNER_DIR, cleanupTmp, git, gitEnv, isAlive, memoryLogger, tmpDir, until, untilPid, write, writeWorkspace } from './helpers.ts';
import { MockHub } from './mock-hub.ts';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

const MAIN = path.join(RUNNER_DIR, 'src', 'main.ts');

describe('runner process', () => {
  it('refuses to run as root', async () => {
    const log = memoryLogger();
    const code = await runApp({ getuid: () => 0, log, env: { BOARD_HUB_URL: 'http://hub:4400', BOARD_TOKEN: 'bw_x', WORKSPACE_DIR: tmpDir() } });
    expect(code).toBe(1);
    expect(log.events).toEqual([{ level: 'error', event: 'runner.refused', fields: { reason: expect.stringContaining('refusing to run as root') } }]);
  });

  it('needs BOARD_HUB_URL and a token', async () => {
    const dir = tmpDir();
    const log = memoryLogger();
    expect(await runApp({ getuid: () => 1000, log, env: { BOARD_TOKEN: 'bw_x', WORKSPACE_DIR: dir } })).toBe(1);
    expect(await runApp({ getuid: () => 1000, log, env: { BOARD_HUB_URL: 'ftp://x', BOARD_TOKEN: 'bw_x', WORKSPACE_DIR: dir } })).toBe(1);
    expect(await runApp({ getuid: () => 1000, log, env: { BOARD_HUB_URL: 'http://hub:4400', WORKSPACE_DIR: dir } })).toBe(1);
    expect(log.events.map((e) => e.event)).toEqual(['runner.config', 'runner.config', 'runner.config']);
    expect(fs.readdirSync(dir)).toEqual([]); // nothing was created
  });

  it('refuses to start without the image\'s separate users, and says why; nothing is created', async () => {
    const dir = tmpDir();
    const log = memoryLogger();
    expect(await runApp({ getuid: () => 1000, log, env: { BOARD_HUB_URL: 'http://hub:4400', BOARD_HUB_PLAIN_HTTP_HOST: 'hub', BOARD_TOKEN: `bw_${'a'.repeat(43)}`, WORKSPACE_DIR: dir } })).toBe(1);
    expect(log.events).toEqual([{ level: 'error', event: 'runner.refused', fields: { reason: UNSEPARATED_REFUSAL } }]);
    expect(UNSEPARATED_REFUSAL).toContain('as you, with your files, keys and logins in reach');
    expect(UNSEPARATED_REFUSAL).toContain('compose.workspace.yaml');
    // Only exactly "1" lets the tests through.
    expect(await runApp({ getuid: () => 1000, log, env: { BOARD_HUB_URL: 'http://hub:4400', BOARD_HUB_PLAIN_HTTP_HOST: 'hub', BOARD_TOKEN: `bw_${'a'.repeat(43)}`, WORKSPACE_DIR: dir, [UNSEPARATED_FOR_TESTS]: 'true' } })).toBe(1);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('for every request the start makes, the hand-over among them: refused outside the image, or for an address that is not this computer\'s, it asks the hub nothing', async () => {
    const seen: string[] = [];
    const server = http.createServer((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":{"code":"not_found"}}');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const port = (server.address() as AddressInfo).port;
    const token = `bw_${'a'.repeat(43)}`;
    const log = memoryLogger();
    // Outside the image: refused before anything is asked.
    expect(await runApp({ getuid: () => 1000, log, env: { BOARD_HUB_URL: `http://127.0.0.1:${port}`, BOARD_TOKEN: token, WORKSPACE_DIR: tmpDir() } })).toBe(1);
    // An address over plain http that is not this computer's by name (an IPv4 address written as IPv6): refused first.
    expect(await runApp({ getuid: () => 1000, log, env: { BOARD_HUB_URL: `http://[::ffff:127.0.0.1]:${port}`, BOARD_TOKEN: token, WORKSPACE_DIR: tmpDir(), [UNSEPARATED_FOR_TESTS]: '1' } })).toBe(1);
    expect(log.events.map((e) => e.event)).toEqual(['runner.refused', 'runner.config']);
    expect(seen).toEqual([]);
  });

  it('fills an empty workspace on first start, uploads it, and stops scripts and exits cleanly on SIGTERM', async () => {
    const hub = new MockHub();
    await hub.listen();
    cleanups.push(() => hub.close());
    const token = hub.issueToken('ann');

    // A small template with one slow refresh script, so the test needs no network.
    const template = tmpDir('template-');
    writeWorkspace(template);
    write(template, 'widgets/slow/widget.json', JSON.stringify({ title: 'Slow', refresh: { command: './refresh.sh', every: '5m' } }));
    write(template, 'widgets/slow/index.html', '<p>slow</p>');
    write(template, 'widgets/slow/refresh.sh', '#!/bin/sh\nsleep 300 &\necho $! > child.pid\necho $$ > script.pid\nwait\n', 0o755);

    const dir = path.join(tmpDir('ws-'), 'workspace'); // does not exist yet
    const home = tmpDir('home-');
    // The fake agent CLIs come first on PATH, so no real CLI is ever started by a test.
    const env = { ...gitEnv(home, { PATH: `${FAKE_CLI_DIR}:${path.dirname(process.execPath)}:${process.env.PATH ?? ''}` }), BOARD_HUB_URL: hub.url, BOARD_TOKEN: token, WORKSPACE_DIR: dir, BOARD_TEMPLATE_DIR: template, [UNSEPARATED_FOR_TESTS]: '1' };
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', MAIN], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (c: string) => (stdout += c));
    child.stderr.setEncoding('utf8').on('data', (c: string) => (stderr += c));
    const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
    cleanups.push(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
    });

    const user = hub.user('ann');
    await hub.waitFor(() => user.snapshots.draft && user.snapshots.published && user.history && user.agents, 10_000, 'uploads from the new workspace');
    expect(Object.keys(user.agents!)).toEqual(['claude', 'codex', 'cursor', 'antigravity', 'copilot', 'opencode']);
    expect(user.agents!.claude).toMatchObject({ installed: true, version: '2.1.326', signedIn: false });
    expect(git(dir, env, 'log', '--format=%s')).toBe('Initial board');
    expect(user.history!.commits).toHaveLength(1);
    expect(Object.keys(user.snapshots.published!.files)).toContain('widgets/slow/index.html');
    expect(JSON.parse(fs.readFileSync(path.join(dir, '.board/config.json'), 'utf8'))).toEqual({ hubUrl: hub.url });

    // The pids once written, not once the files exist: an empty one would read as 0, which is "alive" for good.
    const childPid = await untilPid(path.join(dir, 'widgets/slow/child.pid'), 10_000, 'the refresh script to run');
    const scriptPid = await untilPid(path.join(dir, 'widgets/slow/script.pid'), 10_000, 'the refresh script to run');
    expect(isAlive(scriptPid)).toBe(true);

    const t = Date.now();
    child.kill('SIGTERM');
    expect(await exited).toBe(0);
    expect(Date.now() - t).toBeLessThan(6000);
    await until(() => !isAlive(scriptPid) && !isAlive(childPid), 3000, 'scripts to be stopped');
    expect(stderr).toBe('');

    // One line per event, each starting with a time stamp and a level.
    const lines = stdout.trim().split('\n');
    for (const line of lines) expect(line).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z (info |warn |error) [a-z.-]+/);
    const events = lines.map((l) => l.split(/\s+/)[2]);
    expect(events).toEqual(expect.arrayContaining(['workspace.created', 'git.initial-commit', 'runner.start', 'triggers.connected', 'upload.draft', 'refresh.start', 'agents.checked', 'upload.agents', 'runner.signal', 'runner.stopped']));
    expect(stdout).not.toContain(token);
  });
});
