// Refresh and connect scripts run one after the other, as the one user `script`, and the next
// starts only once every process of the one before is gone. A connect script, which the user is in
// the middle of, goes before the refresh scripts that wait, and no refresh can end it: the
// processes of `script` are ended only when the script that holds the turn gives it back. The same
// in real containers: containers.test.ts.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ScriptSlot, oneAtATime } from '../src/process.ts';
import { agentWorkspace, call, pageEncrypt, startAgentRunner, type Jwk } from './agents-helpers.ts';
import { TEMPLATE_DIR, cleanupTmp, commitAll, memoryLogger, until, write } from './helpers.ts';
import { MockHub, type ConnectRecord } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

describe('the one turn of the user script', () => {
  it('one holder at a time; every process of script is ended before the next; a connect goes before the refresh scripts that wait, never before the one that runs', async () => {
    const order: string[] = [];
    const slot = new ScriptSlot(async () => {
      order.push('settle');
    });
    const first = await slot.acquire(false);
    order.push('refresh 1');
    const second = slot.acquire(false).then((release) => {
      order.push('refresh 2');
      return release;
    });
    const connect = slot.acquire(true).then((release) => {
      order.push('connect');
      return release;
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(order).toEqual(['refresh 1']); // the running one is never cut short
    await first();
    const c = await connect;
    expect(order).toEqual(['refresh 1', 'settle', 'connect']);
    await new Promise((r) => setTimeout(r, 20));
    expect(order).toEqual(['refresh 1', 'settle', 'connect']); // the refresh waits for the connect
    await c();
    await (await second)();
    expect(order).toEqual(['refresh 1', 'settle', 'connect', 'settle', 'refresh 2', 'settle']);
    // Giving it back twice changes nothing.
    await c();
    expect(order.filter((o) => o === 'settle')).toHaveLength(3);
  });

  it('a settle that fails gives the turn to nobody: whoever waits for it and whoever asks later is refused at once, and no script in line starts', async () => {
    // What is left of the script before could read the next one's environment and secrets.
    const slot = new ScriptSlot(async () => {
      throw new Error('1 processes of script are still there after ending them');
    });
    const first = await slot.acquire(false);
    const waiting = [slot.acquire(false), slot.acquire(true)].map((p) => p.then(() => 'granted', (e: Error) => e.message));
    const launched: string[] = [];
    const inLine = oneAtATime((spec) => {
      launched.push(spec.script);
      return { done: Promise.resolve({ code: 0, signal: null, stderr: '' }), kill() {}, started: Promise.resolve(1) };
    }, slot)({ script: './refresh.sh' } as never);
    await first();
    for (const w of waiting) expect(await w).toMatch(/^not every process of script could be ended \(1 processes of script are still there after ending them\); the workspace restarts/);
    await expect(slot.acquire(false)).rejects.toThrow(/the workspace restarts/);
    expect(await inLine.done).toMatchObject({ code: null, error: expect.stringContaining('the workspace restarts') });
    expect(await inLine.started).toBeNull();
    expect(launched).toEqual([]);
  });
});

describe('a connect script and refresh scripts in a runner', () => {
  it('a refresh that comes due while the user is in the middle of Connect waits, and does not end the connect script; it runs once the connect has ended', async () => {
    const hub = new MockHub({ routineTickMs: 0, secretsNeedProtection: false });
    await hub.listen();
    cleanups.push(() => hub.close());
    const token = hub.issueToken('ann');
    const ws = agentWorkspace();
    fs.mkdirSync(path.join(ws.dir, 'bin'), { recursive: true });
    fs.copyFileSync(path.join(TEMPLATE_DIR, 'bin', 'board'), path.join(ws.dir, 'bin', 'board'));
    fs.chmodSync(path.join(ws.dir, 'bin', 'board'), 0o755);
    const marks = path.join(ws.home, 'marks');
    fs.mkdirSync(marks);
    // The connect script asks for a code and waits; the refresh script notes when it runs.
    write(ws.dir, 'widgets/svc/index.html', '<!doctype html><p>svc</p>');
    write(ws.dir, 'widgets/svc/connect.mjs', `#!${process.execPath}
import fs from 'node:fs';
import readline from 'node:readline';
fs.writeFileSync(${JSON.stringify(marks)} + '/connect-started', String(Date.now()));
console.log(JSON.stringify({ step: 'need-code', label: 'Code' }));
const rl = readline.createInterface({ input: process.stdin });
rl.once('line', (code) => {
  fs.writeFileSync(${JSON.stringify(marks)} + '/connect-got', code);
  console.log(JSON.stringify({ step: 'done', ok: true, message: 'Connected.' }));
  rl.close();
});
`, 0o755);
    write(ws.dir, 'widgets/svc/refresh.mjs', `#!${process.execPath}
import fs from 'node:fs';
fs.appendFileSync(${JSON.stringify(marks)} + '/refresh-ran', Date.now() + '\\n');
`, 0o755);
    write(ws.dir, 'widgets/svc/widget.json', JSON.stringify({ version: 1, title: 'Service', connect: { command: './connect.mjs', title: 'Connect' }, refresh: { command: './refresh.mjs', every: '1h' } }));
    commitAll(ws.dir, ws.env, 'Add the widget');
    const settles: number[] = [];
    const log = memoryLogger();
    const { runner } = await startAgentRunner(ws, hub, token, cleanups, { log, secrets: true, scriptSlot: new ScriptSlot(async () => void settles.push(Date.now())) });
    void runner;
    const user = hub.user('ann');
    await hub.waitFor(() => hub.online('ann') && user.secrets && user.snapshots.draft, 10_000, 'runner ready');
    await until(() => fs.existsSync(path.join(marks, 'refresh-ran')), 15_000, 'the first refresh');
    const cookie = hub.createSession('ann');
    const { json } = await call(hub, cookie, 'POST', '/api/widgets/svc/connect');
    const id = json.connect as string;
    const record = () => user.connects.get(id) as ConnectRecord | undefined;
    const need = await until(() => record()?.steps.find((s) => s.step === 'need-code'), 15_000, 'need-code');
    const settlesBefore = settles.length;
    // The user is reading the service's page now; a refresh is asked for meanwhile.
    const refreshed = hub.sendTrigger('ann', { type: 'refresh', widget: 'svc' }).outcome;
    await new Promise((r) => setTimeout(r, 1500));
    expect(fs.readFileSync(path.join(marks, 'refresh-ran'), 'utf8').trim().split('\n')).toHaveLength(1);
    expect(settles.length).toBe(settlesBefore); // nothing of script was ended under the connect
    await call(hub, cookie, 'POST', `/api/connects/${id}/code`, await pageEncrypt((need as { publicKey: Jwk }).publicKey, id, 'the-code'));
    await until(() => record()?.steps.find((s) => s.step === 'done'), 15_000, 'done');
    expect(record()!.steps.find((s) => s.step === 'done')).toMatchObject({ ok: true });
    expect(fs.readFileSync(path.join(marks, 'connect-got'), 'utf8')).toBe('the-code');
    expect((await refreshed).ok).toBe(true);
    const runs = fs.readFileSync(path.join(marks, 'refresh-ran'), 'utf8').trim().split('\n').map(Number);
    expect(runs).toHaveLength(2);
    // The second refresh ran after the connect's turn was given back and script was settled.
    const settledAfterConnect = settles.find((t) => t > Number(fs.readFileSync(path.join(marks, 'connect-started'), 'utf8')));
    expect(settledAfterConnect).toBeDefined();
    expect(runs[1]!).toBeGreaterThanOrEqual(settledAfterConnect!);
  }, 60_000);
});
