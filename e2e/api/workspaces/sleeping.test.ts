// A workspace on the server's machine sleeps while nobody needs it. What keeps it awake is in
// staying-awake.test.ts, what wakes it in waking.test.ts, and what happens between the question to its runner
// and its stop in stopping.test.ts and needed-meanwhile.test.ts.

import { afterEach, describe, expect, test } from 'vitest';
import { closes, peopled, SLEEP_AFTER_MS, told } from '../support/machine.ts';
import { inventoryOf } from '../support/stand-in-provisioner.ts';
import type { WorkspaceStatus } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds } from '../support/world.ts';

afterEach(closeWorlds);

test('a workspace sleeps when nobody needed it for a while, and wakes for a page of its person', async () => {
  const { world, machine } = await peopled(['alice', 'bob']);
  const first = await world.shell('alice');
  await machine.idle(SLEEP_AFTER_MS - 1000);
  expect([machine.asked('alice'), machine.asked('bob')]).toEqual([[], []]);
  await machine.passes(2000);
  expect([machine.asked('alice').length, machine.asked('bob')]).toEqual([0, [{ id: expect.any(String), type: 'sleep' }]]);
  // Her time begins when the page is closed.
  await closes(world, first);
  const stop = await machine.dozes('alice');
  expect(stop.raw).toEqual({ id: stop.id, type: 'stop', handle: 'alice' });
  expect(await machine.state('alice')).toBe('falling_asleep');
  await machine.stops('alice');
  expect(await machine.status('alice')).toMatchObject({ online: false, sleep: { state: 'asleep', failed: null, possible: true, on: true } });

  // Its board is there, and nothing starts for that alone.
  expect((await world.api('GET', '/api/board', { as: 'alice' })).status).toBe(200);
  expect(machine.jobs('start', 'alice')).toEqual([]);
  const page = await world.shell('alice');
  const start = await machine.nextJob('start', 'alice');
  expect(start.raw).toEqual({ id: start.id, type: 'start', handle: 'alice' });
  expect(await machine.state('alice')).toBe('waking');
  await machine.wake('alice');
  await waitFor(() => told(page).at(-1) === 'awake online');
  expect(told(page)).toContain('waking');
  expect(await world.admin('workspaces')).toMatch(/^alice +awake +since .* woke for page at .*; 1 wake in the last day$/m);
});

describe('it never sleeps', () => {
  test('when its person wants it so', async () => {
    const { world, machine } = await peopled(['alice']);
    const sets = (body: unknown) => world.api<{ sleep: boolean; workspace: WorkspaceStatus }>('PATCH', '/api/account', { as: 'alice', body });
    for (const wrong of [{}, { sleep: 'no' }, { sleep: true, other: 1 }]) expect((await sets(wrong)).status).toBe(400);
    const off = await sets({ sleep: false });
    expect([off.status, off.body.sleep, off.body.workspace.sleep]).toMatchObject([200, false, { state: 'awake', on: false }]);
    await machine.idle();
    expect(machine.asked('alice')).toEqual([]);
    expect((await sets({ sleep: true })).status).toBe(200);
    await machine.fallAsleep('alice');
    // Switched off while it sleeps: it is woken.
    expect((await sets({ sleep: false })).body.workspace.sleep).toMatchObject({ on: false });
    await machine.wake('alice');
    await machine.idle();
    expect(machine.asked('alice')).toEqual([]);
  });

  test('when the server or its machine has no sleep', async () => {
    const off = await peopled(['alice'], { env: { SLEEP_AFTER: '0' } });
    await off.machine.idle(10 * SLEEP_AFTER_MS);
    expect(off.machine.asked('alice')).toEqual([]);

    const { machine } = await peopled(['alice']);
    const without = async () => {
      await machine.idle();
      expect(machine.asked('alice')).toEqual([]);
      expect((await machine.status('alice')).sleep).toMatchObject({ state: 'awake', possible: false });
    };
    await machine.has([{ handle: 'alice', sleep: false }]);
    await without();
    // An older one, which says nothing of it.
    expect((await machine.provisioner.inventory(inventoryOf('main', ['alice']))).status).toBe(200);
    await without();
  });
});
