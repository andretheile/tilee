// Tiles that somebody takes along of a page account that they look after, and those of an account that is deleted meanwhile.

import { afterEach, expect, test } from 'vitest';
import { publish } from '../support/board.ts';
import { createDeletingWorld, deletesOwn, gone } from '../support/deletions.ts';
import { file, filesBody, Giver, large, takeAlong, tryAlong, unpacked } from '../support/export-world.ts';
import { closeWorlds, createWorld } from '../support/world.ts';

afterEach(closeWorlds);

test('of a page account it is that account\'s board, and counts as its manager\'s', async () => {
  const world = await createWorld();
  await world.addUser('alice');
  await publish(world, 'alice');
  expect((await world.api('POST', '/api/page-accounts', { as: 'alice', body: { handle: 'club', name: 'The Club' } })).status).toBeLessThan(300);
  await publish(world, 'club');
  for (let i = 0; i < 3; i++) expect((await unpacked(await takeAlong(world, 'alice', 'hub'))).top).toMatch(/^alice-tiles-/);
  expect((await world.api('POST', '/api/session/act-as', { as: 'alice', body: { handle: 'club' } })).status).toBe(200);
  const { res } = await (await Giver.of(world, 'club')).answers(filesBody([file('widgets/todo/index.html', 'of the club')]), 'alice');
  const { top, files, readme } = await unpacked(res);
  expect(top).toMatch(/^club-tiles-/);
  expect(files.get('widgets/todo/index.html')!.text).toBe('of the club');
  expect(readme).toContain('The tiles of @club on ');
  for (let i = 0; i < 2; i++) expect((await unpacked(await takeAlong(world, 'alice', 'hub'))).top).toBe(top);
  expect((await tryAlong(world, 'alice', 'hub')).status).toBe(429);
});

test('it is named after the day where its person is', async () => {
  const world = await createWorld({ at: '2026-12-24T23:30:00Z' });
  await world.addUser('alice');
  await publish(world, 'alice');
  expect((await unpacked(await takeAlong(world, 'alice', 'hub'))).top).toBe('alice-tiles-2026-12-24');
  expect((await world.api('PUT', '/api/me', { as: 'alice', body: { timezone: 'Europe/Berlin' } })).status).toBe(200);
  const { top, readme } = await unpacked(await takeAlong(world, 'alice', 'hub'));
  expect([top, readme.split('\n')[0]!.endsWith(', 2026-12-25')]).toEqual(['alice-tiles-2026-12-25', true]);
});

test('an account that is deleted has none any more, whether its workspace is asked or it is on its way', async () => {
  const world = await createDeletingWorld();
  await world.person('alice');
  await world.person('bob');
  const alice = await Giver.of(world, 'alice');
  const waits = tryAlong(world, 'alice');
  const id = await alice.asked();
  const { res } = await (await Giver.of(world, 'bob')).answers(large());
  const began = Date.now();
  for (const handle of ['alice', 'bob']) expect((await deletesOwn(world, handle)).status).toBe(202);
  expect((await waits).status).toBe(401);
  expect(Date.now() - began).toBeLessThan(5000);
  expect([401, 404]).toContain((await alice.gives(id, filesBody([]))).status);
  await expect(res.arrayBuffer()).rejects.toThrow();
  await gone(world, 'alice', 'bob');
});
