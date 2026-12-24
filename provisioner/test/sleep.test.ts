// Workspaces that sleep, the provisioner's side: the jobs `start` and `stop`, the budget that counts
// the containers that run, allow-sleep and forbid-sleep, the bounds a restart does not
// forget, status, the record and the log; with the stand-in hub and the stand-in docker. A hub that is
// not the owner's any more is the other end: every bound is tried from there.

import { afterEach, describe, expect, it } from 'vitest';
import { STOPS_PER_HOUR, SLEEP_PLACES_PER_HOUR, YOUNG_MS } from '../src/provisioner.ts';
import { cleanupTmp, HUB, IMAGE_ID, sleep, until, world, type World } from './helpers.ts';
import { newJobId } from '../../e2e/scripts/support/stand-in-hub.ts';

let worlds: World[] = [];
afterEach(async () => {
  const outOfOrder = worlds.flatMap((w) => w.hub.refused().filter((e) => ['not_accepted', 'already_accepted', 'invalid_body'].includes(e.why as string)));
  for (const w of worlds) await w.stop();
  worlds = [];
  cleanupTmp();
  expect(outOfOrder).toEqual([]);
});

const MIN = 60_000;

async function make(opts: Parameters<typeof world>[0] = {}): Promise<World> {
  const w = await world({ ...opts, env: { PROVISION_SLEEP: 'on', ...opts.env } });
  worlds.push(w);
  return w;
}

const done = (w: World, id: string, timeoutMs = 40_000) => w.hub.until(`the end of ${id}`, () => w.hub.done(id), timeoutMs);
const steps = (w: World, id: string) =>
  w.hub.events(id).map((e) => (e.refused ? `refused:${e.why}` : e.step ?? (e.held ? `held:${e.until === null ? 'null' : 'time'}` : e.done ? `done:${e.ok ? 'ok' : e.code}` : JSON.stringify(e))) as string);
const calls = (w: World, first: string) => w.docker.calls().filter((c) => c.args[0] === first);

async function made(w: World, handle: string): Promise<void> {
  const id = w.hub.queue('create', handle);
  expect((await done(w, id)).ok).toBe(true);
  await until('the inventory that follows', () => w.hub.inventories.some((i: any) => i.workspaces.some((x: any) => x.handle === handle)));
}

/** The container started long enough ago (more than two minutes), on the provisioner's clock. */
function aged(w: World, handle: string, ms = YOUNG_MS + 1000): void {
  w.docker.update((s) => {
    s.containers[`board-ws-${handle}`]!.startedAt = new Date(w.clock.now - ms).toISOString();
  });
}

const running = (w: World, handle: string) => w.docker.read().containers[`board-ws-${handle}`]?.running;

describe('stop and start', () => {
  it('a stop is docker stop of the container by its id with its own stop time; a start is docker start; both are reported in order', async () => {
    const w = await make();
    await made(w, 'ann');
    aged(w, 'ann');
    const id = w.docker.read().containers['board-ws-ann']!.id;
    const stop = w.hub.queue('stop', 'ann');
    expect(await done(w, stop)).toEqual({ done: true, ok: true, code: null, message: expect.stringContaining('its database shut down cleanly'), image: IMAGE_ID });
    expect(steps(w, stop)).toEqual(['accepted', 'done:ok']);
    expect(running(w, 'ann')).toBe(false);
    expect(calls(w, 'stop').map((c) => c.args)).toEqual([['stop', '--time', '30', id]]);
    // Container, network and volumes stay.
    const s = w.docker.read();
    expect(Object.keys(s.volumes).filter((v) => v.startsWith('board-ws-ann-'))).toHaveLength(4);
    expect(s.networks['board-ws-ann']).toBeDefined();
    const start = w.hub.queue('start', 'ann');
    expect(await done(w, start)).toMatchObject({ ok: true, code: null, message: 'Started board-ws-ann.' });
    expect(calls(w, 'start').map((c) => c.args)).toEqual([['start', id]]);
    expect(running(w, 'ann')).toBe(true);
    for (const event of ['workspace.stopped', 'workspace.started']) expect(w.log.has(event).length, event).toBe(1);
    // Its inventory goes to the hub after each, with whether it may sleep.
    await until('an inventory after the start', () => w.hub.inventories.some((i: any) => i.workspaces.some((x: any) => x.handle === 'ann' && x.running === true && x.sleep === true)));
    const status = (await w.provisioner.status()).join('\n');
    expect(status).toContain('Sleeping is on (PROVISION_SLEEP)');
    expect(status).toMatch(/ann\s+running\s+managed, may sleep \(1 of 6 stops in the last hour\)/);
    expect(status).toMatch(/stop ann: ok[\s\S]*start ann: ok/);
  }, 60_000);

  it('Docker is asked about that one workspace, and for a start about what runs, never about those that sleep', async () => {
    const w = await make();
    await made(w, 'ann');
    aged(w, 'ann');
    for (let i = 0; i < 25; i++) w.docker.addHandMade(`asleep${i}`, { running: false });
    const hub = w.docker.read().containers[HUB]!.id;
    const askedBefore = async (type: 'stop' | 'start') => {
      w.docker.clearCalls();
      expect((await done(w, w.hub.queue(type, 'ann'))).ok).toBe(true);
      const all = w.docker.calls().map((c) => c.args);
      return all.slice(0, all.findIndex((args) => args[0] === type));
    };
    expect(await askedBefore('stop')).toEqual([['container', 'inspect', 'board-ws-ann']]);
    // The inventory that follows is of all of them; the look at each is its last question.
    await until('the inventory', () => calls(w, 'container').some((c) => c.args.length > 25));
    expect(await askedBefore('start')).toEqual([['container', 'inspect', 'board-ws-ann'], ['container', 'ls', '--quiet', '--no-trunc'], ['container', 'inspect', hub]]);
  }, 60_000);

  it('a stopped container is not stopped again, a running one not started again: ok, nothing done', async () => {
    const w = await make();
    await made(w, 'ann');
    expect(await done(w, w.hub.queue('start', 'ann'))).toMatchObject({ ok: true, message: 'board-ws-ann runs already.' });
    w.docker.update((s) => (s.containers['board-ws-ann']!.running = false));
    expect(await done(w, w.hub.queue('stop', 'ann'))).toMatchObject({ ok: true, message: 'board-ws-ann is stopped already.' });
    expect(calls(w, 'start')).toHaveLength(0);
    expect(calls(w, 'stop')).toHaveLength(0);
  }, 60_000);

  it('a container that started less than two minutes ago is not stopped; nor beyond 6 stops in an hour, also after a restart', async () => {
    const w = await make();
    await made(w, 'ann');
    expect(await done(w, w.hub.queue('stop', 'ann'))).toMatchObject({ ok: false, code: 'busy', message: expect.stringContaining('started less than 2 minutes ago') });
    expect(running(w, 'ann')).toBe(true);
    for (let i = 0; i < STOPS_PER_HOUR; i++) {
      aged(w, 'ann');
      expect((await done(w, w.hub.queue('stop', 'ann'))).ok, `stop ${i + 1}`).toBe(true);
      w.docker.update((s) => (s.containers['board-ws-ann']!.running = true));
      w.clock.now += 5 * MIN;
    }
    aged(w, 'ann');
    expect(await done(w, w.hub.queue('stop', 'ann'))).toMatchObject({ ok: false, code: 'busy', message: expect.stringContaining('stopped 6 times in the last hour') });
    // The count is in the state: a restart does not forget it.
    await w.provisioner.stop(5_000);
    const again = w.restart();
    await until('connected again', () => again.stream.connected);
    expect(await done(w, w.hub.queue('stop', 'ann'))).toMatchObject({ ok: false, code: 'busy', message: expect.stringContaining('stopped 6 times') });
    // An hour after the first, there is room again.
    w.clock.now += 35 * MIN;
    expect((await done(w, w.hub.queue('stop', 'ann'))).ok).toBe(true);
  }, 120_000);

  it('is refused with invalid_job while PROVISION_SLEEP is off, as a removal is, before it counts anywhere; the inventory then says nothing of sleeping', async () => {
    const w = await make({ env: { PROVISION_SLEEP: 'off' } });
    await made(w, 'ann');
    for (const type of ['start', 'stop']) {
      const id = w.hub.queue(type, 'ann');
      expect(await done(w, id)).toMatchObject({ ok: false, code: 'invalid_job', message: expect.stringContaining('PROVISION_SLEEP') });
      expect(steps(w, id)).toEqual([`done:invalid_job`]);
    }
    expect(calls(w, 'start')).toHaveLength(0);
    expect(calls(w, 'stop')).toHaveLength(0);
    const inventory = (await w.provisioner.inventory()) as { workspaces: Record<string, unknown>[] };
    expect(inventory.workspaces.every((x) => !('sleep' in x))).toBe(true);
    expect((await w.provisioner.status()).join('\n')).toContain('Sleeping is off (PROVISION_SLEEP)');
    expect(w.provisioner.state.sleep.places).toEqual([]);
  }, 60_000);

  it('acts only on a workspace it made or one allowed to sleep: one made by hand is not_managed until allow-sleep, and forbid-sleep ends it', async () => {
    const w = await make();
    w.docker.addHandMade('thea');
    aged(w, 'thea');
    expect(await done(w, w.hub.queue('stop', 'thea'))).toMatchObject({ ok: false, code: 'not_managed', message: expect.stringContaining('allow-sleep') });
    // Adopting is about removal and allows nothing here.
    expect((await w.provisioner.command({ command: 'adopt', arg: 'thea' })).ok).toBe(true);
    expect(await done(w, w.hub.queue('stop', 'thea'))).toMatchObject({ ok: false, code: 'not_managed' });
    expect((await w.provisioner.command({ command: 'allow-sleep', arg: 'thea' })).ok).toBe(true);
    expect((await done(w, w.hub.queue('stop', 'thea'))).ok).toBe(true);
    expect((await done(w, w.hub.queue('start', 'thea'))).ok).toBe(true);
    expect((await w.provisioner.command({ command: 'forbid-sleep', arg: 'thea' })).ok).toBe(true);
    aged(w, 'thea');
    expect(await done(w, w.hub.queue('stop', 'thea'))).toMatchObject({ ok: false, code: 'not_managed', message: expect.stringContaining('forbade') });
    // One it made, forbidden, too; and a handle with no container at all.
    await made(w, 'ann');
    aged(w, 'ann');
    expect((await w.provisioner.command({ command: 'forbid-sleep', arg: 'ann' })).ok).toBe(true);
    expect(await done(w, w.hub.queue('stop', 'ann'))).toMatchObject({ ok: false, code: 'not_managed' });
    expect(await done(w, w.hub.queue('start', 'nobody'))).toMatchObject({ ok: false, code: 'not_managed' });
    expect(running(w, 'ann')).toBe(true);
    const inventory = (await w.provisioner.inventory()) as { workspaces: Record<string, unknown>[] };
    expect(inventory.workspaces.find((x) => x.handle === 'ann')).toMatchObject({ sleep: false });
    expect(inventory.workspaces.find((x) => x.handle === 'thea')).toMatchObject({ sleep: false });
    expect((await w.provisioner.status()).join('\n')).toContain('Forbidden to sleep: thea, ann.');
  }, 90_000);

  it('neither counts toward the day\'s limits; each takes a place; a start never runs beside a create', async () => {
    const w = await make({ env: { PROVISION_CREATES_PER_DAY: '1' } });
    await made(w, 'ann');
    aged(w, 'ann');
    expect((await done(w, w.hub.queue('stop', 'ann'))).ok).toBe(true);
    expect((await done(w, w.hub.queue('start', 'ann'))).ok).toBe(true);
    expect(w.provisioner.state.window.filter((e) => e.type === 'create')).toHaveLength(1);
    expect(w.provisioner.state.ran.map((r) => r.type)).toEqual(['create']);
    expect(w.provisioner.state.sleep.ran.map((r) => r.type)).toEqual(['stop', 'start']);
    // An id is one job for good: a start's id again as a create, or the same start again.
    const start = w.provisioner.state.sleep.ran[1]!.id;
    expect(await done(w, w.hub.queue('create', 'ann', { id: start }))).toMatchObject({ ok: false, code: 'invalid_job' });
  }, 60_000);

  it('at most 12 starts of one workspace are given a place in an hour, kept across a restart', async () => {
    const w = await make();
    await made(w, 'ann');
    for (let i = 0; i < SLEEP_PLACES_PER_HOUR; i++) expect((await done(w, w.hub.queue('start', 'ann'))).ok).toBe(true);
    expect(await done(w, w.hub.queue('start', 'ann'))).toMatchObject({ ok: false, code: 'busy', message: expect.stringContaining('12 start jobs of this workspace in the last hour') });
    await w.provisioner.stop(5_000);
    const again = w.restart();
    await until('connected again', () => again.stream.connected);
    expect(await done(w, w.hub.queue('start', 'ann'))).toMatchObject({ ok: false, code: 'busy' });
  }, 120_000);

  it('the pause holds them as any job', async () => {
    const w = await make();
    await made(w, 'ann');
    await w.provisioner.command({ command: 'pause', arg: null });
    const id = w.hub.queue('start', 'ann');
    await until('held', () => steps(w, id).includes('held:null'));
    await w.provisioner.command({ command: 'resume', arg: null });
    expect((await done(w, id)).ok).toBe(true);
  }, 60_000);
});

describe('weaker bounds on stops only in a provisioner built for tests', () => {
  const WEAKER = { PROVISION_TEST_SLEEP_YOUNG_SECONDS: '0', PROVISION_TEST_SLEEP_STOPS_PER_HOUR: '100' };

  it('an ordinary provisioner does not honour PROVISION_TEST_SLEEP_*, whatever its environment says, and its start says that it did not', async () => {
    const w = await make({ env: WEAKER });
    expect(w.settings).toMatchObject({ testBuild: false, sleepYoungMs: YOUNG_MS, sleepStopsPerHour: STOPS_PER_HOUR, testSettingsIgnored: ['PROVISION_TEST_SLEEP_YOUNG_SECONDS', 'PROVISION_TEST_SLEEP_STOPS_PER_HOUR'] });
    expect(w.log.has('provisioner.test-settings-ignored')).toEqual([expect.stringContaining('PROVISION_TEST_SLEEP_YOUNG_SECONDS,PROVISION_TEST_SLEEP_STOPS_PER_HOUR')]);
    expect(w.log.has('provisioner.test-build')).toEqual([]);
    await made(w, 'ann');
    expect(await done(w, w.hub.queue('stop', 'ann'))).toMatchObject({ ok: false, code: 'busy', message: expect.stringContaining('started less than 2 minutes ago') });
    expect((await w.provisioner.status()).join('\n')).not.toContain('BUILT FOR TESTS');
  }, 60_000);

  it('one built for tests honours them, and says so loudly at its start and first in status', async () => {
    const w = await make({ env: WEAKER, testBuild: true });
    expect(w.settings).toMatchObject({ testBuild: true, sleepYoungMs: 0, sleepStopsPerHour: 100, testSettingsIgnored: [] });
    expect(w.log.has('provisioner.test-build')).toEqual([expect.stringContaining('THIS PROVISIONER WAS BUILT FOR TESTS')]);
    await made(w, 'ann');
    // Started a second ago on the provisioner's clock: an ordinary one refuses that (above).
    aged(w, 'ann', 1000);
    expect((await done(w, w.hub.queue('stop', 'ann'))).ok).toBe(true);
    expect((await w.provisioner.status())[0]).toMatch(/^THIS PROVISIONER WAS BUILT FOR TESTS \(BOARD_TEST_BUILD\): never run it on a server\. .*within 0 seconds.*at most 100 stops/);
  }, 60_000);

  it('without the settings an ordinary provisioner says nothing of them', async () => {
    const w = await make();
    expect(w.settings.testSettingsIgnored).toEqual([]);
    expect(w.log.has('provisioner.test-settings-ignored')).toEqual([]);
  }, 60_000);
});

describe('how many fit', () => {
  it('a start is refused with memory_budget when the limits of the containers that run, with it, pass the budget; one that is stopped counts for nothing', async () => {
    const w = await make({ env: { PROVISION_MEMORY: '1g', PROVISION_MEMORY_BUDGET: '2g' } });
    await made(w, 'ann');
    await made(w, 'bob');
    aged(w, 'ann');
    expect((await done(w, w.hub.queue('stop', 'ann'))).ok).toBe(true);
    // A create counts as a start does: ann is stopped, so carol fits.
    await made(w, 'carol');
    expect(await done(w, w.hub.queue('start', 'ann'))).toMatchObject({ ok: false, code: 'memory_budget', message: expect.stringContaining('that run') });
    expect(running(w, 'ann')).toBe(false);
    aged(w, 'bob');
    expect((await done(w, w.hub.queue('stop', 'bob'))).ok).toBe(true);
    expect((await done(w, w.hub.queue('start', 'ann'))).ok).toBe(true);
    const inventory = (await w.provisioner.inventory()) as { capacity: { memoryCommitted: number } };
    expect(inventory.capacity.memoryCommitted).toBe(2 * 1024 ** 3);
  }, 90_000);

  it('full still counts every workspace container, running or not', async () => {
    const w = await make({ env: { PROVISION_MAX_WORKSPACES: '1' } });
    await made(w, 'ann');
    aged(w, 'ann');
    expect((await done(w, w.hub.queue('stop', 'ann'))).ok).toBe(true);
    expect(await done(w, w.hub.queue('create', 'bob'))).toMatchObject({ ok: false, code: 'full' });
  }, 60_000);
});

describe('what a hub that is not the owner\'s any more could do', () => {
  it('a flood of starts and stops: bounded at the place, refused with lines that the log\'s limit covers, and Docker asked a bounded number of times', async () => {
    const w = await make({ limitLog: true });
    await made(w, 'ann');
    const before = w.docker.calls().length;
    const lines = w.log.lines.length;
    const ids: string[] = [];
    for (let i = 0; i < 60; i++) ids.push(w.hub.queue(i % 2 === 0 ? 'start' : 'stop', 'ann', { id: newJobId() }));
    await until('all ended', () => ids.every((id) => w.hub.done(id)), 60_000);
    const ends = ids.map((id) => w.hub.done(id)!);
    // 12 of each were given a place, the others refused before Docker was asked.
    expect(ends.filter((e) => e.code === 'busy' && String(e.message).includes('in the last hour already'))).toHaveLength(60 - 2 * SLEEP_PLACES_PER_HOUR);
    expect(running(w, 'ann')).toBe(true);
    expect(calls(w, 'stop')).toHaveLength(0);
    await sleep(100);
    expect(w.docker.calls().length - before).toBeLessThan(2 * SLEEP_PLACES_PER_HOUR * 6);
    expect(w.log.lines.length - lines).toBeLessThan(200);
  }, 120_000);
});
