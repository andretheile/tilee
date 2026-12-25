// A refresh window is open by the clock on the account's wall, also when that is set to another place while
// its workspace sleeps.

import { afterEach, expect, test } from 'vitest';
import { boardFiles } from '../support/board.ts';
import { upload } from '../support/database-world.ts';
import { Machine } from '../support/machine.ts';
import { closeWorlds } from '../support/world.ts';

afterEach(closeWorlds);

test('a window opens in the time zone that the account has now', async () => {
  const world = await Machine.world({ at: '2026-12-14T00:00:00.000Z' });
  await world.addUser('alice');
  const machine = await Machine.connect(world, 'alice');
  const livesIn = async (timezone: string) => expect((await world.api('PUT', '/api/me', { as: 'alice', body: { timezone } })).status).toBe(200);
  await livesIn('Europe/Berlin');
  const refresh = { command: './refresh.mjs', every: '6h', window: { from: '05:00', until: '10:00', every: '5m' } };
  await upload(world, 'alice', boardFiles({ 'widgets/night/index.html': '<!doctype html><p>', 'widgets/night/widget.json': JSON.stringify({ version: 1, title: 'Night', refresh }) }));
  await machine.fallAsleep('alice');
  await world.setClock('2026-12-14T03:15:00.000Z');
  await world.round('sleep');
  await world.settled();
  expect(machine.jobs('start', 'alice')).toEqual([]);
  // Five has struck a quarter of an hour ago there.
  await livesIn('Europe/Helsinki');
  await world.round('sleep');
  await machine.nextJob('start', 'alice');
  await machine.disconnect();
});
