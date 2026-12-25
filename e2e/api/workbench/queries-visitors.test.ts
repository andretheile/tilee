// What a tile asks the database for somebody it is shared with, or by a public link (for those on a page see
// queries-page.test.ts): what they see of the tile decides, before the workspace is asked and again when its answer is there. They ask the
// published tile alone, less often than its owner, and learn nothing of why something fails.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { Database, QUERIES, refusal, ROWS, runsFiles, upload } from '../support/database-world.ts';
import { closeWorlds, createWorld, type Answer, type World } from '../support/world.ts';

let world: World;
let database: Database;
let family: string;

beforeEach(async () => {
  world = await createWorld({ at: '2026-11-27T10:00:00.000Z', waits: { query: 1500 }, env: { DATA_LIMIT_MB: '1' } });
  for (const handle of ['alice', 'bob', 'carol']) await world.addUser(handle);
  database = await Database.of(world, 'alice');
  await upload(world, 'alice', runsFiles({ ...QUERIES, draftonly: { sql: 'select 1 as one' } }), ['draft']);
  family = (await world.api('POST', '/api/lists', { as: 'alice', body: { name: 'Family' } })).body.id;
  expect((await world.api('PUT', `/api/lists/${family}/members/bob`, { as: 'alice' })).status).toBe(200);
  await shares([{ id: family, access: 'view' }]);
});
afterEach(closeWorlds);

async function shares(lists: { id: string; access: 'view' }[]): Promise<void> {
  expect((await world.api('PUT', '/api/shares/runs', { as: 'alice', body: { lists, instance: false, page: false } })).status).toBe(200);
}
const shared = (as: string, query: string, params: unknown[] = [], tile = 'runs') => world.api('POST', `/api/shared/alice/${tile}/queries/${query}`, { as, body: { params } });
async function link(): Promise<(query: string, params?: unknown[]) => Promise<Answer<any>>> {
  const token = ((await world.api('POST', '/api/shares/runs/public-link', { as: 'alice' })).body.url as string).split('/p/')[1]!;
  return (query, params = []) => world.api('POST', `/api/public/${token}/queries/${query}`, { body: { params } });
}
describe('a visitor asks', () => {
  test('when the tile is shared with them, and as long as it is', async () => {
    for (const [as, tile] of [['carol', 'runs'], ['bob', 'other'], ['bob', 'nothing'], ['bob', 'No tile']] as const) {
      const refused = await shared(as, 'all', [], tile);
      expect([...refusal(refused), refused.body.error.message], `${as} ${tile}`).toEqual([404, 'not_found', 'this widget is not shared with you']);
    }
    expect(refusal(await shared('bob', 'draftonly'))).toEqual([404, 'unknown_query']);
    expect(refusal(await shared('bob', 'weeks', ['no date']))).toEqual([400, 'invalid_params']);
    expect(database.asked()).toEqual([]);
    const { status, body } = await database.answers(() => shared('bob', 'all'));
    expect([status, body]).toEqual([200, { ...ROWS, asOf: '2026-11-27T10:00:00.000Z', stale: false }]);

    const late = await database.answersAfter(() => shared('bob', 'weeks', ['2026-01-01']), () => shares([]));
    expect(refusal(late)).toEqual([404, 'not_found']);
    expect(late.text).not.toContain('51');
    expect((await shared('bob', 'weeks', ['2026-01-01'])).status).toBe(404);
  });

  test('by a public link, for its one tile, until it is revoked or the tile goes', async () => {
    const byLink = await link();
    expect((await database.answers(() => byLink('one', [70]))).status).toBe(200);
    expect(refusal(await byLink('wellness'))).toEqual([404, 'unknown_query']);
    expect(refusal(await database.answersAfter(() => byLink('one', [8]), () => world.api('DELETE', '/api/shares/runs/public-link', { as: 'alice' })))).toEqual([404, 'not_found']);
    const gone = await byLink('one', [70]);
    expect([...refusal(gone), gone.body.error.message]).toEqual([404, 'not_found', 'this link does not work: it may have been revoked']);

    const another = await link();
    const { 'widgets/runs/index.html': _, 'widgets/runs/widget.json': __, ...without } = runsFiles();
    expect(refusal(await database.answersAfter(() => another('one', [9]), () => upload(world, 'alice', without, ['published'])))).toEqual([404, 'not_found']);
  });

  test('and hears that a query failed, and not why', async () => {
    const message = 'column "kmh" does not exist';
    const failed = await database.answers(() => shared('bob', 'all'), { error: { code: 'sql_error', message } });
    expect(refusal(failed)).toEqual([502, 'query_failed']);
    expect(failed.text).not.toContain('kmh');
    // How the workspace is set up is the owner's business too.
    await world.separateUsers('alice', false);
    expect((await shared('bob', 'one', [1])).body.error).toEqual({ code: 'no_database', message: "this widget's workspace has no database for widgets" });
  });

  test('and gets the last answer while the workspace is away', async () => {
    const { asOf } = (await database.answers(() => database.own('weeks', ['2026-11-01']))).body;
    await database.leaves();
    await world.pass(60_000);
    expect((await shared('bob', 'weeks', ['2026-11-01'])).body).toMatchObject({ rows: ROWS.rows, stale: true, asOf });
  });
});

describe('visitors do not take what is the owner’s', () => {
  test('they have two of the four turns, and a line of their own', async () => {
    const byLink = await link();
    // One after the other: the order in which they are asked counts.
    const answers: ReturnType<typeof byLink>[] = [];
    for (const [i, asked] of [[0, 1], [1, 2]] as const) {
      answers.push(byLink('one', [i]));
      await expect.poll(() => database.asked().length).toBe(asked);
    }
    answers.push(byLink('one', [2]));
    for (const [i, asked] of [[100, 3], [101, 4]] as const) {
      answers.push(database.own('one', [i]));
      await expect.poll(() => database.asked().length).toBe(asked);
    }
    answers.push(database.own('one', [102]));
    // The two that wait are in their lines, which nothing shows from outside.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(database.asked().map((question) => question.params[0])).toEqual([0, 1, 100, 101]);
    // The owner's third gets the first turn that is free, before visitors who wait for longer.
    await database.answer(database.asked()[0].id);
    await expect.poll(() => database.asked().at(-1).params[0]).toBe(102);
    await database.answer(database.asked()[1].id);
    await expect.poll(() => database.asked().at(-1).params[0]).toBe(2);
    for (const { id } of database.asked().slice(2)) await database.answer(id);
    expect((await Promise.all(answers)).map((answer) => answer.status)).toEqual([200, 200, 200, 200, 200, 200]);
  });

  test('they ask a tile at most 60 times a minute, together, and the owner goes on', async () => {
    const byLink = await link();
    database.answersAll();
    const asks = async (from: number, to: number) => {
      const statuses: number[] = [];
      for (let i = from; i < to; i++) statuses.push((await byLink('one', [i])).status);
      return statuses;
    };
    expect(new Set(await asks(0, 60))).toEqual(new Set([200]));
    expect(refusal(await byLink('one', [60]))).toEqual([429, 'too_many_queries']);
    expect((await database.own('one', [12345])).status).toBe(200);
    await world.pass(61_000);
    expect(await asks(61, 62)).toEqual([200]);
  });

  test("their answers neither fill the owner's storage nor push the owner's own last answer out", async () => {
    const byLink = await link();
    const large = (marker: unknown) => ({ columns: [{ name: 'ts', type: 'text' }], rows: Array.from({ length: 4000 }, (_, i) => [`${marker}-${String(i).padStart(50, '0')}`]), more: false });
    database.answersAll(([marker]) => large(marker));
    expect((await database.own('one', [4242])).status).toBe(200);
    for (let i = 1; i <= 12; i++) {
      await world.pass(1000);
      expect((await byLink('one', [i])).status).toBe(200);
    }
    // Three times the room that she has for data went by.
    expect((await world.api('PUT', '/api/data/runs', { as: 'alice', body: { text: 'y'.repeat(200 * 1024) } })).status).toBe(200);
    await database.leaves();
    await world.pass(11_000);
    const { status, body } = await database.own('one', [4242]);
    expect([status, body.stale, body.rows[0][0].slice(0, 5)]).toEqual([200, true, '4242-']);
  });
});
