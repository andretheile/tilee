// What an operator does with the sleep of workspaces: puts one to sleep, wakes it, and holds it while its
// archive is written or read.

import { afterEach, expect, test } from 'vitest';
import { closes, looking, peopled } from '../support/machine.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds } from '../support/world.ts';

afterEach(closeWorlds);

test('an operator puts a workspace to sleep, wakes it, and hears why not', async () => {
  const { world, machine } = await peopled(['alice']);
  const page = await world.shell('alice');
  expect(await looking(world, world.tryAdmin('sleep', 'alice'))).toMatchObject({ code: 3, out: ['not asleep: a page of the account is open'] });
  await closes(world, page);

  const slept = looking(world, world.tryAdmin('sleep', 'alice'));
  await machine.answers('alice', true);
  await machine.stops('alice');
  expect(await slept).toEqual({ code: 0, out: ['asleep'], err: ['Asked the running hub to put the workspace of alice to sleep.'] });
  expect(await world.admin('workspaces')).toMatch(/^alice +asleep +since .* never woken; 0 wakes in the last day$/m);

  const woke = looking(world, world.tryAdmin('wake', 'alice'));
  await machine.wake('alice');
  expect(await woke).toEqual({ code: 0, out: ['awake'], err: ['Asked the running hub to wake the workspace of alice.'] });
  expect(await world.admin('workspaces')).toMatch(/^alice +awake +since .* woke for admin at .*; 1 wake in the last day$/m);
  expect((await world.tryAdmin('sleep', 'nobody')).code).toBe(1);
});

test('one whose person switched sleeping off sleeps only if it must', async () => {
  const { world, machine } = await peopled(['alice']);
  expect((await world.api('PATCH', '/api/account', { as: 'alice', body: { sleep: false } })).status).toBe(200);
  expect(await looking(world, world.tryAdmin('sleep', 'alice'))).toMatchObject({ code: 3, out: [expect.stringContaining('its account switched sleeping off')] });
  expect(machine.asked('alice')).toEqual([]);
  const slept = looking(world, world.tryAdmin('sleep', 'alice', '--anyway'));
  await machine.answers('alice', true);
  await machine.stops('alice');
  expect((await slept).code).toBe(0);
});

test('the runner’s own words do nothing to the terminal or the log of who reads them', async () => {
  const { world, machine } = await peopled(['alice']);
  const refused = looking(world, world.tryAdmin('sleep', 'alice'));
  await machine.answers('alice', false, 'busy \u001b[2J\u001b]0;owned\u0007 now\nsecond line \u202eevil');
  const { code, out } = await refused;
  const logged = world.logged('sleep.not-now');
  expect([code, out.length, logged.length]).toEqual([3, 1, 1]);
  for (const line of [...out, ...logged]) {
    expect(line).toContain('busy');
    // eslint-disable-next-line no-control-regex
    expect(line).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202e]/);
  }
});

test('while its archive is written it is neither started nor stopped', async () => {
  const { world, machine } = await peopled(['alice']);
  const hold = (...more: string[]) => world.tryAdmin('hold', 'alice', ...more);
  const mine = ['--owner', 'the-export-of-alice'];
  expect((await hold(...mine, '--minutes', '60')).out[0]).toMatch(/^Held the workspace of "alice" until /);
  await machine.idle();
  expect(machine.asked('alice')).toEqual([]);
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
});

test('a job for a workspace that is held waits until it is not, also when its machine connects again', async () => {
  const { world, machine } = await peopled(['alice']);
  await machine.dozes('alice');
  await machine.restarts();
  // What an operator asked for in the meantime.
  const at = new Date(await world.now()).toISOString();
  world.db.prepare("INSERT INTO workspace_jobs (id, handle, type, state, created_at, updated_at) VALUES ('pj_heldheldheldheldheldhe', 'alice', 'start', 'queued', ?, ?)").run(at, at);
  await world.admin('hold', 'alice', '--owner', 'the-import-of-alice', '--why', 'import');
  await machine.returns();
  await world.round('provisioning');
  await waitFor(() => world.logged('provision.held').some((line) => ['pj_heldheldheldheldheldhe', '@alice', 'it is held while its archive is read'].every((part) => line.includes(part))));
  await machine.returns();
  await world.settled();
  expect(machine.provisioner.jobs).toEqual([]);
  await world.admin('hold', 'alice', '--release', '--owner', 'the-import-of-alice');
  await world.round('provisioning');
  expect((await machine.nextJob('start', 'alice')).id).toBe('pj_heldheldheldheldheldhe');
});
