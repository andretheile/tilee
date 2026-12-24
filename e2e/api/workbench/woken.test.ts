// A workspace that sleeps is woken for what its person's tiles want there: the request waits until it is awake
// and goes on as always. While a job runs, a service is being connected or a project is changed it does not fall
// asleep. How it wakes, and what visitors get meanwhile: tests of their own.

import { afterEach, beforeEach, expect, test } from 'vitest';
import { boardFiles } from '../support/board.ts';
import { triggers } from '../support/connector-world.ts';
import { Database, refusal, reportUsage, ROWS, separates, upload } from '../support/database-world.ts';
import { fakeEncrypted } from '../support/runner-key.ts';
import { Machine, SLEEP_AFTER_MS } from '../support/machine.ts';
import { packages } from '../support/projects-world.ts';
import { PLANS } from '../support/tables-world.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, type Answer, type World } from '../support/world.ts';

let world: World;
let machine: Machine;

beforeEach(async () => {
  world = await Machine.world({ at: '2026-12-14T08:00:00.000Z' });
  await world.addUser('alice');
  machine = await Machine.connect(world, 'alice');
  await separates(world, 'alice');
  expect((await reportUsage(world, 'alice')).status).toBe(200);
  const tile = {
    version: 1,
    title: 'Runs',
    refresh: { command: './refresh.mjs', every: '6h' },
    connect: { command: './connect.mjs', title: 'Connect Strava' },
    jobs: { sync: { command: './sync.mjs', title: 'Sync', limit: '30m' } },
    queries: { one: { sql: 'select $1 as one', params: ['number'] } },
  };
  await upload(world, 'alice', boardFiles({ 'widgets/runs/index.html': '<!doctype html><p>', 'widgets/runs/widget.json': JSON.stringify(tile) }));
});
afterEach(closeWorlds);

const alice = (method: string, path: string, body?: unknown): Promise<Answer<any>> => world.api(method, path, { as: 'alice', body });
const asked = (type: string) => triggers(machine.stream('alice'), type);
/** Nobody needed the workspace for long enough: whether its runner is asked whether it can stop. */
async function mayStop(): Promise<boolean> {
  const before = asked('sleep').length;
  await machine.idle(SLEEP_AFTER_MS + 1000);
  await world.settled();
  await new Promise((resolve) => setTimeout(resolve, 50));
  return asked('sleep').length > before;
}

for (const [what, trigger, asks] of [
  ['a refresh', 'refresh', () => alice('POST', '/api/workspace/refresh/runs')],
  ['a secret', 'secret-set', () => alice('PUT', '/api/secrets/WEATHER_API_KEY', fakeEncrypted(40))],
  ['a job', 'job-start', () => alice('POST', '/api/widgets/runs/jobs/sync/start')],
  ['a connection', 'connect-start', () => alice('POST', '/api/widgets/runs/connect')],
] as [string, string, () => Promise<Answer<unknown>>][]) {
  test(`${what} waits until it is awake`, async () => {
    await machine.fallAsleep('alice');
    const answer = asks();
    await machine.nextJob('start', 'alice');
    await machine.wake('alice');
    expect((await answer).status).toBe(202);
    await waitFor(() => asked(trigger).length === 1);
    await machine.disconnect();
  });
}

/** The workspace asks its person for a project: its id. */
async function asksForAProject(): Promise<string> {
  const { status, text, body } = await world.api('POST', '/api/workspace/projects/requests', { token: 'alice', body: packages() });
  expect(status, text).toBe(201);
  return body.id;
}

test('a yes to a project waits until it is awake', async () => {
  const id = await asksForAProject();
  await machine.fallAsleep('alice');
  const yes = alice('POST', `/api/projects/requests/${id}/approve`);
  await machine.wake('alice');
  expect((await yes).status).toBe(202);
  expect(await waitFor(() => asked('project-apply')[0])).toMatchObject({ id, name: 'coach_tool' });
  await machine.disconnect();
});

test('so does a look into the database', async () => {
  await machine.fallAsleep('alice');
  const look = alice('GET', '/api/db');
  await machine.wake('alice');
  const { id } = await waitFor(() => asked('db-info')[0]);
  expect((await world.api('POST', `/api/workspace/db-answers/${id}`, { token: 'alice', body: { tables: [], bytes: 0 } })).status).toBe(200);
  expect((await look).body).toMatchObject({ available: true, reason: null, tables: [], asOf: '2026-12-14T08:30:01.000Z' });
  await machine.disconnect();
});

test('so do the rights that an assistant gets, and a look at the kept originals', async () => {
  const grants = '/api/db/assistant-grants';
  const asks = alice('POST', grants, { table: 'plans', privileges: ['insert'] });
  const { id } = await waitFor(() => asked('db-assistant-table')[0]);
  expect((await world.api('POST', `/api/workspace/assistant-answers/${id}`, { token: 'alice', body: { table: PLANS } })).status).toBe(200);
  const { wants, wantsOid, wantsDigest } = (await asks).body.grant;
  await machine.fallAsleep('alice');
  const yes = alice('POST', `${grants}/plans/approve`, { privileges: wants, oid: wantsOid, digest: wantsDigest });
  await machine.wake('alice');
  const { version } = await waitFor(() => asked('db-assistant-grants').at(-1));
  expect((await world.api('PUT', '/api/workspace/assistant-grants', { token: 'alice', body: { version, results: [{ table: 'plans', oid: wantsOid, held: true }] } })).body.taken).toBe(true);
  expect((await yes).body).toMatchObject({ synced: true, grant: { held: true } });

  await machine.fallAsleep('alice');
  const look = alice('GET', '/api/kept');
  await machine.wake('alice');
  const kept = await waitFor(() => asked('kept-list')[0]);
  expect((await world.api('POST', `/api/workspace/kept-answers/${kept.id}`, { token: 'alice', body: { files: [], total: 0, bytes: 0, unrecorded: 0, verifying: false } })).status).toBe(200);
  expect((await look).body).toMatchObject({ available: true, files: [] });
  await machine.disconnect();
});

test('a question to the database has the last answer, told that it is old, and wakes it only when it is new', async () => {
  const asks = (activity: number) => alice('POST', '/api/queries/runs/one', { params: [activity] });
  await new Database(world, 'alice', machine.stream('alice')).answers(() => asks(1));
  await machine.fallAsleep('alice');
  expect((await asks(1)).body).toEqual({ ...ROWS, asOf: '2026-12-14T08:00:00.000Z', stale: true });
  expect(machine.jobs('start', 'alice')).toEqual([]);
  const fresh = asks(2);
  const database = new Database(world, 'alice', await machine.wake('alice'));
  const { id } = await waitFor(() => database.asked()[0]);
  expect((await database.answer(id)).status).toBe(200);
  expect((await fresh).body).toEqual({ ...ROWS, asOf: '2026-12-14T08:30:01.000Z', stale: false });
  await machine.disconnect();
});

test('what is refused in any case wakes nothing', async () => {
  await machine.fallAsleep('alice');
  const none = '0'.repeat(64);
  expect(refusal(await alice('POST', '/api/widgets/runs/jobs/sync/start', { digest: none }))).toEqual([409, 'job_changed']);
  expect(refusal(await alice('POST', '/api/widgets/runs/jobs/none/start'))).toEqual([404, 'unknown_job']);
  expect(refusal(await alice('POST', '/api/workspace/refresh/notes'))).toEqual([409, 'no_refresh_script']);
  await world.settled();
  expect(machine.jobs('start', 'alice')).toEqual([]);
  await machine.disconnect();
});

test('it stays awake while a job runs', async () => {
  const { body, status } = await alice('POST', '/api/widgets/runs/jobs/sync/start');
  expect(status).toBe(202);
  await world.pass(5 * 60_000);
  expect(await mayStop()).toBe(false);
  expect(await world.tryAdmin('busy', 'alice')).toMatchObject({ code: 3, out: [`a job runs (${body.id}, until 2026-12-14 08:35:00Z at the latest)`] });
  expect((await world.api('POST', `/api/workspace/jobs/${body.id}/events`, { token: 'alice', body: { done: true, ok: true, message: '' } })).status).toBe(200);
  expect(await mayStop()).toBe(true);
  await machine.disconnect();
});

test('it stays awake while a project is changed', async () => {
  const id = await asksForAProject();
  // What waits for the person keeps nothing awake.
  expect(await world.tryAdmin('busy', 'alice')).toMatchObject({ code: 0 });
  expect((await alice('POST', `/api/projects/requests/${id}/approve`)).status).toBe(202);
  expect(await mayStop()).toBe(false);
  expect(await world.tryAdmin('busy', 'alice')).toMatchObject({ code: 3, out: [`a project is being changed (${id}, until 2026-12-14 08:30:00Z at the latest)`] });
  expect((await world.api('POST', `/api/workspace/projects/requests/${id}/done`, { token: 'alice', body: { ok: true } })).status).toBe(200);
  expect(await mayStop()).toBe(true);
  await machine.disconnect();
});

test('it stays awake while a service is being connected', async () => {
  const { body, status } = await alice('POST', '/api/widgets/runs/connect');
  expect(status).toBe(202);
  expect(await mayStop()).toBe(false);
  expect(await world.tryAdmin('busy', 'alice')).toMatchObject({ code: 3, out: ['a connection is in progress (widget runs, since 2026-12-14 08:00:00Z)'] });
  expect((await alice('POST', `/api/connects/${body.connect}/cancel`)).status).toBe(202);
  expect(await mayStop()).toBe(true);
  await machine.disconnect();
});
