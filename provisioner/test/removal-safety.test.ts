// What must hold before removals are switched on: keep and release-ownership stop a deletion under
// way, a volume deleted before a kill is recorded, many refused reports hold up no other job's, and a
// removal is marked before its script; against the stand-in hub, the stand-in docker and the real
// scripts.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DAY_MS } from '../src/state.ts';
import { cleanupTmp, sleep, until, world, type World } from './helpers.ts';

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
const volumesOf = (h: string) => Object.keys(w!.docker.read().volumes).filter((n) => n.startsWith(`board-ws-${h}-`)).sort();
const deletedRecord = () => w!.provisioner.state.taken.filter((t) => t.kind === 'deletion').flatMap((t) => t.names);
const posts = (id?: string) => w!.hub.requests.filter((q) => q.path.endsWith('/events') && (id === undefined || q.path.includes(id))).length;
const flag = (name: string, on = true) => (on ? fs.writeFileSync(path.join(w!.docker.dir, name), '') : fs.rmSync(path.join(w!.docker.dir, name), { force: true }));

/**
 * A launcher in front of the stand-in docker. `slow-volume-rm`: each `volume rm` takes 1.5 seconds.
 * `hold-network-rm`: `network rm` waits until the flag goes. `hold-after-network-rm`: once a
 * `network rm` has gone through, the next `volume inspect` (the script's, after it) waits. A call
 * that waits writes its pid to `held-<pid>`, so that a test can kill it as a kill of the
 * provisioner's container would.
 */
function wrapDocker(): void {
  const d = w!.docker;
  fs.writeFileSync(
    d.program,
    `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const dir = ${JSON.stringify(d.dir)};
const a = process.argv.slice(2);
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const hold = (while_) => { fs.writeFileSync(path.join(dir, 'held-' + process.pid), ''); for (let i = 0; i < 600 && while_(); i++) pause(50); };
if (a[0] === 'volume' && a[1] === 'rm' && fs.existsSync(path.join(dir, 'slow-volume-rm'))) { fs.writeFileSync(path.join(dir, 'volume-rm-slow-' + process.pid), ''); pause(1500); }
if (a[0] === 'network' && a[1] === 'rm' && fs.existsSync(path.join(dir, 'hold-network-rm'))) hold(() => fs.existsSync(path.join(dir, 'hold-network-rm')));
if (a[0] === 'volume' && a[1] === 'inspect' && fs.existsSync(path.join(dir, 'network-removed')) && fs.existsSync(path.join(dir, 'hold-after-network-rm'))) hold(() => fs.existsSync(path.join(dir, 'hold-after-network-rm')));
if (a[0] === 'network' && a[1] === 'rm') { process.on('exit', (code) => { if (code === 0) fs.writeFileSync(path.join(dir, 'network-removed'), ''); }); }
require(${JSON.stringify(path.join(d.dir, 'fake-docker.cjs'))});
`,
    { mode: 0o755 },
  );
}

/** Kills the docker calls that wait, as a kill of the container kills its scripts. */
function killHeld(): void {
  for (const f of fs.readdirSync(w!.docker.dir).filter((x) => x.startsWith('held-'))) {
    try {
      process.kill(Number(f.slice(5)), 'SIGKILL');
    } catch {
      /* gone already */
    }
  }
}

describe('keep stops a deletion that is under way', () => {
  it('keep during a deletion: no volume after the one being deleted goes, and the answer names the one that went', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on', PROVISION_GRACE_DAYS: '1' } });
    await done(w.hub.queue('create', 'ann'));
    expect(await done(w.hub.queue('remove', 'ann'))).toMatchObject({ ok: true });
    wrapDocker();
    flag('slow-volume-rm');
    w.clock.now += 2 * DAY_MS;
    const tick = w.provisioner.tick();
    await until('a volume rm under way', () => fs.readdirSync(w!.docker.dir).some((f) => f.startsWith('volume-rm-slow-')), 20_000);
    const kept = await w.provisioner.command({ command: 'keep', arg: 'ann' });
    await tick;
    await sleep(2_000);
    expect(kept.ok).toBe(true);
    expect(volumesOf('ann')).toEqual(['board-ws-ann-db', 'board-ws-ann-files', 'board-ws-ann-home']);
    expect(w.docker.read().deletedVolumes).toEqual(['board-ws-ann-repo']);
    expect(kept.lines.join(' ')).toContain('board-ws-ann-repo');
    expect(deletedRecord()).toEqual(['board-ws-ann-repo']);
    expect(w.provisioner.state.deletions).toEqual([]);
  }, 60_000);

  it('release-ownership during a deletion stops it the same way', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on', PROVISION_GRACE_DAYS: '1' } });
    await done(w.hub.queue('create', 'ann'));
    expect(await done(w.hub.queue('remove', 'ann'))).toMatchObject({ ok: true });
    wrapDocker();
    flag('slow-volume-rm');
    w.clock.now += 2 * DAY_MS;
    const tick = w.provisioner.tick();
    await until('a volume rm under way', () => fs.readdirSync(w!.docker.dir).some((f) => f.startsWith('volume-rm-slow-')), 20_000);
    const released = await w.provisioner.command({ command: 'release-ownership', arg: 'ann' });
    await tick;
    await sleep(2_000);
    expect(released.lines.join(' ')).toContain('board-ws-ann-repo');
    expect(volumesOf('ann')).toHaveLength(3);
    expect(w.provisioner.state.deletions).toEqual([]);
  }, 60_000);
});

describe('a volume deleted, then a kill, then one of the same name made by hand', () => {
  /** A removed workspace whose deletion was under way when a kill came: its first volume marked and deleted by Docker. */
  async function killedAfterFirstVolume(): Promise<{ markedAt: number; job: string }> {
    await done(w!.hub.queue('create', 'ann'));
    const job = w!.hub.queue('remove', 'ann');
    expect(await done(job)).toMatchObject({ ok: true });
    await w!.provisioner.stop(5_000);
    const file = path.join(w!.stateDir, 'state.json');
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    const markedAt = w!.clock.now + 2 * DAY_MS;
    state.deletions[0].volumes[0].deletingSince = markedAt;
    fs.writeFileSync(file, JSON.stringify(state));
    w!.docker.update((s) => {
      delete s.volumes['board-ws-ann-repo'];
      (s.deletedVolumes ??= []).push('board-ws-ann-repo');
    });
    return { markedAt, job };
  }

  it('the volume made again under the name is left alone, and the marked one is recorded as deleted', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on', PROVISION_GRACE_DAYS: '1' } });
    const { markedAt, job } = await killedAfterFirstVolume();
    w.docker.addVolume('board-ws-ann-repo', { 'board.workspace': 'ann' });
    w.clock.now += 2 * DAY_MS + 60_000;
    w.restart();
    await until('the deletion looked at', () => w!.provisioner.state.deletions.length === 0, 20_000);
    expect(w.docker.read().volumes['board-ws-ann-repo']).toBeDefined();
    expect(w.provisioner.state.taken.filter((t) => t.kind === 'deletion')).toEqual(
      expect.arrayContaining([expect.objectContaining({ at: markedAt, job, names: ['board-ws-ann-repo'] })]),
    );
    expect(deletedRecord().sort()).toEqual(['board-ws-ann-db', 'board-ws-ann-files', 'board-ws-ann-home', 'board-ws-ann-repo']);
    expect(w.log.has('volumes.kept')).toEqual([]);
  }, 60_000);

  it('keep after such a kill names and records the volume that had gone, also with removals off', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on', PROVISION_GRACE_DAYS: '1' } });
    const { job } = await killedAfterFirstVolume();
    (w.settings as { removeEnabled: boolean }).removeEnabled = false;
    w.restart();
    const kept = await w.provisioner.command({ command: 'keep', arg: 'ann' });
    expect(kept).toMatchObject({ ok: true });
    expect(kept.lines.join(' ')).toContain('board-ws-ann-repo had been deleted already');
    expect(w.provisioner.state.taken.filter((t) => t.kind === 'deletion')).toEqual([expect.objectContaining({ job, names: ['board-ws-ann-repo'] })]);
    expect(volumesOf('ann')).toEqual(['board-ws-ann-db', 'board-ws-ann-files', 'board-ws-ann-home']);
  }, 60_000);
});

describe('many refused reports hold up no other job\'s for longer than one round', () => {
  it('300 ends the hub answers 503: a create behind them is accepted and ends within seconds, and the sending does not spin', async () => {
    w = await world();
    w.hub.lie = (job, body) => (job.id.startsWith('pj_flood') && body.done === true ? { status: 503, code: 'unavailable' } : null);
    const t0 = Date.now();
    const p0 = posts();
    for (let i = 0; i < 300; i++) w.hub.queue('start', 'zzz', { id: `pj_flood${String(i).padStart(17, '0')}` });
    const ann = w.hub.queue('create', 'ann');
    // Behind 300 refused ends: one round of sending, not fifteen.
    expect(await done(ann, 20_000)).toMatchObject({ ok: true });
    expect(Date.now() - t0).toBeLessThan(15_000);
    await sleep(Math.max(0, 22_000 - (Date.now() - t0)));
    // A job the hub refuses waits longer each time (5, 10, 20 seconds …): within 22 seconds, at most
    // three tries of each, not one every pass.
    expect(posts() - p0).toBeLessThan(3 * 300 + 20);
  }, 90_000);

  it('the stop\'s last pass tries every job once, also behind more than 20 refusals', async () => {
    w = await world({ env: { PROVISION_CREATES_PER_DAY: '0' } });
    let all = true;
    w.hub.lie = (job, body) => (all || (job.id.startsWith('pj_flood') && body.done === true) ? { status: 503, code: 'unavailable' } : null);
    for (let i = 0; i < 40; i++) w.hub.queue('start', 'zzz', { id: `pj_flood${String(i).padStart(17, '0')}` });
    const ann = w.hub.queue('create', 'ann');
    await until('ann held here', () => w!.log.has('job.held').some((l) => l.includes(ann)));
    expect((await w.provisioner.command({ command: 'cancel', arg: ann })).ok).toBe(true);
    await w.hub.until('ann\'s end refused once', () => w!.hub.events(ann).some((e) => e.done && e.refused), 10_000);
    all = false;
    await w.provisioner.stop(2_000);
    expect(ends(ann)).toEqual([expect.objectContaining({ ok: false, code: 'busy' })]);
  }, 60_000);

  it('a report dropped while it was on its way is not sent again when the connection fails', async () => {
    w = await world();
    w.hub.holdAccepted();
    const ann = w.hub.queue('create', 'ann');
    // Not written again at the new connection: only what this provisioner sends is counted.
    w.hub.withheld.add(ann);
    await until('ann\'s accepted on its way', async () => (await w!.provisioner.status()).some((l) => l.includes(ann) && l.includes('take its acceptance')));
    await sleep(200);
    expect((await w.provisioner.command({ command: 'cancel', arg: ann })).ok).toBe(true);
    (w.hub as unknown as { server: { closeAllConnections(): void } }).server.closeAllConnections();
    expect(await done(ann, 20_000)).toMatchObject({ ok: false, code: 'busy' });
    await sleep(6_000);
    // The accepted that was on its way, and the end: nothing more.
    expect(posts(ann)).toBe(2);
    w.hub.releaseAccepted();
  }, 60_000);
});

describe('a removal is marked before its script, and what it took is recorded after a kill', () => {
  it('killed after the container went: the next start records the container by its id, and a container made by hand under the name meanwhile is not taken for it', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on' } });
    await done(w.hub.queue('create', 'ann'));
    wrapDocker();
    flag('hold-network-rm');
    const r = w.hub.queue('remove', 'ann');
    await until('the script at its network rm', () => fs.readdirSync(w!.docker.dir).some((f) => f.startsWith('held-')), 20_000);
    expect(w.docker.read().containers['board-ws-ann']).toBeUndefined();
    // The kill: the provisioner stops without the script's end, and the script dies with it.
    await w.provisioner.stop(100);
    killHeld();
    flag('hold-network-rm', false);
    // What the stop wrote last (in memory the stopped provisioner goes on, without writing).
    const marked = JSON.parse(fs.readFileSync(path.join(w.stateDir, 'state.json'), 'utf8')).accepted.find((x: { id: string }) => x.id === r);
    expect(marked).toMatchObject({ outcome: null, removing: { container: { name: 'board-ws-ann' }, network: { name: 'board-ws-ann' } } });
    // Before the next start, a workspace is made by hand under the same name.
    w.docker.addContainer('board-ws-ann', { labels: { 'board.workspace': 'ann' } });
    w.restart();
    expect(await done(r, 20_000)).toMatchObject({ ok: false, code: 'docker_error', message: expect.stringContaining('container board-ws-ann') });
    expect(ends(r)[0]!.message).not.toContain('network');
    expect(w.provisioner.state.taken.filter((t) => t.kind === 'removal')).toEqual([expect.objectContaining({ job: r, handle: 'ann', names: ['container board-ws-ann'], at: marked!.removing!.at })]);
    expect(w.docker.read().containers['board-ws-ann']).toBeDefined();
    expect(w.provisioner.state.deletions).toEqual([]);
  }, 60_000);

  it('killed after the network went too: both are recorded, by their ids, though both names were made again by hand before the next look', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on' } });
    await done(w.hub.queue('create', 'ann'));
    wrapDocker();
    flag('hold-after-network-rm');
    const r = w.hub.queue('remove', 'ann');
    await until('the script after its network rm', () => fs.readdirSync(w!.docker.dir).some((f) => f.startsWith('held-')), 20_000);
    await w.provisioner.stop(100);
    killHeld();
    flag('hold-after-network-rm', false);
    w.docker.addContainer('board-ws-ann', { labels: { 'board.workspace': 'ann' } });
    w.docker.addNetwork('board-ws-ann', { 'board.workspace': 'ann' });
    w.restart();
    expect(await done(r, 20_000)).toMatchObject({ ok: false, code: 'docker_error', message: expect.stringContaining('network board-ws-ann') });
    expect(w.provisioner.state.taken.filter((t) => t.kind === 'removal').flatMap((t) => t.names)).toEqual(['container board-ws-ann', 'network board-ws-ann']);
    // Volumes are put down for deletion only by a removal that ended well.
    expect(w.provisioner.state.deletions).toEqual([]);
  }, 60_000);
});
