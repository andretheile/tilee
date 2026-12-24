// A workspace on the server's machine sleeps while nobody needs it, and wakes when somebody does: its person
// with a page, or an operator.

import { afterEach, expect, test } from 'vitest';
import { Machine } from '../support/machine.ts';
import { createMailWorld } from '../support/mail-world.ts';
import { tempDir } from '../support/folders.ts';
import { StandInProvisioner } from '../support/stand-in-provisioner.ts';
import type { WorkspaceStatus } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import type { EventStream } from '../support/wire.ts';
import { closeWorlds, type World } from '../support/world.ts';

afterEach(closeWorlds);

const MINUTE = 60_000;

/** A server with these people, whose workspaces are on its machine. */
async function peopled(...handles: string[]): Promise<{ world: World; machine: Machine }> {
  const world = await Machine.world();
  for (const handle of handles) await world.addUser(handle);
  return { world, machine: await Machine.connect(world, ...handles) };
}

/** What the runner was asked: whether its workspace can stop. */
function asked(runner: EventStream): { id: string }[] {
  return runner.events.filter((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'sleep').map((e) => e.data as { id: string });
}

/** What the page was told of the workspace, in a word each time. */
function told(page: EventStream): string[] {
  return page.events.filter((e) => e.event === 'workspace').map((e) => {
    const { online, sleep } = e.data as WorkspaceStatus;
    return [sleep?.state, sleep?.failed, online ? 'online' : null].filter(Boolean).join(' ');
  });
}

async function closes(world: World, page: EventStream): Promise<void> {
  page.close();
  await world.settled();
  await new Promise((resolve) => setTimeout(resolve, 100));
}

/** The server looks at its workspaces again and again until this is over, as it does by itself. */
async function looking<T>(world: World, what: Promise<T>): Promise<T> {
  let over = false;
  const ends = what.finally(() => (over = true));
  while (!over) {
    await world.round('sleep');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return ends;
}

/** The machine could not start the workspace. */
async function cannotStart(machine: Machine, handle: string, code: string, count: number): Promise<void> {
  const start = await waitFor(() => machine.jobs('start', handle)[count - 1]);
  expect((await machine.provisioner.done(start.id, false, code, 'it did not go')).status).toBe(200);
}

test('a workspace sleeps when nobody needed it for a while, and wakes for a page of its person', async () => {
  const { world, machine } = await peopled('alice', 'bob');
  const first = await world.shell('alice');
  await machine.idle();
  expect([asked(machine.stream('alice')).length, asked(machine.stream('bob')).length]).toEqual([0, 1]);
  await closes(world, first);
  await machine.fallAsleep('alice');
  expect(await machine.status('alice')).toMatchObject({ online: false, sleep: { state: 'asleep', failed: null, possible: true, on: true } });

  // Its board is there, and nothing starts for that alone.
  expect((await world.api('GET', '/api/board', { as: 'alice' })).status).toBe(200);
  expect(machine.jobs('start', 'alice')).toEqual([]);
  const page = await world.shell('alice');
  const start = await machine.nextJob('start', 'alice');
  expect(start.raw).toEqual({ id: start.id, type: 'start', handle: 'alice' });
  expect((await machine.status('alice')).sleep?.state).toBe('waking');
  await machine.wake('alice');
  await waitFor(() => told(page).at(-1) === 'awake online');
  expect(told(page)).toContain('waking');
  expect(await world.admin('workspaces')).toMatch(/^alice +awake +since .* woke for page at .*; 1 wake in the last day$/m);
  await machine.disconnect();
});

test('what does not wake is told to its person, and once to those who run the server', async () => {
  const socket = `${await tempDir('tilee-machine-')}/hub.sock`;
  const world = await createMailWorld({ env: { PROVISIONER_SOCKET: socket, SLEEP_AFTER: '30', ADMIN_MAIL: 'ops@example.org' }, waits: { 'sleep-young': 0 } });
  await world.person('alice', 'alice@example.org');
  let machine = await Machine.connect(world, 'alice');
  await machine.fallAsleep('alice');
  const page = await world.shell('alice');
  await cannotStart(machine, 'alice', 'start_failed', 1);
  await waitFor(() => told(page).at(-1) === 'asleep start');
  expect((await world.mailsTo('ops@example.org')).map(({ subject }) => subject)).toEqual(['Example: the workspace of @alice could not be woken']);

  // "Try again", when the server is full.
  const again = await world.api<{ workspace: WorkspaceStatus }>('POST', '/api/wake', { as: 'alice' });
  expect([again.status, again.body.workspace.sleep]).toMatchObject([202, { state: 'waking', failed: null }]);
  await cannotStart(machine, 'alice', 'memory_budget', 2);
  await waitFor(() => told(page).at(-1) === 'asleep full');
  // And after a restart of the server.
  await machine.disconnect();
  await world.restart();
  expect((await machine.status('alice')).sleep).toMatchObject({ state: 'asleep', failed: 'full' });
  machine = await Machine.connect(world);
  await machine.has([{ handle: 'alice', running: false }]);
  await world.api('POST', '/api/wake', { as: 'alice' });
  await cannotStart(machine, 'alice', 'start_failed', 1);
  await waitFor(async () => (await machine.status('alice')).sleep?.failed === 'start');
  expect(await world.mailsTo('ops@example.org')).toHaveLength(1);

  // Somebody started it by hand.
  await machine.runner('alice');
  expect(await machine.status('alice')).toMatchObject({ online: true, sleep: { state: 'awake', failed: null } });
  await machine.disconnect();
});

test('its person can have it never sleep', async () => {
  const { world, machine } = await peopled('alice');
  const sets = (body: unknown) => world.api<{ sleep: boolean; workspace: WorkspaceStatus }>('PATCH', '/api/account', { as: 'alice', body });
  for (const wrong of [{}, { sleep: 'no' }, { sleep: true, other: 1 }]) expect((await sets(wrong)).status).toBe(400);
  const off = await sets({ sleep: false });
  expect([off.status, off.body.sleep, off.body.workspace.sleep]).toMatchObject([200, false, { state: 'awake', on: false }]);
  await machine.idle();
  expect(asked(machine.stream('alice'))).toEqual([]);
  expect((await sets({ sleep: true })).status).toBe(200);
  await machine.fallAsleep('alice');
  // Off while it sleeps.
  expect((await sets({ sleep: false })).body.workspace.sleep).toMatchObject({ on: false });
  await machine.wake('alice');
  await machine.disconnect();
});

test('on a full machine the one sleeps first whose person has been gone for longest', async () => {
  const { world, machine } = await peopled('alice', 'bob', 'carol');
  await machine.fallAsleep('alice');
  // Both can stay for now. Carol looked at her board since then, and Bob never did.
  for (const handle of ['bob', 'carol']) {
    const [question] = await waitFor(() => (asked(machine.stream(handle)).length > 0 ? asked(machine.stream(handle)) : undefined));
    expect(await world.answer(handle, question!.id, false, 'busy')).toBe(200);
    await waitFor(async () => (await machine.status(handle)).sleep?.state === 'awake');
  }
  await closes(world, await world.shell('carol'));

  const page = await world.shell('alice');
  await cannotStart(machine, 'alice', 'memory_budget', 1);
  const question = await waitFor(() => asked(machine.stream('bob'))[1]);
  expect(asked(machine.stream('carol'))).toHaveLength(1);
  expect(await world.answer('bob', question.id, true)).toBe(200);
  await machine.carryOut('stop', 'bob', () => machine.runnerDown('bob'));
  const start = await waitFor(() => machine.jobs('start', 'alice')[1]);
  expect((await machine.provisioner.step(start.id, 'accepted')).status).toBe(200);
  expect((await machine.provisioner.done(start.id, true)).status).toBe(200);
  await machine.runner('alice');
  await waitFor(() => told(page).at(-1) === 'awake online');
  expect(told(page).join()).not.toContain('full');
  expect((await machine.status('bob')).sleep).toMatchObject({ state: 'asleep' });
  await machine.disconnect();
});

test('an operator puts a workspace to sleep, wakes it, and hears why not', async () => {
  const { world, machine } = await peopled('alice');
  const page = await world.shell('alice');
  expect(await looking(world, world.tryAdmin('sleep', 'alice'))).toMatchObject({ code: 3, out: ['not asleep: a page of the account is open'] });
  await closes(world, page);

  const slept = looking(world, world.tryAdmin('sleep', 'alice'));
  const question = await waitFor(() => asked(machine.stream('alice'))[0]);
  expect(await world.answer('alice', question.id, true)).toBe(200);
  await machine.carryOut('stop', 'alice', () => machine.runnerDown('alice'));
  expect(await slept).toEqual({ code: 0, out: ['asleep'], err: ['Asked the running hub to put the workspace of alice to sleep.'] });
  expect(await world.admin('workspaces')).toMatch(/^alice +asleep +since .* never woken; 0 wakes in the last day$/m);

  const woke = looking(world, world.tryAdmin('wake', 'alice'));
  await machine.wake('alice');
  expect(await woke).toEqual({ code: 0, out: ['awake'], err: ['Asked the running hub to wake the workspace of alice.'] });
  expect((await world.tryAdmin('sleep', 'nobody')).code).toBe(1);
  await machine.disconnect();
});

test('while its archive is written it is neither started nor stopped', async () => {
  const { world, machine } = await peopled('alice');
  const hold = (...more: string[]) => world.tryAdmin('hold', 'alice', ...more);
  const mine = ['--owner', 'the-export-of-alice'];
  expect((await hold(...mine, '--minutes', '60')).out[0]).toMatch(/^Held the workspace of "alice" until /);
  await machine.idle();
  expect(asked(machine.stream('alice'))).toEqual([]);
  expect(await hold('--check')).toMatchObject({ code: 3, err: [expect.stringContaining('is not to be touched now: it is held while its archive is written')] });
  expect(await hold('--check', ...mine)).toMatchObject({ code: 0, out: [expect.stringMatching(/^Held by you until /)] });
  expect(await hold('--owner', 'somebody-else-at-it')).toMatchObject({ code: 3, err: [expect.stringContaining('is held already')] });
  expect(await hold('--release', '--owner', 'somebody-else-at-it')).toMatchObject({ code: 0, out: ['The workspace of "alice" was not held by you.'] });
  expect(await hold('--release', ...mine)).toMatchObject({ code: 0, out: ['Released the workspace of "alice".'] });
  expect(await hold('--renew', ...mine)).toMatchObject({ code: 3, err: [expect.stringContaining('not renewed')] });

  await machine.fallAsleep('alice');
  await hold(...mine, '--why', 'import');
  const woke = await looking(world, world.tryAdmin('wake', 'alice'));
  expect([woke.code, woke.out[0]]).toEqual([3, expect.stringMatching(/^not awake: it is held while its archive is read/)]);
  const page = await world.shell('alice');
  await world.settled();
  expect(machine.jobs('start', 'alice')).toEqual([]);
  await hold('--release');
  await closes(world, page);
  await world.shell('alice');
  await machine.wake('alice');
  await machine.disconnect();
});

test('what goes on is found again after a restart, but not a yes of the runner', async () => {
  const { world, machine } = await peopled('alice');
  /** The server ends, without its machine and the runner, and both that and the machine are there again. */
  const restarted = async (old: Machine): Promise<[StandInProvisioner, string | undefined]> => {
    await old.disconnect();
    old.runnerDown('alice');
    await world.pass(3 * MINUTE);
    await world.restart();
    const is = (await old.status('alice')).sleep?.state;
    const provisioner = new StandInProvisioner(world.env.PROVISIONER_SOCKET!, old.provisioner.token);
    expect(await provisioner.connect()).toBe(200);
    return [provisioner, is];
  };
  await machine.fallAsleep('alice');
  await world.shell('alice');
  const start = await machine.nextJob('start', 'alice');
  expect((await machine.provisioner.step(start.id, 'accepted')).status).toBe(200);
  const [first, woke] = await restarted(machine);
  expect(woke).toBe('waking');
  expect((await first.done(start.id, true)).status).toBe(200);
  await machine.runner('alice');
  expect((await machine.status('alice')).sleep?.state).toBe('awake');
  await first.disconnect();

  // The machine was given a stop, and had not taken it when the server ended.
  const again = await Machine.connect(world, 'alice');
  await again.idle();
  const question = await waitFor(() => asked(again.stream('alice'))[0]);
  expect(await world.answer('alice', question.id, true)).toBe(200);
  const stop = await again.nextJob('stop', 'alice');
  const [second, stayed] = await restarted(again);
  expect(stayed).toBe('awake');
  expect((await second.step(stop.id, 'accepted')).body).toMatchObject({ error: { code: 'job_ended' } });
  expect(second.jobs).toEqual([]);
  await second.disconnect();
});
