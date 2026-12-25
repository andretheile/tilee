// Refreshes of a workspace that sleeps: a script that also runs while nobody looks has it woken when its time
// has come, and a refresh window when it opens, which keeps it awake until it is over. In the account's own
// time zone: refresh-zones.test.ts.

import { afterEach, expect, test } from 'vitest';
import { boardFiles } from '../support/board.ts';
import { triggers } from '../support/connector-world.ts';
import { upload } from '../support/database-world.ts';
import { Machine } from '../support/machine.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, type World } from '../support/world.ts';

afterEach(closeWorlds);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const WINDOW = { from: '05:00', until: '10:00', every: '5m' };

let world: World;
let machine: Machine;

/** Alice's workspace, on a server whose clock stands at this time. */
async function setUp(at: string): Promise<void> {
  world = await Machine.world({ at });
  await world.addUser('alice');
  machine = await Machine.connect(world, 'alice');
}

/** Her board gets a tile for each of these refreshes. */
const has = (refreshes: Record<string, object>) =>
  upload(world, 'alice', boardFiles(Object.fromEntries(Object.entries(refreshes).flatMap(([tile, { runsAt, ...refresh }]: [string, { runsAt?: string }]) => [
    [`widgets/${tile}/index.html`, '<!doctype html><p>'],
    [`widgets/${tile}/widget.json`, JSON.stringify({ version: 1, title: tile, runsAt, refresh: { command: './refresh.mjs', every: '6h', ...refresh } })],
  ]))));

/** The runner says how the scripts did, all well, and when they run next. */
async function reports(statuses: Record<string, { nextRun?: string; windowEnded?: string }>): Promise<void> {
  const widgets = Object.fromEntries(Object.entries(statuses).map(([tile, status]) => [tile, { ok: true, lastRun: null, message: '', ...status }]));
  const { status, text } = await world.api('PUT', '/api/workspace/refresh-status', { token: 'alice', body: { widgets } });
  expect(status, text).toBe(200);
}

/** How often the server has had it started, by its own list: its machine hears of a job a moment later. */
const starts = async () => ((await world.admin('jobs')).match(/ start +alice /g) ?? []).length;

/** Whether the server has the workspace woken when it looks at this time. */
async function wakesAt(at: string): Promise<boolean> {
  const before = await starts();
  await world.setClock(at);
  await world.round('sleep');
  await world.settled();
  return (await starts()) > before;
}

/** How often its runner was asked whether it can stop. */
const asked = () => triggers(machine.stream('alice'), 'sleep').length;

test('a script wakes its workspace when it runs next, though not before that slept an hour', async () => {
  await setUp('2026-12-14T08:00:00.000Z');
  await has({ steps: { whileAsleep: true }, other: {} });
  await reports({ steps: { nextRun: '2026-12-14T11:00:00.000Z' }, other: { nextRun: '2026-12-14T09:00:00.000Z' } });
  await machine.fallAsleep('alice');
  expect(await wakesAt('2026-12-14T10:59:00.000Z')).toBe(false);
  expect(await wakesAt('2026-12-14T11:00:00.000Z')).toBe(true);
  await machine.wake('alice');
  expect(await world.admin('workspaces')).toMatch(/^alice +awake .* woke for scheduled-refresh at /m);
  await reports({ steps: { nextRun: '2026-12-14T11:15:00.000Z' } });
  // It is not needed for anything else, so it is asked at once whether it can stop.
  await world.round('sleep');
  const question = await waitFor(() => triggers(machine.stream('alice'), 'sleep')[0]);
  expect(await world.answer('alice', question.id, true)).toBe(200);
  await machine.carryOut('stop', 'alice', () => machine.runnerDown('alice'));
  const slept = await world.now();
  expect(await wakesAt(new Date(slept + HOUR - MINUTE).toISOString())).toBe(false);
  expect(await wakesAt(new Date(slept + HOUR).toISOString())).toBe(true);
  await machine.disconnect();
});

test('no other script does, and none that runs at a connector', async () => {
  await setUp('2026-12-14T08:00:00.000Z');
  await has({ often: { every: '15m' }, away: { whileAsleep: true, window: WINDOW, runsAt: 'mac' } });
  await reports({ often: { nextRun: '2026-12-14T08:15:00.000Z' } });
  await machine.fallAsleep('alice');
  expect(await wakesAt('2026-12-15T06:00:00.000Z')).toBe(false);
  await machine.disconnect();
});

test('a board that is stored while it sleeps counts from then on, and also after the server started anew', async () => {
  await setUp('2026-12-14T08:00:00.000Z');
  await has({ steps: {} });
  await reports({ steps: { nextRun: '2026-12-14T08:15:00.000Z' } });
  await machine.fallAsleep('alice');
  expect(await wakesAt('2026-12-14T12:00:00.000Z')).toBe(false);
  await has({ steps: { whileAsleep: true } });
  await has({ steps: {} });
  expect(await wakesAt('2026-12-14T14:00:00.000Z')).toBe(false);

  await has({ steps: { whileAsleep: true } });
  await machine.disconnect();
  await world.restart();
  machine = await Machine.connect(world);
  await machine.has([{ handle: 'alice', running: false }]);
  await world.round('sleep');
  await machine.nextJob('start', 'alice');
  await machine.disconnect();
});

test('a window wakes it when it opens, and keeps it awake until its script ended it', async () => {
  await setUp('2026-12-14T04:15:00.000Z');
  await has({ night: { window: WINDOW } });
  await reports({ night: {} });
  await machine.fallAsleep('alice');
  expect(await wakesAt('2026-12-14T04:59:30.000Z')).toBe(false);
  expect(await wakesAt('2026-12-14T05:00:15.000Z')).toBe(true);
  await machine.wake('alice');
  // Nothing else goes on for an hour and a half.
  for (const at of ['05:30', '06:00', '06:35']) expect(await wakesAt(`2026-12-14T${at}:00.000Z`)).toBe(false);
  expect(asked()).toBe(0);

  await world.setClock('2026-12-14T06:40:00.000Z');
  await reports({ night: { windowEnded: '2026-12-14T06:40:00.000Z' } });
  await world.round('sleep');
  await waitFor(() => asked() === 1);
  await machine.disconnect();
});

test('after its hours it sleeps, until the window of the next day', async () => {
  await setUp('2026-12-14T08:00:00.000Z');
  await has({ night: { window: WINDOW } });
  await world.round('sleep');
  expect(await wakesAt('2026-12-14T09:59:00.000Z')).toBe(false);
  expect(asked()).toBe(0);
  await world.setClock('2026-12-14T10:00:30.000Z');
  await machine.fallAsleep('alice');
  // One that was ended yesterday counts for nothing today.
  await reports({ night: { windowEnded: '2026-12-14T09:58:00.000Z' } });
  expect(await wakesAt('2026-12-15T04:59:00.000Z')).toBe(false);
  expect(await wakesAt('2026-12-15T05:00:00.000Z')).toBe(true);
  await machine.disconnect();
});

test('windows have bounds: six hours, a look every 5 to 15 minutes, eight hours a day for all tiles together', async () => {
  await setUp('2026-12-14T08:00:00.000Z');
  const between = (from: string, until: string, every = '5m') => ({ window: { from, until, every } });
  await has({
    'a-one': between('04:00', '09:00'),
    // With the first, seven hours.
    'b-two': between('08:00', '11:00', '10m'),
    'c-three': between('12:00', '13:30'),
    'd-long': between('05:00', '12:00'),
    'e-often': between('05:00', '06:00', '2m'),
  });
  const { problems } = (await world.api('GET', '/api/check', { as: 'alice' })).body;
  expect(problems.filter(({ level }: { level: string }) => level === 'error')).toEqual(
    Object.entries({
      'd-long': '"refresh.window" is 7 hours long; a window is at most 6 hours',
      'e-often': '"refresh.window.every" is a number of minutes from "5m" to "15m"',
      'c-three': 'cover at most 8 hours of the day together, and those of "a-one", "b-two" cover 7 hours',
    }).map(([tile, message]) => expect.objectContaining({ file: `widgets/${tile}/widget.json`, message: expect.stringContaining(message) })),
  );
  const { widgets } = (await world.api('GET', '/api/board', { as: 'alice' })).body;
  expect([widgets['b-two'], widgets['c-three']].map(({ manifest }) => manifest.refresh.window)).toEqual([{ from: '08:00', until: '11:00', every: '10m' }, undefined]);
  await machine.disconnect();
});
