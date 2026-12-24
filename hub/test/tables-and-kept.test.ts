// Tables an assistant may write, on the hub: who asks, who answers, what the person allows, what is
// sent to the workspace and when, what the page is told of what holds, and the kept originals' own
// list, apart from the database.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { idFor, removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { runnerKey } from './runner-key.ts';
import { createWorld, REPORT, type World } from './world.ts';

afterAll(removeTempDirs);

let world: World;
let runner: EventStream;
type Trigger = Record<string, any>;
const triggersOf = (stream: EventStream, type: string) => stream.events.filter((e) => e.event === 'trigger' && (e.data as Trigger).type === type).map((e) => e.data as Trigger);

/** What the workspace says of a table, as the runner answers the hub's question. */
const PLANS = { table: 'plans', exists: true, oid: 16401, kind: 'table', rows: 12, columns: [{ name: 'id', type: 'integer' }, { name: 'day', type: 'date' }, { name: 'note', type: 'text' }], rules: 0, children: [], cascades: [], shape: 'a'.repeat(64) };

/** Answers the next question about a table with `answer`, as the runner does. */
async function answerTable(stream: EventStream, answer: unknown, n: number): Promise<Trigger> {
  const t = await waitFor(() => triggersOf(stream, 'db-assistant-table')[n]);
  const res = await world.api('POST', `/api/workspace/assistant-answers/${t.id}`, { token: 'alice', body: answer });
  expect(res.status, res.text).toBe(200);
  return t;
}

async function runToken(mode: 'builder' | 'assistant'): Promise<string> {
  const before = triggersOf(runner, 'agent-run').length;
  const sent = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { conversation: mode, text: 'a run' } });
  expect(sent.status, sent.text).toBe(202);
  return (await waitFor(() => triggersOf(runner, 'agent-run')[before])).runToken as string;
}
const bearer = (token: string) => ({ headers: { authorization: `Bearer ${token}` } });

/** The builder asks; the runner says the table is PLANS. */
async function ask(token: string, privileges: string[], facts: unknown = { table: PLANS }) {
  const n = triggersOf(runner, 'db-assistant-table').length;
  const pending = world.api('POST', '/api/db/assistant-grants', { ...bearer(token), body: { table: 'plans', privileges } });
  await answerTable(runner, facts, n);
  return pending;
}

/** The question about plans as the page shows it now. */
async function shownGrant(): Promise<Trigger> {
  return (await world.api('GET', '/api/db/assistant-grants', { as: 'alice' })).body.grants.find((g: Trigger) => g.table === 'plans');
}
/** The person's yes to the question as the page shows it now: its rights, the table's identity and the digest of what was shown. */
async function approveShown() {
  const g = await shownGrant();
  return world.api('POST', '/api/db/assistant-grants/plans/approve', { as: 'alice', body: { privileges: g.wants, oid: g.wantsOid, digest: g.wantsDigest } });
}

/** The runner's report of what holds for the list it was sent last. */
async function reportLast(stream: EventStream, held = true) {
  const list = triggersOf(stream, 'db-assistant-grants').at(-1)!;
  const results = (list.grants as Array<{ table: string; oid: number }>).map((g) => ({ table: g.table, oid: g.oid, held }));
  const res = await world.api('PUT', '/api/workspace/assistant-grants', { token: 'alice', body: { version: list.version, results } });
  expect(res.status, res.text).toBe(200);
  return list;
}

beforeEach(async () => {
  world = await createWorld({ now: () => Date.parse('2026-12-03T10:00:00.000Z'), routineTickMs: 0, jobSweepMs: 0, queryWaitMs: 1500 });
  world.addUser('alice');
  world.separateUsers('alice');
  expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
  expect((await world.api('PUT', '/api/workspace/secrets', { token: 'alice', body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } })).status).toBe(200);
  runner = await world.runner('alice');
});
afterEach(() => world.close());

describe('tables an assistant may write', () => {
  it('every connection of the runner gets the list, the empty one too, once the account ever had one', async () => {
    // Never had one: nothing can hold (a start of the database holds nothing), and nothing is sent.
    await new Promise((r) => setTimeout(r, 200));
    expect(triggersOf(runner, 'db-assistant-grants')).toEqual([]);
    const builder = await runToken('builder');
    await ask(builder, ['insert']);
    const pending = approveShown();
    await waitFor(() => triggersOf(runner, 'db-assistant-grants')[0]);
    await reportLast(runner);
    await pending;
    expect((await world.api('DELETE', '/api/db/assistant-grants/plans', { as: 'alice' })).status).toBe(200);
    runner.close();
    const again = await world.runner('alice');
    expect(await waitFor(() => triggersOf(again, 'db-assistant-grants')[0])).toMatchObject({ version: 2, grants: [] });
    again.close();
    const third = await world.runner('alice');
    expect(await waitFor(() => triggersOf(third, 'db-assistant-grants')[0])).toMatchObject({ version: 2, grants: [] });
    third.close();
  });

  it('only a builder\'s run or the person asks, the workspace says what the table is, and the question shows it', async () => {
    const assistant = await runToken('assistant');
    expect((await world.api('POST', '/api/db/assistant-grants', { ...bearer(assistant), body: { table: 'plans', privileges: ['insert'] } })).status).toBe(403);
    expect((await world.api('POST', '/api/db/assistant-grants', { token: 'alice', body: { table: 'plans', privileges: ['insert'] } })).status).toBe(403);
    const builder = await runToken('builder');
    const asked = await ask(builder, ['update', 'insert']);
    expect(asked.status, asked.text).toBe(202);
    expect(asked.body.grant).toMatchObject({ table: 'plans', privileges: [], oid: null, wants: ['insert', 'update'], wantsOid: 16401, facts: PLANS });
    // Nothing is sent to the workspace for a question.
    expect(triggersOf(runner, 'db-assistant-grants').every((t) => t.grants.length === 0)).toBe(true);
    // Every run reads the list; a table that is not there, or no database, is said so to the builder.
    expect((await world.api('GET', '/api/db/assistant-grants', bearer(assistant))).body.grants[0].wants).toEqual(['insert', 'update']);
    const missing = await ask(builder, ['insert'], { table: { table: 'plans', exists: false } });
    expect(missing.status).toBe(409);
    expect(missing.body.error.code).toBe('no_such_table');
    const none = await ask(builder, ['insert'], { error: { code: 'no_database', message: 'there is no database yet' } });
    expect(none.status).toBe(409);
    expect(none.body.error.code).toBe('no_database');
    // A runner's answer that is not what the hub takes is not shown.
    const odd = await ask(builder, ['insert'], { table: { ...PLANS, columns: 'all of them' } });
    expect(odd.status).toBe(409);
  });

  it('the person allows exactly what was shown: a question that changed meanwhile is refused, and the yes carries the table\'s identity', async () => {
    const builder = await runToken('builder');
    expect((await ask(builder, ['insert'])).status).toBe(202);
    const shown = (await world.api('GET', '/api/db/assistant-grants', { as: 'alice' })).body.grants[0];
    expect(shown).toMatchObject({ wants: ['insert'], wantsOid: 16401 });
    // While the question is on the person's screen the builder asks again, for more.
    expect((await ask(builder, ['insert', 'update', 'delete'])).status).toBe(202);
    const yes = await world.api('POST', '/api/db/assistant-grants/plans/approve', { as: 'alice', body: { privileges: shown.wants, oid: shown.wantsOid, digest: shown.wantsDigest } });
    expect(yes.status).toBe(409);
    expect(yes.body.error.code).toBe('question_changed');
    expect(yes.body.grant.wants).toEqual(['insert', 'update', 'delete']);
    // Nor for another table under the same name.
    const current = await shownGrant();
    expect((await world.api('POST', '/api/db/assistant-grants/plans/approve', { as: 'alice', body: { privileges: ['insert', 'update', 'delete'], oid: 99999, digest: current.wantsDigest } })).status).toBe(409);
    // A yes without what was shown is no yes.
    expect((await world.api('POST', '/api/db/assistant-grants/plans/approve', { as: 'alice', body: { privileges: ['insert', 'update', 'delete'], oid: 16401 } })).status).toBe(400);
    expect((await world.api('POST', '/api/db/assistant-grants/plans/approve', { ...bearer(builder), body: { privileges: ['insert', 'update', 'delete'], oid: 16401 } })).status).toBe(403);
    // The yes to what is asked now: the list goes to the workspace with the identity.
    const sent = triggersOf(runner, 'db-assistant-grants').length;
    const pending = approveShown();
    const list = await waitFor(() => triggersOf(runner, 'db-assistant-grants')[sent]);
    expect(list.grants).toEqual([{ table: 'plans', oid: 16401, privileges: ['insert', 'update', 'delete'], shape: PLANS.shape }]);
    await reportLast(runner);
    const done = await pending;
    expect(done.status, done.text).toBe(200);
    expect(done.body).toMatchObject({ synced: true, grant: { privileges: ['insert', 'update', 'delete'], oid: 16401, held: true } });
  });

  it('a right taken back while the workspace is away reaches it at its next connection, and the page says it is not confirmed until then', async () => {
    const builder = await runToken('builder');
    await ask(builder, ['delete']);
    const pending = approveShown();
    await waitFor(() => triggersOf(runner, 'db-assistant-grants').find((t) => t.grants.length === 1));
    await reportLast(runner);
    expect((await pending).body.synced).toBe(true);
    runner.close();
    await waitFor(() => !world.hub.context.server!.triggers.isOnline(idFor('alice')) || undefined);
    const revoked = await world.api('DELETE', '/api/db/assistant-grants/plans', { as: 'alice' });
    expect(revoked.status).toBe(200);
    expect(revoked.body.synced).toBe(false);
    const view = (await world.api('GET', '/api/db/assistant-grants', { as: 'alice' })).body;
    expect(view.confirmed).toBeLessThan(view.version);
    // It comes back: the empty list, of the new version.
    const again = await world.runner('alice');
    const list = await waitFor(() => triggersOf(again, 'db-assistant-grants')[0]);
    expect(list).toMatchObject({ version: view.version, grants: [] });
    await reportLast(again);
    const after = (await world.api('GET', '/api/db/assistant-grants', { as: 'alice' })).body;
    expect(after.confirmed).toBe(after.version);
    again.close();
  });

  it('a report for an older list changes nothing; a table that is another one now is asked about again, with what it is now', async () => {
    const builder = await runToken('builder');
    await ask(builder, ['insert']);
    const pending = approveShown();
    const list = await waitFor(() => triggersOf(runner, 'db-assistant-grants').find((t) => t.grants.length === 1));
    expect((await world.api('PUT', '/api/workspace/assistant-grants', { token: 'alice', body: { version: list.version - 1, results: [{ table: 'plans', oid: 16401, held: true }] } })).body.taken).toBe(false);
    await reportLast(runner);
    await pending;
    // The builder dropped plans and made it again: the workspace says so when it applies the list next.
    const now = { ...PLANS, oid: 16999, columns: [{ name: 'id', type: 'integer' }] };
    const sent = triggersOf(runner, 'db-assistant-grants').length;
    const res = await world.api('PUT', '/api/workspace/assistant-grants', { token: 'alice', body: { version: list.version, results: [{ table: 'plans', oid: 16401, held: false, reason: 'changed', detail: 'plans is another table now', now }] } });
    expect(res.status, res.text).toBe(200);
    const grant = (await world.api('GET', '/api/db/assistant-grants', { as: 'alice' })).body.grants[0];
    expect(grant).toMatchObject({ privileges: [], oid: null, wants: ['insert'], wantsOid: 16999, facts: now, previousFacts: PLANS });
    expect((await waitFor(() => triggersOf(runner, 'db-assistant-grants')[sent])).grants).toEqual([]);
    // Other reasons are shown as they are.
    await approveShown();
    const last = triggersOf(runner, 'db-assistant-grants').at(-1)!;
    await world.api('PUT', '/api/workspace/assistant-grants', { token: 'alice', body: { version: last.version, results: [{ table: 'plans', oid: 16999, held: false, reason: 'cascade', detail: 'laps refers to plans with ON DELETE CASCADE' }] } });
    expect((await world.api('GET', '/api/db/assistant-grants', { as: 'alice' })).body.grants[0]).toMatchObject({ held: false, reason: 'cascade', detail: expect.stringContaining('laps') });
    // A report the hub does not take: refused whole.
    expect((await world.api('PUT', '/api/workspace/assistant-grants', { token: 'alice', body: { version: last.version, results: [{ table: 'plans; drop', oid: 1, held: true }] } })).status).toBe(400);
    expect((await world.api('PUT', '/api/workspace/assistant-grants', { as: 'alice', body: { version: last.version, results: [] } })).status).toBe(403);
  });
});

describe('the yes covers exactly what was shown', () => {
  it('a question whose table changed while it was shown (a column added, the same rights) is refused, and the yes to what is shown now is taken', async () => {
    const builder = await runToken('builder');
    expect((await ask(builder, ['insert'])).status).toBe(202);
    const first = await shownGrant();
    const wider = { ...PLANS, columns: [...PLANS.columns, { name: 'iban', type: 'text' }], shape: 'b'.repeat(64) };
    expect((await ask(builder, ['insert'], { table: wider })).status).toBe(202);
    const yes = await world.api('POST', '/api/db/assistant-grants/plans/approve', { as: 'alice', body: { privileges: first.wants, oid: first.wantsOid, digest: first.wantsDigest } });
    expect(yes.status).toBe(409);
    expect(yes.body.error.code).toBe('question_changed');
    expect(yes.body.grant.facts.columns.map((c: { name: string }) => c.name)).toEqual(['id', 'day', 'note', 'iban']);
    const sent = triggersOf(runner, 'db-assistant-grants').length;
    const pending = approveShown();
    const list = await waitFor(() => triggersOf(runner, 'db-assistant-grants')[sent]);
    // What goes to the workspace names the columns the person saw.
    expect(list.grants).toEqual([{ table: 'plans', oid: 16401, privileges: ['insert'], shape: 'b'.repeat(64) }]);
    await reportLast(runner);
    expect((await pending).status).toBe(200);
    // A table without its columns' digest (`shape`) cannot be asked about (409, as the workspace's other refusals).
    const old = Object.fromEntries(Object.entries(PLANS).filter(([k]) => k !== 'shape'));
    const refused = await ask(builder, ['update'], { table: old });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('unavailable');
  });

  it('waits for the workspace\'s confirmation are few per account and gone when their time is up', async () => {
    const builder = await runToken('builder');
    await ask(builder, ['insert']);
    const pending = approveShown();
    await waitFor(() => triggersOf(runner, 'db-assistant-grants')[0]);
    expect((await pending).body.synced).toBe(false);
    const tablesAndKept = world.hub.context.server!.tablesAndKept;
    expect(tablesAndKept.waiting(idFor('alice'))).toBe(0);
    const own = await world.records('alice');
    const waits = Array.from({ length: 12 }, () => tablesAndKept.confirmed(own, 200));
    expect(tablesAndKept.waiting(idFor('alice'))).toBe(8);
    expect(await Promise.all(waits)).toEqual(Array(12).fill(false));
    expect(tablesAndKept.waiting(idFor('alice'))).toBe(0);
  });
});

describe('kept originals, apart from the database', () => {
  const file = (i: number) => ({ widget: 'watch', name: `activity-${String(i).padStart(5, '0')}.fit`, bytes: 45_120, sha256: 'a'.repeat(64), keptAt: '2026-12-01T08:00:00.000Z', status: 'unchecked' });

  it('a page of the list, asked of the workspace on its own path, whether or not it has a database; only the person looks', async () => {
    const pending = world.api('GET', '/api/kept?offset=200&limit=200', { as: 'alice' });
    const t = await waitFor(() => triggersOf(runner, 'kept-list')[0]);
    expect(t).toMatchObject({ offset: 200, limit: 200 });
    const files = Array.from({ length: 200 }, (_, i) => file(200 + i));
    const res = await world.api('POST', `/api/workspace/kept-answers/${t.id}`, { token: 'alice', body: { files, total: 6500, bytes: 6500 * 45_120, unrecorded: 0, verifying: false } });
    expect(res.status, res.text).toBe(200);
    const page = (await pending).body;
    expect(page).toMatchObject({ available: true, total: 6500, files: expect.any(Array) });
    expect(page.files).toHaveLength(200);
    // More than a page is not taken.
    const second = world.api('GET', '/api/kept', { as: 'alice' });
    const t2 = await waitFor(() => triggersOf(runner, 'kept-list')[1]);
    await world.api('POST', `/api/workspace/kept-answers/${t2.id}`, { token: 'alice', body: { files: Array.from({ length: 201 }, (_, i) => file(i)), total: 201, bytes: 0, unrecorded: 0, verifying: false } });
    expect((await second).body).toMatchObject({ available: false, reason: 'unavailable' });
    // No token looks or removes.
    const builder = await runToken('builder');
    expect((await world.api('GET', '/api/kept', bearer(builder))).status).toBe(403);
    expect((await world.api('GET', '/api/kept', { token: 'alice' })).status).toBe(403);
    expect((await world.api('POST', '/api/kept/remove', { ...bearer(builder), body: { refs: ['watch/a.fit'] } })).status).toBe(403);
    expect((await world.api('POST', '/api/kept/remove', { token: 'alice', body: { refs: ['watch/a.fit'] } })).status).toBe(403);
    // Offline: said so.
    runner.close();
    await waitFor(() => !world.hub.context.server!.triggers.isOnline(idFor('alice')) || undefined);
    expect((await world.api('GET', '/api/kept', { as: 'alice' })).body).toMatchObject({ available: false, reason: 'workspace_offline' });
  });

  it('several removed at once, by the person only, and the check asked for in the background', async () => {
    const pending = world.api('POST', '/api/kept/remove', { as: 'alice', body: { refs: ['watch/a.fit', 'watch/b.fit', 'other/c.fit'] } });
    const t = await waitFor(() => triggersOf(runner, 'kept-remove')[0]);
    expect(t.refs).toEqual(['watch/a.fit', 'watch/b.fit', 'other/c.fit']);
    await world.api('POST', `/api/workspace/kept-answers/${t.id}`, { token: 'alice', body: { removed: ['watch/a.fit', 'watch/b.fit'], failed: [{ ref: 'other/c.fit', message: 'not kept' }] } });
    expect((await pending).body).toEqual({ removed: ['watch/a.fit', 'watch/b.fit'], failed: [{ ref: 'other/c.fit', message: 'not kept' }] });
    for (const bad of [['../escape'], ['a.fit'], ['watch/../x'], ['Watch/a.fit']]) expect((await world.api('POST', '/api/kept/remove', { as: 'alice', body: { refs: bad } })).status, JSON.stringify(bad)).toBe(400);
    expect((await world.api('POST', '/api/kept/remove', { as: 'alice', body: { refs: Array.from({ length: 201 }, (_, i) => `w/f${i}.fit`) } })).status).toBe(400);
    const check = world.api('POST', '/api/kept/verify', { as: 'alice', body: {} });
    const v = await waitFor(() => triggersOf(runner, 'kept-verify')[0]);
    await world.api('POST', `/api/workspace/triggers/${v.id}/result`, { token: 'alice', body: { ok: true, message: '' } });
    expect((await check).status).toBe(202);
  });

  it('looks are limited in how often they may come', async () => {
    for (let i = 0; i < 60; i++) {
      const pending = world.api('GET', '/api/kept', { as: 'alice' });
      const t = await waitFor(() => triggersOf(runner, 'kept-list')[i]);
      await world.api('POST', `/api/workspace/kept-answers/${t.id}`, { token: 'alice', body: { files: [], total: 0, bytes: 0, unrecorded: 0, verifying: false } });
      expect((await pending).status).toBe(200);
    }
    expect((await world.api('GET', '/api/kept', { as: 'alice' })).status).toBe(429);
  }, 60_000);
});
