// What a tile on a person's page asks the database, for whoever comes there, and what others see of its
// queries. Who else may have a tile's questions answered is in queries-visitors.test.ts.

import { afterEach, expect, test } from 'vitest';
import { Database, QUERIES, refusal, ROWS, runsFiles, upload } from '../support/database-world.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

afterEach(closeWorlds);

/** Alice's page, with her tile "runs". */
async function withPage(world: World) {
  for (const handle of ['alice', 'bob']) await world.addUser(handle);
  const database = await Database.of(world, 'alice');
  await upload(world, 'alice', runsFiles({ ...QUERIES, draftonly: { sql: 'select 1 as one' } }), ['draft']);
  const as = 'alice';
  const family = (await world.api('POST', '/api/lists', { as, body: { name: 'Family' } })).body.id as string;
  const shows = async (enabled: boolean) => expect((await world.api('PUT', '/api/me/page', { as, body: { enabled } })).status).toBe(200);
  const isOnPage = async (page: boolean) => expect((await world.api('PUT', '/api/shares/runs', { as, body: { lists: [], instance: false, page } })).status).toBe(200);
  await shows(true);
  await isOnPage(true);
  return { database, family, shows, isOnPage };
}

test('a tile on a page asks for whoever comes there, as long as it is on it', async () => {
  const world = await createWorld({ at: '2026-11-27T10:00:00.000Z' });
  const { database, family, shows, isOnPage } = await withPage(world);
  const onPage = (query: string, params: unknown[] = [], as?: string, looksAs?: string) => world.api('POST', `/api/pages/alice/queries/runs/${query}${looksAs ? `?as=${looksAs}` : ''}`, { as, body: { params } });
  expect((await database.answers(() => onPage('weeks', ['2026-11-01']))).body).toMatchObject({ rows: ROWS.rows, stale: false });
  for (const [as, looksAs] of [['bob'], ['alice'], ['alice', 'signed-in'], ['alice', `list:${family}`]]) expect((await onPage('weeks', ['2026-11-01'], as, looksAs)).status, `${as} ${looksAs}`).toBe(200);
  expect(refusal(await onPage('weeks', ['2026-11-01'], 'alice', 'list:none'))).toEqual([404, 'not_found']);
  expect(refusal(await onPage('draftonly'))).toEqual([404, 'unknown_query']);
  expect(refusal(await database.answersAfter(() => onPage('one', [7]), () => isOnPage(false)))).toEqual([404, 'not_found']);
  expect(refusal(await onPage('one', [7]))).toEqual([404, 'not_found']);
  await isOnPage(true);
  expect(refusal(await database.answersAfter(() => onPage('one', [8]), () => shows(false)))).toEqual([404, 'not_found']);
  expect(refusal(await world.api('POST', '/api/pages/nobody/queries/runs/all', { body: {} }))).toEqual([404, 'not_found']);
});

test('whoever a tile is shared with sees nothing of its queries', async () => {
  const world = await createWorld();
  for (const handle of ['alice', 'bob']) await world.addUser(handle);
  await upload(world, 'alice', runsFiles());
  expect((await world.api('PUT', '/api/shares/runs', { as: 'alice', body: { lists: [], instance: 'view', page: false } })).status).toBe(200);
  const { widgets } = (await world.api('GET', '/api/shared', { as: 'bob' })).body;
  expect(widgets.map((tile: { name: string }) => tile.name)).toEqual(['runs']);
  expect(JSON.stringify(widgets)).not.toMatch(/queries|weekly/);
});
