// A tile that asks the database, shown to others while its owner's workspace sleeps: they get the answer that
// is kept, or wake it, but never as its own person does. Their wakes are few, keep nothing awake, put nobody
// else to sleep, and fail in silence.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { haveClaude } from '../support/board.ts';
import { triggers } from '../support/connector-world.ts';
import { refusal, reportUsage, ROWS, runsFiles, separates, upload } from '../support/database-world.ts';
import { closes, MINUTE, peopled, told, type Machine } from '../support/machine.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, type Answer, type World } from '../support/world.ts';

const HOUR = 60 * MINUTE;
const REFRESH = { version: 1, title: 'Steps', refresh: { command: './refresh.mjs', every: '15m', whileAsleep: true } };

let world: World;
let machine: Machine;
/** The questions of the database that were answered. */
let answered: Set<string>;

beforeEach(async () => {
  answered = new Set();
  ({ world, machine } = await peopled(['alice', 'bob'], { at: '2026-12-14T10:01:00.000Z', waits: { query: 2000 } }));
  await world.addUser('carol');
  await separates(world, 'alice');
  await reportUsage(world, 'alice');
  await upload(world, 'alice', runsFiles(undefined, { 'widgets/steps/index.html': '<p>s</p>', 'widgets/steps/widget.json': JSON.stringify(REFRESH) }));
  expect((await world.api('PUT', '/api/shares/runs', { as: 'alice', body: { lists: [], instance: 'view' } })).status).toBe(200);
});
afterEach(closeWorlds);

/** Somebody else looks at the tile, which asks for this activity. */
const asks = (as: string, activity: number) => world.api('POST', '/api/shared/alice/runs/queries/one', { as, body: { params: [activity] } });
const owner = (activity: number) => world.api('POST', '/api/queries/runs/one', { as: 'alice', body: { params: [activity] } });
const questions = () => triggers(machine.stream('alice'), 'db-query');
const starts = () => machine.jobs('start', 'alice').length;
const sleepOf = async () => (await machine.status('alice')).sleep;

/** The workspace answers what it is asked, or is asked next, and with that whoever waits for it. */
async function answers<T>(waiting: Promise<Answer<T>>): Promise<Answer<T>> {
  const { id } = await waitFor(() => questions().find((question) => !answered.has(question.id)));
  answered.add(id);
  expect((await world.api('POST', `/api/workspace/db-answers/${id}`, { token: 'alice', body: ROWS })).status).toBe(200);
  return waiting;
}

/** Somebody asks for something new, and the machine cannot start the workspace for them. */
async function inVain(activity: number, code: 'start_failed' | 'memory_budget' = 'memory_budget'): Promise<void> {
  const asked = asks('carol', activity);
  await machine.cannotStart('alice', code);
  expect((await asked).status).toBe(503);
}

async function routine(minutes: number): Promise<void> {
  await haveClaude(world, 'alice');
  const made = await world.api('POST', '/api/routines', { as: 'alice', body: { title: 'Look', prompt: 'Look', schedule: { kind: 'every', minutes }, quiet: false } });
  expect(made.status, made.text).toBe(201);
}

describe('others get', () => {
  test('the answer that is kept, to the quarter of an hour, and are not told that it was kept', async () => {
    const first = await answers(asks('bob', 1));
    expect(first.body).toEqual({ ...ROWS, asOf: '2026-12-14T10:00:00.000Z' });
    // Awake too, while it is younger than 15 minutes.
    await world.pass(5 * MINUTE);
    expect((await asks('carol', 1)).body).toEqual(first.body);
    const link = (await world.api('POST', '/api/shares/runs/public-link', { as: 'alice' })).body.url.split('/p/')[1];
    expect((await world.api('POST', `/api/public/${link}/queries/one`, { body: { params: [1] } })).body).toEqual(first.body);
    expect(questions()).toHaveLength(1);
    // Her own board asks her workspace, and is told all.
    expect((await answers(owner(1))).body).toEqual({ ...ROWS, asOf: '2026-12-14T10:06:00.000Z', stale: false });
    await world.pass(16 * MINUTE);
    const later = await answers(asks('bob', 1));
    expect(later.body).toEqual({ ...ROWS, asOf: '2026-12-14T10:15:00.000Z' });
    // Asleep, however old it is.
    await machine.fallAsleep('alice');
    await world.pass(HOUR);
    expect((await asks('bob', 1)).body).toEqual(later.body);
    expect(starts()).toBe(0);
  });

  test('its own answer where the workspace does not sleep', async () => {
    await machine.has([{ handle: 'alice', sleep: false }, { handle: 'bob' }]);
    for (const asOf of ['2026-12-14T10:01:00.000Z', '2026-12-14T10:06:00.000Z']) {
      expect((await answers(asks('bob', 1))).body).toEqual({ ...ROWS, asOf, stale: false });
      await world.pass(5 * MINUTE);
    }
  });
});

describe('their wake', () => {
  test('is for a question that has no answer yet, once in ten minutes, and keeps nothing awake', async () => {
    await machine.fallAsleep('alice');
    const fresh = asks('bob', 2);
    // The server looks at its workspaces also while this one starts.
    await machine.nextJob('start', 'alice');
    await world.round('sleep');
    await machine.wake('alice');
    expect((await answers(fresh)).body).toEqual({ ...ROWS, asOf: expect.any(String) });
    // Nobody of its own needed it: it sleeps again without waiting half an hour.
    await machine.passes(15_000);
    await machine.answers('alice', true);
    await machine.stops('alice');
    expect(refusal(await asks('carol', 3))[0]).toBe(503);
    expect(starts()).toBe(1);
    await world.pass(10 * MINUTE);
    const again = asks('carol', 4);
    await machine.wake('alice');
    expect((await answers(again)).status).toBe(200);
  });

  test('is not for a look at the tile, by a public link or on a page', async () => {
    await machine.fallAsleep('alice');
    const link = (await world.api('POST', '/api/shares/runs/public-link', { as: 'alice' })).body.url.split('/p/')[1];
    expect((await world.api('GET', `/api/public/${link}`)).status).toBe(200);
    for (const path of [`/api/public/${link}/data`, '/api/pages/alice', '/api/shared']) expect((await world.api('GET', path, { as: 'bob' })).status, path).toBeLessThan(500);
    await world.settled();
    expect(starts()).toBe(0);
  });

  test('that finds the server full fails, and is as if it had not been', async () => {
    const at = new Date(await world.now()).toISOString();
    expect((await world.api('PUT', '/api/workspace/refresh-status', { token: 'alice', body: { widgets: { steps: { ok: true, lastRun: at, nextRun: at, message: '' } } } })).status).toBe(200);
    await machine.fallAsleep('alice');
    await machine.stays('bob');
    const slept = (await sleepOf())!.since;
    await world.pass(30 * MINUTE);
    await inVain(2);
    // Bob's workspace could sleep, and is not asked to for them.
    await world.settled();
    expect(machine.asked('bob')).toHaveLength(1);
    expect(await sleepOf()).toMatchObject({ state: 'asleep', failed: null, since: slept });
    // An hour after it fell asleep a script runs that is to run also while nobody looks.
    await machine.passes(31 * MINUTE);
    await machine.nextJob('start', 'alice');
    expect(await world.admin('workspaces')).toMatch(/^alice .* woke for scheduled-refresh at /m);
  });

  test('that failed is nothing to the page of its person, which wakes it', async () => {
    await machine.fallAsleep('alice');
    await inVain(2, 'start_failed');
    const page = await world.shell('alice');
    await machine.wake('alice');
    await waitFor(() => told(page).at(-1) === 'awake online');
    expect(told(page).join()).not.toMatch(/start|full/);
  });

  test('that failed holds up no routine, which makes room for itself', async () => {
    await routine(40);
    await machine.fallAsleep('alice');
    await machine.stays('bob');
    await world.pass(7 * MINUTE);
    await inVain(2);
    expect(machine.asked('bob')).toHaveLength(1);
    await world.pass(3 * MINUTE + 1000);
    await world.round('routines');
    await machine.cannotStart('alice', 'memory_budget');
    await waitFor(() => machine.asked('bob')[1]);
  });

  test('that fails again and again is told to those who run the server once', async () => {
    await machine.fallAsleep('alice');
    for (const activity of [1, 2, 3]) {
      await inVain(activity, 'start_failed');
      await world.pass(10 * MINUTE + 1000);
    }
    await world.settled();
    expect(world.logged('mail.not-set-up').filter((line) => line.includes('workspace-wake-failed @alice'))).toHaveLength(1);
  });

  test('becomes that of its person who opens a page meanwhile, and room is made for it', async () => {
    await machine.fallAsleep('alice');
    await machine.stays('bob');
    const asked = asks('carol', 2);
    await machine.nextJob('start', 'alice');
    await world.shell('alice');
    await machine.cannotStart('alice', 'memory_budget');
    await machine.answers('bob', true);
    await machine.stops('bob');
    await machine.wake('alice');
    expect((await answers(asked)).status).toBe(200);
  });
});

describe('a wake of its person that failed', () => {
  test('stays what the page shows while others try in vain, and holds up the routine for its five minutes', async () => {
    await machine.fallAsleep('alice');
    await routine(30);
    // Bob looks at his board: his workspace cannot sleep.
    await world.shell('bob');
    await world.pass(25 * MINUTE);
    const page = await world.shell('alice');
    await machine.cannotStart('alice', 'memory_budget');
    await waitFor(() => told(page).at(-1) === 'asleep full');
    const before = told(page).length;
    await world.pass(3 * MINUTE);
    const asked = asks('carol', 2);
    await machine.nextJob('start', 'alice');
    expect(await sleepOf()).toMatchObject({ state: 'waking', failed: 'full' });
    await machine.cannotStart('alice', 'memory_budget');
    expect((await asked).status).toBe(503);
    expect(await sleepOf()).toMatchObject({ state: 'asleep', failed: 'full' });
    expect(new Set(told(page).slice(before))).toEqual(new Set(['waking full', 'asleep full']));
    // Its time is four minutes after her own try, which was not the last one.
    await machine.passes(MINUTE);
    await world.settled();
    expect(starts()).toBe(2);
    await machine.passes(MINUTE + 1000);
    await waitFor(() => starts() === 3);
  });

  test('is over when others wake it', async () => {
    await machine.fallAsleep('alice');
    await world.shell('bob');
    const page = await world.shell('alice');
    await machine.cannotStart('alice', 'memory_budget');
    await waitFor(() => told(page).at(-1) === 'asleep full');
    await closes(world, page);
    const asked = asks('carol', 2);
    await machine.wake('alice');
    expect((await answers(asked)).status).toBe(200);
    expect(await sleepOf()).toMatchObject({ state: 'awake', failed: null });
  });
});
