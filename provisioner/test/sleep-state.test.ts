// What the bounds on starts and stops count and the ids of the starts and stops that ran are kept
// for the hour that those bounds look back over and no longer, the record for `status` by its count
// (its last 200); and a start or a stop writes the state only where a rule needs it on disk before
// the next step. With the stand-in hub, and Docker answered from memory where a test runs hundreds
// of jobs (each call of the stand-in docker is a program of its own); the tests of ids and of a
// removal cut off by a kill use the stand-in docker.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ContainerInfo } from '../src/docker.ts';
import type { Provisioner } from '../src/provisioner.ts';
import { parseState, type State } from '../src/state.ts';
import { cleanupTmp, sleep, until, world, type World } from './helpers.ts';
import { newJobId, newWorkspaceToken } from './stand-in-hub.ts';

let worlds: World[] = [];
afterEach(async (ctx) => {
  const w = worlds.at(-1);
  if (ctx.task.result?.state === 'fail' && w) console.log(`--- log\n${w.log.lines.slice(-40).join('\n')}`);
  const outOfOrder = worlds.flatMap((x) => x.hub.refused().filter((e) => ['not_accepted', 'already_accepted', 'invalid_body'].includes(e.why as string)));
  for (const x of worlds) await x.stop();
  worlds = [];
  cleanupTmp();
  expect(outOfOrder).toEqual([]);
});

const MIN = 60_000;
const HOUR = 60 * MIN;

async function make(opts: Parameters<typeof world>[0] = {}): Promise<World> {
  const w = await world({ ...opts, env: { PROVISION_SLEEP: 'on', ...opts.env } });
  worlds.push(w);
  return w;
}

const done = (w: World, id: string, timeoutMs = 40_000) => w.hub.until(`the end of ${id}`, () => w.hub.done(id), timeoutMs);
const stateFile = (w: World) => path.join(w.stateDir, 'state.json');
const onDisk = (w: World): State => parseState(fs.readFileSync(stateFile(w), 'utf8'));
const steps = (w: World, id: string) => w.hub.events(id).map((e) => (e.refused ? `refused:${e.why}` : e.step ?? (e.held ? 'held' : e.done ? `done:${e.ok ? 'ok' : e.code}` : '?')) as string);

/** The provisioner's answer at the door to a job given to it directly, from its log line. */
function atTheDoor(w: World, job: Record<string, unknown>): string {
  const before = w.log.lines.length;
  w.provisioner.deliver(job);
  return w.log.lines.slice(before).find((l) => l.includes(' job.done ') && l.includes(`id=${job.id as string}`)) ?? 'not refused';
}

/**
 * What the hour governs (what the bounds on starts and stops count, and the ids that ran) is all of the last hour;
 * the record for `status` is bounded by its count, 200, whatever their age.
 */
function onlyTheLastHour(s: State, now: number): void {
  for (const list of [s.sleep.places, s.sleep.ran, s.sleep.stops] as { at: number }[][]) {
    for (const e of list) expect(e.at, JSON.stringify(e)).toBeGreaterThan(now - HOUR);
  }
  expect(s.sleep.record.length).toBeLessThanOrEqual(200);
}

/**
 * Docker for the provisioner's starts and stops, from memory: the containers of the stand-in docker
 * when it is made, and workspaces added here. Attached to a provisioner, it answers its looks, its
 * starts and its stops; `onStart` and `onStop` are called as Docker is asked.
 */
class MemoryDocker {
  readonly boxes = new Map<string, ContainerInfo>();
  onStart: (() => void) | null = null;
  onStop: (() => void) | null = null;
  private n = 0;
  private readonly w: World;

  constructor(w: World) {
    this.w = w;
    for (const c of Object.values(w.docker.read().containers)) {
      this.boxes.set(c.name, { id: c.id, name: c.name, labels: { ...c.labels }, running: c.running, memory: c.memory, image: c.image, runtime: c.runtime || 'runc', startedAt: w.clock.now - HOUR, stopTimeout: null });
    }
  }

  /** A workspace this provisioner made, running since an hour ago. */
  add(handle: string, running = true): void {
    const id = `${(++this.n).toString(16).padStart(4, '0')}${'d'.repeat(60)}`;
    this.boxes.set(`board-ws-${handle}`, { id, name: `board-ws-${handle}`, labels: { 'board.workspace': handle, 'board.provisioned': 'main' }, running, memory: 1536 * 1024 ** 2, image: `sha256:${'a'.repeat(64)}`, runtime: 'runc', startedAt: this.w.clock.now - HOUR, stopTimeout: null });
  }

  box(handle: string): ContainerInfo {
    return this.boxes.get(`board-ws-${handle}`)!;
  }

  attach(p: Provisioner): void {
    const copy = (b: ContainerInfo) => ({ ...b, labels: { ...b.labels } });
    const byId = (id: string) => [...this.boxes.values()].find((b) => b.id === id)!;
    const d = (p as unknown as { docker: Record<string, unknown> }).docker;
    d.containers = async () => [...this.boxes.values()].map(copy);
    d.container = async (name: string) => (this.boxes.has(name) ? copy(this.boxes.get(name)!) : null);
    d.startContainer = async (id: string) => {
      this.onStart?.();
      const b = byId(id);
      b.running = true;
      b.startedAt = this.w.clock.now;
    };
    d.stopContainer = async (id: string) => {
      this.onStop?.();
      byId(id).running = false;
      return { clean: true };
    };
  }
}

const running = (d: MemoryDocker, h: string) => d.box(h).running;

/** Counts the provisioner's writes of its state. */
function countSaves(p: Provisioner): { n: number } {
  const store = (p as unknown as { store: { save: (s: State) => void } }).store;
  const real = store.save.bind(store);
  const count = { n: 0 };
  store.save = (s) => {
    real(s);
    count.n++;
  };
  return count;
}

describe('what the state keeps of starts and stops: what the bounds count and the ids for the last hour, the record by its count', () => {
  it('2,000 starts and stops over four simulated days leave of the bounds and the ids those of the last hour alone, and the record\'s last 200 with the night\'s; the state under 48 KB', async () => {
    const w = await make({ options: { tickMs: HOUR } });
    const d = new MemoryDocker(w);
    const handles = ['ann', 'bob', 'carol', 'dave'];
    for (const h of handles) d.add(h);
    d.attach(w.provisioner);
    // One every 3 minutes, each workspace's every 12: 20 an hour, 2 or 3 stops of each workspace,
    // within every bound, so that every one is carried out.
    for (let i = 0; i < 2000; i++) {
      w.clock.now += 3 * MIN;
      const h = handles[i % handles.length]!;
      const type = d.box(h).running ? 'stop' : 'start';
      const end = await done(w, w.hub.queue(type, h));
      expect(end, `job ${i}, ${type} ${h}`).toMatchObject({ ok: true, message: type === 'stop' ? `Stopped board-ws-${h}; its database shut down cleanly.` : `Started board-ws-${h}.` });
    }
    await until('the last end taken', () => w.provisioner.state.accepted.length === 0);
    await w.provisioner.tick();
    const bytes = fs.statSync(stateFile(w)).size;
    const s = onDisk(w);
    console.log(`[sleep-state] after 2,000 starts and stops: ${bytes} bytes; places ${s.sleep.places.length}, ran ${s.sleep.ran.length}, stops ${s.sleep.stops.length}, record ${s.sleep.record.length}`);
    onlyTheLastHour(s, w.clock.now);
    // What the last hour needs at this pace: 20 places, 20 ids that ran, 10 stops.
    expect(s.sleep.places.length).toBeLessThanOrEqual(21);
    expect(s.sleep.ran.length).toBeLessThanOrEqual(21);
    expect(s.sleep.stops.length).toBeLessThanOrEqual(11);
    // The record keeps its last 200, ten hours of them here: the night's are there the next morning.
    expect(s.sleep.record).toHaveLength(200);
    expect(s.sleep.record[0]!.at).toBeLessThan(w.clock.now - 9 * HOUR);
    // The record's 200 entries of at most about 170 bytes (34 KB), the hour's some 50 of at most about
    // 130 (7 KB) and the rest of the state (under 2 KB); on 22de101 the 2,000 ids that ran made it 266 KB.
    expect(bytes).toBeLessThan(48 * 1024);
    expect((await w.provisioner.status()).join('\n')).toMatch(/Last starts and stops \(of the 200 kept\):/);
  }, 600_000);

});

describe('how often a start and a stop write the state', () => {
  it('a stop writes it 4 times and a start 3, each before the step that needs it on disk; a kill during docker stop forgets neither the stop\'s count nor its end', async () => {
    const w = await make({ options: { tickMs: HOUR } });
    const d = new MemoryDocker(w);
    d.add('ann');
    d.attach(w.provisioner);
    // The start's own round of the clock and its inventory are over.
    await sleep(500);
    const at: Record<string, State> = {};
    w.hub.lie = (job, body) => {
      if (body.step === 'accepted') at[`${job.type} accepted`] = onDisk(w);
      if (body.done === true) at[`${job.type} done`] = onDisk(w);
      return null;
    };
    d.onStop = () => (at['docker stop'] = onDisk(w));
    d.onStart = () => (at['docker start'] = onDisk(w));
    const saves = countSaves(w.provisioner);

    const stop = w.hub.queue('stop', 'ann');
    expect(await done(w, stop)).toMatchObject({ ok: true });
    await until('its end taken', () => !w.provisioner.state.accepted.some((x) => x.id === stop));
    await sleep(300);
    const forStop = saves.n;
    saves.n = 0;
    const start = w.hub.queue('start', 'ann');
    expect(await done(w, start)).toMatchObject({ ok: true, message: 'Started board-ws-ann.' });
    await until('its end taken', () => !w.provisioner.state.accepted.some((x) => x.id === start));
    await sleep(300);
    const forStart = saves.n;
    console.log(`[sleep-state] saves: a stop ${forStop}, a start ${forStart}`);
    expect(forStop).toBeLessThanOrEqual(4);
    expect(forStart).toBeLessThanOrEqual(3);

    // 1. The place is on disk before the hub hears accepted (its place counts across a kill after its yes).
    for (const [type, id] of [['stop', stop], ['start', start]] as const) {
      expect(at[`${type} accepted`]!.sleep.places.map((p) => p.id), type).toContain(id);
      expect(at[`${type} accepted`]!.accepted.map((x) => x.id), type).not.toContain(id);
    }
    // 2. The job's entry among the accepted jobs and its id are on disk before Docker is asked; for a stop, its count too.
    expect(at['docker stop']!.accepted).toEqual([expect.objectContaining({ id: stop, type: 'stop', outcome: null })]);
    expect(at['docker stop']!.sleep.ran.map((r) => r.id)).toEqual([stop]);
    expect(at['docker stop']!.sleep.stops).toEqual([{ handle: 'ann', at: w.clock.now }]);
    expect(at['docker start']!.accepted).toEqual([expect.objectContaining({ id: start, type: 'start', outcome: null })]);
    expect(at['docker start']!.sleep.ran.map((r) => r.id)).toEqual([stop, start]);
    // 3. Its end, with its outcome and its record, is on disk before the hub hears it.
    for (const [type, id] of [['stop', stop], ['start', start]] as const) {
      expect(at[`${type} done`]!.accepted.find((x) => x.id === id)?.outcome, type).toMatchObject({ ok: true });
      expect(at[`${type} done`]!.sleep.record.map((r) => r.job), type).toContain(id);
    }

    // A kill while Docker stopped the container: the next start tells the stop as interrupted, and
    // counts it among the stops and the places of the hour.
    await w.provisioner.stop(5_000);
    fs.writeFileSync(stateFile(w), JSON.stringify(at['docker stop']));
    const again = w.restart();
    d.attach(again);
    await until('connected again', () => again.stream.connected);
    await w.hub.until('the interrupted end told', () => w.hub.events(stop).some((e) => e.code === 'docker_error' && e.why === 'job_ended'));
    expect(again.state.sleep.stops).toEqual([{ handle: 'ann', at: w.clock.now }]);
    expect(again.state.sleep.places.map((p) => p.id)).toContain(stop);
    expect((await again.status()).join('\n')).toMatch(/ann\s+\S+\s+managed, may sleep \(1 of 6 stops in the last hour\)/);
  }, 60_000);
});

describe('the bounds on starts and stops across a restart, from what the smaller state keeps', () => {
  it('no stop within 2 minutes of a start, 6 stops of a workspace an hour, 12 places of each kind a workspace and 600 in all hold across a kill and a restart, and open an hour later', async () => {
    const w = await make({ options: { tickMs: HOUR } });
    const d = new MemoryDocker(w);
    for (const h of ['ann', 'bob', 'carol']) d.add(h);
    d.box('carol').running = false;
    d.attach(w.provisioner);
    const t0 = w.clock.now;
    // 573 places, 12 to a workspace that does not exist: each ends not_managed and counts all the same.
    let filled = 0;
    for (let k = 0; filled < 573; k++) {
      for (let j = 0; j < 12 && filled < 573; j++, filled++) {
        expect(await done(w, w.hub.queue('start', `fill${String(k).padStart(3, '0')}`))).toMatchObject({ ok: false, code: 'not_managed' });
      }
    }
    // Ten minutes later: ann stopped and started six times, 3 minutes apart (13 places with the 7th stop).
    w.clock.now = t0 + 10 * MIN;
    for (let i = 0; i < 6; i++) {
      expect((await done(w, w.hub.queue('stop', 'ann'))).ok, `stop ${i + 1}`).toBe(true);
      w.clock.now += 3 * MIN;
      expect(await done(w, w.hub.queue('start', 'ann'))).toMatchObject({ ok: true, message: 'Started board-ws-ann.' });
      w.clock.now += 3 * MIN;
    }
    expect(await done(w, w.hub.queue('stop', 'ann'))).toMatchObject({ ok: false, code: 'busy', message: expect.stringContaining('stopped 6 times in the last hour') });
    // bob: 12 starts (12 places), the 13th refused at the place.
    for (let i = 0; i < 12; i++) expect(await done(w, w.hub.queue('start', 'bob'))).toMatchObject({ ok: true, message: 'board-ws-bob runs already.' });
    expect(await done(w, w.hub.queue('start', 'bob'))).toMatchObject({ ok: false, code: 'busy', message: expect.stringContaining('12 start jobs of this workspace') });
    // carol: started, and a stop right after it (2 places).
    expect(await done(w, w.hub.queue('start', 'carol'))).toMatchObject({ ok: true, message: 'Started board-ws-carol.' });
    expect(await done(w, w.hub.queue('stop', 'carol'))).toMatchObject({ ok: false, code: 'busy', message: expect.stringContaining('started less than 2 minutes ago') });
    // 600 places in the hour: any other is refused.
    expect(w.provisioner.state.sleep.places).toHaveLength(600);
    expect(await done(w, w.hub.queue('start', 'zed'))).toMatchObject({ ok: false, code: 'busy', message: expect.stringContaining('600 start and stop jobs in the last hour') });

    // A kill now: the next start reads the state as it is on disk.
    const left = fs.readFileSync(stateFile(w), 'utf8');
    await w.provisioner.stop(5_000);
    fs.writeFileSync(stateFile(w), left);
    const p = w.restart();
    d.attach(p);
    await until('connected again', () => p.stream.connected);
    expect(await done(w, w.hub.queue('start', 'zoe'))).toMatchObject({ ok: false, code: 'busy', message: expect.stringContaining('600 start and stop jobs in the last hour') });
    expect(await done(w, w.hub.queue('start', 'bob'))).toMatchObject({ ok: false, code: 'busy', message: expect.stringContaining('12 start jobs of this workspace') });
    // An hour after the 573: those places are gone, ann's six stops are not.
    w.clock.now = t0 + 61 * MIN;
    expect(await done(w, w.hub.queue('stop', 'ann'))).toMatchObject({ ok: false, code: 'busy', message: expect.stringContaining('stopped 6 times in the last hour') });
    expect(running(d, 'ann')).toBe(true);
    // The two minutes after a start are Docker's own time, whatever the state.
    expect((await done(w, w.hub.queue('stop', 'carol'))).ok).toBe(true);
    expect((await done(w, w.hub.queue('start', 'carol'))).ok).toBe(true);
    w.clock.now += MIN;
    expect(await done(w, w.hub.queue('stop', 'carol'))).toMatchObject({ ok: false, code: 'busy', message: expect.stringContaining('started less than 2 minutes ago') });
    await p.tick();
    onlyTheLastHour(onDisk(w), w.clock.now);
    expect(onDisk(w).sleep.places.length).toBeLessThan(40);
    // An hour after ann's first stop, there is room for one more.
    w.clock.now = t0 + 71 * MIN;
    expect((await done(w, w.hub.queue('stop', 'ann'))).ok).toBe(true);
    expect(running(d, 'ann')).toBe(false);
  }, 300_000);
});

describe('the end of a start or a stop is told to the hub for an hour and no longer', () => {
  it('with every end answered 503 for hours, a start\'s or a stop\'s entry goes an hour after its end with its reports: the state stays bounded, nothing is told again after the hour or after a restart, and a create\'s entry stays', async () => {
    const w = await make({ options: { tickMs: HOUR } });
    // A hub that takes every accepted and, for good, no end.
    w.hub.lie = (_job, body) => (body.done === true ? { status: 503, code: 'unavailable' } : null);
    const create = w.hub.queue('create', 'ann');
    await until('the create ended', () => w.provisioner.state.accepted.find((x) => x.id === create)?.outcome, 30_000);
    const d = new MemoryDocker(w);
    d.add('bob');
    d.attach(w.provisioner);
    const tries = (id: string) => w.hub.events(id).filter((e) => e.done).length;
    const ended = (id: string) => until(`the end of ${id}`, () => w.provisioner.state.accepted.find((x) => x.id === id)?.outcome && tries(id) >= 1, 20_000);
    const hours: string[][] = [];
    const after: Record<string, number> = {};
    for (let h = 0; h < 4; h++) {
      const t0 = w.clock.now;
      const ids: string[] = [];
      // bob stopped and started six times, 3 minutes apart; ann started 12 times: 24 an hour, at the bounds.
      for (let i = 0; i < 6; i++) {
        for (const type of ['stop', 'start'] as const) {
          const id = w.hub.queue(type, 'bob');
          ids.push(id);
          await ended(id);
          w.clock.now += 3 * MIN;
        }
      }
      for (let i = 0; i < 12; i++) {
        const id = w.hub.queue('start', 'ann');
        ids.push(id);
        await ended(id);
      }
      await w.provisioner.tick();
      // This hour's 24 and the create's: those of the hour before went once their hour was over.
      const s = onDisk(w);
      expect(s.accepted.map((x) => x.id).sort(), `hour ${h}`).toEqual([create, ...ids].sort());
      console.log(`[sleep-state] ends refused for good, hour ${h}: accepted ${s.accepted.length}, file ${fs.statSync(stateFile(w)).size} bytes`);
      // The hour before's were told for the last time before this hour's end.
      if (h > 0) for (const id of hours[h - 1]!) after[id] = tries(id);
      hours.push(ids);
      w.clock.now = t0 + 61 * MIN;
    }
    // Each start's and stop's outcome has its time, from which its hour counts; a create's has none.
    for (const x of w.provisioner.state.accepted) expect(x.outcome!.at, x.type).toEqual(x.type === 'create' ? undefined : expect.any(Number));
    // The last try while it stops (every report that waits is tried once) leaves the given up alone.
    const last = hours[3]!.map(tries);
    const createTries = tries(create);
    await w.provisioner.stop(5_000);
    expect(hours[3]!.map(tries).every((n, i) => n > last[i]!)).toBe(true);
    expect(tries(create)).toBeGreaterThan(createTries);
    for (const [id, n] of Object.entries(after)) expect(tries(id), id).toBe(n);
    // An hour later, a restart tells the create's end and none of the last hour's.
    w.clock.now += 61 * MIN;
    const told = hours[3]!.map(tries);
    const createBefore = tries(create);
    const p = w.restart();
    d.attach(p);
    await until('connected again', () => p.stream.connected);
    await w.hub.until('the create\'s end told again', () => tries(create) > createBefore);
    await sleep(500);
    expect(hours[3]!.map(tries)).toEqual(told);
    for (const [id, n] of Object.entries(after)) expect(tries(id), id).toBe(n);
    await p.tick();
    expect(onDisk(w).accepted.map((x) => x.id)).toEqual([create]);
    expect(w.log.has('job.end-given-up')).toHaveLength(4 * 24);
    // Their ids went with them: nothing that refuses an id as another job names one (the record for
    // status does).
    const s = onDisk(w);
    for (const id of hours.flat()) expect([...s.sleep.ran, ...s.accepted].some((x) => x.id === id), id).toBe(false);
  }, 180_000);
});

describe('ids of starts and stops after their hour', () => {
  it('a start\'s id is one job for its hour; after it the id is a new job of its type, a create of it counted toward the day\'s limit; an end the hub does not take goes with its id an hour after it; one cut off by a kill, not told yet, keeps its id however old', async () => {
    const w = await make({ env: { PROVISION_CREATES_PER_DAY: '1' }, options: { tickMs: HOUR } });
    const create = w.hub.queue('create', 'ann');
    expect((await done(w, create)).ok).toBe(true);
    const d = new MemoryDocker(w);
    d.attach(w.provisioner);
    const start = w.hub.queue('start', 'ann');
    expect(await done(w, start)).toMatchObject({ ok: true, message: 'board-ws-ann runs already.' });
    // Within its hour: refused as another job, and not run again.
    expect(await done(w, w.hub.queue('create', 'bob', { id: start }))).toMatchObject({ ok: false, code: 'invalid_job', message: expect.stringContaining(`was the start of ann`) });
    expect(await done(w, w.hub.queue('stop', 'ann', { id: start }))).toMatchObject({ ok: false, code: 'invalid_job' });
    expect(await done(w, w.hub.queue('start', 'ann', { id: start }))).toMatchObject({ ok: false, code: 'busy', message: expect.stringContaining('ran already') });
    // A create's id is kept for good: never a start.
    expect(await done(w, w.hub.queue('start', 'ann', { id: create }))).toMatchObject({ ok: false, code: 'invalid_job' });

    // An hour later the start is forgotten. Its id as a create of another handle is a new create: it
    // passes no limit, since it counts toward the day's (1, taken by ann's): it is held.
    w.clock.now += 61 * MIN;
    await w.provisioner.tick();
    expect(onDisk(w).sleep.ran.map((r) => r.id)).not.toContain(start);
    const again = w.hub.queue('create', 'bob', { id: start });
    await w.hub.until('held by the day\'s limit', () => steps(w, again).includes('held'));
    expect(w.provisioner.state.window.filter((e) => e.type === 'create').map((e) => e.handle)).toEqual(['ann']);
    expect((await w.provisioner.command({ command: 'cancel', arg: start })).ok).toBe(true);
    expect(await done(w, start)).toMatchObject({ ok: false, code: 'busy', message: expect.stringContaining('Cancelled') });
    // The same start given again gets a place, counted as any, and finds the container running.
    const places = w.provisioner.state.sleep.places.length;
    expect(await done(w, w.hub.queue('start', 'ann', { id: start }))).toMatchObject({ ok: true, message: 'board-ws-ann runs already.' });
    expect(w.provisioner.state.sleep.places).toHaveLength(places + 1);

    // An end the hub does not take is told for an hour; then it is given up with its entry,
    // and the id with it.
    const held = w.hub.queue('start', 'ann');
    const cut = newJobId();
    w.hub.lie = (job, body) => ((job.id === held || job.id === cut) && body.done === true ? { status: 503, code: 'busy' } : null);
    await w.hub.until('its end refused', () => w.hub.events(held).some((e) => e.done && e.refused === 503));
    w.clock.now += 61 * MIN;
    await w.provisioner.tick();
    expect(onDisk(w).accepted).toEqual([]);
    expect(onDisk(w).sleep.ran.map((r) => r.id)).not.toContain(held);
    // A start cut off by a kill has no outcome until its end is taken: it stays however old, and its
    // id stays that start's.
    await w.provisioner.stop(5_000);
    const st = JSON.parse(fs.readFileSync(stateFile(w), 'utf8'));
    st.accepted.push({ id: cut, type: 'start', handle: 'ann', since: w.clock.now, outcome: null });
    fs.writeFileSync(stateFile(w), JSON.stringify(st));
    w.hub.queue('start', 'ann', { id: cut });
    w.hub.jobs.get(cut)!.state = 'accepted';
    const p = w.restart();
    d.attach(p);
    await until('connected again', () => p.stream.connected);
    await w.hub.until('its interrupted end refused', () => w.hub.events(cut).some((e) => e.done && e.refused === 503 && e.code === 'docker_error'));
    w.clock.now += 2 * HOUR;
    await p.tick();
    expect(onDisk(w).accepted.map((x) => [x.id, x.outcome])).toEqual([[cut, null]]);
    expect(atTheDoor(w, { id: cut, type: 'create', handle: 'carol', token: newWorkspaceToken() })).toMatch(/code=invalid_job .*was the start of ann/);
    expect(atTheDoor(w, { id: cut, type: 'stop', handle: 'ann' })).toContain('code=invalid_job');
    expect(atTheDoor(w, { id: cut, type: 'start', handle: 'ann' })).toMatch(/code=busy .*ran already/);
    w.hub.lie = null;
  }, 120_000);

  it('a start\'s id forgotten after its hour comes as a removal; cut off by a kill, neither the removal nor a start of that id is given again before the look at what it took', async () => {
    const w = await make({ env: { PROVISION_REMOVE: 'on' } });
    expect((await done(w, w.hub.queue('create', 'ann'))).ok).toBe(true);
    const id = w.hub.queue('start', 'ann');
    expect(await done(w, id)).toMatchObject({ ok: true, message: 'board-ws-ann runs already.' });
    w.clock.now += 61 * MIN;
    await w.provisioner.tick();
    expect(onDisk(w).sleep.ran.map((r) => r.id)).not.toContain(id);
    // The id comes as a removal: taken (held by the pause, so that nothing of it runs yet).
    await w.provisioner.command({ command: 'pause', arg: null });
    w.hub.queue('remove', 'ann', { id });
    await w.hub.until('held', () => steps(w, id).includes('held'));
    await w.provisioner.stop(5_000);
    // What a kill during its script would have left (as job-given-again.test.ts has it).
    const s = w.docker.read();
    const st = JSON.parse(fs.readFileSync(stateFile(w), 'utf8'));
    const at = w.clock.now;
    st.paused = false;
    st.held = [];
    st.accepted.push({ id, type: 'remove', handle: 'ann', since: at, outcome: null, removing: { at, container: { name: 'board-ws-ann', id: s.containers['board-ws-ann']!.id }, network: { name: 'board-ws-ann', id: s.networks['board-ws-ann']!.id } } });
    st.window.push({ id, type: 'remove', handle: 'ann', at, runs: 1 });
    st.ran.push({ id, type: 'remove', handle: 'ann', at });
    fs.writeFileSync(stateFile(w), JSON.stringify(st));
    w.hub.jobs.get(id)!.state = 'accepted';
    const slow = slowNetworkLs(w);
    slow(true);
    const lines = w.log.lines.length;
    w.restart();
    await until('connected', () => w.provisioner.stream.connected);
    w.hub.writeAgain(id);
    await w.hub.until('the copy refused', () => w.hub.events(id).some((e) => e.done && e.code === 'busy'), 10_000);
    expect(atTheDoor(w, { id, type: 'start', handle: 'ann' })).toMatch(/code=busy .*cut off by a restart/);
    slow(false);
    await until('the look done', () => w.provisioner.state.accepted.length === 0, 20_000);
    expect(w.log.lines.slice(lines).filter((l) => l.includes(' job.started ') && l.includes(id))).toEqual([]);
    expect(Object.keys(w.docker.read().containers)).toContain('board-ws-ann');
    expect(w.provisioner.state.taken).toEqual([]);
    // The hub heard the copy's refusal, the start's (which it answers job_ended), then the interrupted end.
    expect(w.hub.events(id).filter((e) => e.done).map((e) => e.code)).toEqual(['busy', 'busy', 'docker_error']);
  }, 90_000);
});

/** `network ls` takes 3 seconds while the flag is there: the start's look at what a cut-off removal took is slow. */
function slowNetworkLs(w: World): (on: boolean) => void {
  const d = w.docker;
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
