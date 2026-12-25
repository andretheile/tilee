// What a tile asks the database of its owner's workspace, for the owner. A tile's page names a query of its
// widget.json and gives values for it, and nothing else of what it sends reaches the workspace. For those a
// tile is shared with see queries-visitors.test.ts.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { Database, QUERIES, refusal, reportUsage, ROWS, runsFiles, separates, upload } from '../support/database-world.ts';
import type { CheckResponse } from '../support/types.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

/** An answer is given again so long, without asking the workspace. */
const FRESH = 10_000;

let world: World;
let database: Database;
const own = (...args: Parameters<Database['own']>) => database.own(...args);

beforeEach(async () => {
  world = await createWorld({ at: '2026-11-27T10:00:00.000Z', waits: { query: 1500 } });
  for (const handle of ['alice', 'bob']) await world.addUser(handle);
  database = await Database.of(world, 'alice');
});
afterEach(closeWorlds);

describe('what never reaches a workspace', () => {
  test('a statement, a query that the tile does not have, and values of another kind or number', async () => {
    for (const [query, params, status, code] of [
      ['nope', ['2026-01-01'], 404, 'unknown_query'],
      ['wellness', [], 404, 'unknown_query'],
      ['select%201', [], 404, 'unknown_query'],
      ['constructor', [], 404, 'unknown_query'],
      ['weeks', ['not a date'], 400, 'invalid_params'],
      ['weeks', ['2026-02-30'], 400, 'invalid_params'],
      ['weeks', [20261101], 400, 'invalid_params'],
      ['weeks', [{ toString: '2026-01-01' }], 400, 'invalid_params'],
      ['weeks', [['2026-01-01']], 400, 'invalid_params'],
      ['weeks', ['2026-01-01', '2026-02-01'], 400, 'invalid_params'],
      ['weeks', [], 400, 'invalid_params'],
      ['one', ['42'], 400, 'invalid_params'],
      ['one', [true], 400, 'invalid_params'],
      ['all', [1], 400, 'invalid_params'],
      ['all', Array.from({ length: 65 }, () => null), 400, 'invalid_params'],
    ] as const) expect(refusal(await own(query, [...params])), `${query} ${JSON.stringify(params)}`).toEqual([status, code]);
    const sends = (body: string) => world.api('POST', '/api/queries/runs/one', { as: 'alice', body });
    for (const body of ['{"params":[1],"sql":"delete from weekly"}', '{"params":"1"}', '[1]', '"1"']) expect(refusal(await sends(body)), body).toEqual([400, 'invalid_params']);
    for (const body of ['{"params":[1e400]}', '{"params":']) expect((await sends(body)).status, body).toBe(400);
    expect((await sends(JSON.stringify({ params: ['x'.repeat(17_000)] }))).status).toBe(413);
    expect(refusal(await own('all', [], { view: 'other' }))).toEqual([400, 'invalid_view']);
    expect(refusal(await world.api('POST', '/api/queries/No%20tile/all', { as: 'alice', body: {} }))).toEqual([400, 'invalid_widget_name']);
    expect(database.asked()).toEqual([]);
  });

  test('what is asked by nobody, from another site, or by a workspace for a tile of somebody else', async () => {
    const asks = (init: object) => world.api('POST', '/api/queries/runs/all', { body: {}, ...init });
    expect((await world.api('POST', '/api/shared/alice/runs/queries/all', { token: 'bob', body: {} })).status).toBe(403);
    expect(refusal(await asks({ token: 'bob' }))).toEqual([404, 'unknown_query']);
    expect((await asks({})).status).toBe(401);
    expect((await asks({ as: 'alice', noOrigin: true })).status).toBe(403);
    expect(database.asked()).toEqual([]);
  });

  test('a question to a workspace that has no database, with the reason', async () => {
    await upload(world, 'bob', runsFiles());
    const bobs = async () => (await world.api('POST', '/api/queries/runs/all', { as: 'bob', body: {} })).body.error;
    expect(await bobs()).toMatchObject({ code: 'no_database', message: expect.stringContaining('separate users') });
    await separates(world, 'bob');
    expect(await bobs()).toMatchObject({ code: 'no_database', message: expect.stringContaining('runner needs an update') });
    await reportUsage(world, 'bob');
    expect(await bobs()).toMatchObject({ code: 'workspace_offline' });
    // The administrator takes the mark away: whatever the runner says, there is none.
    await world.separateUsers('alice', false);
    expect((await own('all')).body.error).toMatchObject({ code: 'no_database', message: expect.stringContaining('separate users') });
    await world.workspace('bob', 'hub');
    expect(refusal(await world.api('POST', '/api/queries/todo/all', { as: 'bob', body: {} }))).toEqual([404, 'unknown_query']);
    expect(database.asked()).toEqual([]);
  });
});

describe('a question', () => {
  test('is the statement of the widget.json with its values, from the view that is looked at', async () => {
    await upload(world, 'alice', runsFiles({ ...QUERIES, draftonly: { sql: 'select 1 as one' } }), ['draft']);
    const { question, answer } = await database.waiting(() => own('weeks', ['2026-11-01']));
    expect(question).toEqual({ type: 'db-query', id: expect.any(String), sql: QUERIES.weeks.sql, params: ['2026-11-01'], limits: { ms: 5000, rows: 5000, bytes: 1024 * 1024 } });
    await database.answer(question.id);
    const { status, body } = await answer;
    expect([status, body]).toEqual([200, { ...ROWS, asOf: '2026-11-27T10:00:00.000Z', stale: false }]);
    // The draft is what is looked at when nothing else is said.
    expect((await database.answers(() => own('draftonly'))).status).toBe(200);
    expect(refusal(await own('draftonly', [], { view: 'published' }))).toEqual([404, 'unknown_query']);
  });

  // Its runner draws the tile for whoever builds it (`bin/board see`).
  test('is answered for the workspace itself as for its owner', async () => {
    const answer = await database.answers(() => own('weeks', ['2026-11-01'], { as: undefined, token: 'alice' }));
    expect([answer.status, answer.body.rows]).toEqual([200, ROWS.rows]);
  });

  test('without a body has no values', async () => {
    expect((await database.answers(() => world.api('POST', '/api/queries/runs/all', { as: 'alice' }))).status).toBe(200);
  });

  test('that is on its way is asked once, and its answer is given again for ten seconds', async () => {
    const { question, answer } = await database.waiting(() => own('weeks', ['2026-11-01']));
    const same = own('weeks', ['2026-11-01']);
    await expect.poll(() => database.asked().length).toBe(1);
    await database.answer(question.id);
    expect((await same).body).toEqual((await answer).body);
    await world.pass(FRESH - 1);
    expect((await own('weeks', ['2026-11-01'])).body.stale).toBe(false);
    expect(database.asked()).toHaveLength(1);
    await world.pass(2);
    await database.answers(() => own('weeks', ['2026-11-01']));
    expect(database.asked()).toHaveLength(2);
  });

  test('is asked again after a script wrote a tile, and not after the page did', async () => {
    const ask = () => own('weeks', ['2026-11-01']);
    await database.answers(ask);
    const writes = (init: object) => world.api('PUT', '/api/data/runs', { body: { at: Math.random() }, ...init });
    expect((await writes({ as: 'alice' })).status).toBe(200);
    await ask();
    expect(database.asked()).toHaveLength(1);
    // The script added a week, and wrote the tile to say so.
    expect((await writes({ token: 'alice' })).status).toBe(200);
    const more = { ...ROWS, rows: [...ROWS.rows, ['2026-11-30', 40]] };
    expect((await database.answers(ask, more)).body).toMatchObject({ rows: more.rows, stale: false });
    // Another account's script changes nothing here.
    await upload(world, 'bob', runsFiles());
    expect((await writes({ token: 'bob' })).status).toBe(200);
    expect((await ask()).body.rows).toEqual(more.rows);
    expect(database.asked()).toHaveLength(2);
  });

  test('is asked again once there is a database, which was not there before', async () => {
    const ask = () => own('weeks', ['2026-11-01']);
    const none = { columns: [], rows: [], more: false };
    await reportUsage(world, 'alice', { database: 0, databasePresent: false });
    expect((await database.answers(ask, none)).body).toMatchObject({ ...none, stale: false });
    await reportUsage(world, 'alice', { databasePresent: true });
    expect((await database.answers(ask)).body).toMatchObject(ROWS);
  });

  test('waits for its turn: four run at once, sixteen wait, and more are refused at once', async () => {
    const running = Array.from({ length: 4 }, (_, i) => own('one', [i]));
    await expect.poll(() => database.asked().length).toBe(4);
    const refused: unknown[] = [];
    const line = Array.from({ length: 18 }, async (_, i) => {
      const answer = await own('one', [100 + i]);
      if (answer.status !== 200) refused.push([answer.status, answer.body.error.code, Number(answer.headers.get('retry-after')) > 0]);
    });
    await expect.poll(() => refused).toEqual([[429, 'too_many_queries', true], [429, 'too_many_queries', true]]);
    expect(database.asked()).toHaveLength(4);
    database.answersAll();
    await Promise.all([...running, ...line]);
    expect(database.asked()).toHaveLength(20);
    expect(refused).toHaveLength(2);
  });
});

describe('the answer', () => {
  test('is taken for its own question, once, and from its own runner', async () => {
    await separates(world, 'bob');
    const { question, answer } = await database.waiting(() => own('weeks', ['2026-11-01']));
    const path = `/api/workspace/db-answers/${question.id}`;
    expect((await database.answer(question.id, ROWS, 'bob')).status).toBe(404);
    expect((await world.api('POST', path, { as: 'alice', body: ROWS })).status).toBe(403);
    expect((await database.answer('not-an-id')).status).toBe(404);
    expect((await database.answer(question.id)).status).toBe(200);
    expect((await answer).status).toBe(200);
    // A runner takes any other 404 here for a server that knows no databases.
    expect(refusal(await database.answer(question.id))).toEqual([404, 'unknown_query']);
  });

  test('of another form is refused, and the tile hears so at once', async () => {
    const columns = [{ name: 'a', type: 'json' }];
    for (const [i, wrong] of [
      { ...ROWS, rows: [[1]] },
      { columns: ROWS.columns, rows: ROWS.rows },
      { columns: [{ name: 'a' }], rows: [], more: false },
      { ...ROWS, extra: true },
      { error: { code: 'teapot', message: 'no' } },
      'rows',
      { columns, rows: [[JSON.parse('['.repeat(40) + ']'.repeat(40))]], more: false },
      { columns, rows: Array.from({ length: 5001 }, () => [1]), more: false },
    ].entries()) {
      const { question, answer } = await database.waiting(() => own('one', [i]));
      expect(refusal(await database.answer(question.id, wrong)), JSON.stringify(wrong).slice(0, 80)).toEqual([400, 'invalid_body']);
      expect(refusal(await answer)).toEqual([502, 'bad_answer']);
    }
  });

  test('that is too large is refused, and the tile hears so at once', async () => {
    const { question, answer } = await database.waiting(() => own('one', [999]));
    const huge = { columns: [{ name: 'a', type: 'text' }], rows: Array.from({ length: 2000 }, () => ['x'.repeat(1000)]), more: false };
    expect((await database.answer(question.id, huge)).status).toBe(413);
    expect(refusal(await answer)).toEqual([413, 'too_large']);
  });

  test('that does not come ends the question, and is not taken any more', async () => {
    const { question, answer } = await database.waiting(() => own('one', [1]));
    expect(refusal(await answer)).toEqual([504, 'no_answer']);
    expect(refusal(await database.answer(question.id))).toEqual([404, 'unknown_query']);
    // Nothing of it holds up the next ones.
    database.answersAll();
    expect((await Promise.all([2, 3, 4, 5].map((i) => own('one', [i])))).map((next) => next.status)).toEqual([200, 200, 200, 200]);
  });

  test('of a query that the database refused says why, also to whoever builds the tile, until it works', async () => {
    const message = 'column "kmh" does not exist';
    const check = async () => (await world.api<CheckResponse>('GET', '/api/check', { token: 'alice' })).body;
    const failed = await database.answers(() => own('all'), { error: { code: 'sql_error', message } });
    expect([failed.status, failed.body.error]).toEqual([400, { code: 'sql_error', message }]);
    expect(await check()).toMatchObject({ ok: false, runtimeErrors: [{ widget: 'runs', message: `Query “all” failed: ${message}` }] });
    expect((await database.answers(() => own('all'))).status).toBe(200);
    expect((await check()).runtimeErrors).toEqual([]);
    for (const [code, status] of [['timeout', 504], ['too_large', 413], ['unavailable', 503]] as const) {
      expect(refusal(await database.answers(() => own('one', [status]), { error: { code, message: '' } }))).toEqual([status, code]);
    }
  });
});

describe('the last answer', () => {
  const marker = 'kept-row-marker-1729';
  const note = { columns: [{ name: 'note', type: 'text' }], rows: [[marker]], more: false };
  const ask = () => own('weeks', ['2026-11-01']);

  test('is given while the workspace gives none, and says how old it is', async () => {
    const { asOf } = (await database.answers(ask, note)).body;
    await world.pass(60_000);
    const { question, answer } = await database.waiting(ask);
    expect(question.sql).toBe(QUERIES.weeks.sql);
    expect((await answer).body).toEqual({ ...note, stale: true, asOf });
    await database.leaves();
    expect((await ask()).body).toEqual({ ...note, stale: true, asOf });
    // For other values there is none.
    expect(refusal(await own('weeks', ['2026-01-01']))).toEqual([503, 'workspace_offline']);
    expect(world.log.join('\n')).not.toContain(marker);
  });

  test('is not given in the place of what the database says now', async () => {
    await database.answers(ask, note);
    await world.pass(FRESH + 1);
    expect(refusal(await database.answers(ask, { error: { code: 'sql_error', message: 'no such table' } }))).toEqual([400, 'sql_error']);
  });

  test('goes with its query, when that is on neither view any more', async () => {
    await database.answers(ask, note);
    await database.leaves();
    const other = runsFiles({ ...QUERIES, weeks: { sql: 'select week, km, runs from weekly where week >= $1', params: ['date'] } });
    await upload(world, 'alice', other, ['draft']);
    expect(refusal(await ask())).toEqual([503, 'workspace_offline']);
    expect((await own('weeks', ['2026-11-01'], { view: 'published' })).body).toMatchObject({ stale: true, rows: [[marker]] });
    await upload(world, 'alice', other, ['published']);
    await world.settled();
    // Not even when the query comes back.
    await upload(world, 'alice', runsFiles());
    expect(refusal(await ask())).toEqual([503, 'workspace_offline']);
  });
});
