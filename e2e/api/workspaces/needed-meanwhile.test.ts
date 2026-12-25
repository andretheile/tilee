// A workspace is needed after all between the question to its runner and its stop: by a message, a routine or a
// page. A stop that its machine has not taken on is taken back; else what came waits, and wakes it.

import { afterEach, beforeEach, expect, test } from 'vitest';
import { haveClaude } from '../support/board.ts';
import { triggers } from '../support/connector-world.ts';
import { MINUTE, peopled, SLEEP_AFTER_MS, type Machine } from '../support/machine.ts';
import type { PostMessageResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, type World } from '../support/world.ts';

let world: World;
let machine: Machine;

beforeEach(async () => {
  ({ world, machine } = await peopled(['alice']));
  await haveClaude(world, 'alice');
});
afterEach(closeWorlds);

const says = (text: string) => world.api<PostMessageResponse>('POST', '/api/chat/messages', { as: 'alice', body: { text, conversation: 'builder' } });
const nextRun = () => waitFor(() => triggers(machine.stream('alice'), 'agent-run')[0]);

/** A routine that is due nine minutes after the workspace is asked. */
async function routineInBetween(): Promise<void> {
  const made = await world.api('POST', '/api/routines', { as: 'alice', body: { title: 'Look', prompt: 'Look', schedule: { kind: 'every', minutes: 40 }, quiet: false } });
  expect(made.status, made.text).toBe(201);
}

test('a message takes back a stop that the machine has not taken on, and goes to the runner at once', async () => {
  const stop = await machine.dozes('alice');
  expect((await says('Still here?')).status).toBe(202);
  expect((await nextRun()).prompt).toBe('Still here?');
  await machine.tookBack(stop);
});

test('what comes while the machine stops it waits, and wakes it', async () => {
  const stop = await machine.dozes('alice');
  expect((await machine.provisioner.step(stop.id, 'accepted')).status).toBe(200);
  await world.shell('alice');
  const message = says('Wait for me');
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect([triggers(machine.stream('alice'), 'agent-run'), machine.jobs('start', 'alice')]).toEqual([[], []]);
  machine.runnerDown('alice');
  expect((await machine.provisioner.done(stop.id, true)).status).toBe(200);
  await machine.wake('alice');
  expect((await message).status).toBe(202);
  expect((await nextRun()).prompt).toBe('Wait for me');
});

test('a routine that comes due takes a stop back too, and else wakes it', async () => {
  await routineInBetween();
  const first = await machine.dozes('alice', SLEEP_AFTER_MS + MINUTE);
  await world.pass(10 * MINUTE);
  await world.round('routines');
  const run = await nextRun();
  expect(run.origin).toBe('routine');
  await machine.tookBack(first);
  await world.answer('alice', run.id, true);
  expect((await world.api('POST', `/api/workspace/runs/${run.run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: 'Done', error: null, commit: null }] } })).status).toBe(200);

  const second = await machine.dozes('alice', SLEEP_AFTER_MS + MINUTE);
  expect((await machine.provisioner.step(second.id, 'accepted')).status).toBe(200);
  await world.pass(10 * MINUTE);
  await world.round('routines');
  await world.settled();
  expect(triggers(machine.stream('alice'), 'agent-run')).toHaveLength(1);
  machine.runnerDown('alice');
  expect((await machine.provisioner.done(second.id, true)).status).toBe(200);
  await machine.wake('alice');
  expect((await nextRun()).origin).toBe('routine');
});
