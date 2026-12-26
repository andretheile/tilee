// The originals that a person's tiles keep in the workspace, such as the files of a watch. The person looks through
// them, removes some, and has their checksums computed again. The workspace alone knows them.

import { afterEach, beforeEach, expect, test } from 'vitest';
import { triggers } from '../support/connector-world.ts';
import { refusal, separates } from '../support/database-world.ts';
import { waitFor } from '../support/wait.ts';
import type { EventStream } from '../support/wire.ts';
import { closeWorlds, createWorld, type Answer, type World } from '../support/world.ts';

let world: World;
let runner: EventStream;

beforeEach(async () => {
  world = await createWorld({ at: '2026-12-03T10:00:00.000Z' });
  for (const handle of ['alice', 'bob']) await world.addUser(handle);
  await separates(world, 'alice');
  runner = await world.runner('alice');
});
afterEach(closeWorlds);

const file = (i: number, more: object = {}) => ({ widget: 'watch', name: `activity-${i}.fit`, bytes: 45_120, sha256: 'a'.repeat(64), keptAt: '2026-12-01T08:00:00.000Z', status: 'unchecked', ...more });
const PAGE = { files: [file(1), file(2, { status: 'changed', checkedAt: '2026-12-02T08:00:00.000Z' })], total: 6500, bytes: 293_280_000, unrecorded: 3, verifying: true };
const LAST = { at: '2026-12-02T08:00:00.000Z', checked: 6500, changed: 1, missing: 0 };
const NONE = { available: false, files: [], total: 0, bytes: 0, unrecorded: 0, verifying: false, lastCheck: null };

const look = (query = '', init: object = { as: 'alice' }) => world.api('GET', `/api/kept${query}`, init);
const remove = (refs: unknown, init: object = { as: 'alice' }) => world.api('POST', '/api/kept/remove', { ...init, body: { refs } });
const verify = (body: object = {}, init: object = { as: 'alice' }) => world.api('POST', '/api/kept/verify', { ...init, body });
/** The workspace answers what `request` asks it, and `asked` is what that was. */
async function answers(type: string, request: () => Promise<Answer<any>>, body: unknown): Promise<{ asked: any; got: Answer<any> }> {
  const before = triggers(runner, type).length;
  const got = request();
  const { type: _, id, ...asked } = await waitFor(() => triggers(runner, type)[before]);
  const path = type === 'kept-verify' ? `/api/workspace/triggers/${id}/result` : `/api/workspace/kept-answers/${id}`;
  await world.api('POST', path, { token: 'alice', body });
  return { asked, got: await got };
}

test('are looked through page by page', async () => {
  const first = await answers('kept-list', () => look(), PAGE);
  expect(first.asked).toEqual({ offset: 0, limit: 50 });
  expect(first.got.body).toEqual({ available: true, reason: null, ...PAGE, lastCheck: null });
  const second = await answers('kept-list', () => look('?offset=200&limit=200'), { ...PAGE, lastCheck: LAST });
  expect(second.asked).toEqual({ offset: 200, limit: 200 });
  expect(second.got.body.lastCheck).toEqual(LAST);
  for (const query of ['?offset=-1', '?limit=0', '?limit=201', '?limit=many', '?offset=1.5']) expect(refusal(await look(query)), query).toEqual([400, 'invalid_page']);
});

test('are not shown when there are none to show, and the page reads why', async () => {
  for (const [says, reason] of [
    [{ error: { code: 'no_file_space', message: 'there is no /files' } }, 'no_file_space'],
    [{ error: { code: 'failed', message: 'the disk is full' } }, 'unavailable'],
    [{ ...PAGE, files: Array.from({ length: 201 }, (_, i) => file(i)) }, 'unavailable'],
    [{ ...PAGE, files: [file(1, { name: '../escape' })] }, 'unavailable'],
    [{ ...PAGE, more: true }, 'unavailable'],
  ] as const) {
    expect((await answers('kept-list', () => look(), says)).got.body).toEqual({ ...NONE, reason });
  }
  expect((await look('', { as: 'bob' })).body).toEqual({ ...NONE, reason: 'not_protected' });
  runner.close();
  await expect.poll(async () => (await look()).body).toEqual({ ...NONE, reason: 'workspace_offline' });
  expect(refusal(await remove(['watch/a.fit']))).toEqual([409, 'workspace_offline']);
  expect(refusal(await verify())).toEqual([409, 'workspace_offline']);
});

test('are removed several at once, and the page hears of it', async () => {
  const page = await world.events('/api/events', { as: 'alice' });
  const refs = ['watch/a.fit', 'watch/b.fit', 'other/c.fit'];
  const done = { removed: ['watch/a.fit', 'watch/b.fit'], failed: [{ ref: 'other/c.fit', message: 'not kept' }] };
  const { asked, got } = await answers('kept-remove', () => remove(refs), done);
  expect(asked).toEqual({ refs });
  expect([got.status, got.body]).toEqual([200, done]);
  await page.waitFor((event) => event.event === 'kept');
  const refused = await answers('kept-remove', () => remove(refs), { error: { code: 'failed', message: 'the ledger is being written' } });
  expect([refusal(refused.got), refused.got.body.error.message]).toEqual([[409, 'not_removed'], 'the ledger is being written']);
  for (const bad of [[], ['../escape'], ['a.fit'], ['watch/../x'], ['Watch/a.fit'], Array.from({ length: 201 }, (_, i) => `w/f${i}.fit`), undefined]) {
    expect(refusal(await remove(bad)), JSON.stringify(bad)?.slice(0, 40)).toEqual([400, 'invalid_body']);
  }
  expect(refusal(await remove(refs, { as: 'bob' }))).toEqual([409, 'not_protected']);
});

test('have their checksums computed again in the background', async () => {
  const all = await answers('kept-verify', () => verify(), { ok: true, message: '' });
  expect([all.asked, all.got.status, all.got.body]).toEqual([{}, 202, { ok: true }]);
  expect((await answers('kept-verify', () => verify({ refs: ['watch/a.fit'] }), { ok: true, message: '' })).asked).toEqual({ refs: ['watch/a.fit'] });
  const refused = await answers('kept-verify', () => verify(), { ok: false, message: 'a check runs already' });
  expect([refusal(refused.got), refused.got.body.error.message]).toEqual([[409, 'not_started'], 'a check runs already']);
  expect(refusal(await verify({ refs: ['a.fit'] }))).toEqual([400, 'invalid_body']);
});

test('are for their person alone', async () => {
  for (const request of [look('', { token: 'alice' }), remove(['watch/a.fit'], { token: 'alice' }), verify({}, { token: 'alice' })]) expect((await request).status).toBe(403);
  expect((await world.api('POST', '/api/workspace/kept-answers/0', { as: 'alice', body: PAGE })).status).toBe(403);
  expect((await world.api('POST', '/api/workspace/kept-answers/0', { token: 'alice', body: PAGE })).status).toBe(404);
  expect(triggers(runner, 'kept-list')).toEqual([]);
});

// A hundred questions one after the other: on a busy machine more than the 15 seconds a test has otherwise.
test('are asked for only so often', async () => {
  for (let i = 0; i < 10; i++) await answers('kept-verify', () => verify(), { ok: true, message: '' });
  expect(refusal(await verify())).toEqual([429, 'too_many_requests']);
  for (let i = 0; i < 60; i++) await answers('kept-list', () => look(), PAGE);
  expect(refusal(await look())).toEqual([429, 'too_many_requests']);
  for (let i = 0; i < 30; i++) await answers('kept-remove', () => remove(['watch/a.fit']), { removed: ['watch/a.fit'], failed: [] });
  expect(refusal(await remove(['watch/a.fit']))).toEqual([429, 'too_many_requests']);
  await world.pass(60_001);
  expect((await answers('kept-list', () => look(), PAGE)).got.status).toBe(200);
}, 60_000);
