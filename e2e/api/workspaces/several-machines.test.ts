// A server whose workspaces run on more than one machine: a new one goes where there is room, and what is to be
// done with one goes to the machine that has it.

import { afterEach, beforeEach, expect, test } from 'vitest';
import { looking } from '../support/machine.ts';
import { Making } from '../support/making-world.ts';
import { inventoryOf, type StandInProvisioner } from '../support/stand-in-provisioner.ts';
import { closeWorlds } from '../support/world.ts';

const MINUTE = 60_000;
let making: Making;
let main: StandInProvisioner;
let east: StandInProvisioner;

beforeEach(async () => {
  making = await Making.world({ env: { SLEEP_AFTER: '30' }, waits: { 'sleep-young': 0 } });
  main = await making.machine('main');
  east = await making.machine('east');
});
afterEach(closeWorlds);

/** A machine says how many workspaces fit on it, which it has, and how much memory there is. */
async function has(machine: StandInProvisioner, places: number, handles: string[] = [], memory = `${places * 1536}m`): Promise<void> {
  const inventory = inventoryOf(machine === main ? 'main' : 'east', handles) as { capacity: object; workspaces: object[] };
  const { status, text } = await machine.inventory({ ...inventory, workspaces: inventory.workspaces.map((one) => ({ ...one, sleep: true })), capacity: { ...inventory.capacity, maxWorkspaces: places, memoryBudget: memory } });
  expect(status, text).toBe(200);
}
/** An operator has a workspace removed, or whatever else a machine does with one. */
async function queued(type: 'remove' | 'stop', handle: string): Promise<void> {
  const at = new Date(await making.world.now()).toISOString();
  making.world.db.prepare("INSERT INTO workspace_jobs (id, handle, type, state, created_at, updated_at) VALUES ('pj_QueuedQueuedQueuedQu22', ?, ?, 'queued', ?, ?)").run(handle, type, at, at);
  await making.world.round('provisioning');
}

test('a new workspace goes where most more fit, with those that are on their way there', async () => {
  await has(main, 3, ['a', 'b']);
  await has(east, 4, ['c']);
  const people = ['pia', 'quinn', 'rosa', 'sam'];
  for (const handle of people) await making.joins(handle);
  // One fits on the first and three on the second, until one is left on each: then the first.
  expect(people.map((handle) => making.job(handle).machine)).toEqual(['east', 'east', 'main', 'east']);
  await main.waitForJob();
  await making.world.settled();
  expect([main.jobs, east.jobs].map((jobs) => jobs.map(({ handle }) => handle))).toEqual([['rosa'], ['pia', 'quinn', 'sam']]);
});

test('memory is room as well', async () => {
  await has(main, 8, ['a'], '2g');
  await has(east, 2);
  await making.given('pia', east);
  expect(main.jobs).toEqual([]);
});

test('one that has no room gives it to the next, and it fails when none has', async () => {
  await has(main, 5);
  await has(east, 4);
  const first = await making.given('pia', main);
  expect((await main.done(first.id, false, 'memory_budget', 'no room here')).status).toBe(200);
  const second = await east.waitForJob(({ id }) => id === first.id);
  expect(making.job('pia')).toMatchObject({ state: 'sent', machine: 'east', attempts: 0 });
  expect([await making.counts(first.token), await making.counts(second.token)]).toEqual([false, true]);
  expect((await making.setup('pia')).state).toBe('queued');
  expect((await east.done(first.id, false, 'full', 'no room here either')).status).toBe(200);
  expect(making.job('pia')).toMatchObject({ state: 'failed', code: 'full', attempts: 1 });
  expect((await making.setup('pia')).state).toBe('failed');
  // Tried again, both are asked again.
  expect((await making.retry('pia')).status).toBe(202);
  await main.waitForJob(({ id }) => id !== first.id);
});

test('what is to be done with a workspace waits for the machine that has it', async () => {
  await has(main, 2);
  await has(east, 4);
  await making.made('pia', east);
  // Now there is more room on the other.
  await has(main, 9);
  await has(east, 4, ['pia']);
  await making.leaves(east);
  expect(await looking(making.world, making.world.tryAdmin('sleep', 'pia'))).toMatchObject({ code: 3, out: [expect.stringMatching(/^not asleep: /)] });
  await queued('remove', 'pia');
  await making.world.settled();
  expect(main.jobs).toEqual([]);
  expect(making.job('pia')).toMatchObject({ type: 'remove', state: 'queued', machine: null });
  const back = await making.machine('east', east.token);
  expect(await back.waitForJob()).toMatchObject({ type: 'remove', handle: 'pia' });
});

test('the machine has it that made it, until it says what it has', async () => {
  await has(main, 2);
  await has(east, 9);
  await making.made('pia', east);
  await queued('stop', 'pia');
  expect(await east.waitForJob(({ type }) => type === 'stop')).toMatchObject({ handle: 'pia' });
  expect(main.jobs).toEqual([]);
});

test('one that may be there in part is made on no other machine, until that one is forgotten', async () => {
  await has(main, 2);
  await has(east, 4);
  await making.leaves(main);
  const job = await making.given('pia', east);
  await east.steps(job.id);
  await has(east, 4, ['pia']);
  await making.leaves(east);
  await making.passes(16 * MINUTE);
  expect(making.job('pia')).toMatchObject({ state: 'queued', code: 'timeout' });
  await making.passes(2 * MINUTE);
  main = await making.machine('main', main.token);
  await making.world.settled();
  expect(main.jobs).toEqual([]);
  await making.world.admin('forget-inventory', 'east');
  await making.world.round('provisioning');
  main = await making.again(main);
  expect(await main.waitForJob()).toMatchObject({ type: 'create', handle: 'pia' });
});

test('the scripts of a machine ask only about the workspaces that were made there, whatever it says that it has', async () => {
  await has(main, 2);
  await has(east, 4);
  const pia = await making.made('pia', east);
  await making.runner(pia);
  await has(main, 9);
  await making.runner(await making.made('quinn', main));
  await has(east, 4, ['pia', 'quinn']);
  const asks = async (...args: string[]) => {
    const { status, body } = await east.request('POST', '/api/provisioner/admin', { body: { args } });
    expect(status).toBe(200);
    return body as { code: number; out: string[]; err: string[] };
  };
  expect(await asks('busy', 'pia')).toMatchObject({ code: 0 });
  expect((await asks('agents', 'pia')).out).toEqual(['reported never']);
  const { code, out } = await asks('workspace-token', 'pia');
  expect([code, await making.counts(out[0]), await making.counts(pia.token)]).toEqual([0, true, false]);
  for (const command of ['workspace-token', 'busy', 'hold', 'revoke-token']) expect(await asks(command, 'quinn'), command).toEqual({ code: 1, out: [], err: ['the hub had no workspace of "quinn" made on this machine'] });
  for (const args of [['invite'], ['reset-password', 'pia'], ['provisioner-token', 'main'], ['agents']]) expect((await asks(...args)).code, args[0]).toBe(2);
  expect((await east.request('POST', '/api/provisioner/admin', { body: { args: [] } })).status).toBe(400);
  // Of the list of all it gets its own part.
  const names = (lines: string[]) => lines.map((line) => line.split(' ')[0]).filter((name) => name === 'pia' || name === 'quinn').sort();
  expect([names((await making.world.admin('workspaces')).split('\n')), names((await asks('workspaces')).out)]).toEqual([['pia', 'quinn'], ['pia']]);
});
