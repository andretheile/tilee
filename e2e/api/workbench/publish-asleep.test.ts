// A source publishes into a workspace that sleeps: that is woken for it, quietly and not often, and takes it once it is
// there.

import { afterEach, beforeEach, expect, test } from 'vitest';
import { triggers } from '../support/connector-world.ts';
import { Machine } from '../support/machine.ts';
import { announced, begun, COMMIT, Publisher, refusal, Taker, tileBody, waiting } from '../support/publish-world.ts';
import { waitFor } from '../support/wait.ts';
import { heldBody } from '../support/wire.ts';
import { closeWorlds, type World } from '../support/world.ts';

const MINUTE = 60_000;

let world: World;
let machine: Machine;
let repo: Publisher;
beforeEach(async () => {
  world = await Machine.world();
  await world.addUser('alice');
  machine = await Machine.connect(world, 'alice');
  repo = await Publisher.of(world, 'alice', { widgets: ['budget', 'other'] });
});
afterEach(async () => {
  await machine.disconnect();
  await closeWorlds();
});

const asked = () => triggers(machine.stream('alice'), 'sleep').length;
const outcome = async () => (await repo.last('alice'))?.outcome;

test('it is woken, takes what waited, and sleeps again', async () => {
  await machine.fallAsleep('alice');
  const published = await repo.tile('budget', tileBody({ data: { balance: 1 } }));
  expect([published.status, published.body]).toEqual([202, { widget: 'budget', status: 'waking' }]);
  expect([await outcome(), waiting(world).length]).toEqual(['waiting', 2]);
  const alice = new Taker(world, 'alice', await machine.wake('alice'));
  expect(await world.admin('workspaces')).toMatch(/^alice +awake .* woke for publish at /m);
  expect(await alice.says(await alice.next())).toBe(200);
  expect(await repo.last('alice')).toMatchObject({ outcome: 'taken', commit: COMMIT });
  expect(waiting(world)).toEqual([]);
  // It is needed for nothing else.
  await world.round('sleep');
  await waitFor(() => asked() === 1);
});

test('what it is to hold is there with it', async () => {
  await machine.fallAsleep('alice');
  expect((await repo.tile('budget', tileBody({ data: { balance: 1 } }))).status).toBe(202);
  await new Taker(world, 'alice', await machine.wake('alice')).takesTile();
  expect((await world.api('GET', '/api/data/budget', { as: 'alice' })).body.data).toEqual({ balance: 1 });
});

test('it is woken at most once in 10 minutes, and nobody hears of a wake that failed but the source\'s person', async () => {
  await machine.fallAsleep('alice');
  expect((await repo.tile()).status).toBe(202);
  await machine.cannotStart('alice', 'start_failed');
  await waitFor(async () => (await outcome()) === 'not_woken');
  expect(waiting(world)).toEqual([]);
  expect((await machine.status('alice')).sleep).toMatchObject({ state: 'asleep', failed: null });
  const again = await repo.tile('other');
  expect(refusal(again)).toEqual([503, 'busy']);
  expect(Number(again.headers.get('retry-after'))).toBeGreaterThanOrEqual(60);
  expect(machine.jobs('start', 'alice')).toHaveLength(1);
  await world.pass(10 * MINUTE + 1000);
  expect((await repo.tile('other')).status).toBe(202);
  await machine.nextJob('start', 'alice');
});

test('nobody is put to sleep to make room for it', async () => {
  await machine.fallAsleep('alice');
  expect((await repo.tile()).status).toBe(202);
  await machine.cannotStart('alice', 'memory_budget');
  await waitFor(async () => (await outcome()) === 'not_woken');
  expect(machine.jobs('stop', 'alice')).toHaveLength(1);
  expect((await machine.status('alice')).sleep?.failed).toBeNull();
  expect(waiting(world)).toEqual([]);
});

test('one that is there stays awake until it took what came, and not for what only arrives', async () => {
  const alice = new Taker(world, 'alice', machine.stream('alice'));
  const published = repo.tile();
  const told = await alice.next();
  await machine.idle();
  expect(asked()).toBe(0);
  expect(await alice.says(told)).toBe(200);
  expect((await published).status).toBe(200);
  const held = heldBody(tileBody());
  const arrives = repo.tile('budget', held.body, announced(1000)).catch(() => null);
  await begun(world, 2);
  await machine.idle();
  await waitFor(() => asked() === 1);
  held.cut();
  await arrives;
});
