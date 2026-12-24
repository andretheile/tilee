// The day's limit at the start, one create at a time, an adoption of one container, the record of a
// removal whatever its end, nothing starting while it stops, what waits going on once the state can be
// written, and release as a pass for one place; against the stand-in hub, the stand-in docker and the
// real scripts.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DAY_MS } from '../src/state.ts';
import { cleanupTmp, runScript, SCRIPTS, sleep, until, world, type World } from './helpers.ts';
import { newJobId } from '../../e2e/scripts/support/stand-in-hub.ts';

const MIN = 60 * 1000;
let w: World | null = null;
afterEach(async (ctx) => {
  if (ctx.task.result?.state === 'fail' && w) {
    console.log(`--- log\n${w.log.lines.slice(-80).join('\n')}\n--- status\n${(await w.provisioner.status()).join('\n')}`);
  }
  await w?.stop();
  w = null;
  cleanupTmp();
});

const ends = (id: string) => w!.hub.events(id).filter((e) => e.done && !e.refused);
const done = (id: string, timeoutMs = 60_000) => w!.hub.until(`end of ${id}`, () => ends(id)[0], timeoutMs);
const helds = (id: string) => w!.hub.events(id).filter((e) => e.held && !e.refused);
const containers = () => Object.keys(w!.docker.read().containers).filter((n) => n.startsWith('board-ws-')).sort();
const refusedAccepted = (id: string) => w!.hub.events(id).filter((e) => e.step === 'accepted' && e.refused).length;
const sentAccepted = (id: string) => w!.hub.events(id).some((e) => e.step === 'accepted');
const started = (type: string) => w!.log.has('job.started').filter((l) => l.includes(`type=${type}`));
const waiting = (name: string) => fs.existsSync(path.join(w!.docker.dir, `waiting-${name}`));
const go = (name: string) => fs.writeFileSync(path.join(w!.docker.dir, `go-${name}`), '');

/** A hub that answers the `accepted` of the jobs in the set with 503: the provisioner tries again every 5 seconds and keeps the place. */
function stall(): Set<string> {
  const stalled = new Set<string>();
  w!.hub.lie = (job, body) => (stalled.has(job.id) && body.step === 'accepted' ? { status: 503, code: 'unavailable' } : null);
  return stalled;
}

/** A launcher in front of the stand-in docker that fails `network rm` while a flag file exists. */
function failNetworkRm(): void {
  const d = w!.docker;
  fs.writeFileSync(
    d.program,
    `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const a = process.argv.slice(2);
if (a[0] === 'network' && a[1] === 'rm' && fs.existsSync(path.join(${JSON.stringify(d.dir)}, 'fail-network-rm'))) { process.stderr.write('Error response from daemon: error while removing network: network has active endpoints\\n'); process.exit(1); }
require(${JSON.stringify(path.join(d.dir, 'fake-docker.cjs'))});
`,
    { mode: 0o755 },
  );
  fs.writeFileSync(path.join(d.dir, 'fail-network-rm'), '');
}

describe('the day\'s limit holds at the start, whenever the hub answers', () => {
  it('two removals the hub kept "accepting" for a day end busy at its late 200; within the day only the two counted then start', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on' } });
    for (const h of ['ann', 'bob', 'cyd', 'dan']) await done(w.hub.queue('create', h));
    const stalled = stall();
    const day1 = ['ann', 'bob'].map((h) => {
      const id = w!.hub.queue('remove', h);
      stalled.add(id);
      return id;
    });
    await w.hub.until('ann\'s accepted answered 503', () => refusedAccepted(day1[0]!) >= 1);
    w.clock.now += DAY_MS + MIN;
    await w.provisioner.tick();
    const day2 = ['cyd', 'dan'].map((h) => w!.hub.queue('remove', h));
    await until('cyd and dan counted', () => w!.provisioner.state.window.filter((e) => e.type === 'remove').length === 2);
    const before = started('remove').length;
    stalled.clear();
    for (const id of day1) expect(await done(id)).toMatchObject({ ok: false, code: 'busy', message: expect.stringContaining('day') });
    for (const id of day2) expect(await done(id)).toMatchObject({ ok: true });
    expect(started('remove').slice(before)).toHaveLength(2);
    expect(containers()).toEqual(['board-ws-ann', 'board-ws-bob']);
  }, 120_000);

  it('counted at 0:00, started at 23:59 on the hub\'s 200, the next is held until 23:59 the day after', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on', PROVISION_REMOVES_PER_DAY: '1' } });
    for (const h of ['ann', 'bob']) await done(w.hub.queue('create', h));
    const stalled = stall();
    const ann = w.hub.queue('remove', 'ann');
    stalled.add(ann);
    await w.hub.until('ann\'s accepted answered 503', () => refusedAccepted(ann) >= 1);
    const t0 = w.clock.now;
    w.clock.now = t0 + DAY_MS - MIN;
    stalled.clear();
    expect(await done(ann)).toMatchObject({ ok: true });
    const annAt = w.clock.now;
    // Every start counts among the runs of its entry.
    expect(w.provisioner.state.window.filter((e) => e.type === 'remove')).toEqual([expect.objectContaining({ id: ann, at: annAt, runs: 1 })]);
    w.clock.now = t0 + DAY_MS + MIN;
    const bob = w.hub.queue('remove', 'bob');
    await w.hub.until('bob held', () => helds(bob).length >= 1, 10_000);
    expect(helds(bob)[0]).toMatchObject({ until: new Date(annAt + DAY_MS).toISOString() });
    expect(containers()).toEqual(['board-ws-bob']);
  }, 60_000);

  it('twelve creates under the limit of ten: the two the hub kept waiting for a day do not start with the day\'s ten', async () => {
    w = await world();
    const stalled = stall();
    const day1 = ['ann', 'bob'].map((h) => {
      const id = w!.hub.queue('create', h);
      stalled.add(id);
      return id;
    });
    await w.hub.until('ann\'s accepted answered 503', () => refusedAccepted(day1[0]!) >= 1);
    w.clock.now += DAY_MS + MIN;
    await w.provisioner.tick();
    const day2 = ['cyd', 'dan', 'eve', 'fay', 'gus', 'hal', 'cyd', 'dan', 'eve', 'fay'].map((h) => w!.hub.queue('create', h));
    await until('ten counted', () => w!.provisioner.state.window.filter((e) => e.type === 'create').length === 10);
    w.docker.clearCalls();
    stalled.clear();
    expect(await done(day1[0]!)).toMatchObject({ ok: false, code: 'busy' });
    for (const id of day2) expect(await done(id, 120_000)).toMatchObject({ ok: true });
    // bob, counted a day ago and never given a place, passes the limit again and is held.
    expect(helds(day1[1]!).length).toBeGreaterThanOrEqual(1);
    expect(ends(day1[1]!)).toEqual([]);
    const runs = w.docker.calls().filter((c) => c.args[0] === 'run' && c.args.includes('--detach') && (c.args[c.args.indexOf('--name') + 1] ?? '').startsWith('board-ws-'));
    expect(runs).toHaveLength(10);
  }, 240_000);
});

describe('at most one create runs at a time', () => {
  it('a second create waits unaccepted while one runs, and sees the first one\'s container; the other place is for a removal', async () => {
    w = await world({ env: { PROVISION_MAX_WORKSPACES: '2', PROVISION_REMOVE: 'on' } });
    await done(w.hub.queue('create', 'zed'));
    w.docker.update((s) => {
      s.faults.wait = ['board-ws-ann'];
    });
    const ann = w.hub.queue('create', 'ann');
    const bob = w.hub.queue('create', 'bob');
    await until('ann\'s docker run waits', () => waiting('board-ws-ann'), 30_000);
    await sleep(300);
    expect(sentAccepted(bob)).toBe(false);
    expect((await w.provisioner.status()).find((l) => l.includes(bob))).toContain('one create at a time');
    // A removal takes the second place while ann's create runs.
    expect(await done(w.hub.queue('remove', 'zed'))).toMatchObject({ ok: true });
    go('board-ws-ann');
    expect(await done(ann)).toMatchObject({ ok: true });
    // bob now sees ann's container, and zed is gone: two of two.
    w.docker.addHandMade('thea');
    expect(await done(bob)).toMatchObject({ ok: false, code: 'full' });
    expect(containers()).toEqual(['board-ws-ann', 'board-ws-thea']);
  }, 90_000);
});

describe('an adoption is of one container', () => {
  it('a workspace made by hand under the handle while the provisioner was stopped is not adopted: the adoption ends at the start, and a remove is not_managed', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on' } });
    w.docker.addHandMade('thea');
    expect((await w.provisioner.command({ command: 'adopt', arg: 'thea' })).ok).toBe(true);
    await w.provisioner.stop(5_000);
    w.docker.update((s) => {
      delete s.containers['board-ws-thea'];
      delete s.networks['board-ws-thea'];
      for (const v of ['repo', 'home', 'db', 'files']) delete s.volumes[`board-ws-thea-${v}`];
    });
    w.docker.addHandMade('thea');
    w.restart();
    await until('the adoption ended at the start', () => w!.provisioner.state.adopted.length === 0, 10_000);
    expect(w.log.has('workspace.adoption-ended')).toEqual([expect.stringContaining('another container')]);
    expect(await done(w.hub.queue('remove', 'thea'))).toMatchObject({ ok: false, code: 'not_managed' });
    expect(containers()).toEqual(['board-ws-thea']);
    expect(w.provisioner.state.deletions).toEqual([]);
  }, 60_000);

  it('a container replaced between two ticks is another one: the adoption ends at the clock', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on' } });
    w.docker.addHandMade('thea');
    expect((await w.provisioner.command({ command: 'adopt', arg: 'thea' })).ok).toBe(true);
    await w.provisioner.tick();
    w.docker.update((s) => {
      delete s.containers['board-ws-thea'];
    });
    w.docker.addContainer('board-ws-thea', { labels: { 'board.workspace': 'thea' }, memory: 1536 * 1024 ** 2 });
    await w.provisioner.tick();
    expect(w.provisioner.state.adopted).toEqual([]);
  });

  it('right before a removal: a container replaced after the clock looked is not_managed, and is left alone', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on' } });
    w.docker.addHandMade('thea');
    expect((await w.provisioner.command({ command: 'adopt', arg: 'thea' })).ok).toBe(true);
    await w.provisioner.tick();
    w.docker.update((s) => {
      delete s.containers['board-ws-thea'];
    });
    w.docker.addContainer('board-ws-thea', { labels: { 'board.workspace': 'thea' }, memory: 1536 * 1024 ** 2 });
    expect(await done(w.hub.queue('remove', 'thea'))).toMatchObject({ ok: false, code: 'not_managed' });
    expect(containers()).toEqual(['board-ws-thea']);
    expect(w.provisioner.state.adopted).toEqual([]);
  });

  it('scripts/remove-workspace gets the adopted container\'s id and removes the container only while it has it', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on' } });
    w.docker.addHandMade('thea');
    const id = w.docker.read().containers['board-ws-thea']!.id;
    expect((await w.provisioner.command({ command: 'adopt', arg: 'thea' })).ok).toBe(true);
    expect(w.provisioner.state.adopted).toEqual([{ handle: 'thea', container: id }]);
    w.docker.clearCalls();
    expect(await done(w.hub.queue('remove', 'thea'))).toMatchObject({ ok: true });
    const calls = w.docker.calls().map((c) => c.args.join(' '));
    expect(calls).toEqual(expect.arrayContaining([`stop ${id}`, `rm --force ${id}`]));
    expect(calls.some((c) => /^(stop|rm)\b.*board-ws-thea$/.test(c))).toBe(false);
    // The script by hand: another container under that name is left alone, with exit code 3.
    w.docker.addHandMade('maxi');
    const r = runScript(SCRIPTS, 'remove-workspace', ['maxi', '--no-revoke', '--container-id', id], { docker: w.docker });
    expect(r.code).toBe(3);
    expect(r.stderr).toContain('another container');
    expect(containers()).toEqual(['board-ws-maxi']);
  });

});

describe('what a removal took is recorded whatever its end', () => {
  it('a removal whose script removed the container and then failed records the container, says so, and puts down no deletion', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on' } });
    const c = w.hub.queue('create', 'ann');
    await done(c);
    failNetworkRm();
    const r = w.hub.queue('remove', 'ann');
    const end = await done(r);
    expect(end).toMatchObject({ ok: false, code: 'docker_error', message: expect.stringContaining('container board-ws-ann') });
    expect(containers()).toEqual([]);
    expect(w.provisioner.state.taken).toEqual([expect.objectContaining({ kind: 'removal', handle: 'ann', job: r, names: ['container board-ws-ann'] })]);
    expect(w.provisioner.state.deletions).toEqual([]);
    expect((await w.provisioner.status()).join('\n')).toContain('container board-ws-ann');
  }, 60_000);
});

describe('while it stops, nothing starts', () => {
  it('a 200 to accepted that arrives during the stop does not start the job; it ends as interrupted, told to the hub then', async () => {
    w = await world();
    w.docker.update((s) => {
      s.faults.wait = ['board-ws-ann'];
    });
    const stalled = stall();
    const ann = w.hub.queue('create', 'ann');
    stalled.add(ann);
    await until('the 503 taken', () => w!.log.has('report.failed').length >= 1);
    const stopping = w.provisioner.stop(5_000);
    stalled.clear();
    await stopping;
    expect(w.log.has('job.started')).toEqual([]);
    expect(ends(ann)).toEqual([expect.objectContaining({ ok: false, code: 'docker_error', message: expect.stringContaining('interrupted') })]);
    await sleep(500);
    expect(waiting('board-ws-ann')).toBe(false);
    expect(w.docker.calls().some((c) => c.args[0] === 'network' && c.args[1] === 'create')).toBe(false);
    expect(w.provisioner.state.accepted).toEqual([]);
  }, 60_000);
});

describe('what waits goes on as soon as the state can be written again', () => {
  it('whichever save is the first to work: here the administrator\'s adopt, without a tick', async () => {
    w = await world();
    w.docker.addHandMade('thea');
    const store = (w.provisioner as unknown as { store: { save: (s: unknown) => void } }).store;
    const real = store.save.bind(store);
    store.save = () => {
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    };
    const id = w.hub.queue('create', 'ann');
    await until('received', () => w!.log.has('job.received').some((l) => l.includes(id)));
    await sleep(300);
    expect(sentAccepted(id)).toBe(false);
    store.save = real;
    expect((await w.provisioner.command({ command: 'adopt', arg: 'thea' })).ok).toBe(true);
    expect(await done(id, 20_000)).toMatchObject({ ok: true });
  }, 60_000);

  it('a Docker that cannot be asked at the clock stops neither the save, the log\'s minute nor the places', async () => {
    w = await world({ limitLog: true });
    w.docker.addHandMade('thea');
    expect((await w.provisioner.command({ command: 'adopt', arg: 'thea' })).ok).toBe(true);
    for (let i = 0; i < 100; i++) w.hub.writeRaw(`event: job\ndata: ${JSON.stringify({ id: newJobId(), type: 'start', handle: 'zzz' })}\n\n`);
    await until('the flood refused', () => w!.hub.requests.filter((q) => q.path.endsWith('/events')).length >= 100, 30_000);
    const store = (w.provisioner as unknown as { store: { save: (s: unknown) => void } }).store;
    const real = store.save.bind(store);
    store.save = () => {
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    };
    const id = w.hub.queue('create', 'ann');
    await sleep(500);
    expect(sentAccepted(id)).toBe(false);
    w.docker.update((s) => {
      s.faults.lsFails = true;
    });
    store.save = real;
    w.clock.now += 61_000;
    await w.provisioner.tick();
    expect(w.log.has('log.limited')).toHaveLength(1);
    expect(w.log.has('state.saved-again')).toHaveLength(1);
    await w.hub.until('ann given its place', () => sentAccepted(id), 10_000);
  }, 60_000);
});

describe('release is a pass for one place', () => {
  it('a released removal that went stale is an ordinary job again: the pause holds it, and status says so', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on', PROVISION_REMOVES_PER_DAY: '0' } });
    await done(w.hub.queue('create', 'ann'));
    const r = w.hub.queue('remove', 'ann');
    await w.hub.until('held', () => helds(r).length >= 1);
    let bank = true;
    w.hub.lie = (job, body) => (bank && job.id === r && body.step === 'accepted' ? { status: 409, code: 'stale_token' } : null);
    w.hub.withheld.add(r);
    expect((await w.provisioner.command({ command: 'release', arg: r })).ok).toBe(true);
    await until('stale', () => w!.log.has('job.stale-token').some((l) => l.includes(r)));
    w.clock.now += 3 * DAY_MS;
    expect((await w.provisioner.command({ command: 'pause', arg: null })).ok).toBe(true);
    const line = (await w.provisioner.status()).find((l) => l.includes(r))!;
    expect(line).toMatch(/^\s+held\s.*by the pause/);
    expect(line).not.toContain('released');
    const before = helds(r).length;
    bank = false;
    w.hub.withheld.clear();
    w.hub.writeAgain(r);
    await w.hub.until('held again', () => helds(r).length > before, 10_000);
    await sleep(300);
    expect(ends(r)).toEqual([]);
    // Resumed, it is held by the day's limit of 0, as any removal.
    expect((await w.provisioner.command({ command: 'resume', arg: null })).ok).toBe(true);
    await sleep(300);
    expect(ends(r)).toEqual([]);
    expect(containers()).toEqual(['board-ws-ann']);
  }, 60_000);
});
