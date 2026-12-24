// A machine has room for so many workspaces that run. For one that its person needs, another sleeps.

import { afterEach, expect, test } from 'vitest';
import { closes, peopled, told } from '../support/machine.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds } from '../support/world.ts';

afterEach(closeWorlds);

test('the one sleeps first whose person has been gone for longest', async () => {
  const { world, machine } = await peopled(['alice', 'bob', 'carol']);
  await machine.fallAsleep('alice');
  // Carol looked at her board since then, and Bob never did.
  for (const handle of ['bob', 'carol']) await machine.stays(handle);
  await closes(world, await world.shell('carol'));

  const page = await world.shell('alice');
  await machine.cannotStart('alice', 'memory_budget');
  await machine.answers('bob', true);
  expect(machine.asked('carol')).toHaveLength(1);
  await machine.stops('bob');
  await machine.wake('alice');
  await waitFor(() => told(page).at(-1) === 'awake online');
  expect(told(page).join()).not.toContain('full');
  expect(await machine.state('bob')).toBe('asleep');
});

test('its person hears that the server is full when none can sleep: a page is open, or its person wants it so', async () => {
  const { world, machine } = await peopled(['alice', 'bob', 'carol']);
  await world.shell('bob');
  expect((await world.api('PATCH', '/api/account', { as: 'carol', body: { sleep: false } })).status).toBe(200);
  await machine.fallAsleep('alice');
  const page = await world.shell('alice');
  await machine.cannotStart('alice', 'memory_budget');
  await waitFor(() => told(page).at(-1) === 'asleep full');
  expect([machine.asked('bob'), machine.asked('carol')]).toEqual([[], []]);
});
