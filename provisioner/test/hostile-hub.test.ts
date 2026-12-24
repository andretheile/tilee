// Attacks on the day's limits and on removals by a hub that misbehaves, against the stand-in hub,
// the stand-in docker and the real scripts, with what must hold.

import { afterEach, describe, expect, it } from 'vitest';
import { DAY_MS } from '../src/state.ts';
import { cleanupTmp, until, world, type World } from './helpers.ts';
import { newJobId } from '../../e2e/scripts/support/stand-in-hub.ts';

let w: World | null = null;
afterEach(async () => {
  await w?.stop();
  w = null;
  cleanupTmp();
});

const ends = (id: string) => w!.hub.events(id).filter((e) => e.done && !e.refused);
const done = (id: string, n = 1) => w!.hub.until(`end ${n} of ${id}`, () => ends(id).length >= n && ends(id)[n - 1], 40_000);
const containers = () => Object.keys(w!.docker.read().containers).filter((n) => n.startsWith('board-ws-')).sort();
const remembered = () => JSON.stringify({ window: w!.provisioner.state.window, ran: w!.provisioner.state.ran, recent: w!.provisioner.state.recent, held: w!.provisioner.state.held, deletions: w!.provisioner.state.deletions, adopted: w!.provisioner.state.adopted, accepted: w!.provisioner.state.accepted });

/** 350 jobs the hub does not know (it answers each report 404, so each is forgotten). */
async function flood(): Promise<void> {
  const before = w!.log.has('job.forgotten').length;
  for (let batch = 0; batch < 7; batch++) {
    for (let i = 0; i < 50; i++) w!.hub.writeRaw(`event: job\ndata: ${JSON.stringify({ id: newJobId(), type: 'remove', handle: 'zzz' })}\n\n`);
    await until('the batch forgotten', () => w!.log.has('job.forgotten').length >= before + (batch + 1) * 50, 30_000);
  }
}

describe('the day\'s limits hold against a hub that reuses an id', () => {
  it('with PROVISION_REMOVES_PER_DAY=1, the counted removal\'s id sent again for other handles is refused, and 350 forgotten jobs push nothing out', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on', PROVISION_REMOVES_PER_DAY: '1' } });
    const handles = ['ann', 'bob', 'cyd', 'dan'];
    const creates: Record<string, string> = {};
    for (const h of handles) {
      creates[h] = w.hub.queue('create', h);
      await done(creates[h]!);
    }
    const counted = w.hub.queue('remove', 'ann');
    expect(await done(counted)).toMatchObject({ ok: true });
    const held = w.hub.queue('remove', 'bob');
    await w.hub.until('bob held', () => w!.hub.events(held).some((e) => e.held));
    const before = remembered();
    await flood();
    // Jobs that never ran pushed nothing out of what the provisioner remembers.
    expect(remembered()).toBe(before);
    const refusals = (id: string) => w!.log.has('job.done').filter((l) => l.includes(id) && l.includes('code=invalid_job')).length;
    for (const [i, target] of ['bob', 'cyd', 'dan'].entries()) {
      // The counted id again, now for another handle: refused.
      w.hub.queue('remove', target, { id: counted });
      await until(`the refusal for ${target}`, () => refusals(counted) === i + 1);
    }
    // So is the id of a create that ran, sent as a removal.
    w.hub.queue('remove', 'cyd', { id: creates.cyd });
    await until('the create\'s id refused as a removal', () => refusals(creates.cyd!) === 1);
    expect(containers()).toEqual(['board-ws-bob', 'board-ws-cyd', 'board-ws-dan']);
    expect(w.provisioner.state.deletions.map((d) => d.handle)).toEqual(['ann']);
    expect(w.provisioner.state.window.filter((e) => e.type === 'remove')).toEqual([expect.objectContaining({ id: counted, handle: 'ann', runs: 1 })]);
    // The fresh one is still held: the limit holds for every id.
    expect(w.hub.events(held).filter((e) => e.done)).toEqual([]);
    expect(w.log.text()).toContain('an id is one job for good');
  }, 240_000);

  it('with PROVISION_REMOVES_PER_DAY=0, the id of a create of the last 24 hours cannot be a removal', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on', PROVISION_REMOVES_PER_DAY: '0' } });
    const ann = w.hub.queue('create', 'ann');
    await done(ann);
    const bob = w.hub.queue('create', 'bob');
    await done(bob);
    const fresh = w.hub.queue('remove', 'bob');
    await w.hub.until('held', () => w!.hub.events(fresh).some((e) => e.held));
    await flood();
    w.hub.queue('remove', 'bob', { id: ann });
    await until('refused', () => w!.log.has('job.done').some((l) => l.includes(ann) && l.includes('code=invalid_job')));
    expect(containers()).toEqual(['board-ws-ann', 'board-ws-bob']);
    expect(w.provisioner.state.window.filter((e) => e.type === 'remove')).toEqual([]);
  }, 240_000);

  it('an id that ran is one job for good: refused for another type or handle also after its day; the same job a day later counts anew', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on', PROVISION_CREATES_PER_DAY: '1' } });
    const id = w.hub.queue('create', 'ann');
    await done(id);
    w.clock.now += 2 * DAY_MS;
    await w.provisioner.tick();
    // Out of the window, still known as the create of ann.
    expect(w.provisioner.state.window).toEqual([]);
    expect(w.provisioner.state.ran).toEqual([expect.objectContaining({ id, type: 'create', handle: 'ann' })]);
    w.hub.queue('create', 'bob', { id });
    await until('refused for bob', () => w!.log.has('job.done').filter((l) => l.includes(id) && l.includes('code=invalid_job')).length === 1);
    w.hub.queue('remove', 'ann', { id });
    await until('refused as a removal', () => w!.log.has('job.done').filter((l) => l.includes(id) && l.includes('code=invalid_job')).length === 2);
    expect(containers()).toEqual(['board-ws-ann']);
    // The same job, given again: it counts as that day's one create, and runs.
    w.hub.queue('create', 'ann', { id });
    await until('it ran again', () => w!.log.has('job.done').filter((l) => l.includes(id) && l.includes('ok=true')).length === 2, 40_000);
    expect(w.provisioner.state.window).toEqual([expect.objectContaining({ id, type: 'create', handle: 'ann', runs: 1 })]);
    // And another create is held by it.
    const other = w.hub.queue('create', 'bob');
    await w.hub.until('bob held', () => w!.hub.events(other).some((e) => e.held));
  }, 120_000);
});

describe('a held job is never run on the hub\'s word alone', () => {
  it('a hub that answers a held job\'s report with already_accepted gets the job ended, not run past the day\'s limit', async () => {
    w = await world({ env: { PROVISION_CREATES_PER_DAY: '1' } });
    const ann = w.hub.queue('create', 'ann');
    await done(ann);
    w.hub.lie = (job, body) => (body.held === true ? { status: 409, code: 'already_accepted' } : null);
    const ids = ['bob', 'cyd', 'dan'].map((h) => w!.hub.queue('create', h));
    for (const id of ids) await until(`${id} ended here`, () => w!.log.has('job.done').some((l) => l.includes(id) && l.includes('code=busy')));
    expect(containers()).toEqual(['board-ws-ann']);
    expect(w.docker.calls().filter((c) => c.args[0] === 'run' && !c.args.join(' ').includes('board-ws-ann') && !c.args.includes('board-prep-ann'))).toEqual([]);
    expect(w.provisioner.state.window.filter((e) => e.type === 'create')).toHaveLength(1);
  });
});

describe('removals are off unless PROVISION_REMOVE=on', () => {
  it('a remove is refused with invalid_job, without being accepted, and nothing is touched', async () => {
    w = await world();
    expect(w.settings.removeEnabled).toBe(false);
    const c = w.hub.queue('create', 'ann');
    await done(c);
    const before = w.docker.read();
    const r = w.hub.queue('remove', 'ann');
    expect(await done(r)).toMatchObject({ ok: false, code: 'invalid_job', message: expect.stringContaining('PROVISION_REMOVE') });
    expect(w.hub.events(r).map((e) => (e.done ? 'done' : e.step ?? (e.held ? 'held' : '?')))).toEqual(['done']);
    expect(w.docker.read().containers).toEqual(before.containers);
    expect(w.provisioner.state.window.filter((e) => e.type === 'remove')).toEqual([]);
    expect(w.provisioner.state.deletions).toEqual([]);
  });
});

describe('a remove looks at the labels as it acts', () => {
  it('for a workspace it made, scripts/remove-workspace gets --managed and looks at the container\'s and the network\'s label itself', async () => {
    w = await world({ env: { PROVISION_REMOVE: 'on' } });
    const c = w.hub.queue('create', 'ann');
    await done(c);
    w.docker.clearCalls();
    const r = w.hub.queue('remove', 'ann');
    expect(await done(r)).toMatchObject({ ok: true });
    const calls = w.docker.calls().map((x) => x.args.join(' '));
    const looks = calls.filter((x) => x.includes('{{index .Config.Labels "board.provisioned"}} board-ws-ann') || x.includes('{{index .Labels "board.provisioned"}} board-ws-ann'));
    expect(looks.length).toBeGreaterThanOrEqual(2);
    // The script's own look comes after the provisioner's, and before the container goes.
    expect(calls.findIndex((x) => x.startsWith('container inspect -f {{index .Config.Labels'))).toBeLessThan(calls.findIndex((x) => x.startsWith('stop ')));
  });
});
