// A tile's refresh window, the runner's side, end to end: the hub's time zone places the window,
// a refresh script ends its own widget's window with `bin/board window end` and never another's,
// whatever it sends, and the end goes to the hub with the status; a script without a window, a caller
// that is no refresh script and a board without a runner are told why nothing was ended. And what
// `bin/board check` says of a window, as the hub does.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { agentWorkspace, startAgentRunner } from './agents-helpers.ts';
import { TEMPLATE_DIR, cleanupTmp, commitAll, gitEnv, initRepo, runBoard, tmpDir, untilJson, write, writeWorkspace } from './helpers.ts';
import { MockHub } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

/** A zone in which it is between 12:00 and 13:00 now, so that a window from 10:00 to 14:00 is open. */
function zoneAtNoon(): string {
  const n = 12 - new Date().getUTCHours();
  return n >= 0 ? `Etc/GMT-${n}` : `Etc/GMT+${-n}`;
}

const WINDOW = { from: '10:00', until: '14:00', every: '5m' };

/** A refresh script that runs `bin/board window end` once per entry, asks the socket itself naming another widget, and writes what it got. */
const ender = (times: number, raw: boolean) => `#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
const out = [];
for (let i = 0; i < ${times}; i++) {
  const r = spawnSync(process.execPath, ['../../bin/board', 'window', 'end'], { encoding: 'utf8' });
  out.push({ status: r.status, stdout: r.stdout.trim(), stderr: r.stderr.trim() });
}
const raw = !${raw} ? null : await new Promise((resolve) => {
  const req = http.request({ socketPath: process.env.BOARD_SOCKET, path: '/runner/window-end', method: 'POST', headers: { 'content-type': 'application/json' } }, (res) => {
    let body = '';
    res.on('data', (c) => (body += c));
    res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(body) }));
  });
  req.on('error', (e) => resolve('error ' + e.code));
  req.end(JSON.stringify({ widget: 'other' }));
});
fs.writeFileSync('result.json.tmp', JSON.stringify({ out, raw }));
fs.renameSync('result.json.tmp', 'result.json');
`;

type Result = { out: { status: number; stdout: string; stderr: string }[]; raw: { status: number; body: { ended?: boolean; already?: boolean } } | null };

describe('bin/board window end through the runner', () => {
  it('ends the window of the widget whose refresh script runs it, in the hub\'s time zone, and the end goes to the hub', async () => {
    const hub = new MockHub();
    await hub.listen();
    cleanups.push(() => hub.close());
    const token = hub.issueToken('ann');
    const user = hub.user('ann');
    user.timezone = zoneAtNoon();
    const ws = agentWorkspace();
    fs.cpSync(path.join(TEMPLATE_DIR, 'bin'), path.join(ws.dir, 'bin'), { recursive: true });
    const tile = (name: string, refresh: Record<string, unknown>, script: string) => {
      write(ws.dir, `widgets/${name}/widget.json`, JSON.stringify({ version: 1, title: name, refresh: { command: './refresh.mjs', every: '6h', ...refresh } }));
      write(ws.dir, `widgets/${name}/index.html`, `<!doctype html><p>${name}</p>`);
      write(ws.dir, `widgets/${name}/refresh.mjs`, script, 0o755);
    };
    tile('night', { window: WINDOW }, ender(2, true));
    tile('other', { window: WINDOW }, '#!/usr/bin/env node\n');
    tile('plain', {}, ender(1, false));
    const { runner, log } = await startAgentRunner(ws, hub, token, cleanups);

    const night = await untilJson<Result>(path.join(ws.dir, 'widgets/night/result.json'), 30_000, 'the script that ends its window');
    expect(night.out[0]).toMatchObject({ status: 0, stdout: expect.stringMatching(/^Ended: this widget's refresh window is over for today \(it would have run until \S+\); its "every" holds until tomorrow's window\.$/) });
    expect(night.out[1]).toMatchObject({ status: 0, stdout: expect.stringMatching(/^Already ended: this widget's refresh window is over for today/) });
    // Naming another widget changes nothing: the runner ends the caller's own window, already ended.
    expect(night.raw).toEqual({ status: 200, body: expect.objectContaining({ ended: true, already: true }) });
    const plain = await untilJson<Result>(path.join(ws.dir, 'widgets/plain/result.json'), 30_000, 'the script without a window');
    expect(plain.out[0]).toMatchObject({ status: 1, stderr: 'board: Not ended (no_window): widget "plain" has no refresh window ("refresh.window" in its widget.json).' });

    const status = await hub.waitFor(() => {
      const s = user.refresh;
      return s?.night?.windowEnded && s.night.lastRun && s.other?.lastRun ? s : undefined;
    }, 20_000, 'the status with the end of the window');
    const lastRun = (name: string) => Date.parse(status[name]!.lastRun!);
    // Its own "every" after the end; the other window goes on at 5 minutes.
    expect(Date.parse(status.night!.nextRun!) - lastRun('night')).toBe(6 * 60 * 60_000);
    expect(Date.parse(status.other!.nextRun!) - lastRun('other')).toBe(5 * 60_000);
    expect(status.other!.windowEnded).toBeUndefined();
    expect(log.events.filter((e) => e.event === 'refresh.window-ended').map((e) => e.fields)).toEqual([{ widget: 'night' }]);

    // Anyone else at the socket is no refresh script.
    const outsider = await runBoard(ws.dir, ['window', 'end'], { BOARD_SOCKET: runner.socketPath });
    expect(outsider.status).toBe(1);
    expect(outsider.stderr).toContain("Not ended (not_a_refresh_script): Only a widget's refresh script ends that widget's refresh window, and this request came from a process the runner did not place");
    const gone = await runBoard(ws.dir, ['window', 'end'], { BOARD_SOCKET: path.join(ws.dir, 'no-such.sock') });
    expect(gone.status).toBe(3);
    if (!fs.existsSync('/run/board/runner/board.sock')) {
      const local = await runBoard(ws.dir, ['window', 'end'], { BOARD_SOCKET: '' });
      expect(local.status).toBe(1);
      expect(local.stderr).toContain("window end works only on a hosted board, in a widget's refresh script");
    }
  }, 60_000);
});

describe('bin/board check and a refresh window', () => {
  it('says what to write instead, and leaves out the windows beyond 8 hours a day, by name, as the hub does', async () => {
    const dir = tmpDir('ws-');
    const env = gitEnv(tmpDir('home-'));
    initRepo(dir, env);
    writeWorkspace(dir);
    fs.cpSync(path.join(TEMPLATE_DIR, 'bin'), path.join(dir, 'bin'), { recursive: true });
    const tile = (name: string, window: unknown) => {
      write(dir, `widgets/${name}/widget.json`, JSON.stringify({ version: 1, title: name, refresh: { command: './refresh.mjs', every: '6h', window } }));
      write(dir, `widgets/${name}/index.html`, `<!doctype html><p>${name}</p>`);
      write(dir, `widgets/${name}/refresh.mjs`, '#!/usr/bin/env node\n', 0o755);
    };
    tile('a-one', { from: '04:00', until: '09:00', every: '5m' });
    tile('b-two', { from: '08:00', until: '11:00', every: '10m' });
    tile('c-three', { from: '12:00', until: '13:30', every: '5m' });
    tile('d-four', { from: '22:00', until: '02:00', every: '5m' });
    tile('e-five', { from: '05:00', until: '06:00', every: '1h' });
    commitAll(dir, env, 'Tiles with windows');
    const checked = await runBoard(dir, ['check'], { BOARD_HUB_URL: 'http://127.0.0.1:9', BOARD_SOCKET: '' });
    const text = checked.stdout + checked.stderr;
    expect(text).toContain('widgets/c-three/widget.json');
    expect(text).toContain('its "refresh.window" is not used: the refresh windows of a workspace cover at most 8 hours of the day together, and those of "a-one", "b-two" cover 7 hours');
    expect(text).toContain('"refresh.window.until" is later than "from" on the same day');
    expect(text).toContain('"refresh.window.every" is a number of minutes from "5m" to "15m"');
    expect(text).not.toMatch(/widgets\/(a-one|b-two)\/widget\.json/);
  }, 30_000);
});
