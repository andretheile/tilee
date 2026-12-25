// The tables that an assistant may write. The workspace says what a table is, its person says what may be written
// there, and the workspace, which gets their list, says what of it holds. For who asks see assistant-tables-asked.

import { afterEach, beforeEach, expect, test } from 'vitest';
import { refusal, reportUsage } from '../support/database-world.ts';
import { PLANS, Tables } from '../support/tables-world.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

const AT = '2026-12-03T10:00:00.000Z';
let world: World;
let alice: Tables;

beforeEach(async () => {
  world = await createWorld({ at: AT });
  for (const handle of ['alice', 'bob']) await world.addUser(handle);
  alice = await Tables.of(world, 'alice');
  expect((await reportUsage(world, 'alice')).status).toBe(200);
});
afterEach(closeWorlds);

const ALLOWED = { table: 'plans', oid: 16401, privileges: ['insert', 'update'], shape: 'a'.repeat(64) };
/** The person allows these rights on "plans", and the workspace confirms it. */
async function allowed(privileges = ['insert', 'update']): Promise<any> {
  expect((await alice.asks(privileges)).status).toBe(202);
  const shown = await alice.plans();
  const { status, text, body } = await alice.confirms(() => alice.allows(shown));
  expect(status, text).toBe(200);
  return body;
}

test('are asked for, shown with all that the workspace says of them, and sent to it after a yes', async () => {
  const none = { privileges: [], oid: null, held: null, reason: null, detail: null, decidedAt: null, previousFacts: null };
  const asked = { table: 'plans', ...none, wants: ['insert', 'update'], wantsOid: 16401, wantsDigest: expect.stringMatching(/^[0-9a-f]{64}$/), facts: PLANS, requestedAt: AT };
  const { status, body } = await alice.asks(['update', 'insert']);
  expect([status, body]).toEqual([202, { grant: asked, alreadyAllowed: false }]);
  expect(await alice.read()).toEqual({ grants: [asked], version: 0, confirmed: -1, confirmedAt: null });
  await world.settled();
  expect(alice.lists()).toEqual([]);

  await world.pass(60_000);
  const later = '2026-12-03T10:01:00.000Z';
  const grant = { ...none, table: 'plans', privileges: ['insert', 'update'], oid: 16401, wants: null, wantsOid: null, wantsDigest: null, facts: null, requestedAt: null, decidedAt: later, held: true };
  expect(await alice.confirms(() => alice.allows(body.grant))).toMatchObject({ status: 200, body: { grant, synced: true, version: 1, confirmed: 1, confirmedAt: later } });
  expect(alice.lists()).toEqual([{ type: 'db-assistant-grants', id: expect.any(String), version: 1, grants: [ALLOWED] }]);
  // Asked for once more it is as it is.
  expect(await alice.asks(['insert', 'update'])).toMatchObject({ status: 200, body: { grant, alreadyAllowed: true } });
  // For more it is another question, and what was allowed stays until they answer it.
  await alice.asks(['delete', 'update', 'insert']);
  expect(await alice.plans()).toMatchObject({ privileges: ['insert', 'update'], held: true, wants: ['insert', 'update', 'delete'] });
});

test('are allowed only as they were shown', async () => {
  await alice.asks(['insert']);
  const first = await alice.plans();
  // While they read it somebody asks for more, or the table gets another column.
  await alice.asks(['insert', 'delete']);
  const changed = await alice.allows(first);
  expect(refusal(changed)).toEqual([409, 'question_changed']);
  expect(changed.body).toMatchObject({ error: { message: 'the question changed while it was shown; look at it again before you answer' }, grant: { wants: ['insert', 'delete'] } });
  const second = await alice.plans();
  await alice.asks(['insert', 'delete'], { table: { ...PLANS, columns: [...PLANS.columns, { name: 'iban', type: 'text' }], shape: 'b'.repeat(64) } });
  expect(refusal(await alice.allows(second))).toEqual([409, 'question_changed']);
  const third = await alice.plans();
  expect(third.facts.columns).toHaveLength(3);
  for (const [other, code] of [[{ oid: 99999 }, 409], [{ privileges: ['insert'] }, 409], [{ digest: undefined }, 400], [{ privileges: [] }, 400]] as const) {
    expect((await alice.allows(third, other)).status, JSON.stringify(other)).toBe(code);
  }
  expect(alice.lists()).toEqual([]);
  expect((await alice.confirms(() => alice.allows(third))).status).toBe(200);
  expect(alice.lists()[0].grants).toEqual([{ table: 'plans', oid: 16401, privileges: ['insert', 'delete'], shape: 'b'.repeat(64) }]);
  expect(refusal(await alice.allows(third))).toEqual([404, 'no_question']);
});

test('are declined, or taken back again', async () => {
  const decline = () => world.api('POST', '/api/db/assistant-grants/plans/decline', { as: 'alice' });
  await alice.asks(['insert']);
  expect((await decline()).body).toEqual({ ok: true, remaining: null });
  expect((await alice.read()).grants).toEqual([]);
  expect(refusal(await decline())).toEqual([404, 'no_question']);
  expect(refusal(await alice.takesBack())).toEqual([404, 'not_found']);

  await allowed();
  await alice.asks(['delete']);
  expect((await decline()).body).toMatchObject({ ok: true, remaining: { privileges: ['insert', 'update'], wants: null, held: true } });
  expect((await alice.confirms(() => alice.takesBack())).body).toEqual({ ok: true, synced: true, version: 2, confirmed: 2, confirmedAt: AT });
  expect(alice.lists().at(-1)).toMatchObject({ version: 2, grants: [] });
  expect((await alice.read()).grants).toEqual([]);
});

test('are not asked for when the workspace cannot say what they are', async () => {
  for (const [says, code, words] of [
    [{ table: { table: 'plans', exists: false } }, 'no_such_table', "there is no table plans in the workspace's database; make it first, then ask"],
    [{ error: { code: 'no_database', message: 'nothing needed one yet' } }, 'no_database', 'there is no database yet in this workspace (nothing needed one yet); make the table first, then ask'],
    [{ error: { code: 'database_starting', message: 'it starts' } }, 'no_database', 'it starts'],
    [{ error: { code: 'failed', message: 'the disk is full' } }, 'unavailable', 'the disk is full'],
    [{ table: { ...PLANS, columns: 'all of them' } }, 'unavailable', 'the workspace answered in a way the board does not take'],
    [{ table: { ...PLANS, shape: undefined } }, 'unavailable', "the workspace did not say what the table's columns are; its runner needs an update"],
  ] as const) {
    const refused = await alice.asks(['insert'], says);
    expect(refusal(refused), words).toEqual([409, code]);
    expect(refused.body.error.message).toContain(words);
  }
  const ask = (as: string, body: unknown = { table: 'plans', privileges: ['insert'] }) => world.api('POST', '/api/db/assistant-grants', { as, body });
  for (const body of [{ table: 'plans; drop', privileges: ['insert'] }, { table: 'plans', privileges: [] }, { table: 'plans', privileges: ['select'] }, { privileges: ['insert'] }]) {
    expect(refusal(await ask('alice', body)), JSON.stringify(body)).toEqual([400, 'invalid_body']);
  }
  expect(refusal(await ask('bob'))).toEqual([409, 'not_protected']);
  await alice.leaves();
  expect(refusal(await ask('alice'))).toEqual([409, 'workspace_offline']);
  expect((await alice.read()).grants).toEqual([]);
});

test('hold when the workspace says so of the newest list, and else it says why not', async () => {
  await allowed();
  const [list] = alice.lists();
  const says = (more: object, version = list.version) => alice.holds({ ...list, version }, [{ table: 'plans', oid: 16401, held: false, ...more }]);
  expect((await says({}, 0)).body).toEqual({ ok: true, taken: false });
  expect((await alice.plans()).held).toBe(true);
  expect((await says({ reason: 'cascade', detail: 'laps refers to plans with ON DELETE CASCADE' })).body.taken).toBe(true);
  expect(await alice.plans()).toMatchObject({ privileges: ['insert', 'update'], held: false, reason: 'cascade', detail: 'laps refers to plans with ON DELETE CASCADE' });
  await says({});
  expect(await alice.plans()).toMatchObject({ held: false, reason: 'failed', detail: null });
  // It says nothing of another table under the name, nor of one that nobody allowed.
  expect((await alice.holds(list, [{ table: 'plans', oid: 5, held: true }, { table: 'other', oid: 16401, held: true }])).body.taken).toBe(true);
  expect((await alice.read()).grants).toEqual([expect.objectContaining({ table: 'plans', held: false })]);
  expect((await alice.holds(list, [{ table: 'plans; drop', oid: 1, held: true }])).status).toBe(400);
  expect((await says({ reason: 'whatever' })).status).toBe(400);
});

test('that are others now under the same name are asked about again', async () => {
  await allowed();
  const now = { ...PLANS, oid: 16999, columns: [{ name: 'id', type: 'integer' }], shape: 'c'.repeat(64) };
  const [list] = alice.lists();
  expect((await alice.holds(list, [{ table: 'plans', oid: 16401, held: false, reason: 'changed', detail: 'another table now', now }])).status).toBe(200);
  const shown = await alice.plans();
  expect(shown).toMatchObject({ privileges: [], oid: null, held: null, wants: ['insert', 'update'], wantsOid: 16999, facts: now, previousFacts: PLANS, requestedAt: AT });
  // The workspace gives nothing for it meanwhile.
  expect(await waitFor(() => alice.lists()[1])).toMatchObject({ version: 2, grants: [] });
  expect((await alice.confirms(() => alice.allows(shown))).body).toMatchObject({ grant: { oid: 16999, previousFacts: null }, version: 3 });
});

test('reach a workspace that was away when it is there again', async () => {
  // Who never allowed anything has nothing that could hold, and hears nothing.
  await alice.returns();
  await world.settled();
  expect(alice.lists()).toEqual([]);
  await allowed();
  await alice.leaves();
  expect((await alice.takesBack()).body).toMatchObject({ ok: true, synced: false, version: 2, confirmed: 1 });
  expect(await alice.read()).toMatchObject({ version: 2, confirmed: 1 });
  await alice.returns();
  const list = await waitFor(() => alice.lists()[0]);
  expect(list).toMatchObject({ version: 2, grants: [] });
  await alice.holds(list);
  expect(await alice.read()).toMatchObject({ version: 2, confirmed: 2 });
  // The empty list goes to it every time.
  await alice.returns();
  expect(await waitFor(() => alice.lists()[0])).toMatchObject({ version: 2, grants: [] });
});

test('are news for the page when something of them changes', async () => {
  const page = await world.events('/api/events', { as: 'alice' });
  const heard = () => page.events.filter(({ event }) => event === 'assistant-grants').length;
  await alice.asks(['insert']);
  await waitFor(() => heard() === 1);
  const shown = await alice.plans();
  await alice.confirms(() => alice.allows(shown));
  // Once for the yes, and once when it is confirmed.
  await waitFor(() => heard() === 3);
  // What a report says again is no news.
  await alice.holds(alice.lists()[0]);
  await world.settled();
  expect(heard()).toBe(3);
});

test("are answered by their person alone, and their workspace says what holds", async () => {
  await alice.asks(['insert']);
  const shown = await alice.plans();
  const code = async (request: Promise<{ status: number }>) => (await request).status;
  expect(await code(alice.allows(shown, {}, { token: 'alice' }))).toBe(403);
  expect(await code(alice.takesBack({ token: 'alice' }))).toBe(403);
  expect(await code(world.api('POST', '/api/db/assistant-grants/plans/decline', { token: 'alice' }))).toBe(403);
  expect(await code(world.api('GET', '/api/db/assistant-grants', { token: 'alice' }))).toBe(403);
  expect(await code(alice.allows(shown, {}, { as: 'bob' }))).toBe(404);
  expect((await world.api('GET', '/api/db/assistant-grants', { as: 'bob' })).body).toEqual({ grants: [], version: 0, confirmed: -1, confirmedAt: null });
  const report = { body: { version: 0, results: [] } };
  expect(await code(world.api('PUT', '/api/workspace/assistant-grants', { as: 'alice', ...report }))).toBe(403);
  expect(await code(world.api('POST', '/api/workspace/assistant-answers/0', { token: 'alice', body: { table: PLANS } }))).toBe(404);
  expect(refusal(await world.api('DELETE', '/api/db/assistant-grants/a%20b', { as: 'alice' }))).toEqual([400, 'invalid_table']);
});
