// A workspace on the server's machine sleeps while nobody needs it, and wakes in time for a routine.

import { afterEach, beforeEach, expect, test } from 'vitest';
import { boardFiles, REPORT } from '../support/board.ts';
import { Machine } from '../support/machine.ts';
import type { Routine, RoutinesResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, type World } from '../support/world.ts';

const MINUTE = 60_000;

let world: World;
let machine: Machine;

beforeEach(async () => {
  world = await Machine.world({ at: Date.parse('2026-11-25T10:00:00Z') });
  await world.addUser('alice');
  await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT });
  await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } });
  await world.api('PUT', '/api/workspace/snapshot/draft', { token: 'alice', body: { commit: 'abc1234', files: boardFiles() } });
  machine = await Machine.connect(world, 'alice');
});
afterEach(async () => {
  await machine.disconnect();
  await closeWorlds();
});

/** A routine that runs every so many minutes, first when that many have passed. */
async function every(minutes: number): Promise<Routine> {
  const made = await world.api<Routine>('POST', '/api/routines', { as: 'alice', body: { title: 'Look', prompt: 'Look around', schedule: { kind: 'every', minutes }, quiet: false } });
  expect(made.status, made.text).toBe(201);
  return made.body;
}

/** What the runner that is connected was asked of this kind. */
const asked = (type: 'agent-run' | 'sleep') => machine.stream('alice').events.filter((e) => e.event === 'trigger').map((e) => e.data as { id: string; type: string; origin?: string }).filter((trigger) => trigger.type === type);

const starts = () => machine.jobs('start', 'alice').length;

/** The routine's run gets to the runner that is connected. */
async function runs(): Promise<void> {
  expect(await waitFor(() => asked('agent-run')[0])).toMatchObject({ origin: 'routine' });
}

/** The runner says yes to the question whether its workspace can stop. */
async function saysYes(): Promise<void> {
  const question = await waitFor(() => asked('sleep')[0]);
  expect(await world.answer('alice', question.id, true)).toBe(200);
}

test('a workspace does not fall asleep shortly before a routine is due', async () => {
  const { id } = await every(34);
  await machine.idle(31 * MINUTE);
  expect(asked('sleep')).toEqual([]);
  // Those who run the server would have to wait for it only from two minutes before on.
  expect(await world.admin('busy', 'alice')).toBe('');
  await world.pass(MINUTE);
  expect((await world.tryAdmin('busy', 'alice')).out).toEqual([`a routine is due at 2026-11-25 10:34:00Z (${id})`]);
});

test('a routine wakes its workspace a minute before its time, and runs at its time', async () => {
  await every(90);
  await machine.fallAsleep('alice');
  await world.pass(58 * MINUTE);
  await world.round('sleep');
  expect(starts()).toBe(0);
  await world.pass(MINUTE);
  await world.round('sleep');
  await machine.wake('alice');
  expect(await world.admin('workspaces')).toMatch(/^alice .* woke for routine at /m);
  await world.round('routines');
  await world.settled();
  expect(asked('agent-run')).toEqual([]);
  await world.pass(MINUTE);
  await world.round('routines');
  await runs();
});

test('a routine that is due before its workspace is awake is not skipped but waits for it', async () => {
  await every(90);
  await machine.fallAsleep('alice');
  await world.pass(60 * MINUTE);
  await world.round('routines');
  const [routine] = (await world.api<RoutinesResponse>('GET', '/api/routines', { as: 'alice' })).body.routines;
  expect(routine).toMatchObject({ waitingSince: null, lastRun: { ok: null } });
  await world.round('sleep');
  await machine.wake('alice');
  await runs();
});

test('a routine that is due while its workspace falls asleep has it wake again', async () => {
  await every(40);
  await machine.idle();
  await saysYes();
  await machine.carryOut('stop', 'alice', () => machine.runnerDown('alice'));
  await world.pass(10 * MINUTE);
  await world.round('routines');
  await world.round('sleep');
  await machine.wake('alice');
  await runs();
});

test('a routine that is due takes back a stop that the machine has not begun with', async () => {
  await every(40);
  await machine.idle();
  await saysYes();
  const stop = await machine.nextJob('stop', 'alice');
  expect((await machine.provisioner.held(stop.id, null)).status).toBe(200);
  await world.pass(10 * MINUTE);
  await world.round('routines');
  await runs();
  expect((await machine.status('alice')).sleep?.state).toBe('awake');
  expect((await machine.provisioner.step(stop.id, 'accepted')).body).toMatchObject({ error: { code: 'job_ended' } });
});
