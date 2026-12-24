// What a hub that keeps jobs waiting cannot do, against the stand-in hub, the stand-in docker and the
// real scripts: a job counts toward the day's limit when it is given a place, a pause holds every
// job, removals switched off take nothing away, and the record of what was taken away does not depend
// on the log.

import { afterEach, describe, expect, it } from 'vitest';
import { DAY_MS } from '../src/state.ts';
import { cleanupTmp, sleep, until, world, type World } from './helpers.ts';
import { newJobId } from '../../e2e/scripts/support/stand-in-hub.ts';

const H = 60 * 60 * 1000;
let w: World | null = null;
afterEach(async (ctx) => {
  // For a failure: what the provisioner said, and what the hub heard.
  if (ctx.task.result?.state === 'fail' && w) {
    console.log(`--- log\n${w.log.lines.slice(-80).join('\n')}\n--- status\n${(await w.provisioner.status()).join('\n')}\n--- hub\n${JSON.stringify([...w.hub.jobs.values()].map((j) => [j.id, j.type, j.handle, j.state, j.events]))}`);
  }
  await w?.stop();
  w = null;
  cleanupTmp();
});

const ends = (id: string) => w!.hub.events(id).filter((e) => e.done && !e.refused);
const done = (id: string, timeoutMs = 40_000) => w!.hub.until(`end of ${id}`, () => ends(id)[0], timeoutMs);
const helds = (id: string) => w!.hub.events(id).filter((e) => e.held && !e.refused).length;
/** The provisioner has taken the hub's stale_token for this job's `accepted` (the hub records it before it answers). */
const staled = (id: string) => w!.log.has('job.stale-token').some((l) => l.includes(id));
const accepted = (id: string) => w!.hub.events(id).some((e) => e.step === 'accepted' && !e.refused);
const containers = () => Object.keys(w!.docker.read().containers).filter((n) => n.startsWith('board-ws-')).sort();
const volumes = () => Object.keys(w!.docker.read().volumes).filter((n) => n.startsWith('board-ws-')).sort();
const four = (h: string) => ['db', 'files', 'home', 'repo'].map((v) => `board-ws-${h}-${v}`);
const setRemovals = (on: boolean) => ((w!.settings as { removeEnabled: boolean }).removeEnabled = on);

/** A hub that answers the `accepted` of the jobs in `banked` with stale_token, and writes no copy of them until told, not even at a new connection. */
function banker(): { add(id: string): void; clear(): void } {
  const banked = new Set<string>();
  w!.hub.lie = (job, body) => (banked.has(job.id) && body.step === 'accepted' ? { status: 409, code: 'stale_token' } : null);
  return {
    add(id) {
      banked.add(id);
      w!.hub.withheld.add(id);
    },
    clear() {
      banked.clear();
      w!.hub.withheld.clear();
    },
  };
}

describe('a job counts toward the day\'s limit when it is given a place', () => {
  it('removals a hub kept waiting with stale_token for four days run one a day, not all four at once', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on', PROVISION_REMOVES_PER_DAY: '1' } });
    const handles = ['ann', 'bob', 'cyd', 'dan'];
    for (const h of handles) await done(w.hub.queue('create', h));
    const banked = banker();
    const ids: string[] = [];
    for (const [i, h] of handles.entries()) {
      if (i > 0) {
        const n = w.hub.connections;
        w.clock.now += 25 * H;
        await w.provisioner.tick();
        // It connects anew for the job that waits; this hub writes it nothing then.
        await w.hub.until('a new connection', () => w!.hub.connections > n);
      }
      const id = w.hub.queue('remove', h);
      banked.add(id);
      ids.push(id);
      await w.hub.until(`${h}'s accepted answered stale_token`, () => staled(id));
    }
    banked.clear();
    for (const id of ids) w.hub.writeAgain(id);
    // The one counted today runs; the three whose count ran out pass the limit again, and wait.
    expect(await done(ids[3]!)).toMatchObject({ ok: true });
    for (const id of ids.slice(0, 3)) await w.hub.until(`${id} held`, () => helds(id) >= 1, 10_000);
    expect(containers()).toEqual(['board-ws-ann', 'board-ws-bob', 'board-ws-cyd']);
    expect(ids.slice(0, 3).map((id) => ends(id))).toEqual([[], [], []]);
    expect((await w.provisioner.status()).find((l) => l.includes('removals'))).toContain('1 of 1 removals');
    // A day later, the next one, the oldest; the others still wait.
    w.clock.now += 25 * H;
    await w.provisioner.tick();
    expect(await done(ids[0]!)).toMatchObject({ ok: true });
    await sleep(300);
    expect(containers()).toEqual(['board-ws-bob', 'board-ws-cyd']);
    expect(w.provisioner.state.deletions.map((d) => d.handle)).toEqual(['dan', 'ann']);
  }, 120_000);

  it('the count runs from the place: a removal kept waiting 23 hours holds the next one for 24 hours after it started', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on', PROVISION_REMOVES_PER_DAY: '1' } });
    for (const h of ['ann', 'bob']) await done(w.hub.queue('create', h));
    const banked = banker();
    const ann = w.hub.queue('remove', 'ann');
    banked.add(ann);
    await w.hub.until('ann\'s accepted answered stale_token', () => staled(ann));
    w.clock.now += 23 * H;
    await w.provisioner.tick();
    banked.clear();
    w.hub.writeAgain(ann);
    expect(await done(ann)).toMatchObject({ ok: true });
    const startedAt = w.clock.now;
    // 25 hours after ann's removal first counted, 2 after it started.
    w.clock.now += 2 * H;
    const bob = w.hub.queue('remove', 'bob');
    await w.hub.until('bob held', () => helds(bob) >= 1, 10_000);
    expect(w.hub.events(bob).find((e) => e.held)).toMatchObject({ until: new Date(startedAt + DAY_MS).toISOString() });
    expect(containers()).toEqual(['board-ws-bob']);
  }, 60_000);
});

describe('while paused, no job is given a place', () => {
  it('two removals that wait for a newer copy stay held when it comes during a pause, and run after resume', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on' } });
    for (const h of ['ann', 'bob']) await done(w.hub.queue('create', h));
    const banked = banker();
    const ids = ['ann', 'bob'].map((h) => {
      const id = w!.hub.queue('remove', h);
      banked.add(id);
      return id;
    });
    for (const id of ids) await w.hub.until(`${id} stale`, () => staled(id));
    expect((await w.provisioner.command({ command: 'pause', arg: null })).ok).toBe(true);
    banked.clear();
    for (const id of ids) w.hub.writeAgain(id);
    // Each copy is decided again, and is held by the pause again.
    for (const id of ids) await w.hub.until(`${id} held again`, () => helds(id) >= 2, 10_000);
    await sleep(300);
    expect(containers()).toEqual(['board-ws-ann', 'board-ws-bob']);
    expect(ids.map((id) => ends(id))).toEqual([[], []]);
    const status = await w.provisioner.status();
    for (const id of ids) expect(status.find((l) => l.includes(id))).toContain('by the pause');
    expect((await w.provisioner.command({ command: 'resume', arg: null })).ok).toBe(true);
    for (const id of ids) expect(await done(id)).toMatchObject({ ok: true });
    expect(containers()).toEqual([]);
  }, 60_000);

  it('status says of a job that waits for the hub what it waits for, the pause included, and names no token for a remove', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on' } });
    await done(w.hub.queue('create', 'ann'));
    const banked = banker();
    const r = w.hub.queue('remove', 'ann');
    banked.add(r);
    await w.hub.until('stale', () => staled(r));
    const line = (await w.provisioner.status()).find((l) => l.includes(r))!;
    expect(line).toContain('for the hub to write it again');
    expect(line).not.toContain('token');
    await w.provisioner.command({ command: 'pause', arg: null });
    expect((await w.provisioner.status()).find((l) => l.includes(r))).toContain('by the pause');
  });
});

describe('removals off takes nothing away, also by what an earlier state holds', () => {
  it('after a restart with removals off, a held remove is ended with invalid_job and never run; waiting deletions wait, listed, and go on once removals are on again', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on', PROVISION_REMOVES_PER_DAY: '1', PROVISION_GRACE_DAYS: '7' } });
    for (const h of ['ann', 'bob']) await done(w.hub.queue('create', h));
    expect(await done(w.hub.queue('remove', 'ann'))).toMatchObject({ ok: true });
    const bob = w.hub.queue('remove', 'bob');
    await w.hub.until('bob held by the day\'s limit', () => helds(bob) >= 1);
    await w.provisioner.stop(5_000);
    setRemovals(false);
    w.restart();
    await until('connected', () => w!.provisioner.stream.connected);
    expect(await done(bob, 10_000)).toMatchObject({ ok: false, code: 'invalid_job', message: expect.stringContaining('PROVISION_REMOVE') });
    expect(w.hub.events(bob).some((e) => e.step)).toBe(false);
    w.clock.now += 25 * H;
    await w.provisioner.tick();
    expect(containers()).toEqual(['board-ws-bob']);
    w.clock.now += 8 * DAY_MS;
    await w.provisioner.tick();
    expect(volumes()).toEqual([...four('ann'), ...four('bob')].sort());
    expect(w.docker.read().deletedVolumes ?? []).toEqual([]);
    expect((await w.provisioner.status()).find((l) => l.includes('Volumes of ann'))).toContain('not while removals are off');
    // On again: the deletion that waited is carried out.
    await w.provisioner.stop(5_000);
    setRemovals(true);
    w.restart();
    await until('the deletion that waited', () => volumes().length === 4, 10_000);
    expect(volumes()).toEqual(four('bob'));
    expect(w.docker.read().deletedVolumes).toEqual(expect.arrayContaining(four('ann')));
  }, 60_000);

  it('release refuses a held remove while removals are off', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on', PROVISION_REMOVES_PER_DAY: '0' } });
    await done(w.hub.queue('create', 'ann'));
    const r = w.hub.queue('remove', 'ann');
    await w.hub.until('held', () => helds(r) >= 1);
    setRemovals(false);
    const answer = await w.provisioner.command({ command: 'release', arg: r });
    expect(answer).toMatchObject({ ok: false, lines: [expect.stringContaining('PROVISION_REMOVE')] });
    await sleep(300);
    expect(containers()).toEqual(['board-ws-ann']);
    expect(accepted(r)).toBe(false);
  });
});

describe('the record of what was taken away does not depend on the log', () => {
  it('the state keeps each removal and deletion with its time, handle and job, status shows them, and a restart keeps them', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on', PROVISION_GRACE_DAYS: '1' } });
    await done(w.hub.queue('create', 'ann'));
    const r = w.hub.queue('remove', 'ann');
    expect(await done(r)).toMatchObject({ ok: true });
    const removedAt = w.clock.now;
    w.clock.now += 2 * DAY_MS;
    await w.provisioner.tick();
    expect(w.provisioner.state.taken).toEqual([
      { at: removedAt, kind: 'removal', handle: 'ann', job: r, names: ['container board-ws-ann', 'network board-ws-ann'] },
      { at: w.clock.now, kind: 'deletion', handle: 'ann', job: r, names: ['repo', 'home', 'db', 'files'].map((v) => `board-ws-ann-${v}`) },
    ]);
    await w.provisioner.stop(5_000);
    w.restart();
    const status = await w.provisioner.status();
    expect(status.filter((l) => l.includes(r))).toEqual(expect.arrayContaining([expect.stringContaining('removed'), expect.stringContaining('deleted')]));
  });

  it('lines a hub can cause are at most 60 a minute in all, then one line a minute says how many more there were; a removal\'s lines are all there', async () => {
    w = await world({ limitLog: true, env: { PROVISION_REMOVE: 'on' } });
    await done(w.hub.queue('create', 'ann'));
    const before = w.log.lines.length;
    const n = 2000;
    const reports = () => w!.hub.requests.filter((q) => q.path.endsWith('/events')).length;
    const sent = reports();
    for (let i = 0; i < n; i++) w.hub.writeRaw(`event: job\ndata: ${JSON.stringify({ id: newJobId(), type: 'start', handle: 'zzz' })}\n\n`);
    // Every one of them is refused to the hub, which knows none of them.
    await until('all refused', () => reports() >= sent + n, 60_000);
    await sleep(200);
    expect(w.log.lines.length - before).toBeLessThanOrEqual(60);
    // A removal in the same minute: everything of it is written.
    const r = w.hub.queue('remove', 'ann');
    expect(await done(r)).toMatchObject({ ok: true });
    for (const event of ['job.accepted', 'job.started', 'job.done', 'volumes.pending']) expect(w.log.has(event).filter((l) => l.includes('ann')).length, event).toBeGreaterThanOrEqual(1);
    w.clock.now += 61_000;
    await w.provisioner.tick();
    const summary = w.log.has('log.limited');
    expect(summary).toHaveLength(1);
    expect(Number(/dropped=(\d+)/.exec(summary[0]!)![1])).toBeGreaterThanOrEqual(2 * n - 60);
    // Nothing more to say: no further summary.
    w.clock.now += 61_000;
    await w.provisioner.tick();
    expect(w.log.has('log.limited')).toHaveLength(1);
  }, 120_000);
});

describe('a new connection after not_accepted, an adoption that ends with its container, a state that cannot be written', () => {
  it('a done answered not_accepted makes it connect anew, so that the hub writes the job again', async () => {
    w = await world();
    w.hub.lie = (_job, body) => (body.done === true && body.ok === true ? { status: 409, code: 'not_accepted' } : null);
    const n = w.hub.connections;
    const id = w.hub.queue('create', 'ann');
    await w.hub.until('the end answered not_accepted', () => w!.hub.events(id).some((e) => e.done && e.why === 'not_accepted'));
    await w.hub.until('a new connection', () => w!.hub.connections > n, 10_000);
    expect(w.log.has('hub.reconnect')).toEqual([expect.stringContaining('not_accepted')]);
  });

  it('an adoption ends once its workspace\'s container is gone, also when it was removed by hand', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on' } });
    w.docker.addHandMade('thea');
    expect((await w.provisioner.command({ command: 'adopt', arg: 'thea' })).ok).toBe(true);
    await w.provisioner.tick();
    expect(w.provisioner.state.adopted).toEqual([expect.objectContaining({ handle: 'thea' })]);
    w.docker.update((s) => {
      delete s.containers['board-ws-thea'];
    });
    await w.provisioner.tick();
    expect(w.provisioner.state.adopted).toEqual([]);
    expect(w.log.has('workspace.adoption-ended')).toEqual([expect.stringContaining('gone')]);
    // A workspace made by hand later under that handle is not adopted: a remove is refused.
    w.docker.addHandMade('thea');
    expect(await done(w.hub.queue('remove', 'thea'))).toMatchObject({ ok: false, code: 'not_managed' });
  });

  it('a state it cannot write stops it from giving any job a place; it says so once, and goes on once it can write again', async () => {
    w = await world();
    const store = (w.provisioner as unknown as { store: { save: (s: unknown) => void } }).store;
    const real = store.save.bind(store);
    store.save = () => {
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    };
    const id = w.hub.queue('create', 'ann');
    await until('received', () => w!.log.has('job.received').some((l) => l.includes(id)));
    await sleep(500);
    expect(accepted(id)).toBe(false);
    expect(containers()).toEqual([]);
    expect(w.log.has('state.save-failed')).toHaveLength(1);
    expect((await w.provisioner.status()).join('\n')).toContain('cannot write its state');
    store.save = real;
    await w.provisioner.tick();
    expect(await done(id)).toMatchObject({ ok: true });
    expect(w.log.has('state.saved-again')).toHaveLength(1);
  });
});
