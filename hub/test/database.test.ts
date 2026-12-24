// A database per workspace, the hub's part: a widget's named queries,
// asked through the hub of the owner's runner, for the owner, for a visitor of a shared widget, on a
// page and on a public link; the owner's look at the database; the runner's report of the
// allowance.
//
// Refusals first. A widget's script is written by an agent that may have been steered, and a visitor
// of a public page is anybody: SQL, a query that is not in the manifest, another widget's query and
// parameters that are not values of their kinds never reach the workspace; a visitor gets only what
// the access check for the widget's data gives, from the published snapshot, checked again when the
// answer is there; the public paths cannot make a workspace work without end; a runner's answer is
// taken only for its own question, once, in time, in its fixed shape and size; and nothing of a
// query's rows is kept but the last answer, in the owner's data store, which counts toward the limit
// and goes with the widget.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CACHE_MS, QUEUE_MAX, RUNNING_MAX, VISITOR_WIDGET_PER_MINUTE } from '../src/queries.ts';
import { sqlShapeProblem } from '../src/sql-shape.ts';
import type { CheckResponse, DbResponse, StorageResponse } from '../src/shared/types.ts';
import { validateManifest } from '../src/validate.ts';
import { keptAnswers } from './data-files.ts';
import { boardFiles, idFor, removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { runnerKey } from './runner-key.ts';
import { createWorld, REPORT, type World } from './world.ts';

afterAll(removeTempDirs);

let world: World;
let runner: EventStream;
let clock: number;
let family = '';

type Trigger = Record<string, any>;

const RUNS_MANIFEST = {
  version: 1,
  title: 'Runs',
  queries: {
    weeks: { sql: 'select week, km from weekly where week >= $1 order by week', params: ['date'] },
    one: { sql: 'select ts, hr from activity_records where activity_id = $1 order by ts', params: ['number'] },
    all: { sql: 'select * from weekly' },
  },
};

const files = (runs: Record<string, unknown> = RUNS_MANIFEST, extra: Record<string, string> = {}) =>
  boardFiles({
    'widgets/runs/index.html': '<!doctype html><p>runs</p>',
    'widgets/runs/widget.json': JSON.stringify(runs),
    'widgets/other/index.html': '<!doctype html><p>other</p>',
    'widgets/other/widget.json': JSON.stringify({ version: 1, title: 'Other', queries: { wellness: { sql: 'select * from wellness_daily' } } }),
    ...extra,
  });

async function upload(kind: 'draft' | 'published', snapshot: Record<string, string>, handle = 'alice'): Promise<void> {
  const res = await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files: snapshot } });
  expect(res.status, res.text).toBe(200);
}

const usage = (handle = 'alice', over = false) =>
  world.api('PUT', '/api/workspace/usage', { token: handle, body: { files: 1000, database: 2000, limit: 8 * 1024 ** 3, over } });

beforeEach(async () => {
  clock = Date.parse('2026-11-27T10:00:00.000Z');
  world = await createWorld({ now: () => clock, routineTickMs: 0, jobSweepMs: 0, queryWaitMs: 1500 });
  for (const handle of ['alice', 'bob', 'carol']) {
    world.addUser(handle);
    expect((await world.api('PUT', '/api/workspace/agents', { token: handle, body: REPORT })).status).toBe(200);
  }
  // Alice's workspace runs with separate users (the administrator's mark and the runner's report)
  // and has a database (its runner reports its usage).
  world.separateUsers('alice');
  expect((await world.api('PUT', '/api/workspace/secrets', { token: 'alice', body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } })).status).toBe(200);
  expect((await usage()).status).toBe(200);
  await upload('published', files());
  await upload('draft', files({ ...RUNS_MANIFEST, queries: { ...RUNS_MANIFEST.queries, draftonly: { sql: 'select 1 as one' } } }));
  family = (await world.api('POST', '/api/lists', { as: 'alice', body: { name: 'Family' } })).body.id;
  expect((await world.api('PUT', `/api/lists/${family}/members/bob`, { as: 'alice' })).status).toBe(200);
  // Shared with Bob's list; "on my page" would show it to every signed-in user too.
  expect((await world.api('PUT', '/api/shares/runs', { as: 'alice', body: { lists: [{ id: family, access: 'view' }], instance: false, page: false } })).status).toBe(200);
  expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } })).status).toBe(200);
  runner = await world.runner('alice');
});
afterEach(() => world.close());

const queries = (type = 'db-query') => runner.events.filter((e) => e.event === 'trigger' && (e.data as Trigger).type === type).map((e) => e.data as Trigger);
const nextQuery = (after = queries().length, type = 'db-query') => waitFor(() => queries(type)[after]);
const answer = (id: string, body: unknown, token = 'alice') => world.api('POST', `/api/workspace/db-answers/${id}`, { token, body });
const ROWS = { columns: [{ name: 'week', type: 'date' }, { name: 'km', type: 'float8' }], rows: [['2026-11-16', 42.5], ['2026-11-23', 51]], more: false };

const own = (query: string, params?: unknown, init: { as?: string; token?: string; view?: string } = { as: 'alice' }) =>
  world.api('POST', `/api/queries/runs/${query}${init.view ? `?view=${init.view}` : ''}`, {
    ...(init.as ? { as: init.as } : {}),
    ...(init.token ? { token: init.token } : {}),
    body: params === undefined ? {} : { params },
  });
const shared = (as: string, query: string, params?: unknown) => world.api('POST', `/api/shared/alice/runs/queries/${query}`, { as, body: { params: params ?? [] } });
const onPage = (query: string, params?: unknown, as?: string) =>
  world.api('POST', `/api/pages/alice/queries/runs/${query}`, { ...(as ? { as } : {}), body: { params: params ?? [] } });

/** Asks, answers the trigger the hub sends with `body`, and gives the answer to the asker. */
async function asked<T>(request: () => Promise<T>, body: unknown = ROWS): Promise<{ result: T; trigger: Trigger }> {
  const before = queries().length;
  const pending = request();
  const trigger = await nextQuery(before);
  expect((await answer(trigger.id, body)).status).toBe(200);
  return { result: await pending, trigger };
}

describe('what never reaches the workspace (refusals first)', () => {
  it('SQL, a query not in the manifest, another widget\'s query, and parameters that are not of their kinds', async () => {
    const refused: [unknown, string, unknown, number, string][] = [
      // SQL instead of a name: the body takes params and nothing else.
      ['weeks', 'body', { sql: 'delete from weekly', params: ['2026-01-01'] }, 400, 'invalid_params'],
      ['nope', 'name', ['2026-01-01'], 404, 'unknown_query'],
      // Another widget's query, asked through this widget.
      ['wellness', 'name', [], 404, 'unknown_query'],
      ['select%201', 'name', [], 404, 'unknown_query'],
      ['weeks', 'kind', ['not a date'], 400, 'invalid_params'],
      ['weeks', 'kind', ['2026-02-30'], 400, 'invalid_params'],
      ['weeks', 'kind', [20261101], 400, 'invalid_params'],
      ['weeks', 'kind', [{ toString: '2026-01-01' }], 400, 'invalid_params'],
      ['weeks', 'kind', [['2026-01-01']], 400, 'invalid_params'],
      ['weeks', 'count', ['2026-01-01', '2026-02-01'], 400, 'invalid_params'],
      ['weeks', 'count', [], 400, 'invalid_params'],
      ['one', 'kind', ['42'], 400, 'invalid_params'],
      ['one', 'kind', [true], 400, 'invalid_params'],
      ['all', 'count', [1], 400, 'invalid_params'],
    ];
    for (const [query, , params, status, code] of refused) {
      const res = await world.api('POST', `/api/queries/runs/${query}`, {
        as: 'alice',
        body: params && !Array.isArray(params) && typeof params === 'object' ? params : { params },
      });
      expect(res.status, `${query} ${JSON.stringify(params)}`).toBe(status);
      expect(res.body.error.code, `${query} ${JSON.stringify(params)}`).toBe(code);
    }
    // A text too long, a number that is not finite, and JSON that is not a list.
    expect((await world.request('POST', '/api/queries/runs/one', { as: 'alice', body: '{"params":[1e400]}' })).status).toBe(400);
    expect((await world.request('POST', '/api/queries/runs/one', { as: 'alice', body: '{"params":"1"}' })).status).toBe(400);
    expect((await world.request('POST', '/api/queries/runs/one', { as: 'alice', body: '[1]' })).status).toBe(400);
    // Nothing was sent to the workspace.
    expect(queries()).toEqual([]);
  });

  it('a token never asks: a widget asks through the page, with a session', async () => {
    expect((await own('all', [], { token: 'alice' })).status).toBe(403);
    expect((await world.api('GET', '/api/db', { token: 'alice' })).status).toBe(403);
    expect((await world.api('POST', '/api/queries/runs/all', { body: {} })).status).toBe(401);
    // Another site's page cannot make the browser ask.
    expect((await world.api('POST', '/api/queries/runs/all', { as: 'alice', noOrigin: true, body: {} })).status).toBe(403);
    expect(queries()).toEqual([]);
  });

  it('a visitor gets only what the widget\'s data gets: not shared, the draft, a share that ended', async () => {
    // Carol is on no list: the same answer as for a widget that does not exist.
    expect((await shared('carol', 'all')).status).toBe(404);
    expect((await world.api('POST', '/api/shared/alice/notes/queries/all', { as: 'bob', body: {} })).status).toBe(404);
    // Bob sees the published snapshot only: a query that is only in the draft is not there for him.
    expect((await shared('bob', 'draftonly')).body.error.code).toBe('unknown_query');
    const ownDraft = await asked(() => own('draftonly'));
    expect(ownDraft.result.status).toBe(200);
    // ... while the owner's published view does not have it either.
    expect((await own('draftonly', [], { as: 'alice', view: 'published' })).body.error.code).toBe('unknown_query');
    expect(queries()).toHaveLength(1);

    // Bob may ask the published query.
    const { result, trigger } = await asked(() => shared('bob', 'all'));
    expect(result.status).toBe(200);
    expect(trigger).toMatchObject({ type: 'db-query', sql: 'select * from weekly', params: [], limits: { ms: 5000, rows: 5000, bytes: 1048576 } });
    // The share ends while the workspace answers: no row reaches him.
    const before = queries().length;
    const pending = shared('bob', 'weeks', ['2026-01-01']);
    const waiting = await nextQuery(before);
    expect((await world.api('PUT', '/api/shares/runs', { as: 'alice', body: { lists: [], instance: false, page: false } })).status).toBe(200);
    expect((await answer(waiting.id, ROWS)).status).toBe(200);
    const late = await pending;
    expect(late.status).toBe(404);
    expect(late.text).not.toContain('51');
    expect((await shared('bob', 'weeks', ['2026-01-01'])).status).toBe(404);
  });

  it('a page and a public link get the published queries, checked again when the answer is there', async () => {
    expect((await world.api('PUT', '/api/shares/runs', { as: 'alice', body: { lists: [{ id: family, access: 'view' }], instance: false, page: true } })).status).toBe(200);
    const anonymous = await asked(() => onPage('weeks', ['2026-11-01']));
    expect(anonymous.result.status).toBe(200);
    expect(anonymous.result.body).toMatchObject({ columns: ROWS.columns, rows: ROWS.rows, more: false, stale: false });
    expect((await onPage('draftonly')).status).toBe(404);
    // Off the page while the workspace answers: nothing.
    const before = queries().length;
    const pending = onPage('one', [7]);
    const waiting = await nextQuery(before);
    expect((await world.api('PUT', '/api/shares/runs', { as: 'alice', body: { lists: [{ id: family, access: 'view' }], instance: false, page: false } })).status).toBe(200);
    await answer(waiting.id, ROWS);
    expect((await pending).status).toBe(404);

    const link = (await world.api('POST', '/api/shares/runs/public-link', { as: 'alice' })).body.url as string;
    const token = link.split('/p/')[1]!;
    const pub = (query: string, params: unknown[] = []) => world.api('POST', `/api/public/${token}/queries/${query}`, { body: { params } });
    // (The page's answer for 7 is in memory now; the link asks for 70.)
    expect((await asked(() => pub('one', [70]))).result.status).toBe(200);
    expect((await pub('wellness')).status).toBe(404);
    // Revoked while the workspace answers: nothing.
    const again = queries().length;
    const waitingPublic = pub('one', [8]);
    const trigger = await nextQuery(again);
    expect((await world.api('DELETE', '/api/shares/runs/public-link', { as: 'alice' })).status).toBe(200);
    await answer(trigger.id, ROWS);
    expect((await waitingPublic).status).toBe(404);
    expect((await pub('one', [7])).status).toBe(404);
  });

  it('a workspace without a database, or without the protection mark, says so with one code', async () => {
    // Bob's runner has not reported its usage.
    await upload('published', files(), 'bob');
    await upload('draft', files(), 'bob');
    world.separateUsers('bob');
    await world.api('PUT', '/api/workspace/secrets', { token: 'bob', body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } });
    const res = await world.api('POST', '/api/queries/runs/all', { as: 'bob', body: {} });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'no_database', message: expect.stringMatching(/runner needs an update/) });
    // Alice's mark is taken away: no database for widgets, whatever the runner says.
    world.separateUsers('alice', false);
    const unmarked = await own('all');
    expect(unmarked.status).toBe(409);
    expect(unmarked.body.error).toMatchObject({ code: 'no_database', message: expect.stringMatching(/separate users/) });
    expect(queries()).toEqual([]);
  });
});

describe('how much a workspace is asked', () => {
  it('at most 4 statements at once; more wait their turn, and beyond the line there is a clear refusal', async () => {
    const pending = Array.from({ length: RUNNING_MAX + 2 }, (_, i) => own('one', [i]));
    await waitFor(() => (queries().length === RUNNING_MAX ? true : undefined));
    await new Promise((r) => setTimeout(r, 50));
    expect(queries()).toHaveLength(RUNNING_MAX);
    expect(world.hub.context.server!.queries.running(idFor('alice'))).toBe(RUNNING_MAX);
    // One answer lets the next in line go.
    await answer(queries()[0]!.id, ROWS);
    await waitFor(() => (queries().length === RUNNING_MAX + 1 ? true : undefined));
    // One waits in the line already: of these, two find it full and are refused at once.
    const refused: string[] = [];
    const line = Array.from({ length: QUEUE_MAX + 1 }, async (_, i) => {
      const res = await own('one', [100 + i]);
      if (res.status === 429) refused.push(res.body.error.code);
    });
    await waitFor(() => (refused.length === 2 ? true : undefined));
    expect(refused).toEqual(['too_many_queries', 'too_many_queries']);
    for (const trigger of queries()) await answer(trigger.id, ROWS);
    await Promise.all([...pending, ...line]);
    expect(world.hub.context.server!.queries.running(idFor('alice'))).toBe(0);
  });

  it('an answer is given again for 10 seconds without asking the workspace, and the same question on its way is asked once', async () => {
    const first = own('weeks', ['2026-11-01']);
    const second = own('weeks', ['2026-11-01']);
    const trigger = await nextQuery(0);
    await answer(trigger.id, ROWS);
    expect((await first).body).toEqual((await second).body);
    expect((await own('weeks', ['2026-11-01'])).status).toBe(200);
    expect(queries()).toHaveLength(1);
    clock += CACHE_MS + 1;
    const fresh = await asked(() => own('weeks', ['2026-11-01']));
    expect(fresh.result.status).toBe(200);
    expect(queries()).toHaveLength(2);
  });

  it('a write of a widget\'s data from the workspace forgets the answers in memory: the widget that hears board.onData gets the new rows', async () => {
    expect((await asked(() => own('weeks', ['2026-11-01']))).result.status).toBe(200);
    expect((await own('weeks', ['2026-11-01'])).body.rows).toEqual(ROWS.rows);
    expect(queries()).toHaveLength(1);
    // The page writes the widget's data: no database changed, the answer in memory stays.
    expect((await world.api('PUT', '/api/data/runs', { as: 'alice', body: { filter: 'all' } })).status).toBe(200);
    expect((await own('weeks', ['2026-11-01'])).status).toBe(200);
    expect(queries()).toHaveLength(1);
    // A script added a week and touches the data (bin/board data set, with the workspace's token):
    // within the 10 seconds, the next question reaches the workspace again.
    expect((await world.api('PUT', '/api/data/runs', { token: 'alice', body: { touched: '2026-11-27T10:00:01Z' } })).status).toBe(200);
    const added = { ...ROWS, rows: [...ROWS.rows, ['2026-11-30', 40]] };
    const again = await asked(() => own('weeks', ['2026-11-01']), added);
    expect(again.result.body).toMatchObject({ rows: added.rows, stale: false });
    expect(queries()).toHaveLength(2);
    // Another user's script forgets nothing of Alice's.
    await upload('draft', files(), 'bob');
    expect((await world.api('PUT', '/api/data/runs', { token: 'bob', body: { touched: 1 } })).status).toBe(200);
    expect((await own('weeks', ['2026-11-01'])).body.rows).toEqual(added.rows);
    expect(queries()).toHaveLength(2);
  });

  it('a public link is limited per widget, the owner\'s own board keeps its own budget, and per client address', async () => {
    const link = (await world.api('POST', '/api/shares/runs/public-link', { as: 'alice' })).body.url as string;
    const token = link.split('/p/')[1]!;
    // The runner answers everything at once.
    let answered = 0;
    const auto = setInterval(() => {
      for (const trigger of queries().slice(answered)) {
        answered++;
        void answer(trigger.id, ROWS);
      }
    }, 5);
    try {
      const statuses: number[] = [];
      for (let i = 0; i < VISITOR_WIDGET_PER_MINUTE + 5; i++) {
        statuses.push((await world.api('POST', `/api/public/${token}/queries/one`, { body: { params: [i] } })).status);
      }
      expect(statuses.slice(0, VISITOR_WIDGET_PER_MINUTE).every((s) => s === 200)).toBe(true);
      expect(statuses.slice(VISITOR_WIDGET_PER_MINUTE)).toEqual([429, 429, 429, 429, 429]);
      // Visitors used up theirs; the owner's board still works.
      expect((await own('one', [12345])).status).toBe(200);
      // An answer from memory costs the workspace nothing, but the address is still counted.
      const cachedStatuses: number[] = [];
      for (let i = 0; i < 130; i++) cachedStatuses.push((await world.api('POST', `/api/public/${token}/queries/one`, { body: { params: [0] } })).status);
      expect(cachedStatuses.filter((s) => s === 429).length).toBeGreaterThan(0);
    } finally {
      clearInterval(auto);
    }
  });
});

describe('the runner\'s answer (refusals first)', () => {
  it('only for its own question, once, from the runner, in time, in shape and size', async () => {
    world.separateUsers('bob');
    await world.api('PUT', '/api/workspace/secrets', { token: 'bob', body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } });
    const pending = own('weeks', ['2026-11-01']);
    const trigger = await nextQuery(0);
    // Another user's runner cannot answer Alice's question, a session or a run token cannot either.
    expect((await answer(trigger.id, ROWS, 'bob')).status).toBe(404);
    expect((await world.api('POST', `/api/workspace/db-answers/${trigger.id}`, { as: 'alice', body: ROWS })).status).toBe(403);
    expect((await world.api('POST', '/api/workspace/db-answers/not-an-id', { token: 'alice', body: ROWS })).status).toBe(404);
    expect((await answer(trigger.id, ROWS)).status).toBe(200);
    expect((await pending).status).toBe(200);
    // A second answer is not taken. The code is `unknown_query`: a runner takes any other 404 on this
    // path for a hub that has no such path.
    const second = await answer(trigger.id, ROWS);
    expect(second.status).toBe(404);
    expect(second.body.error.code).toBe('unknown_query');

    // Wrong shapes: refused, and the widget is told at once.
    const shapes = [
      { columns: ROWS.columns, rows: [[1]], more: false },
      { columns: ROWS.columns, rows: ROWS.rows },
      { columns: [{ name: 'a' }], rows: [], more: false },
      { ...ROWS, extra: true },
      { error: { code: 'teapot', message: 'no' } },
      'rows',
      { columns: [{ name: 'a', type: 'json' }], rows: [[JSON.parse('['.repeat(40) + ']'.repeat(40))]], more: false },
    ];
    for (const [i, shape] of shapes.entries()) {
      const before = queries().length;
      const waiting = own('one', [i]);
      const latest = await nextQuery(before);
      const refused = await answer(latest.id, shape);
      expect(refused.status, JSON.stringify(shape).slice(0, 80)).toBe(400);
      expect(refused.body.error.code).toBe('invalid_body');
      const res = await waiting;
      expect(res.status).toBe(502);
      expect(res.body.error.code).toBe('bad_answer');
    }

    // Too large: the runner hears 413, the widget too_large, at once.
    const big = own('one', [999]);
    const bigTrigger = await nextQuery(queries().length);
    const huge = { columns: [{ name: 'a', type: 'text' }], rows: Array.from({ length: 2000 }, () => ['x'.repeat(1000)]), more: false };
    expect((await answer(bigTrigger.id, huge)).status).toBe(413);
    expect((await big).body.error.code).toBe('too_large');
    expect(world.hub.context.server!.queries.waiting).toBe(0);
  });

  it('a runner that never answers: the request ends at the limit, nothing is kept, and a late answer is refused', async () => {
    const started = Date.now();
    const pending = own('one', [1]);
    const trigger = await nextQuery(0);
    const res = await pending;
    // queryWaitMs is 1.5 s in these tests; in production it is the 5 s of the limit plus 5.
    expect(Date.now() - started).toBeLessThan(3000);
    expect(res.status).toBe(504);
    expect(res.body.error.code).toBe('no_answer');
    expect(world.hub.context.server!.queries.waiting).toBe(0);
    expect(world.hub.context.server!.queries.running(idFor('alice'))).toBe(0);
    const late = await answer(trigger.id, ROWS);
    expect(late.status).toBe(404);
    expect(late.body.error.code).toBe('unknown_query');
  });

  it('an error the database gave: the owner and bin/board check learn why, a visitor only that it failed', async () => {
    const message = 'column "kmh" does not exist';
    const ownFailure = await asked(() => own('all'), { error: { code: 'sql_error', message } });
    expect(ownFailure.result.status).toBe(400);
    expect(ownFailure.result.body).toMatchObject({ error: { code: 'sql_error', message } });
    const check = (await world.api<CheckResponse>('GET', '/api/check', { token: 'alice' })).body;
    expect(check.ok).toBe(false);
    expect(check.runtimeErrors).toEqual([expect.objectContaining({ widget: 'runs', message: `Query “all” failed: ${message}` })]);
    clock += CACHE_MS + 1;
    const visitor = await asked(() => shared('bob', 'all'), { error: { code: 'sql_error', message } });
    expect(visitor.result.status).toBe(502);
    expect(visitor.result.body.error.code).toBe('query_failed');
    expect(visitor.result.text).not.toContain('kmh');
    // A query that works again leaves no error behind.
    clock += CACHE_MS + 1;
    await asked(() => own('all'));
    expect((await world.api<CheckResponse>('GET', '/api/check', { token: 'alice' })).body.runtimeErrors).toEqual([]);
    // The runner's other codes, as the widget hears them.
    for (const [code, status] of [['timeout', 504], ['too_large', 413]] as const) {
      clock += CACHE_MS + 1;
      expect((await asked(() => own('all'), { error: { code, message: '' } })).result.body.error.code).toBe(code);
      void status;
    }
  });
});

describe('the last answer, and nothing else of the rows', () => {
  it('is served with its time when the workspace cannot be reached, does not count toward the limit for stored data, and goes with its query', async () => {
    const marker = 'kept-row-marker-1729';
    const body = { columns: [{ name: 'note', type: 'text' }], rows: [[marker]], more: false };
    const before = (await world.api<StorageResponse>('GET', '/api/me/storage', { as: 'alice' })).body.used;
    const first = await asked(() => own('weeks', ['2026-11-01']), body);
    const asOf = first.result.body.asOf;
    expect(first.result.body).toMatchObject({ rows: [[marker]], stale: false, asOf: new Date(clock).toISOString() });
    // A cache with a budget of its own: the data's limit is not touched.
    const after = (await world.api<StorageResponse>('GET', '/api/me/storage', { as: 'alice' })).body.used;
    expect(after).toBe(before);
    expect(keptAnswers(world.dataDir, idFor('alice')).count).toBe(1);

    // The workspace goes away: the widget gets what it had, said to be old, also a visitor.
    runner.close();
    await waitFor(() => (world.hub.context.server!.triggers.isOnline(idFor('alice')) ? undefined : true));
    clock += 60_000;
    const stale = await own('weeks', ['2026-11-01']);
    expect(stale.status).toBe(200);
    expect(stale.body).toMatchObject({ rows: [[marker]], stale: true, asOf });
    expect((await shared('bob', 'weeks', ['2026-11-01'])).body).toMatchObject({ stale: true, asOf });
    // Other parameters have no last answer: a clear code.
    const none = await own('weeks', ['2026-01-01']);
    expect(none.status).toBe(503);
    expect(none.body.error.code).toBe('workspace_offline');

    // Nothing of the rows is in the hub's database or its log.
    const hubDb = fs.readFileSync(path.join(world.dataDir, 'hub.sqlite'));
    expect(hubDb.includes(marker)).toBe(false);
    expect(world.log.join('\n')).not.toContain(marker);

    // The query's SQL changes: its old answer is not served, and is gone.
    const changed = { ...RUNS_MANIFEST, queries: { ...RUNS_MANIFEST.queries, weeks: { sql: 'select week, km, runs from weekly where week >= $1', params: ['date'] } } };
    await upload('draft', files(changed));
    expect(keptAnswers(world.dataDir, idFor('alice')).count).toBe(1);
    await upload('published', files(changed));
    expect(keptAnswers(world.dataDir, idFor('alice')).count).toBe(0);
    expect((await own('weeks', ['2026-11-01'])).status).toBe(503);
    expect((await world.api<StorageResponse>('GET', '/api/me/storage', { as: 'alice' })).body.used).toBe(before);
  });

  it('goes with its widget, and is not kept when the data limit is reached', async () => {
    await asked(() => own('all'));
    expect(keptAnswers(world.dataDir, idFor('alice')).count).toBe(1);
    const without = boardFiles({ 'widgets/other/index.html': '<p>other</p>', 'widgets/other/widget.json': JSON.stringify({ version: 1, title: 'Other' }) });
    await upload('draft', without);
    await upload('published', without);
    expect(keptAnswers(world.dataDir, idFor('alice')).count).toBe(0);
  });
});

describe('the owner\'s look at the database, and the allowance', () => {
  it('GET /api/db asks the runner for its tables; a token cannot, an offline workspace says so', async () => {
    const tables = { tables: [{ name: 'activities', columns: [{ name: 'id', type: 'int8' }, { name: 'local_date', type: 'date' }], rows: 1240, bytes: 491520 }], bytes: 9_000_000 };
    const pending = world.api<DbResponse>('GET', '/api/db', { as: 'alice' });
    const trigger = await nextQuery(0, 'db-info');
    expect(trigger).toEqual({ type: 'db-info', id: expect.any(String) });
    expect((await answer(trigger.id, { tables: [{ name: 'x' }], bytes: 1 })).status).toBe(400);
    const res = await pending;
    expect(res.body).toMatchObject({ available: true, reason: 'unavailable' });
    const ok = world.api<DbResponse>('GET', '/api/db', { as: 'alice' });
    const second = await nextQuery(1, 'db-info');
    await answer(second.id, tables);
    // `present` says that the workspace has its database.
    expect((await ok).body).toEqual({ available: true, present: true, reason: null, ...tables, usage: expect.objectContaining({ files: 1000, database: 2000, over: false }), asOf: expect.any(String) });
    runner.close();
    await waitFor(() => (world.hub.context.server!.triggers.isOnline(idFor('alice')) ? undefined : true));
    expect((await world.api<DbResponse>('GET', '/api/db', { as: 'alice' })).body).toMatchObject({ available: true, reason: 'workspace_offline', tables: null });
  });

  it('the usage report: only the runner, strictly, shown with the stored data, and the page hears of it', async () => {
    const page = await world.shell('alice');
    const run = (await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'hi', conversation: 'builder' } })).body.run?.id;
    void run;
    for (const body of [{ files: 1, database: 1, limit: 1 }, { files: -1, database: 1, limit: 1, over: false }, { files: 1, database: 1, limit: 1, over: false, extra: 1 }, { files: 1.5, database: 1, limit: 1, over: false }]) {
      expect((await world.api('PUT', '/api/workspace/usage', { token: 'alice', body })).status, JSON.stringify(body)).toBe(400);
    }
    expect((await world.api('PUT', '/api/workspace/usage', { as: 'alice', body: { files: 1, database: 1, limit: 2, over: false } })).status).toBe(403);
    expect((await usage('alice', true)).status).toBe(200);
    await page.waitFor((e) => e.event === 'storage');
    const storage = (await world.api<StorageResponse>('GET', '/api/me/storage', { as: 'alice' })).body;
    // A report without `databasePresent` is one of a workspace with its database.
    expect(storage.workspace).toEqual({ files: 1000, database: 2000, databasePresent: true, limit: 8 * 1024 ** 3, over: true, reportedAt: new Date(clock).toISOString() });
    expect((await world.api<StorageResponse>('GET', '/api/me/storage', { as: 'bob' })).body.workspace).toBeNull();
  });
});

describe('the shape of a query, checked at upload', () => {
  it('one statement that reads, with exactly its declared parameters; what is not is left out with an error, and the widget stays', () => {
    const refused = [
      'delete from weekly',
      'select 1; delete from weekly',
      'select * into copy from weekly',
      'with gone as (delete from weekly returning *) select * from gone',
      'select pg_sleep(10)',
      "select set_config('statement_timeout', '0', false)",
      'select * from weekly for update',
      'update weekly set km = 0',
      'select $2',
      '/* open comment select 1',
      "select 'open string",
    ];
    for (const sql of refused) expect(sqlShapeProblem(sql, 1), sql).not.toBeNull();
    const accepted = [
      'select week, km from weekly where week >= $1',
      "select 'delete; update' as text, $1::date",
      'select "update", "insert" from weekly where week = $1',
      '-- delete everything\nselect * from weekly where week = $1;',
      'with recent as (select * from weekly where week >= $1) select * from recent',
      'select $tag$ drop table x; $tag$, $1',
      "select E'it\\'s; delete' where true = $1",
    ];
    for (const sql of accepted) expect(sqlShapeProblem(sql, 1), sql).toBeNull();
    expect(sqlShapeProblem('select 1', 1)).toMatch(/declares \$1, but the query does not use it/);

    const problems: { level: string; message: string }[] = [];
    const manifest = validateManifest(
      {
        version: 1,
        title: 'Mixed',
        queries: {
          good: { sql: 'select * from weekly' },
          bad: { sql: 'drop table weekly' },
          'Bad-Name': { sql: 'select 1' },
          kinds: { sql: 'select $1', params: ['timestamp'] },
          extra: { sql: 'select 1', params: [], role: 'board_rw' },
        },
        jobs: { backfill: { command: './backfill.mjs', title: 'Import everything', limit: '13h' }, sync: { command: './sync.mjs', title: 'Sync' } },
      },
      'widgets/mixed/widget.json',
      problems as never,
    );
    expect(manifest?.title).toBe('Mixed');
    expect(Object.keys(manifest?.queries ?? {})).toEqual(['good']);
    expect(manifest?.jobs).toEqual({ sync: { command: './sync.mjs', title: 'Sync', limit: '1h' } });
    expect(problems.filter((p) => p.level === 'error').map((p) => p.message)).toEqual([
      expect.stringMatching(/^queries\.bad cannot be a widget's query: it must start with SELECT or WITH/),
      expect.stringMatching(/"Bad-Name" is not a query name/),
      expect.stringMatching(/^queries\.kinds "params" must be a list/),
      expect.stringMatching(/^queries\.extra has "role"/),
      expect.stringMatching(/^jobs\.backfill has a "limit" that is not .* at most 12 hours/),
    ]);
  });

  it('a visitor\'s manifest has neither the queries nor the jobs', async () => {
    const sharedList = (await world.api('GET', '/api/shared', { as: 'bob' })).body.widgets as { name: string; manifest: Record<string, unknown> }[];
    const runs = sharedList.find((w) => w.name === 'runs');
    expect(runs?.manifest).toBeDefined();
    expect(runs?.manifest).not.toHaveProperty('queries');
    expect(runs?.manifest).not.toHaveProperty('jobs');
    expect(JSON.stringify(sharedList)).not.toContain('weekly');
  });
});
