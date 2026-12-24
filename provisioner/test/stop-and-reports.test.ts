// A deletion under way when the stop comes, and reports the hub never takes, against the stand-in
// hub, the stand-in docker and the real scripts. scripts/remove-workspace --container-id is tried in
// e2e/scripts/scripts.test.ts and on a real Docker in e2e/scripts/container.test.ts.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DAY_MS, parseState } from '../src/state.ts';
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
const refused = (id: string, step: string) => w!.hub.events(id).filter((e) => (e.step === step || (step === 'held' && e.held)) && e.refused).length;
const acceptedOk = (id: string) => w!.hub.events(id).some((e) => e.step === 'accepted' && !e.refused);
const onDisk = () => parseState(fs.readFileSync(path.join(w!.stateDir, 'state.json'), 'utf8'));
const four = (h: string) => ['repo', 'home', 'db', 'files'].map((v) => `board-ws-${h}-${v}`);
const deleted = () => w!.provisioner.state.taken.filter((t) => t.kind === 'deletion').flatMap((t) => t.names).sort();

/**
 * A launcher in front of the stand-in docker: `volume rm` is slow while a flag file exists, and at
 * every `volume rm` it keeps a copy of the provisioner's state file as it is on the disk then.
 */
function wrapDocker(): { flag(name: string, on: boolean): void; stateAtRm(volume: string): ReturnType<typeof parseState> } {
  const d = w!.docker;
  const stateFile = path.join(w!.stateDir, 'state.json');
  fs.writeFileSync(
    d.program,
    `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const dir = ${JSON.stringify(d.dir)};
const a = process.argv.slice(2);
if (a[0] === 'volume' && a[1] === 'rm') {
  fs.copyFileSync(${JSON.stringify(stateFile)}, path.join(dir, 'state-at-rm-' + a[a.length - 1]));
  if (fs.existsSync(path.join(dir, 'slow-volume-rm'))) { fs.writeFileSync(path.join(dir, 'volume-rm-slow-' + process.pid), ''); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500); }
}
require(${JSON.stringify(path.join(d.dir, 'fake-docker.cjs'))});
`,
    { mode: 0o755 },
  );
  return {
    flag(name, on) {
      const f = path.join(d.dir, name);
      if (on) fs.writeFileSync(f, '');
      else fs.rmSync(f, { force: true });
    },
    stateAtRm: (volume) => parseState(fs.readFileSync(path.join(d.dir, `state-at-rm-${volume}`), 'utf8')),
  };
}

/** A hub that answers the reports `when` picks with 503, for good. */
function refuse(when: (id: string, body: Record<string, unknown>) => boolean): void {
  w!.hub.lie = (job, body) => (when(job.id, body) ? { status: 503, code: 'unavailable' } : null);
}

describe('a deletion under way when the stop comes is finished and recorded', () => {
  it('the stop waits for the clock\'s round: the state on disk no longer lists the volumes and records their deletion; after the restart nothing is looked for again', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on', PROVISION_GRACE_DAYS: '1' } });
    await done(w.hub.queue('create', 'ann'));
    const r = w.hub.queue('remove', 'ann');
    expect(await done(r)).toMatchObject({ ok: true });
    const docker = wrapDocker();
    docker.flag('slow-volume-rm', true);
    w.clock.now += 2 * DAY_MS;
    const tick = w.provisioner.tick();
    await until('a volume rm under way', () => fs.readdirSync(w!.docker.dir).some((f) => f.startsWith('volume-rm-slow-')), 20_000);
    await w.provisioner.stop(20_000);
    await tick;
    expect((w.docker.read().deletedVolumes ?? []).sort()).toEqual(four('ann').sort());
    const disk = onDisk();
    expect(disk.deletions).toEqual([]);
    expect(disk.taken.filter((t) => t.kind === 'deletion').flatMap((t) => t.names).sort()).toEqual(four('ann').sort());
    docker.flag('slow-volume-rm', false);
    w.restart();
    await until('connected', () => w!.provisioner.stream.connected);
    await w.provisioner.tick();
    expect(w.log.has('volumes.gone')).toEqual([]);
    expect(deleted()).toEqual(four('ann').sort());
  }, 90_000);

  it('each volume is marked as being deleted in the state on disk before docker volume rm, so that a kill right after it loses nothing', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on', PROVISION_GRACE_DAYS: '1' } });
    await done(w.hub.queue('create', 'ann'));
    expect(await done(w.hub.queue('remove', 'ann'))).toMatchObject({ ok: true });
    const docker = wrapDocker();
    w.clock.now += 2 * DAY_MS;
    await w.provisioner.tick();
    for (const v of four('ann')) {
      const at = docker.stateAtRm(v);
      expect(at.deletions.flatMap((d) => d.volumes).find((x) => x.name === v), v).toMatchObject({ deletingSince: expect.any(Number) });
    }
    expect(deleted()).toEqual(four('ann').sort());
  }, 60_000);

  it('after a kill right after docker volume rm, the next start records the volume that is gone as deleted, not as gone', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on', PROVISION_GRACE_DAYS: '1' } });
    await done(w.hub.queue('create', 'ann'));
    const r = w.hub.queue('remove', 'ann');
    expect(await done(r)).toMatchObject({ ok: true });
    await w.provisioner.stop(5_000);
    // What a kill leaves: the first two volumes marked and deleted by Docker, the state not written after.
    const file = path.join(w.stateDir, 'state.json');
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    const markedAt = w.clock.now + 2 * DAY_MS;
    for (const v of state.deletions[0].volumes.slice(0, 2)) v.deletingSince = markedAt;
    fs.writeFileSync(file, JSON.stringify(state));
    w.docker.update((s) => {
      for (const v of four('ann').slice(0, 2)) {
        delete s.volumes[v];
        (s.deletedVolumes ??= []).push(v);
      }
    });
    w.clock.now += 2 * DAY_MS + 60_000;
    w.restart();
    await until('the deletion looked at', () => w!.provisioner.state.deletions.length === 0, 20_000);
    expect(w.log.has('volumes.gone')).toEqual([]);
    expect(deleted()).toEqual(four('ann').sort());
    expect(w.provisioner.state.taken.filter((t) => t.kind === 'deletion')).toEqual(
      expect.arrayContaining([expect.objectContaining({ at: markedAt, job: r, names: four('ann').slice(0, 2) })]),
    );
  }, 60_000);
});

describe('a report the hub never takes holds up no other job\'s', () => {
  it('a create whose accepted the hub answers 503 for good holds up neither a removal\'s accepted nor, once cancelled, its own end', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on' } });
    await done(w.hub.queue('create', 'zed'));
    let ann = '';
    refuse((id, body) => id === ann && body.step === 'accepted');
    ann = w.hub.queue('create', 'ann');
    await w.hub.until('ann\'s accepted answered 503', () => refused(ann, 'accepted') >= 1);
    const rz = w.hub.queue('remove', 'zed');
    // The removal has the other place; its accepted goes out beside ann's.
    expect(await done(rz, 15_000)).toMatchObject({ ok: true });
    const bob = w.hub.queue('create', 'bob');
    await sleep(500);
    expect(acceptedOk(bob)).toBe(false);
    // Cancelled: the hub is told at once, though it never took ann's accepted.
    expect((await w.provisioner.command({ command: 'cancel', arg: ann })).ok).toBe(true);
    expect(await done(ann, 3_000)).toMatchObject({ ok: false, code: 'busy', message: expect.stringContaining('Cancelled') });
    // ann's accepted is no longer tried, and bob gets the create's place.
    expect(await done(bob, 20_000)).toMatchObject({ ok: true });
    const tries = refused(ann, 'accepted');
    await sleep(6_000);
    expect(refused(ann, 'accepted')).toBe(tries);
  }, 60_000);

  it('a held job\'s report the hub answers 503 for good: other jobs go on, and cancel tells the hub at once', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on', PROVISION_CREATES_PER_DAY: '0' } });
    w.docker.addHandMade('thea');
    expect((await w.provisioner.command({ command: 'adopt', arg: 'thea' })).ok).toBe(true);
    let ann = '';
    refuse((id, body) => id === ann && body.held === true);
    ann = w.hub.queue('create', 'ann');
    await w.hub.until('ann\'s held answered 503', () => refused(ann, 'held') >= 1);
    expect(await done(w.hub.queue('remove', 'thea'), 15_000)).toMatchObject({ ok: true });
    expect((await w.provisioner.command({ command: 'cancel', arg: ann })).ok).toBe(true);
    expect(await done(ann, 3_000)).toMatchObject({ ok: false, code: 'busy' });
  }, 60_000);

  it('a step of a job that ended, which the hub answers 503 for good, holds up neither its end nor another job', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on' } });
    await done(w.hub.queue('create', 'zed'));
    let ann = '';
    refuse((id, body) => id === ann && body.step === 'network');
    ann = w.hub.queue('create', 'ann');
    await w.hub.until('ann\'s step network answered 503', () => refused(ann, 'network') >= 1);
    expect(await done(w.hub.queue('remove', 'zed'), 15_000)).toMatchObject({ ok: true });
    // ann's script runs on whatever the hub does with its steps; its end reaches the hub.
    expect(await done(ann, 20_000)).toMatchObject({ ok: true });
    expect(w.hub.events(ann).filter((e) => !e.refused).map((e) => e.step ?? (e.done ? 'done' : '?'))).toEqual(['accepted', 'volumes', 'prepare', 'start', 'done']);
    expect(w.log.has('report.dropped')).toEqual([expect.stringContaining('network')]);
  }, 60_000);
});
