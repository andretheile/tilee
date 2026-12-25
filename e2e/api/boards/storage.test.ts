// The room that the contents of a person's tiles take: how much there is of it, and what gives it back.

import { afterEach, expect, it } from 'vitest';
import { boardFiles, boardOf, publish } from '../support/board.ts';
import { closeWorlds, createWorld } from '../support/world.ts';

afterEach(closeWorlds);

const DAY = 24 * 60 * 60_000;
/** A board with these tiles and nothing else. */
function boardOnly(...tiles: string[]): Record<string, string> {
  const of = (name: string) => [[`widgets/${name}/index.html`, '<p>x</p>'], [`widgets/${name}/widget.json`, JSON.stringify({ version: 1, title: name })]];
  return { 'board.json': JSON.stringify({ version: 1, title: 'B', pinned: [] }), 'theme.json': boardFiles()['theme.json']!, ...Object.fromEntries(tiles.flatMap(of)) };
}

it('what a tile kept is gone a week after it left both the draft and the published board, and stays when it came back before', async () => {
  const world = await createWorld({ at: '2026-11-26T08:00:00.000Z' });
  await world.addUsers('alice');
  await publish(world, 'alice', boardOnly('gone', 'public', 'back'));
  const kept = async (tile: string) => (await world.api('GET', `/api/data/${tile}`, { token: 'alice' })).body.data;
  for (const tile of ['gone', 'public', 'back']) expect((await world.api('PUT', `/api/data/${tile}`, { token: 'alice', body: { of: tile } })).status).toBe(200);
  await boardOf(world, 'alice', boardOnly());
  await boardOf(world, 'alice', boardOnly('public'), 'published');
  await world.pass(6 * DAY);
  await boardOf(world, 'alice', boardOnly('back'));
  await world.pass(DAY + 1000);
  await boardOf(world, 'alice', boardOnly('back'));
  // All three are on the board again, and one of them is new.
  await boardOf(world, 'alice', boardOnly('gone', 'public', 'back'));
  expect([await kept('gone'), await kept('public'), await kept('back')]).toEqual([null, { of: 'public' }, { of: 'back' }]);
});

it('has an end: a write beyond it is refused and says what to do, whoever writes, and one that makes room is not', async () => {
  const world = await createWorld({ env: { DATA_LIMIT_MB: '2' } });
  await world.addUsers('alice');
  await publish(world, 'alice', boardOnly('one', 'two', 'three'));
  const address = (await world.api('POST', '/api/widgets/three/push-address', { as: 'alice' })).body.url as string;
  const large = { text: 'x'.repeat(900_000) };
  const writes = (tile: string, body: unknown) => world.api('PUT', `/api/data/${tile}`, { token: 'alice', body });
  const pushes = (body: unknown) => world.api('POST', new URL(address).pathname, { noOrigin: true, body });
  for (const tile of ['one', 'two']) expect((await writes(tile, large)).status).toBe(200);
  const full = await writes('three', large);
  expect([full.status, full.body.error]).toEqual([413, { code: 'storage_full', message: expect.stringMatching(/\b2 MB\b.*remove widgets you no longer use/i) }]);
  const pushed = await pushes(large);
  expect([pushed.status, pushed.body.error.code]).toEqual([413, 'storage_full']);
  const storage = async () => (await world.api('GET', '/api/me/storage', { as: 'alice' })).body;
  const before = await storage();
  expect(before).toEqual({ used: expect.any(Number), limit: 2 * 1024 * 1024, workspace: null });
  expect(before.used).toBeGreaterThan(1_800_000);
  expect((await writes('one', { small: true })).status).toBe(200);
  expect((await storage()).used).toBeLessThan(before.used - 800_000);
  expect((await pushes(large)).status).toBe(204);
});
