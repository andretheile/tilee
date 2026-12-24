// Between the yes of its runner and its stop, the workspace's machine does not take the stop on: it is paused or
// away, or the server starts again. The yes does not last for ever, and the workspace is awake.

import { afterEach, beforeEach, expect, test } from 'vitest';
import { looking, MINUTE, peopled, type Machine } from '../support/machine.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, type World } from '../support/world.ts';

let world: World;
let machine: Machine;

beforeEach(async () => void ({ world, machine } = await peopled(['alice'])));
afterEach(closeWorlds);

/** What an operator is told who has the workspace put to sleep now. */
const notAsleep = async () => {
  const { code, out } = await looking(world, world.tryAdmin('sleep', 'alice'));
  expect(code).toBe(3);
  return out.join();
};

test.each([
  ['takes on what it held', (id: string) => machine.provisioner.step(id, 'accepted').then(({ status }) => status), 409],
  ['refuses what it held', (id: string) => machine.provisioner.done(id, false, 'busy', 'Refused: 12 stop jobs of this workspace in the last hour already.').then(({ status }) => status), 409],
  ['connects anew', () => machine.returns(), undefined],
])('a yes of the runner lasts 90 seconds; a paused machine is given nothing more until it %s', async (_, goesOn, answer) => {
  const stop = await machine.dozes('alice');
  expect((await machine.provisioner.held(stop.id, null)).status).toBe(200);
  await machine.passes(89_000);
  expect(await machine.state('alice')).toBe('falling_asleep');
  await machine.passes(2000);
  expect(await machine.state('alice')).toBe('awake');
  for (let i = 0; i < 3; i++) await machine.passes(6 * MINUTE);
  expect(machine.asked('alice')).toHaveLength(1);
  expect(await notAsleep()).toContain('the provisioner holds what it is given for its pause');
  expect(await goesOn(stop.id)).toBe(answer);
  await machine.passes(0);
  expect(machine.asked('alice')).toHaveLength(2);
});

test('a runner whose stop came to nothing is asked again after five minutes', async () => {
  const stop = await machine.dozes('alice');
  await machine.passes(91_000);
  await machine.tookBack(stop);
  await machine.passes(4 * MINUTE);
  expect(machine.asked('alice')).toHaveLength(1);
  await machine.passes(MINUTE + 1000);
  expect(machine.asked('alice')).toHaveLength(2);
});

test('a stop is not given to a machine that went away with it and comes back', async () => {
  const stop = await machine.dozes('alice');
  await machine.leaves();
  await machine.passes(91_000);
  await machine.returns();
  await machine.tookBack(stop);
  await world.settled();
  expect(machine.provisioner.jobs).toEqual([]);
});

test('while no machine is there no runner is asked, and a yes stops nothing', async () => {
  await machine.leaves();
  await machine.idle();
  expect(machine.asked('alice')).toEqual([]);
  expect(await notAsleep()).toContain('no provisioner is connected');
  expect(machine.asked('alice')).toEqual([]);
  await machine.returns();
  await machine.passes(0);
  expect(machine.asked('alice')).toHaveLength(1);
  await machine.leaves();
  await machine.answers('alice', true);
  await waitFor(async () => (await machine.state('alice')) === 'awake');
  await machine.returns();
  await world.settled();
  expect(machine.provisioner.jobs).toEqual([]);
});

test('a server that starts again trusts no yes from before', async () => {
  const stop = await machine.dozes('alice');
  await machine.restarts(() => world.pass(3 * MINUTE));
  await machine.returns();
  await machine.tookBack(stop);
  await world.settled();
  expect(machine.provisioner.jobs).toEqual([]);
});
