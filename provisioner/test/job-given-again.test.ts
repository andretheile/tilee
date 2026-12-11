// A removal cut off by a kill, and the same job given again before the next start has looked at
// what it took; and the neighbours of that race, which hold by the order of each job's reports.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanupTmp, sleep, until, world, type World } from './helpers.ts';

let w: World | null = null;
afterEach(async (ctx) => {
  if (ctx.task.result?.state === 'fail' && w) {
    console.log(`--- log\n${w.log.lines.slice(-60).join('\n')}\n--- hub\n${JSON.stringify([...w.hub.jobs.values()].map((j) => [j.id, j.type, j.state, j.events]))}`);
  }
  await w?.stop();
  w = null;
  cleanupTmp();
});

const ends = (id: string) => w!.hub.events(id).filter((e) => e.done && !e.refused);
const started = (id: string) => w!.log.has('job.started').filter((l) => l.includes(id));

/** `network ls` takes 3 seconds while the flag is there: the start's look at what a cut-off removal took is slow. */
function slowNetworkLs(): (on: boolean) => void {
  const d = w!.docker;
  fs.writeFileSync(
    d.program,
    `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const a = process.argv.slice(2);
if (a[0] === 'network' && a[1] === 'ls' && fs.existsSync(path.join(${JSON.stringify(d.dir)}, 'slow-network-ls'))) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);
require(${JSON.stringify(path.join(d.dir, 'fake-docker.cjs'))});
`,
    { mode: 0o755 },
  );
  return (on) => (on ? fs.writeFileSync(path.join(d.dir, 'slow-network-ls'), '') : fs.rmSync(path.join(d.dir, 'slow-network-ls'), { force: true }));
}

/** What a kill during a job's script leaves in the state: accepted, run once, not ended; a removal with the mark written before its script. */
function cutOff(id: string, type: 'create' | 'remove', mark?: Record<string, unknown>): void {
  const file = path.join(w!.stateDir, 'state.json');
  const st = JSON.parse(fs.readFileSync(file, 'utf8'));
  const at = w!.clock.now;
  st.accepted.push({ id, type, handle: 'ann', since: at, outcome: null, ...(mark ? { removing: { at, ...mark } } : {}) });
  st.window.push({ id, type, handle: 'ann', at, runs: 1 });
  st.ran.push({ id, type, handle: 'ann', at });
  fs.writeFileSync(file, JSON.stringify(st));
}

describe('a job whose removal was cut off is not given again before the look at what it took', () => {
  it('the hub writes the accepted job again while the start still looks: the copy is refused busy, nothing runs a second time, and the look tells the end', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on' } });
    const c = w.hub.queue('create', 'ann');
    expect(await w.hub.until('ann made', () => w!.hub.done(c), 30_000)).toMatchObject({ ok: true });
    await w.provisioner.stop(5_000);
    const s = w.docker.read();
    const r = w.hub.queue('remove', 'ann');
    w.hub.jobs.get(r)!.state = 'accepted';
    cutOff(r, 'remove', { container: { name: 'board-ws-ann', id: s.containers['board-ws-ann']!.id }, network: { name: 'board-ws-ann', id: s.networks['board-ws-ann']!.id } });
    const slow = slowNetworkLs();
    slow(true);
    w.restart();
    await until('connected', () => w!.provisioner.stream.connected);
    // A hub that writes the job again although it had accepted it (or its own time limit's try again).
    w.hub.writeAgain(r);
    await w.hub.until('the copy refused', () => ends(r).some((e) => e.code === 'busy'), 10_000);
    // Its run was cut off: it cannot be cancelled, and the answer says why.
    const cancel = await w.provisioner.command({ command: 'cancel', arg: r });
    expect(cancel).toMatchObject({ ok: false, lines: [expect.stringContaining('cut off by a restart')] });
    slow(false);
    await until('the look done', () => w!.provisioner.state.accepted.length === 0, 20_000);
    expect(started(r)).toEqual([]);
    expect(Object.keys(w.docker.read().containers)).toContain('board-ws-ann');
    expect(Object.keys(w.docker.read().networks)).toContain('board-ws-ann');
    expect(w.provisioner.state.deletions).toEqual([]);
    expect(w.provisioner.state.taken.filter((t) => t.kind === 'removal')).toEqual([]);
    // The hub heard the refusal, then the interrupted end (which it may answer job_ended).
    expect(w.hub.events(r).filter((e) => e.done).map((e) => e.code)).toEqual(['busy', 'docker_error']);
  }, 60_000);
});

describe('other jobs cut off by a kill and given again early, which hold by the order of each job\'s reports', () => {
  it('a create cut off and given again before its interrupted end reached the hub: the copy\'s accepted waits behind that end, and it does not run', async () => {
    w = await world();
    await w.provisioner.stop(5_000);
    const c = w.hub.queue('create', 'ann');
    w.hub.jobs.get(c)!.state = 'accepted';
    cutOff(c, 'create');
    w.hub.refuseReports = 503;
    w.restart();
    await until('connected', () => w!.provisioner.stream.connected);
    w.hub.writeAgain(c);
    await sleep(1_500);
    // Nothing of the copy reached the hub while its interrupted end waits.
    expect(w.hub.events(c)).toEqual([]);
    w.hub.refuseReports = null;
    await w.hub.until('the interrupted end', () => ends(c).length >= 1, 20_000);
    await sleep(1_000);
    expect(ends(c)[0]).toMatchObject({ ok: false, code: 'docker_error', message: expect.stringContaining('interrupted') });
    // The hub ended the job; the copy's accepted came after, and nothing started.
    expect(w.hub.events(c).filter((e) => e.step === 'accepted' && !e.refused)).toEqual([]);
    expect(started(c)).toEqual([]);
    expect(w.docker.calls().some((x) => x.args[0] === 'run')).toBe(false);
  }, 60_000);
});
